#!/usr/bin/env node
/**
 * Create User Stories in an Azure DevOps project - in practice one story per merged PR pair.
 *
 * The assignee is resolved from Azure DevOps itself (WIQL "@Me" or a display name), so no
 * identity is hard-coded. A story whose title already exists in the project is skipped, so a
 * re-run cannot create a second copy of the same work.
 *
 * Identity, tag and field quirks this script works around:
 *   - Two accounts can share a display name, and a pending-bind identity can shadow a
 *     uniqueName. Both make the field write "ambiguous". The story is then created without
 *     an assignee and the assignee is set by a follow-up PATCH, which resolves it.
 *   - The signed-in account may not be allowed to create tag definitions. The tag is then
 *     dropped rather than failing the story.
 *   - Azure DevOps re-serialises stored HTML and re-encodes text as HTML entities, so the
 *     read-back compares the decoded text, not the markup.
 *
 * Every created story is read back and checked field by field.
 *
 * Usage:
 *   create-story.mjs --org <org> --project <project> --spec <spec.json> [--dry-run] [--port 9222]
 *   create-story.mjs --org <org> --project <project> --spec <spec.json> --verify-id <id>
 *
 *   --verify-id re-reads an existing story and checks it field by field against the spec.
 *   It writes nothing.
 *
 * spec.json:
 *   { "stories": [ { "title": "...", "description": "<p>..</p>",
 *                    "acceptanceCriteria": "<ul>..</ul>", "area": "Payments AI",
 *                    "iteration": "Payments AI\\Iteration 1", "assignee": "@Me",
 *                    "state": "New", "priority": 2, "storyPoints": 12,
 *                    "valueArea": "Business", "tags": "Security" } ] }
 */
import { readFileSync } from "node:fs";
import { CDP, parseArgs, ensureOrg } from "./lib/cdp.mjs";

const args = parseArgs();
const org = args.org;
const project = args.project;
if (!org || !project || !args.spec) {
  console.error("usage: create-story.mjs --org <org> --project <project> --spec <spec.json> [--dry-run] [--verify-id <id>] [--port N]");
  process.exit(2);
}
const spec = JSON.parse(readFileSync(args.spec, "utf8"));
const stories = (spec.stories || []).map((s) => ({
  title: String(s.title || ""),
  description: s.description ? String(s.description) : null,
  acceptanceCriteria: s.acceptanceCriteria ? String(s.acceptanceCriteria) : null,
  area: s.area ? String(s.area) : null,
  iteration: s.iteration ? String(s.iteration) : null,
  assignee: s.assignee || "@Me",
  state: s.state || "New",
  priority: s.priority === undefined || s.priority === null ? null : Number(s.priority),
  storyPoints: s.storyPoints === undefined || s.storyPoints === null ? null : Number(s.storyPoints),
  valueArea: s.valueArea ? String(s.valueArea) : null,
  tags: s.tags ? String(s.tags) : null,
}));
if (!stories.length) { console.error("spec has no stories"); process.exit(2); }
for (const s of stories) {
  if (!s.title) { console.error("every story needs a title"); process.exit(2); }
}
const dryRun = !!args["dry-run"];
const verifyId = args["verify-id"] ? Number(args["verify-id"]) : null;

const page = await CDP.attachPage();
await ensureOrg(page, org);

const result = await page.evalFn(async ({ org, project, stories, dryRun, verifyId }) => {
  const H = { Accept: "application/json", "X-TFS-FedAuthRedirect": "Suppress" };
  const SQ = String.fromCharCode(39);
  const CREATE_URL = "/" + org + "/" + encodeURIComponent(project) + "/_apis/wit/workitems/$User%20Story?api-version=7.1";
  const get = async (id) => {
    const r = await fetch("/" + org + "/_apis/wit/workitems/" + id + "?api-version=7.1", { headers: { Accept: "application/json" }, credentials: "include" });
    if (!r.ok) throw new Error("read " + id + " -> " + r.status);
    return r.json();
  };
  const wiql = async (query) => {
    const r = await fetch("/" + org + "/_apis/wit/wiql?api-version=7.1", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, credentials: "include", body: JSON.stringify({ query }) });
    if (!r.ok) throw new Error("wiql " + r.status + ": " + (await r.text()).slice(0, 200));
    return (await r.json()).workItems.map((w) => w.id);
  };
  const norm = (t) => String(t || "").replace(/\s+/g, " ").trim().toLowerCase();
  // Azure DevOps re-serialises stored HTML (it adds spaces between tags) and re-encodes
  // text as HTML entities, so compare the decoded text content rather than the markup.
  const decodeEntities = (t) => String(t || "")
    .replace(/&amp;/gi, "&")
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, String.fromCharCode(34))
    .replace(/&apos;/gi, String.fromCharCode(39))
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/gi, (m, n) => String.fromCharCode(parseInt(n, 16)));
  const htmlEq = (a, b) => {
    const text = (h) => decodeEntities(String(h || "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
    return text(a) === text(b);
  };
  const tokenOf = (title) => {
    const words = String(title || "").split(/[^A-Za-z0-9]+/).filter((w) => w.length >= 8);
    if (words.length) return words.sort((a, b) => b.length - a.length)[0];
    return String(title || "").replace(/[^A-Za-z0-9]/g, "").slice(0, 8);
  };
  const resolveIdentity = async (wanted) => {
    const literal = wanted === "@Me" ? "@Me" : SQ + wanted.split(SQ).join(SQ + SQ) + SQ;
    const probeIds = await wiql("SELECT [System.Id] FROM WorkItems WHERE [System.AssignedTo] = " + literal + " ORDER BY [System.ChangedDate] DESC");
    if (!probeIds.length) throw new Error("no work item found assigned to " + wanted + " - cannot resolve an identity");
    const probe = await get(probeIds[0]);
    const id = probe.fields["System.AssignedTo"];
    if (!id) throw new Error("identity probe item " + probeIds[0] + " has no assignee");
    if (wanted !== "@Me" && id.displayName !== wanted) throw new Error("resolved identity is " + id.displayName + ", not " + wanted);
    return { id: id.id, uniqueName: id.uniqueName, displayName: id.displayName, descriptor: id.descriptor || null };
  };

  // Field-by-field read-back, shared by the create path and the --verify-id path.
  const checksFor = (after, s, identity, droppedTags) => {
    const f = after.fields;
    return {
      titleSet: f["System.Title"] === s.title,
      typeIsUserStory: f["System.WorkItemType"] === "User Story",
      stateSet: f["System.State"] === s.state,
      assigneeSet: (f["System.AssignedTo"] || {}).displayName === identity.displayName,
      descriptionSet: s.description ? htmlEq(f["System.Description"], s.description) : true,
      acceptanceCriteriaSet: s.acceptanceCriteria ? htmlEq(f["Microsoft.VSTS.Common.AcceptanceCriteria"], s.acceptanceCriteria) : true,
      areaSet: s.area ? f["System.AreaPath"] === s.area : true,
      iterationSet: s.iteration ? f["System.IterationPath"] === s.iteration : true,
      prioritySet: s.priority !== null ? (f["Microsoft.VSTS.Common.Priority"] ?? null) === s.priority : true,
      storyPointsSet: s.storyPoints !== null ? (f["Microsoft.VSTS.Scheduling.StoryPoints"] ?? null) === s.storyPoints : true,
      valueAreaSet: s.valueArea ? (f["Microsoft.VSTS.Common.ValueArea"] || null) === s.valueArea : true,
      tagsSet: s.tags && !droppedTags ? String(f["System.Tags"] || "") === s.tags : true,
      noParent: !(after.relations || []).some((r) => r.rel === "System.LinkTypes.Hierarchy-Reverse"),
    };
  };
  const summaryOf = (after, droppedTags) => {
    const f = after.fields;
    return {
      rev: after.rev, state: f["System.State"], iteration: f["System.IterationPath"],
      points: f["Microsoft.VSTS.Scheduling.StoryPoints"] ?? null,
      priority: f["Microsoft.VSTS.Common.Priority"] ?? null,
      valueArea: f["Microsoft.VSTS.Common.ValueArea"] || null,
      assigneeUnique: (f["System.AssignedTo"] || {}).uniqueName || null,
      tags: f["System.Tags"] || null,
      droppedTags: droppedTags,
    };
  };
  const out = [];
  for (const s of stories) {
    const rec = { title: s.title.slice(0, 90) };
    try {
      const identity = await resolveIdentity(s.assignee);
      rec.assignee = identity.displayName;
      rec.assigneeUnique = identity.uniqueName;
      rec.assigneeId = identity.id;

      // --verify-id: read an existing story back and check it against the spec.
      // Nothing is written - this is the "verify after" path for a story created earlier.
      if (verifyId) {
        const after = await get(verifyId);
        rec.id = verifyId;
        rec.checks = checksFor(after, s, identity, false);
        rec.after = summaryOf(after, false);
        rec.status = Object.values(rec.checks).every(Boolean) ? "verified" : "verified-with-diff";
        out.push(rec);
        continue;
      }

      // duplicate guard: exact title match anywhere in the project
      const token = tokenOf(s.title);
      let clash = null;
      if (token) {
        const ids = await wiql("SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = '" + project + "' AND [System.WorkItemType] = 'User Story' AND [System.Title] CONTAINS '" + token + "'");
        for (const id of ids.slice(0, 200)) {
          const w = await get(id);
          if (norm(w.fields["System.Title"]) === norm(s.title)) { clash = { id, state: w.fields["System.State"] }; break; }
        }
      }
      if (clash) { rec.status = "skipped"; rec.error = "a story with this title already exists: #" + clash.id + " (" + clash.state + ")"; out.push(rec); continue; }

      const buildBody = (withTags, assigneeValue) => {
        const b = [
          { op: "add", path: "/fields/System.Title", value: s.title },
          { op: "add", path: "/fields/System.State", value: s.state },
        ];
        if (assigneeValue !== null && assigneeValue !== undefined) b.push({ op: "add", path: "/fields/System.AssignedTo", value: assigneeValue });
        if (s.description) b.push({ op: "add", path: "/fields/System.Description", value: s.description });
        if (s.acceptanceCriteria) b.push({ op: "add", path: "/fields/Microsoft.VSTS.Common.AcceptanceCriteria", value: s.acceptanceCriteria });
        if (s.area) b.push({ op: "add", path: "/fields/System.AreaPath", value: s.area });
        if (s.iteration) b.push({ op: "add", path: "/fields/System.IterationPath", value: s.iteration });
        if (s.priority !== null) b.push({ op: "add", path: "/fields/Microsoft.VSTS.Common.Priority", value: s.priority });
        if (s.storyPoints !== null) b.push({ op: "add", path: "/fields/Microsoft.VSTS.Scheduling.StoryPoints", value: s.storyPoints });
        if (s.valueArea) b.push({ op: "add", path: "/fields/Microsoft.VSTS.Common.ValueArea", value: s.valueArea });
        if (withTags && s.tags) b.push({ op: "add", path: "/fields/System.Tags", value: s.tags });
        return b;
      };
      const post = async (body) => {
        const res = await fetch(CREATE_URL, { method: "POST", headers: { ...H, "Content-Type": "application/json-patch+json" }, credentials: "include", body: JSON.stringify(body) });
        const txt = await res.text();
        let j = null; try { j = JSON.parse(txt); } catch {}
        return { ok: res.ok, json: j, text: txt };
      };
      const patchAssignee = async (id, value) => {
        const res = await fetch("/" + org + "/_apis/wit/workitems/" + id + "?api-version=7.1", {
          method: "PATCH", headers: { ...H, "Content-Type": "application/json-patch+json" }, credentials: "include",
          body: JSON.stringify([{ op: "add", path: "/fields/System.AssignedTo", value: value }]),
        });
        const txt = await res.text();
        let j = null; try { j = JSON.parse(txt); } catch {}
        return { ok: res.ok, json: j, text: txt };
      };
      // Identity values that may be accepted for the assignee field, most specific first.
      const assigneeValues = [identity.descriptor, identity.uniqueName, identity.displayName, { id: identity.id, uniqueName: identity.uniqueName, displayName: identity.displayName }].filter(Boolean);

      if (dryRun) { rec.status = "would-create"; rec.body = buildBody(true, identity.uniqueName); out.push(rec); continue; }

      let created = null;
      let lastText = "";
      let droppedTags = false;
      for (const value of assigneeValues) {
        let p = await post(buildBody(!droppedTags, value));
        if (p.ok) { created = p.json; break; }
        lastText = p.text;
        // The account may not be allowed to create tag definitions: drop the tag and retry.
        if (lastText.includes("permissions to create tags")) { droppedTags = true; continue; }
        if (!lastText.includes("ambiguous") && !lastText.includes("unknown identity")) break;
      }
      if (!created && !droppedTags && lastText.includes("permissions to create tags")) {
        droppedTags = true;
        for (const value of assigneeValues) {
          const p = await post(buildBody(false, value));
          if (p.ok) { created = p.json; break; }
          lastText = p.text;
          if (!lastText.includes("ambiguous") && !lastText.includes("unknown identity")) break;
        }
      }
      if (!created) {
        // The assignee field could not be resolved (ambiguous identity). Create the story
        // without an assignee and set it with a follow-up PATCH, which resolves it.
        const p = await post(buildBody(!droppedTags, null));
        if (!p.ok) { rec.status = "failed"; rec.error = p.text.slice(0, 1200); out.push(rec); continue; }
        created = p.json;
        rec.assigneeDeferred = true;
        for (const value of assigneeValues) {
          const pr = await patchAssignee(created.id, value);
          if (pr.ok) { lastText = ""; break; }
          lastText = pr.text;
          if (!lastText.includes("ambiguous") && !lastText.includes("unknown identity")) break;
        }
        if (lastText) rec.assigneeError = lastText.slice(0, 600);
      }
      rec.id = created.id;
      const after = await get(created.id);
      rec.checks = checksFor(after, s, identity, droppedTags);
      rec.after = summaryOf(after, droppedTags);
      rec.status = Object.values(rec.checks).every(Boolean) ? "created" : "created-with-diff";
      out.push(rec);
    } catch (e) {
      rec.status = "error";
      rec.error = String(e);
      out.push(rec);
    }
  }
  return { results: out };
}, { org, project, stories, dryRun, verifyId });

let created = 0, skipped = 0, failed = 0, verified = 0;
const ids = [];
for (const r of result.results) {
  const ok = r.checks ? Object.values(r.checks).every(Boolean) : true;
  if (r.status === "created" && ok) { created++; ids.push(r.id); }
  else if (r.status === "verified" && ok) { verified++; ids.push(r.id); }
  else if (r.status === "skipped" || r.status === "would-create") skipped++;
  else failed++;
  console.log((r.id ? "#" + r.id : "-") + " " + String(r.title).padEnd(92) + " -> " + (r.assignee || "-") + " [" + r.status + "]" + (ok ? "" : " CHECKS:" + JSON.stringify(r.checks || {})) + (r.assigneeDeferred ? " ASSIGNEE-DEFERRED" : "") + (r.error ? " : " + r.error : ""));
}
console.log("created: " + created + ", verified: " + verified + ", skipped: " + skipped + ", failed: " + failed);
if (ids.length) console.log("IDS: " + ids.join(","));
process.exit(failed ? 1 : 0);
