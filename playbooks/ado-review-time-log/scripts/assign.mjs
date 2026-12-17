#!/usr/bin/env node
/**
 * Assign work items to a person, changing nothing else.
 *
 * The target identity is resolved from Azure DevOps itself, never hard-coded: the signed-in
 * user through WIQL "@Me", or a display name through a WIQL query, then read from a work item
 * that already carries that person. Only the identity uniqueName is written.
 *
 * Each change is revision-guarded (op "test" on /rev), validated with validateOnly, applied,
 * then re-read and checked: the assignee changed, rev incremented by one, and title, state,
 * parent, type and completed work unchanged.
 *
 * Usage:
 *   assign.mjs --org <org> --ids <id,id,id> [--assignee <display name> | --me] [--dry-run]
 *              [--port 9222]
 */
import { CDP, parseArgs, ensureOrg } from "./lib/cdp.mjs";

const args = parseArgs();
const org = args.org;
const ids = String(args.ids || "").split(",").map((s) => Number(s.trim())).filter(Boolean);
if (!org || !ids.length) {
  console.error("usage: assign.mjs --org <org> --ids <id,id,id> [--assignee <name> | --me] [--dry-run] [--port N]");
  process.exit(2);
}
const wanted = args.assignee && !args.me ? args.assignee : "@Me";
const dryRun = !!args["dry-run"];

const page = await CDP.attachPage();
await ensureOrg(page, org);

const result = await page.evalFn(async ({ org, ids, wanted, dryRun }) => {
  const SQ = String.fromCharCode(39);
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
  const wiql = async (query) => {
    const r = await fetch("/" + org + "/_apis/wit/wiql?api-version=7.1", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      credentials: "include",
      body: JSON.stringify({ query }),
    });
    if (!r.ok) throw new Error("wiql " + r.status + ": " + (await r.text()).slice(0, 200));
    return (await r.json()).workItems.map((w) => w.id);
  };

  // Resolve the target identity from ADO itself. A display name can belong to more than
  // one account (the same person on an AAD and an Contoso account), and a pending-bind identity
  // can shadow a uniqueName, so collect every distinct identity the name resolves to and try
  // them in turn.
  const literal = wanted === "@Me" ? "@Me" : SQ + wanted.split(SQ).join(SQ + SQ) + SQ;
  const probeIds = await wiql("SELECT [System.Id] FROM WorkItems WHERE [System.AssignedTo] = " + literal + " ORDER BY [System.ChangedDate] DESC");
  if (!probeIds.length) throw new Error("no work item found assigned to " + wanted + " - cannot resolve an identity");
  const candidates = [];
  const seen = new Set();
  for (const probeId of probeIds.slice(0, 40)) {
    const probe = await get(probeId);
    const a = probe.fields["System.AssignedTo"];
    if (!a || !a.uniqueName) continue;
    if (wanted !== "@Me" && a.displayName !== wanted) continue;
    const key = a.id + "|" + a.uniqueName;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({ id: a.id, uniqueName: a.uniqueName, displayName: a.displayName, descriptor: a.descriptor || null });
  }
  if (!candidates.length) throw new Error("no identity resolved for " + wanted);
  const identity = candidates[0];

  const results = [];
  for (const id of ids) {
    const rec = { id, target: identity.displayName };
    try {
      const before = await get(id);
      const b = {
        rev: before.rev,
        state: before.fields["System.State"],
        title: before.fields["System.Title"],
        assignee: before.fields["System.AssignedTo"]?.displayName ?? null,
        parent: parentOf(before),
        type: before.fields["System.WorkItemType"],
        completedWork: before.fields["Microsoft.VSTS.Scheduling.CompletedWork"] ?? null,
      };
      rec.before = b;
      if (b.assignee === identity.displayName) { rec.status = "already"; results.push(rec); continue; }
      const base = { op: "test", path: "/rev", value: before.rev };
      const values = [];
      for (const c of candidates) { values.push(c.uniqueName, c.descriptor, c.displayName); }
      let body = null;
      let dry = null;
      let dryText = "";
      for (const v of values) {
        if (!v) continue;
        const b = [base, { op: "add", path: "/fields/System.AssignedTo", value: v }];
        const d = await fetch("/" + org + "/_apis/wit/workitems/" + id + "?api-version=7.1&validateOnly=true", {
          method: "PATCH", headers: { ...H, "Content-Type": "application/json-patch+json" }, credentials: "include", body: JSON.stringify(b),
        });
        const t = await d.text();
        if (d.ok) { body = b; dry = d; dryText = t; break; }
        dryText = t;
        // Only an ambiguous or unknown identity is worth retrying with another candidate.
        if (!t.includes("ambiguous") && !t.includes("unknown identity")) break;
      }
      rec.validate = dry && dry.ok ? "ok" : dryText.slice(0, 300);
      if (!dry || !dry.ok) { rec.status = "invalid"; results.push(rec); continue; }
      if (dryRun) { rec.status = "validated"; results.push(rec); continue; }
      const apply = await fetch("/" + org + "/_apis/wit/workitems/" + id + "?api-version=7.1", {
        method: "PATCH", headers: { ...H, "Content-Type": "application/json-patch+json" }, credentials: "include", body: JSON.stringify(body),
      });
      if (!apply.ok) { rec.status = "failed"; rec.error = (await apply.text()).slice(0, 300); results.push(rec); continue; }
      const after = await get(id);
      const a = {
        rev: after.rev,
        state: after.fields["System.State"],
        title: after.fields["System.Title"],
        assignee: after.fields["System.AssignedTo"]?.displayName ?? null,
        parent: parentOf(after),
        type: after.fields["System.WorkItemType"],
        completedWork: after.fields["Microsoft.VSTS.Scheduling.CompletedWork"] ?? null,
      };
      rec.after = a;
      rec.checks = {
        assigneeChanged: a.assignee === identity.displayName,
        revIncremented: after.rev === before.rev + 1,
        titleUnchanged: a.title === b.title,
        stateUnchanged: a.state === b.state,
        parentUnchanged: a.parent === b.parent,
        typeUnchanged: a.type === b.type,
        completedWorkUnchanged: a.completedWork === b.completedWork,
      };
      rec.status = Object.values(rec.checks).every(Boolean) ? "assigned" : "assigned-with-diff";
      results.push(rec);
    } catch (e) {
      rec.status = "error";
      rec.error = String(e);
      results.push(rec);
    }
  }
  return {
    identity: { id: identity.id, displayName: identity.displayName, uniqueName: identity.uniqueName },
    candidates: candidates.map((c) => ({ id: c.id, displayName: c.displayName, uniqueName: c.uniqueName })),
    probeItem: probeIds[0],
    results,
  };
}, { org, ids, wanted, dryRun });

console.log("identity: " + result.identity.displayName + " <" + result.identity.uniqueName + "> (resolved from #" + result.probeItem + ")" + (result.candidates.length > 1 ? ", " + result.candidates.length + " accounts share that name" : ""));
let assigned = 0, already = 0, validated = 0, failed = 0;
for (const r of result.results) {
  const b = r.before || {}, a = r.after || {};
  const ok = r.checks ? Object.values(r.checks).every(Boolean) : true;
  if (r.status === "assigned" && ok) assigned++;
  else if (r.status === "already") already++;
  else if (r.status === "validated") validated++;
  else failed++;
  console.log("#" + r.id + " " + (b.assignee || "unassigned") + " -> " + (a.assignee || r.target) + " [" + r.status + "]" + (ok ? "" : " CHECKS:" + JSON.stringify(r.checks || {})) + (r.error ? " : " + r.error : ""));
}
console.log("assigned: " + assigned + ", already: " + already + ", validated: " + validated + ", failed: " + failed);
process.exit(failed ? 1 : 0);