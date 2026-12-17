# The private browser: headless Edge on a copied profile, driven over CDP

The agent needs an **authenticated** Azure DevOps session that never touches the user's own
browser. Four approaches were tried; only the last survived contact with a machine where the
user is working.

## Why not the obvious routes

| Route | Why it fails |
|---|---|
| Drive the user's own Edge (extension/relay) | The extension is inert until Developer mode is enabled, and enabling it means interacting with the user's visible window. Also: taking over a signed-in browser is exactly what the user asked not to happen. |
| A second Edge instance on the live profile | Chromium's single-instance lock refuses it while the user's browser holds the profile. |
| CDP on the live profile | Edge refuses it outright: `DevTools remote debugging requires a non-default data directory.` A symlinked path does not help — Edge resolves the real path. |
| A virtual display (Xvfb) plus AT-SPI automation | It does work on this machine, but it means running the **user's own** Edge inside a fake display, and the browser-relay extension it drives is inert until Developer mode is enabled — a toggle in the user's visible window. It also needs the accessibility tree, which the extension UI never exposes cleanly. |

## The route that works

Copy the signed-in profile into a scratch directory, and launch a **headless** Edge on the
copy with a CDP endpoint.

```bash
scripts/start-browser.sh --source <user-data-dir> --profile-directory <profile-dir> \
                         --work-dir <scratch> --port 9222
```

- `--headless=new` is the whole trick: **no window is ever created**, so the user's focus,
  mouse, keyboard and screen are untouched.
- The copy is made with `rsync`, which only *reads* the source. The live profile is never
  written. Copy only the work profile (plus `Local State`, which maps directory names to
  labels); copying the whole directory also copies the user's personal profile.
- Cookies stay decryptable: the copy uses the same OS keyring entry, because it is the same
  user on the same machine.
- Use the **raw Edge binary**, not the desktop launcher. The launcher injects the user's own
  flags (for example `--ozone-platform=wayland`), which would put the private window on their
  session.
- `--disable-extensions` keeps unrelated extensions out of the copy.

```bash
scripts/stop-browser.sh --work-dir <scratch>
```

kills only an instance whose command line carries `--user-data-dir=<scratch>/profile`, then
deletes the scratch copy.

## Talking to it

Node 22 and later have a global `WebSocket`, so a CDP client needs **no npm packages**:

```js
const targets = await (await fetch('http://127.0.0.1:9222/json/list')).json();
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
```

Send `{"id":n,"method":"Runtime.evaluate","params":{…}}` and match replies by `id`. Any
command may carry a `sessionId` to address one specific target.

## Two contexts, two origins

- The **page** target runs on `dev.azure.com`. Relative REST URLs work here, and the session
  cookie comes along. All Azure DevOps REST calls belong here.
- The **Time Log extension frame** is a cross-origin OOPIF served from
  `https://timelog.gallerycdn.vsassets.io`. Relative URLs evaluated inside it resolve to
  the CDN and come back as HTML. It is the only place the extension's own service can be
  reached.

## Reaching the extension frame

Because the frame is cross-origin it is an **out-of-process iframe**: it never appears in
`Page.getFrameTree`, and the parent page's `evaluate` cannot touch it. Attach to it as its
own target:

```js
const { targetInfos } = await br.send('Target.getTargets');
const hit = targetInfos.find((t) => t.type === 'iframe' && t.url.includes('/time-log-detail.html'));
const { sessionId } = await br.send('Target.attachToTarget', { targetId: hit.targetId, flatten: true });
await br.send('Runtime.enable', {}, { sessionId });
```

In that session `Runtime.evaluate` runs in the frame's **main world**, so the extension's own
globals (`onAddClick`, `selectedDate`, `selectedTimeType`, `timeTypes`, `workItemId`) are
visible — the same globals an isolated-world evaluator cannot see.

## The raw CDP surface

No browser-automation framework is needed; these calls are the whole surface.

| Action | Raw CDP |
|---|---|
| Edge version + browser socket | `fetch('http://127.0.0.1:9222/json/version')` |
| list page targets | `fetch('http://127.0.0.1:9222/json/list')` → `type: 'page'` |
| navigate | `Page.navigate` on the page target (`Page.enable` for load events) |
| read the DOM | `Runtime.evaluate` in the target's **main world** |
| read a cross-origin frame | `Target.getTargets` + `Target.attachToTarget {targetId, flatten:true}` → `sessionId` (**required** for the Time Log frame) |
| call an HTTP endpoint with the session | `Runtime.evaluate(fetch …)` inside the **page** target |
| click a real element | `DOM.getBoxModel` + `Input.dispatchMouseEvent` (no JavaScript click) |
| type into a VSS combo | focus the input, then `Input.insertText` / `Input.dispatchKeyEvent` |
| read the accessibility tree | `Accessibility.getFullAXTree` |
| map a frame to its main world | `Runtime.executionContextCreated` |

The write path in this playbook deliberately does **not** use the mouse: it calls the
extension's own `onAddClick()`, so there is no coordinate to get wrong.
