#!/usr/bin/env node
/**
 * Azure DevOps REST helpers, run inside a signed-in dev.azure.com page.
 * WIQL is POST-only; GET with ?query= returns VS403483.
 */

export const workItemsUrl = (org, path) => `/${encodeURIComponent(org)}${path}`;

export async function wiql(page, org, query) {
  return page.evalFn(async ({ org, query }) => {
    const r = await fetch(`/${org}/_apis/wit/wiql?api-version=7.1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ query }),
    });
    if (!r.ok) throw new Error('wiql ' + r.status + ': ' + (await r.text()).slice(0, 200));
    return (await r.json()).workItems.map((w) => w.id);
  }, { org, query }, { timeout: 300000 });
}

/**
 * Read work items in batches of 100.
 *
 * One unreadable id fails the WHOLE batch with TF401232 ("work item N does not exist, or you
 * do not have permissions to read it") and a 404 - so a batch that fails is retried one id at
 * a time and the unreadable ids are reported instead of the read being lost.
 *
 * Returns { items, skipped }.
 */
export async function getWorkItems(page, org, ids, { expand = true } = {}) {
  return page.evalFn(async ({ org, ids, expand }) => {
    const items = [];
    const skipped = [];
    const url = (chunk) => `/${org}/_apis/wit/workitems?ids=${chunk.join(',')}${expand ? '&$expand=relations' : ''}&api-version=7.1`;
    // A failing batch is bisected instead of retried one id at a time: only the ids that
    // actually fail cost extra requests.
    const read = async (chunk) => {
      let r = null;
      try { r = await fetch(url(chunk), { headers: { Accept: 'application/json' }, credentials: 'include' }); } catch { r = null; }
      if (r && r.ok) { items.push(...((await r.json()).value || [])); return; }
      if (chunk.length === 1) { skipped.push(chunk[0]); return; }
      const mid = Math.ceil(chunk.length / 2);
      await read(chunk.slice(0, mid));
      await read(chunk.slice(mid));
    };
    // Batches are read four at a time: serially, a project with thousands of children
    // takes minutes; Azure DevOps tolerates this concurrency.
    const chunks = [];
    for (let i = 0; i < ids.length; i += 100) chunks.push(ids.slice(i, i + 100));
    for (let i = 0; i < chunks.length; i += 4) await Promise.all(chunks.slice(i, i + 4).map(read));
    return { items, skipped };
  }, { org, ids, expand }, { timeout: 900000 });
}

/**
 * State-change timeline of one work item.
 *
 * The /updates payload reports revisedDate = 9999-01-01 on exactly the revisions that carry a
 * state change, so that date must not be used to filter revisions out. The authoritative date
 * is Microsoft.VSTS.Common.StateChangeDate.
 */
export async function stateTimeline(page, org, ids) {
  return page.evalFn(async ({ org, ids }) => {
    const real = (v) => (typeof v === 'string' && !v.startsWith('9999') ? v : null);
    const dateOf = (u) => {
      const f = u.fields || {};
      return real(f['Microsoft.VSTS.Common.StateChangeDate']?.newValue)
        || real(u.revisedDate)
        || real(f['System.ChangedDate']?.newValue)
        || real(f['System.AuthorizedDate']?.newValue)
        || null;
    };
    const out = {};
    for (const id of ids) {
      const r = await fetch(`/${org}/_apis/wit/workitems/${id}/updates?api-version=7.1`, { headers: { Accept: 'application/json' }, credentials: 'include' });
      if (!r.ok) { out[id] = { error: r.status }; continue; }
      const b = await r.json();
      out[id] = b.value
        .filter((u) => u.fields && u.fields['System.State'])
        .map((u) => ({ rev: u.rev, date: dateOf(u), from: u.fields['System.State'].oldValue ?? null, to: u.fields['System.State'].newValue ?? null }))
        .filter((s) => s.date && s.to);
    }
    return out;
  }, { org, ids }, { timeout: 300000 });
}

/** Change only System.State: revision-guarded, validated first, then verified. */
export async function setStates(page, org, changes, { dryRun = false } = {}) {
  return page.evalFn(async ({ org, changes, dryRun }) => {
    const H = { Accept: 'application/json', 'X-TFS-FedAuthRedirect': 'Suppress' };
    const get = async (id) => {
      const r = await fetch(`/${org}/_apis/wit/workitems/${id}?$expand=relations&api-version=7.1`, { headers: { Accept: 'application/json' }, credentials: 'include' });
      if (!r.ok) throw new Error('read ' + id + ' -> ' + r.status);
      return r.json();
    };
    const parentOf = (w) => {
      const rel = (w.relations || []).find((r) => r.rel === 'System.LinkTypes.Hierarchy-Reverse');
      return rel ? Number(rel.url.split('/').pop()) : null;
    };
    const results = [];
    for (const ch of changes) {
      const rec = { id: ch.id, target: ch.state };
      try {
        const before = await get(ch.id);
        rec.before = {
          rev: before.rev,
          state: before.fields['System.State'],
          title: before.fields['System.Title'],
          assignee: before.fields['System.AssignedTo']?.displayName ?? null,
          parent: parentOf(before),
          type: before.fields['System.WorkItemType'],
          completedWork: before.fields['Microsoft.VSTS.Scheduling.CompletedWork'] ?? null,
        };
        if (before.fields['System.State'] === ch.state) { rec.status = 'already'; results.push(rec); continue; }
        const body = [
          { op: 'test', path: '/rev', value: before.rev },
          { op: 'replace', path: '/fields/System.State', value: ch.state },
        ];
        const dry = await fetch(`/${org}/_apis/wit/workitems/${ch.id}?api-version=7.1&validateOnly=true`, {
          method: 'PATCH', headers: { ...H, 'Content-Type': 'application/json-patch+json' }, credentials: 'include', body: JSON.stringify(body),
        });
        const dryText = await dry.text();
        rec.validate = dry.ok ? 'ok' : dryText.slice(0, 300);
        if (!dry.ok) { rec.status = 'invalid'; results.push(rec); continue; }
        if (dryRun) { rec.status = 'validated'; results.push(rec); continue; }
        const apply = await fetch(`/${org}/_apis/wit/workitems/${ch.id}?api-version=7.1`, {
          method: 'PATCH', headers: { ...H, 'Content-Type': 'application/json-patch+json' }, credentials: 'include', body: JSON.stringify(body),
        });
        if (!apply.ok) { rec.status = 'failed'; rec.error = (await apply.text()).slice(0, 300); results.push(rec); continue; }
        const after = await get(ch.id);
        rec.after = {
          rev: after.rev,
          state: after.fields['System.State'],
          title: after.fields['System.Title'],
          assignee: after.fields['System.AssignedTo']?.displayName ?? null,
          parent: parentOf(after),
          type: after.fields['System.WorkItemType'],
          completedWork: after.fields['Microsoft.VSTS.Scheduling.CompletedWork'] ?? null,
        };
        rec.checks = {
          stateChanged: after.fields['System.State'] === ch.state,
          revIncremented: after.rev === before.rev + 1,
          titleUnchanged: after.fields['System.Title'] === before.fields['System.Title'],
          assigneeUnchanged: (after.fields['System.AssignedTo']?.displayName ?? null) === (before.fields['System.AssignedTo']?.displayName ?? null),
          parentUnchanged: parentOf(after) === parentOf(before),
          typeUnchanged: after.fields['System.WorkItemType'] === before.fields['System.WorkItemType'],
        };
        rec.status = Object.values(rec.checks).every(Boolean) ? 'moved' : 'moved-with-diff';
        results.push(rec);
      } catch (e) {
        rec.status = 'error';
        rec.error = String(e);
        results.push(rec);
      }
    }
    return results;
  }, { org, changes, dryRun });
}
