#!/usr/bin/env node
/**
 * Shared CDP client for the Azure DevOps review-time-log procedure.
 *
 * No machine-specific paths: the profile, the port and the project all come from
 * arguments or the environment. Nothing here writes to Azure DevOps.
 */

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseArgs(argv = process.argv.slice(2)) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[key] = true;
      else { out[key] = next; i++; }
    } else out._.push(a);
  }
  // --port is the public switch for the CDP endpoint; the client reads it from the env.
  if (out.port) process.env.ADO_CDP_PORT = String(out.port);
  return out;
}

export const cdpPort = () => Number(process.env.ADO_CDP_PORT || 9222);

const json = async (path) => {
  const r = await fetch(`http://127.0.0.1:${cdpPort()}${path}`);
  return r.json();
};

async function openWs(url) {
  const ws = new WebSocket(url);
  return new Promise((res, rej) => {
    const to = setTimeout(() => rej(new Error('ws open timeout: ' + url)), 20000);
    ws.onopen = () => { clearTimeout(to); res(ws); };
    ws.onerror = () => { clearTimeout(to); rej(new Error('ws open error: ' + url)); };
  });
}

export class CDP {
  constructor(ws) { this.ws = ws; this.seq = 0; this.pending = new Map(); this.handlers = []; this.sessions = new Map(); }

  /** Page-level session: same origin as dev.azure.com, so relative REST URLs work here. */
  static async attachPage() {
    const targets = await json('/json/list');
    const t = targets.find((x) => x.type === 'page');
    if (!t) throw new Error('no page target - is the private browser running?');
    const ws = await openWs(t.webSocketDebuggerUrl);
    const c = new CDP(ws);
    ws.onmessage = (ev) => c._msg(JSON.parse(ev.data));
    return c;
  }

  /** Browser-level session: needed to address out-of-process frames (OOPIFs). */
  static async attachBrowser() {
    const v = await json('/json/version');
    const ws = await openWs(v.webSocketDebuggerUrl);
    const c = new CDP(ws);
    ws.onmessage = (ev) => c._msg(JSON.parse(ev.data));
    return c;
  }

  _msg(msg) {
    if (msg.id !== undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      msg.error ? p.reject(new Error(p.method + ' -> ' + JSON.stringify(msg.error))) : p.resolve(msg.result);
      return;
    }
    if (msg.method === 'Target.attachedToTarget') this.sessions.set(msg.params.sessionId, msg.params.targetInfo);
    for (const h of this.handlers) h(msg);
  }

  send(method, params = {}, { timeout = 120000, sessionId } = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      const to = setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout: ' + method)); } }, timeout);
      to.unref?.();
    });
  }

  async evalExpr(expression, { contextId, sessionId, timeout, retries = 2 } = {}) {
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true, ...(contextId ? { contextId } : {}) }, { sessionId, ...(timeout ? { timeout } : {}) });
        if (res.exceptionDetails) {
          const d = res.exceptionDetails;
          throw new Error('page exception: ' + (d.exception?.description || d.text));
        }
        return res.result?.value;
      } catch (e) {
        // The page navigated while the evaluation was in flight - the old execution context is
        // gone. Retry against the new one instead of failing the whole run.
        const msg = String((e && e.message) || e);
        if (attempt < retries && /navigated or closed|Target closed|Inspected target/i.test(msg)) {
          await sleep(1500);
          continue;
        }
        throw e;
      }
    }
  }

  /** Run a function in a target's MAIN world. fn is stringified, so it cannot close over variables. */
  async evalFn(fn, arg, opts = {}) {
    const expression = `(${fn.toString()})(${JSON.stringify(arg === undefined ? null : arg)})`;
    return this.evalExpr(expression, opts);
  }
}

/**
 * Find a live session for the Time Log extension frame.
 *
 * The frame is cross-origin (an OOPIF), so it is absent from Page.getFrameTree and must be
 * addressed as its own target. A frame left over from the previous work item can still be
 * alive, so the caller can pin the frame by its own workItemId.
 */
export async function liveFrameSession(br, { match = '/time-log-detail.html', wantWorkItemId = null, waitMs = 20000 } = {}) {
  const t0 = Date.now();
  const tried = new Set();
  while (Date.now() - t0 < waitMs) {
    for (const [sid, info] of br.sessions) {
      if ((info.url || '').includes(match)) {
        const alive = await br.evalFn(() => true, null, { sessionId: sid }).then(() => true).catch(() => false);
        if (!alive) continue;
        if (wantWorkItemId != null) {
          const wid = await br.evalFn(() => (typeof workItemId === 'undefined' ? null : workItemId), null, { sessionId: sid }).catch(() => null);
          if (String(wid) !== String(wantWorkItemId)) continue;
        }
        return sid;
      }
    }
    const { targetInfos } = await br.send('Target.getTargets');
    for (const hit of targetInfos.filter((t) => t.type === 'iframe' && (t.url || '').includes(match))) {
      if (tried.has(hit.targetId)) continue;
      tried.add(hit.targetId);
      try {
        const { sessionId } = await br.send('Target.attachToTarget', { targetId: hit.targetId, flatten: true });
        br.sessions.set(sessionId, hit);
        await br.send('Runtime.enable', {}, { sessionId }).catch(() => {});
      } catch { /* already attached: the session map above will find it */ }
    }
    await sleep(400);
  }
  return null;
}

/**
 * Make sure the page target sits on the Azure DevOps origin.
 *
 * Relative REST URLs ("/org/_apis/...") only resolve against a real origin: on about:blank
 * they fail, so a script that reads before navigating has to put the page on dev.azure.com
 * first. Returns quietly if the page is already there.
 */
export async function ensureOrg(page, org) {
  const origin = 'https://dev.azure.com';
  const ready = async () => {
    const s = await page.evalFn(() => ({ origin: String(location.origin), state: document.readyState })).catch(() => null);
    return s && s.origin.startsWith(origin) && s.state !== 'loading' ? s : null;
  };
  const here = await ready();
  if (here) return;
  await page.send('Page.navigate', { url: origin + '/' + encodeURIComponent(org) });
  for (let i = 0; i < 45; i++) {
    await sleep(1000);
    if (await ready()) return;
  }
  throw new Error('could not reach ' + origin + ' for org ' + org);
}

/** Open a work item page and select the second "Time Log" tab (by element id, never by label). */
export async function openWorkItem(page, org, project, id, { tabId = '__bolt-tab-TimeLog-time-logging-extension-time-log-form-page' } = {}) {
  const url = `https://dev.azure.com/${encodeURIComponent(org)}/${encodeURIComponent(project)}/_workitems/edit/${id}`;
  await page.send('Page.navigate', { url });
  for (let i = 0; i < 45; i++) {
    await sleep(1000);
    const s = await page.evalFn(() => ({ href: location.href, tabs: document.querySelectorAll('[role=tab]').length })).catch(() => null);
    if (s && s.href.includes('/_workitems/edit/') && s.tabs > 0) break;
  }
  await page.evalFn((tab) => document.getElementById(tab)?.click(), tabId);
  await sleep(2500);
  return url;
}

/** Read a table that the extension fills asynchronously: poll until real rows appear. */
export async function readTable(br, sid, selector, { minCells = 5, tries = 25 } = {}) {
  for (let i = 0; i < tries; i++) {
    const rows = await br.evalFn((sel) => {
      const t = document.querySelector(sel);
      if (!t) return [];
      return [...t.querySelectorAll('tbody tr')].map((r) => [...r.cells].map((c) => c.innerText.trim())).filter((r) => r.length >= minCells);
    }, selector, { sessionId: sid }).catch(() => []);
    if (rows.length) return rows;
    await sleep(1000);
  }
  return [];
}

/**
 * Read one work item's Time Log table.
 *
 * Two things make this fiddly, and both are handled here:
 *  - the extension renders the DataTables empty message ("There is no time logged") first and
 *    fills the table a few seconds later, so a real row has >= 5 cells;
 *  - the extension recreates its frame when the page loads, which kills the CDP session, so
 *    the session is re-acquired on every attempt.
 */
export async function readLogRows(page, br, { org, project, id, tries = 25 }) {
  await openWorkItem(page, org, project, id);
  return readLogRowsFrom(br, { id, tries });
}

/** Same read, for a page that is already open. */
export async function readLogRowsFrom(br, { id, tries = 25, emptyAfter = 3 }) {
  let lastError = null;
  let readable = false;
  let empties = 0;
  for (let i = 0; i < tries; i++) {
    const sid = await liveFrameSession(br, { wantWorkItemId: id, waitMs: 8000 });
    if (!sid) { lastError = 'time log frame session unavailable'; await sleep(1000); continue; }
    const rows = await br.evalFn(() => {
      const t = document.querySelector('#timeLogTable');
      if (!t) return null;
      return [...t.querySelectorAll('tbody tr')].map((r) => [...r.cells].map((c) => c.innerText.trim()));
    }, null, { sessionId: sid }).catch((e) => { lastError = String(e); return null; });
    if (rows) {
      readable = true;
      const real = rows.filter((r) => r.length >= 5);
      if (real.length) return real;
      // The table rendered but holds no entry rows. That is the normal state of a task with
      // no time logged yet - and the table also shows that state while it is still filling.
      // Give it a few seconds before believing it.
      empties++;
      if (empties >= emptyAfter) return [];
      empties = 0;
    }
    await sleep(1000);
  }
  // The table could not be read at all - that is an error, not an empty task.
  if (readable) return [];
  const err = new Error('could not read the time log table for ' + id + (lastError ? ' (' + lastError + ')' : ''));
  err.soft = true;
  throw err;
}
