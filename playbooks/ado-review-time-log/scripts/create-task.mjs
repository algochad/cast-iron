#!/usr/bin/env node
/**
 * Create work items - in practice the Build / Unit Testing / Review subtask trio under a
 * story - linked to their parent.
 *
 * The area path and the iteration path are copied from the parent, the state comes from the
 * plan, and the assignee is resolved from Azure DevOps itself, so no identity or path is
 * hard-coded:
 *
 *   assignee: "@Parent" - take the assignee of the parent story (the common case: the
 *                          story owner holds the whole trio)
 *   assignee: "@Me"     - the signed-in user
 *   assignee: "<name>"  - a display name, resolved through WIQL
 *
 * An optional estimate is written to Microsoft.VSTS.Scheduling.OriginalEstimate.
 *
 * A parent that already has a child with the same title is skipped, so a re-run cannot
 * create a second copy.
 *
 * Usage:
 *   create-task.mjs --org <org> --project <project> --spec <spec.json> [--dry-run] [--port 9222]
 *
 * spec.json:
 *   { "tasks": [ { "parent": 159875, "title": "Build", "assignee": "@Parent",
 *                  "state": "New", "estimate": 8 } ] }
 */
import { readFileSync } from "node:fs";
import { CDP, parseArgs, ensureOrg } from "./lib/cdp.mjs";

const args = parseArgs();
const org = args.org;
const project = args.project;
if (!org || !project || !args.spec) {
  console.error("usage: create-task.mjs --org <org> --project <project> --spec <spec.json> [--dry-run] [--port N]");
  process.exit(2);
}
const spec = JSON.parse(readFileSync(args.spec, "utf8"));
const tasks = (spec.tasks || []).map((t) => ({
  parent: Number(t.parent),
  title: String(t.title || "Review"),
  assignee: t.assignee || "@Parent",
  state: t.state || "New",
  estimate: t.estimate === undefined || t.estimate === null ? null : Number(t.estimate),
}));
if (!tasks.length) { console.error("spec has no tasks"); process.exit(2); }
const dryRun = !!args["dry-run"];

const page = await CDP.attachPage();
await ensureOrg(page, org);

const result = await page.evalFn(async ({ org, project, tasks, dryRun }) => {
  const H = { Accept: "application/json", "X-TFS-FedAuthRedirect": "Suppress" };
  const SQ = String.fromCharCode(39);
  const get = async (id) => {
    const r = await fetch("/" + org + "/_apis/wit/workitems/" + id + "?$expand=relations&api-version=7.1", { headers: { Accept: "application/json" }, credentials: "include" });
    if (!r.ok) throw new Error("read " + id + " -> " + r.status);
    return r.json();
  };
  const wiql = async (query) => {
    const r = await fetch("/" + org + "/_apis/wit/wiql?api-version=7.1", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, credentials: "include", body: JSON.stringify({ query }) });
    if (!r.ok) throw new Error("wiql " + r.status);
    return (await r.json()).workItems.map((w) => w.id);
  };
  const childIdsOf = (w) => (w.relations || []).filter((r) => r.rel === "System.LinkTypes.Hierarchy-Forward").map((r) => Number(r.url.split("/").pop()));
  const parentOf = (w) => {
    const rel = (w.relations || []).find((r) => r.rel === "System.LinkTypes.Hierarchy-Reverse");
    return rel ? Number(rel.url.split("/").pop()) : null;
  };
  const norm = (t) => String(t || "").replace(/\s+/g, " ").trim().toLowerCase();
  const identOf = (fields) => {
    const a = fields["System.AssignedTo"];
    if (!a) return null;
    return { id: a.id, uniqueName: a.uniqueName, displayName: a.displayName, descriptor: a.descriptor || null };
  };
  // One identity per distinct name in the plan. A display name can map to several accounts,
  // so the resolved account is reported and checked back after the write.
  const cache = {};
  const resolveByName = async (wanted) => {
    if (cache[wanted]) return cache[wanted];
    const literal = wanted === "@Me" ? "@Me" : SQ + wanted.split(SQ).join(SQ + SQ) + SQ;
    const probeIds = await wiql("SELECT [System.Id] FROM WorkItems WHERE [System.AssignedTo] = " + literal + " ORDER BY [System.ChangedDate] DESC");
    if (!probeIds.length) throw new Error("no work item found assigned to " + wanted);
    const probe = await get(probeIds[0]);
    const ident = identOf(probe.fields);
    if (!ident) throw new Error("identity probe item has no assignee");
    cache[wanted] = ident;
    return ident;
  };

  const out = [];
  for (const t of tasks) {
    const rec = { parent: t.parent, title: t.title, state: t.state, estimate: t.estimate };
    try {
      const parent = await get(t.parent);
      rec.parentTitle = String(parent.fields["System.Title"] || "").split("|")[0].trim();
      rec.parentState = parent.fields["System.State"];
      const identity = t.assignee === "@Parent" ? identOf(parent.fields) : await resolveByName(t.assignee);
      if (!identity) throw new Error("the parent story has no assignee to copy");
      rec.assignee = identity.displayName;
      rec.assigneeUnique = identity.uniqueName;
      rec.assigneeSource = t.assignee;

      const existing = [];
      for (const cid of childIdsOf(parent)) {
        const c = await get(cid);
        if (!c) continue;
        existing.push(String(c.fields["System.Title"] || ""));
      }
      const clash = existing.find((title) => norm(title.split("|")[0]) === norm(t.title));
      if (clash) { rec.status = "skipped"; rec.error = "a child titled " + t.title + " already exists"; out.push(rec); continue; }

      const buildBody = (assigneeValue) => {
        const body = [
          { op: "add", path: "/fields/System.Title", value: t.title },
          { op: "add", path: "/fields/System.AreaPath", value: parent.fields["System.AreaPath"] },
          { op: "add", path: "/fields/System.IterationPath", value: parent.fields["System.IterationPath"] },
          { op: "add", path: "/fields/System.AssignedTo", value: assigneeValue },
          { op: "add", path: "/fields/System.State", value: t.state },
          { op: "add", path: "/relations/-", value: { rel: "System.LinkTypes.Hierarchy-Reverse", url: "https://dev.azure.com/" + org + "/_apis/wit/workItems/" + t.parent } },
        ];
        if (t.estimate !== null) body.push({ op: "add", path: "/fields/Microsoft.VSTS.Scheduling.OriginalEstimate", value: t.estimate });
        return body;
      };
      if (dryRun) { rec.status = "would-create"; rec.body = buildBody(identity.uniqueName); out.push(rec); continue; }

      // The assignee field refuses an ambiguous name, and neither the account GUID nor the
      // aad./msa. descriptor is accepted here - try the values in order of specificity.
      const values = [identity.uniqueName, identity.descriptor, identity.displayName, { id: identity.id, uniqueName: identity.uniqueName, displayName: identity.displayName }].filter(Boolean);
      let created = null;
      let lastText = "";
      for (const value of values) {
        const res = await fetch("/" + org + "/" + encodeURIComponent(project) + "/_apis/wit/workitems/$Task?api-version=7.1", {
          method: "POST", headers: { ...H, "Content-Type": "application/json-patch+json" }, credentials: "include", body: JSON.stringify(buildBody(value)),
        });
        const txt = await res.text();
        if (res.ok) { created = JSON.parse(txt); break; }
        lastText = txt;
        if (!txt.includes("ambiguous") && !txt.includes("unknown identity")) break;
      }
      if (!created) { rec.status = "failed"; rec.error = lastText.slice(0, 300); out.push(rec); continue; }
      rec.id = created.id;
      const after = await get(created.id);
      const parentAfter = await get(t.parent);
      rec.checks = {
        titleSet: after.fields["System.Title"] === t.title,
        typeIsTask: after.fields["System.WorkItemType"] === "Task",
        assigneeSet: (after.fields["System.AssignedTo"] || {}).uniqueName === identity.uniqueName,
        stateSet: after.fields["System.State"] === t.state,
        parentSet: parentOf(after) === t.parent,
        parentListsChild: childIdsOf(parentAfter).includes(created.id),
        areaInherited: after.fields["System.AreaPath"] === parent.fields["System.AreaPath"],
        iterationInherited: after.fields["System.IterationPath"] === parent.fields["System.IterationPath"],
        estimateSet: t.estimate !== null ? ((after.fields["Microsoft.VSTS.Scheduling.OriginalEstimate"] ?? null) === t.estimate) : true,
      };
      rec.status = Object.values(rec.checks).every(Boolean) ? "created" : "created-with-diff";
      out.push(rec);
    } catch (e) {
      rec.status = "error";
      rec.error = String(e);
      out.push(rec);
    }
  }
  return { results: out };
}, { org, project, tasks, dryRun });

let created = 0, skipped = 0, failed = 0;
const ids = [];
for (const r of result.results) {
  const ok = r.checks ? Object.values(r.checks).every(Boolean) : true;
  if (r.status === "created" && ok) { created++; ids.push(r.id); }
  else if (r.status === "skipped" || r.status === "would-create") skipped++;
  else failed++;
  console.log("#" + r.parent + " " + String(r.parentTitle || "").padEnd(22) + " -> " + (r.id ? "#" + r.id : "-") + " " + String(r.title).padEnd(13) + " " + String(r.assignee || "-").padEnd(20) + " est=" + (r.estimate === null || r.estimate === undefined ? "none" : r.estimate) + " [" + r.status + "]" + (ok ? "" : " CHECKS:" + JSON.stringify(r.checks || {})) + (r.error ? " : " + r.error : ""));
}
console.log("created: " + created + ", skipped: " + skipped + ", failed: " + failed);
if (ids.length) console.log("IDS: " + ids.join(","));
process.exit(failed ? 1 : 0);