#!/usr/bin/env node
/**
 * Attach a work item to a parent story, changing nothing else.
 *
 * The child gets a "System.LinkTypes.Hierarchy-Reverse" relation to the parent; Azure DevOps
 * maintains the matching forward link on the parent. Each change is revision-guarded
 * (op "test" on /rev), validated with validateOnly, applied, then re-read and checked: the
 * child points at the parent, the parent lists the child, rev did not go backwards, and
 * title, state, assignee, type and completed work unchanged.
 *
 * A child that already has a DIFFERENT parent is refused - re-parenting is a deliberate act,
 * not something a bulk run may decide on its own.
 *
 * Usage:
 *   set-parent.mjs --org <org> --changes <changes.json> [--dry-run] [--port 9222]
 *
 * changes.json: { "changes": [ { "id": 147818, "parent": 147815 } ] }
 */
import { readFileSync } from "node:fs";
import { CDP, parseArgs, ensureOrg } from "./lib/cdp.mjs";

const args = parseArgs();
if (!args.org || !args.changes) {
  console.error("usage: set-parent.mjs --org <org> --changes <changes.json> [--dry-run] [--port N]");
  process.exit(2);
}
const file = JSON.parse(readFileSync(args.changes, "utf8"));
const changes = (file.changes || []).map((c) => ({ id: Number(c.id), parent: Number(c.parent) }));
if (!changes.length) { console.error("changes file has no entries"); process.exit(2); }
if (changes.some((c) => !c.id || !c.parent)) { console.error("each change needs an id and a parent"); process.exit(2); }
const dryRun = !!args["dry-run"];

const page = await CDP.attachPage();
await ensureOrg(page, args.org);

const results = await page.evalFn(async ({ org, changes, dryRun }) => {
  const H = { Accept: "application/json", "X-TFS-FedAuthRedirect": "Suppress" };
  const get = async (id) => {
    const r = await fetch("/" + org + "/_apis/wit/workitems/" + id + "?$expand=relations&api-version=7.1", { headers: { Accept: "application/json" }, credentials: "include" });
    if (!r.ok) throw new Error("read " + id + " -> " + r.status);
    return r.json();
  };
  const parentOf = (w) => {
    const rel = (w.relations || []).find((r) => r.rel === "System.LinkTypes.Hierarchy-Reverse");
    return rel ? Number(rel.url.split("/").pop()) : null;
  };
  const childIdsOf = (w) => (w.relations || []).filter((r) => r.rel === "System.LinkTypes.Hierarchy-Forward").map((r) => Number(r.url.split("/").pop()));
  const out = [];
  for (const ch of changes) {
    const rec = { id: ch.id, target: ch.parent };
    try {
      const before = await get(ch.id);
      const b = {
        rev: before.rev,
        state: before.fields["System.State"],
        title: before.fields["System.Title"],
        assignee: before.fields["System.AssignedTo"]?.displayName ?? null,
        type: before.fields["System.WorkItemType"],
        parent: parentOf(before),
        completedWork: before.fields["Microsoft.VSTS.Scheduling.CompletedWork"] ?? null,
      };
      rec.before = b;
      if (b.parent === ch.parent) { rec.status = "already"; out.push(rec); continue; }
      if (b.parent !== null) { rec.status = "refused"; rec.error = "already has parent #" + b.parent; out.push(rec); continue; }
      const parentBefore = await get(ch.parent);
      rec.parentBefore = { rev: parentBefore.rev, children: childIdsOf(parentBefore) };
      const body = [
        { op: "test", path: "/rev", value: before.rev },
        { op: "add", path: "/relations/-", value: { rel: "System.LinkTypes.Hierarchy-Reverse", url: "https://dev.azure.com/" + org + "/_apis/wit/workItems/" + ch.parent } },
      ];
      const dry = await fetch("/" + org + "/_apis/wit/workitems/" + ch.id + "?api-version=7.1&validateOnly=true", {
        method: "PATCH", headers: { ...H, "Content-Type": "application/json-patch+json" }, credentials: "include", body: JSON.stringify(body),
      });
      const dryText = await dry.text();
      rec.validate = dry.ok ? "ok" : dryText.slice(0, 300);
      if (!dry.ok) { rec.status = "invalid"; out.push(rec); continue; }
      if (dryRun) { rec.status = "validated"; out.push(rec); continue; }
      const apply = await fetch("/" + org + "/_apis/wit/workitems/" + ch.id + "?api-version=7.1", {
        method: "PATCH", headers: { ...H, "Content-Type": "application/json-patch+json" }, credentials: "include", body: JSON.stringify(body),
      });
      if (!apply.ok) { rec.status = "failed"; rec.error = (await apply.text()).slice(0, 300); out.push(rec); continue; }
      const after = await get(ch.id);
      const parentAfter = await get(ch.parent);
      const a = {
        rev: after.rev,
        state: after.fields["System.State"],
        title: after.fields["System.Title"],
        assignee: after.fields["System.AssignedTo"]?.displayName ?? null,
        type: after.fields["System.WorkItemType"],
        parent: parentOf(after),
        completedWork: after.fields["Microsoft.VSTS.Scheduling.CompletedWork"] ?? null,
      };
      rec.after = a;
      rec.checks = {
        parentSet: a.parent === ch.parent,
        parentListsChild: childIdsOf(parentAfter).includes(ch.id),
        // A relation-only change does NOT bump rev: Azure DevOps appends a relation
        // revision at the same rev number. rev + 1 is the invariant for FIELD changes
        // (state, assignee), not for linking.
        revNotDecreased: after.rev >= before.rev,
        titleUnchanged: a.title === b.title,
        stateUnchanged: a.state === b.state,
        assigneeUnchanged: a.assignee === b.assignee,
        typeUnchanged: a.type === b.type,
        completedWorkUnchanged: a.completedWork === b.completedWork,
      };
      rec.status = Object.values(rec.checks).every(Boolean) ? "parented" : "parented-with-diff";
      out.push(rec);
    } catch (e) {
      rec.status = "error";
      rec.error = String(e);
      out.push(rec);
    }
  }
  return out;
}, { org: args.org, changes, dryRun });

let done = 0, already = 0, validated = 0, failed = 0;
for (const r of results) {
  const b = r.before || {}, a = r.after || {};
  const ok = r.checks ? Object.values(r.checks).every(Boolean) : true;
  if (r.status === "parented" && ok) done++;
  else if (r.status === "already") already++;
  else if (r.status === "validated") validated++;
  else failed++;
  console.log("#" + r.id + " parent " + (b.parent === null ? "NONE" : b.parent) + " -> " + r.target + " [" + r.status + "]" + (ok ? "" : " CHECKS:" + JSON.stringify(r.checks || {})) + (r.error ? " : " + r.error : ""));
}
console.log("parented: " + done + ", already: " + already + ", validated: " + validated + ", failed: " + failed);
process.exit(failed ? 1 : 0);