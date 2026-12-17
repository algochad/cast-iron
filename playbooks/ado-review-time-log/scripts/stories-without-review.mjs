#!/usr/bin/env node
/**
 * Find the user stories that have NO Review task, and the Review tasks that carry no time.
 *
 * READ-ONLY.
 *
 * A story counts as reviewed only when a child task is titled "Review" - the title before the
 * "|" separator, never the description. Tasks whose title mentions "review" in another form
 * are reported as loose, so the strict rule can be checked.
 *
 * The Review tasks are found first (a project-wide WIQL) and mapped to their parents through
 * Hierarchy-Reverse. Only the children of the stories that lack a Review task are fetched,
 * which keeps a project with thousands of children fast.
 *
 * Usage:
 *   stories-without-review.mjs --org <org> [--project <project>] [--port 9222]
 */
import { CDP, parseArgs, ensureOrg } from "./lib/cdp.mjs";
import { wiql, getWorkItems } from "./lib/ado.mjs";

const args = parseArgs();
const org = args.org;
if (!org) {
  console.error("usage: stories-without-review.mjs --org <org> [--project <project>] [--port N]");
  process.exit(2);
}

const STORY_TYPES = ["User Story", "Product Backlog Item"];

const page = await CDP.attachPage();
await ensureOrg(page, org);

const projects = await page.evalFn(async ({ org }) => {
  const r = await fetch("/" + org + "/_apis/projects?api-version=7.1", { headers: { Accept: "application/json" }, credentials: "include" });
  if (!r.ok) throw new Error("projects " + r.status);
  return (await r.json()).value.map((p) => p.name);
}, { org });

const scope = args.project ? [args.project] : projects;
const report = [];

for (const project of scope) {
  const storyIds = [];
  for (const t of STORY_TYPES) {
    storyIds.push(...await wiql(page, org, "SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = " + sq(project) + " AND [System.WorkItemType] = " + sq(t)));
  }
  const storyRes = await getWorkItems(page, org, [...new Set(storyIds)]);
  const stories = storyRes.items;
  const storyIdsSet = new Set(stories.map((s) => s.id));

  // every task whose title mentions "review", project wide
  const reviewIds = await wiql(page, org, "SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = " + sq(project) + " AND [System.WorkItemType] = " + sq("Task") + " AND [System.Title] CONTAINS " + sq("Review"));
  const reviewRes = await getWorkItems(page, org, reviewIds);
  const reviewTasks = reviewRes.items;

  const parentOf = (w) => {
    const rel = (w.relations || []).find((r) => r.rel === "System.LinkTypes.Hierarchy-Reverse");
    return rel ? Number(rel.url.split("/").pop()) : null;
  };
  const reviewed = new Set();
  const strict = [];
  const loose = [];
  for (const t of reviewTasks) {
    const p = parentOf(t);
    if (isReview(t.fields["System.Title"])) {
      strict.push(t);
      if (p && storyIdsSet.has(p)) reviewed.add(p);
    } else {
      loose.push(t);
    }
  }

  const missing = stories.filter((s) => !reviewed.has(s.id));
  const missingChildIds = [];
  for (const s of missing) {
    for (const rel of (s.relations || [])) {
      if (rel.rel === "System.LinkTypes.Hierarchy-Forward") missingChildIds.push(Number(rel.url.split("/").pop()));
    }
  }
  const childRes = await getWorkItems(page, org, [...new Set(missingChildIds)]);
  const byId = Object.fromEntries(childRes.items.map((c) => [c.id, c]));

  const noTime = [];
  for (const t of strict) {
    const cw = t.fields["Microsoft.VSTS.Scheduling.CompletedWork"] ?? null;
    if (!cw) noTime.push({ story: parentOf(t), task: t.id, title: short(t.fields["System.Title"]), state: t.fields["System.State"], assignee: t.fields["System.AssignedTo"]?.displayName ?? null, changed: (t.fields["System.ChangedDate"] || "").slice(0, 10) });
  }

  report.push({
    project,
    stories: stories.length,
    reviewTasks: reviewTasks.length,
    strictReviewTasks: strict.length,
    looseReviewTasks: loose.length,
    missing: missing.map((s) => ({
      id: s.id,
      title: short(s.fields["System.Title"]),
      state: s.fields["System.State"],
      assignee: s.fields["System.AssignedTo"]?.displayName ?? null,
      changed: (s.fields["System.ChangedDate"] || "").slice(0, 10),
      children: (s.relations || []).filter((rel) => rel.rel === "System.LinkTypes.Hierarchy-Forward").map((rel) => byId[Number(rel.url.split("/").pop())]).filter(Boolean).map((k) => ({ id: k.id, title: short(k.fields["System.Title"]), state: k.fields["System.State"], cw: k.fields["Microsoft.VSTS.Scheduling.CompletedWork"] ?? null, assignee: k.fields["System.AssignedTo"]?.displayName ?? null })),
    })),
    noTime,
    loose: loose.map((t) => ({ id: t.id, title: short(t.fields["System.Title"]), parent: parentOf(t), state: t.fields["System.State"] })),
    unreadable: [...new Set([...(storyRes.skipped || []), ...(reviewRes.skipped || []), ...(childRes.skipped || [])])],
  });
}

function sq(s) { return String.fromCharCode(39) + String(s).split(String.fromCharCode(39)).join(String.fromCharCode(39) + String.fromCharCode(39)) + String.fromCharCode(39); }
function short(t) { return String(t || "").split("|")[0].trim(); }
function isReview(t) { return /^review/i.test(short(t)); }

for (const p of report) {
  console.log("=== " + p.project + " ===");
  console.log("stories: " + p.stories + " | review tasks: " + p.reviewTasks + " (strict title: " + p.strictReviewTasks + ") | stories WITHOUT a review task: " + p.missing.length + " | review tasks with no time: " + p.noTime.length + " | unreadable ids: " + p.unreadable.length);
  for (const m of p.missing) {
    console.log("  MISSING #" + m.id + "  " + String(m.state).padEnd(20) + "  " + String(m.assignee || "unassigned").padEnd(22) + "  chg " + m.changed + "  " + m.title);
    for (const c of m.children) console.log("        child #" + c.id + "  " + String(c.state).padEnd(12) + "  cw=" + String(c.cw) + "  " + String(c.assignee || "unassigned").padEnd(22) + "  " + c.title);
  }
  for (const t of p.noTime) console.log("  NOTIME  story #" + (t.story || "none") + "  task #" + t.task + "  " + t.state + "  " + (t.assignee || "unassigned") + "  chg " + t.changed + "  " + t.title);
  for (const t of p.loose) console.log("  LOOSE   task #" + t.id + "  story #" + (t.parent || "none") + "  " + t.state + "  " + t.title);
}
process.exit(0);