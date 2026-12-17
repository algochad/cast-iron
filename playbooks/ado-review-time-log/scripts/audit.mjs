#!/usr/bin/env node
/**
 * Audit review work in an Azure DevOps project: the user stories in a target state, their
 * child Review tasks with their states and assignees, the state-change timeline of every
 * story, and (optionally) the time-log entries already on each Review task.
 *
 * READ-ONLY. Writes nothing to Azure DevOps.
 *
 * Usage:
 *   audit.mjs --org <org> --project <project> [--state "Ready for Review"] [--type "User Story"]
 *              [--with-logs] [--port 9222]
 */
import { CDP, liveFrameSession, openWorkItem, readTable, parseArgs, sleep, ensureOrg } from './lib/cdp.mjs';
import { wiql, getWorkItems, stateTimeline } from './lib/ado.mjs';

const args = parseArgs();
const org = args.org;
const project = args.project;
if (!org) {
  console.error('usage: audit.mjs --org <org> [--project <project>] [--state <state>] [--type <type>] [--with-logs] [--port N]');
  process.exit(2);
}
const targetState = args.state || 'Ready for Review';
const targetType = args.type || 'User Story';

const page = await CDP.attachPage();
const br = await CDP.attachBrowser();
await br.send('Target.setDiscoverTargets', { discover: true });
await ensureOrg(page, org);

// The project list first: the display name and the URL segment can differ, and the name is
// what --project needs. Run without --project to get the list.
const projects = await page.evalFn(async ({ org }) => {
  const r = await fetch(`/${org}/_apis/projects?api-version=7.1`, { headers: { Accept: 'application/json' }, credentials: 'include' });
  if (!r.ok) throw new Error('projects ' + r.status);
  return (await r.json()).value.map((p) => p.name);
}, { org });
if (!project) {
  console.log(JSON.stringify({ org, projects }, null, 2));
  process.exit(0);
}
if (!projects.includes(project)) {
  console.error('project not found in this org: ' + project);
  console.error('available: ' + projects.join(' | '));
  process.exit(2);
}

const first = await page.evalFn(async ({ org, project, type }) => {
  const r = await fetch(`/${org}/_apis/wit/wiql?api-version=7.1`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ query: `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = '${project}' AND [System.WorkItemType] = '${type}'` }),
  });
  if (!r.ok) throw new Error('wiql ' + r.status);
  return (await r.json()).workItems.map((w) => w.id);
}, { org, project, type: targetType });

const { items, skipped } = await getWorkItems(page, org, first);
const parentOf = (w) => {
  const rel = (w.relations || []).find((r) => r.rel === 'System.LinkTypes.Hierarchy-Reverse');
  return rel ? Number(rel.url.split('/').pop()) : null;
};
const childIds = (w) => (w.relations || []).filter((r) => r.rel === 'System.LinkTypes.Hierarchy-Forward').map((r) => Number(r.url.split('/').pop()));

// Every Review task in the project, not only the children of the audited stories: the
// orphaned ones (no parent link at all) are the ones most likely to be missed.
const reviewTaskIds = await wiql(page, org, `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = '${project}' AND [System.WorkItemType] = 'Task' AND [System.Title] CONTAINS 'Review'`);
const taskIds = [...new Set([...items.flatMap(childIds), ...reviewTaskIds])];
const { items: tasks, skipped: skippedTasks } = taskIds.length ? await getWorkItems(page, org, taskIds) : { items: [], skipped: [] };
const taskById = Object.fromEntries(tasks.map((t) => [t.id, t]));

const inScope = items.filter((i) => (i.fields['System.State'] || '').toLowerCase().includes(targetState.toLowerCase()));
const timelines = await stateTimeline(page, org, inScope.map((i) => i.id));

const report = {
  org, project,
  projects,
  targetState,
  unreadableIds: [...new Set([...(skipped || []), ...(skippedTasks || [])])],
  storyStateCounts: items.reduce((acc, i) => { const s = i.fields['System.State']; acc[s] = (acc[s] || 0) + 1; return acc; }, {}),
  inScope: inScope.map((s) => ({
    id: s.id,
    title: (s.fields['System.Title'] || '').split('|')[0].trim(),
    state: s.fields['System.State'],
    assignee: s.fields['System.AssignedTo']?.displayName ?? null,
    iteration: s.fields['System.IterationPath'] ?? null,
    children: childIds(s).map((cid) => {
      const t = taskById[cid];
      return t ? {
        id: t.id, title: t.fields['System.Title'], type: t.fields['System.WorkItemType'],
        state: t.fields['System.State'], assignee: t.fields['System.AssignedTo']?.displayName ?? null,
        completedWork: t.fields['Microsoft.VSTS.Scheduling.CompletedWork'] ?? null,
      } : { id: cid, missing: true };
    }),
    timeline: (timelines[s.id] || []).map((t) => (t.from || '(new)') + '->' + t.to + '@' + String(t.date).slice(0, 10)),
  })),
  orphanedReviewTasks: tasks
    .filter((t) => /review/i.test(t.fields['System.Title'] || '') && !parentOf(t))
    .map((t) => ({ id: t.id, title: t.fields['System.Title'], state: t.fields['System.State'], assignee: t.fields['System.AssignedTo']?.displayName ?? null, created: t.fields['System.CreatedDate'] })),
  reviewTaskPopulation: tasks
    .filter((t) => /review/i.test(t.fields['System.Title'] || ''))
    .reduce((acc, t) => {
      const p = items.find((s) => s.id === parentOf(t));
      const k = (p ? p.fields['System.State'] : 'NO PARENT') + ' | ' + t.fields['System.State'] + ' | ' + (t.fields['System.AssignedTo']?.displayName ?? 'unassigned') + ' | cw=' + (t.fields['Microsoft.VSTS.Scheduling.CompletedWork'] ?? 'none');
      acc[k] = (acc[k] || 0) + 1; return acc;
    }, {}),
};

if (args['with-logs']) {
  report.logs = {};
  for (const s of report.inScope) {
    for (const child of s.children) {
      await openWorkItem(page, org, project, child.id);
      const sid = await liveFrameSession(br, { wantWorkItemId: child.id });
      if (!sid) { report.logs[child.id] = 'frame unavailable'; continue; }
      report.logs[child.id] = await readTable(br, sid, '#timeLogTable');
    }
  }
}

console.log(JSON.stringify(report, null, 2));
process.exit(0);
