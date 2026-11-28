# Design Center, phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One page on the PC showing the centre screen (the kit's exact emulator), the instrument cluster and the HUD, with the HUD app and one centre-screen app running at once, the cluster and HUD drawn by our own stand-in for the cluster renderer.

**Architecture:** `tools/design-center/server.js` starts two copies of the kit's emulator (`kit/tools/emu.js`), one per app, and our cluster-render stand-in on a local socket. A preload shim points each app's `cluster_render_client.js` at the stand-in, and `WOODY_SHM` points both apps at one shared folder. The page (`web/design-center/`) frames the centre-screen emulator and draws the cluster and HUD panes from the stand-in's layers; its panel sends signals and steering-wheel presses to both emulators.

**Tech Stack:** Node (PC: 24; app code stays Node 8 compatible), the kit's emulator, plain browser JavaScript with Canvas 2D, no new npm dependencies.

**Spec:** `docs/superpowers/specs/2026-11-28-design-center-design.md`

## Global Constraints

- Runs on Ryan's Windows PC; servers listen on 127.0.0.1 only. Sockets on Windows are named pipes (`\\.\pipe\...`); on Linux and macOS, Unix sockets.
- Targets as the car's cluster renderer reports them on iDrive 7: `map:1088x480,panel:1920x720,hud:800x480`; `backend` `id7`.
- HUD visible window: x 120..690, y 100..378 of the 800 x 480 target. Cluster panel layers stop at y 646.
- Upload budget: 5,000 KB/s (`budget` event `cap_kb_per_s` 5000).
- Limits: 64 layers per client, 96 in all; a message is at most 5,529,664 bytes; refusal texts as in PROTOCOL.md (`too many layers`).
- Placeholders until calibration: both panes labelled "uncalibrated".
- Kit edits are minimal and each is listed in `tools/design-center/KIT-CHANGES.md`. No edits to the apps' own code except replacing older `cluster_render_client.js` copies with the HUD app's.
- Code in `apps/` and the test card stays Node 8 compatible (no optional chaining, no object spread).
- No BMW file is added anywhere. Nothing here touches the car.

## Review Focus

1. An app rebuilt or restarted by the emulator mid-session: its old layers vanish from the panes and its new ones appear (Task 2 test `drops a gone client's layers`).
2. A page reloaded mid-session: it shows every current layer with its last pixels at once, not a blank pane until the next update (Task 4 test `a new page gets the whole picture`).
3. A malformed or oversized message from a client: that client is refused or disconnected with the car's reason, the service and the other client carry on (Task 2 test `a bad client does not take others down`).
4. A partial pixel update (rectangles) and a whole-image update interleaved on one layer: the page's copy matches the client's own image byte for byte (Task 2 test `rect updates match the client's image`).
5. One emulator child failing to build or start: the page says which app and why, and the other app keeps running (Task 4 test `one app failing leaves the other running`).

---

### Task 1: The kit's emulator on Windows, with a feed for any signal

**Files:**
- Modify: `kit/tools/emu.js` (socket path on win32; `--preview-only` from `EMU_PREVIEW_ONLY`; python from `EMU_PYTHON`; page message `feed`)
- Modify: `kit/tools/hu-stub.js` (IPC message `feed`)
- Modify: `kit/runtime/renderd.js` (`isSocket` accepts a named pipe)
- Create: `tools/design-center/KIT-CHANGES.md`
- Test: `tools/design-center/test/kit_hooks.test.js`

**Interfaces:**
- Produces: emu page message `{t:'feed', iface: string, field: string, value: object}` -> the app's `hu.feed(iface, field, value)`. Env: `EMU_PREVIEW_ONLY=1` adds `--preview-only` to the build; `EMU_PYTHON` (default `python3`) is the python run. On win32 the renderer socket is `\\.\pipe\mgu-emu-<pid>`.

- [ ] **Step 1: Write the failing test** `kit_hooks.test.js`: starts `node kit/tools/emu.js woodr_hud --port 8197` with `EMU_PREVIEW_ONLY=1` and `EMU_PYTHON` set to a working python 3, connects a WebSocket to `ws://127.0.0.1:8197/ws` (Node's global `WebSocket`), waits up to 90 s for `{t:'status', s:'running'}`, then sends `{t:'feed', iface:'de.bmw.infotainment.controlelements.SteeringWheelPushButton', field:'statusSpecialFunctionButton', value:{operationPushButtonSpecialFunction:'TASTER_GEDRUECKT'}}` and expects a `{t:'log'}` line containing `menu: open` within 5 s. Kills the child at the end.
- [ ] **Step 2: Run it:** `node tools/design-center/test/kit_hooks.test.js`. Expected on Windows: FAIL (`listen EACCES ... .sock`).
- [ ] **Step 3: Implement** the three kit edits (the two Windows lines are those already proven in `C:\dev\idrive\idrive7-apps`'s local patch), the `feed` message in `onPage` (forwarded with `toChild`) and in hu-stub's `process.on('message')`. Write `KIT-CHANGES.md`: one line per edit, file and why, marked "offer upstream".
- [ ] **Step 4: Run it again.** Expected: PASS, and `node kit/tools/emu.js woodr_screenlab` still serves its page.
- [ ] **Step 5: Commit** `git commit -m "Design Center: the kit's emulator runs on Windows, and takes any signal from the page"`

### Task 2: The cluster-render stand-in: protocol, image layers, several clients

**Files:**
- Create: `tools/design-center/cluster-service.js`
- Create: `tools/design-center/shim.js`
- Test: `tools/design-center/test/cluster_service.test.js`

**Interfaces:**
- Produces: `class ClusterService extends EventEmitter` with `constructor({ path, targets, budgetKBs })`, `listen(): Promise<void>`, `close(): Promise<void>`, `snapshot(): { layers: Layer[], targets: {[name]: {w, h, state}} }`, `setStock(target, held: boolean)` (Task 3 uses it). `Layer = { id: string ('<client>:<ref>'), client: string (the hello's app), target, kind: 'image', class, z, seq (creation order), x, y, w, h, iw, ih, visible, opacity, rotate, sx, sy, px, py, sampling, fps, exclusive, yield, state }`. Events: `'layer'(Layer)` on create or change, `'drop'(id)`, `'pixels'(id, rects|null, Buffer)` with the bytes as the client sent them, `'client'(name, 'on'|'off')`.
- Produces: `shim.js`, loaded with `NODE_OPTIONS=--require <path>`: when `process.env.DC_CLUSTER_SOCK` is set, `net.connect` and `net.createConnection` called with `'/dev/shm/cluster-render/render.sock'` connect to `DC_CLUSTER_SOCK` instead; nothing else changes.

- [ ] **Step 1: Write the failing tests**, each using the real `apps/woodr_hud/cluster_render_client.js` against a `ClusterService` on a temporary pipe or socket:
  - `hello`: the client gets `ready` and `targets` `map:1088x480,panel:1920x720,hud:800x480`, `backend` `id7`, and a `budget` event with `cap_kb_per_s` 5000.
  - `image layer round trip`: `cr.image({target:'hud', klass:'overlay', z:7, x:10, y:20, w:100, h:30, iw:100, ih:30, fps:8, sampling:'nearest'})` then `cr.pixels(ref, null, rgba)`: the service emits `layer` with those fields and `pixels` with the same bytes; the client gets `layer` state `shown`.
  - `rect updates match the client's image`: whole image, then three rect updates, then a whole image: applying the service's `pixels` events to a buffer gives the client's buffer byte for byte.
  - `set and drop`: `cr.set(ref, {visible:false})` emits `layer` with `visible` 0 and state `hidden`; `cr.drop(ref)` emits `drop`.
  - `limits`: the 65th layer of one client gets `error` with reason `too many layers`.
  - `drops a gone client's layers`: closing a client emits `drop` for each of its layers and `client(name,'off')`.
  - `a bad client does not take others down`: a raw socket sending a length past 5,529,664 bytes is disconnected; a second, real client keeps getting events.
  - `shim`: a child process with `NODE_OPTIONS=--require shim.js` and `DC_CLUSTER_SOCK` set reaches the service through `new ClusterRender('t')` with no path.
- [ ] **Step 2: Run:** `node tools/design-center/test/cluster_service.test.js`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** the service from PROTOCOL.md (framing `u32 length | u8 type | body`; `J` JSON with `op`; `F` frames `u32 ref, u64 id, u16 n, n x {u16 x,y,w,h}, pixels`). Ops: `hello`, `layer` (kind `image` only; any other kind gets `error` `not in the Design Center yet`), `set`, `drop`, `status` (text `design center`), `F`. Unknown fields are ignored, as on the car.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Design Center: a stand-in for the cluster renderer, image layers from several apps"`

### Task 3: Timing and arbitration as on the car

**Files:**
- Modify: `tools/design-center/cluster-service.js`
- Test: `tools/design-center/test/cluster_timing.test.js`

**Interfaces:**
- Consumes: Task 2's `ClusterService`.
- Produces: `pixels` events paced: a layer's updates at most `fps` a second (the newest waiting update wins), and all clients' bytes together at most `budgetKBs` KB a second. `setStock('hud', true)`: every hud layer with `yield` 1 goes to state `waiting` with target state `waiting`, `holder` `stock`; `yield` 0 layers stay `shown`; `false` restores them.

- [ ] **Step 1: Write the failing tests:**
  - `fps cap`: 40 whole updates sent within 1 s to a layer with `fps` 8 produce between 7 and 9 `pixels` events in that second, the last one carrying the 40th image.
  - `budget`: two layers of 1920 x 720 RGBA updated as fast as possible deliver at most 5,000 KB in any 1 s window (measured over 3 s).
  - `exclusive`: a layer with `exclusive` 1 on `hud` puts lower layers on `hud` in state `suspended`.
  - `stacking order`: `snapshot().layers` for one target sorts by class (`ambient`, `content`, `overlay`, `alert`), then `z`, then creation (`seq`), the newer on top on a tie, across two clients.
  - `stock pop-up`: `setStock('hud', true)` sends the client a `target` event `hud` `waiting` `stock` and its `yield` 1 layer `waiting`, its `yield` 0 layer stays `shown`.
- [ ] **Step 2: Run:** `node tools/design-center/test/cluster_timing.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** a per-layer pending slot and a 1 s token bucket in the service's write loop (every 20 ms).
- [ ] **Step 4: Run** this test and Task 2's. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Design Center: frame caps, upload budget and the stock pop-up as on the car"`

### Task 4: The server: two apps, one shared folder, one page connection

**Files:**
- Create: `tools/design-center/server.js`
- Create: `tools/design-center/README.md`
- Test: `tools/design-center/test/server.test.js`

**Interfaces:**
- Consumes: Task 1's `feed` and env hooks; Tasks 2-3's `ClusterService`.
- Produces: `node tools/design-center/server.js --app <centre app id> [--hud woodr_hud] [--port 8090]`. Starts emulator children on ports `port+1` (centre app) and `port+2` (HUD app), each with env `EMU_PREVIEW_ONLY=1`, `EMU_PYTHON`, `WOODY_SHM=<repo>/preview/design-center/shm`, `DC_CLUSTER_SOCK`, `NODE_OPTIONS=--require <shim>`. Serves `web/design-center/` on `127.0.0.1:<port>` and a WebSocket `/dc`:
  - server -> page: `{t:'hello', centre: 'http://127.0.0.1:<port+1>/', hudApp, centreApp, targets, hudWindow:{x:120,y:100,w:570,h:278}, panelBottom:646}`; `{t:'layer', layer}`; `{t:'drop', id}`; binary `u32 idLength | id utf8 | u16 n | n x {u16 x,y,w,h} | pixels` for pixels; `{t:'apps', apps:[{id, port, status, text}]}`; `{t:'gate', menu:bool, roll:bool}` (the gate files in the shared folder fresh within 700 ms, checked every 200 ms).
  - page -> server: `{t:'sig', mode, v}` (forwarded to both emulators as their own `sig`), `{t:'wheel', b:'menu'|'up'|'down'|'press'}` (to both emulators as `feed`: menu = `statusSpecialFunctionButton` `TASTER_GEDRUECKT` then `KEINE_AKTION` after 150 ms; up/down = `statusRotarySteps` 128 / 126 then 127 after 100 ms; press = `statusRotaryPress` `RAENDELRAD_GEDRUECKT` then `0` after 150 ms), `{t:'stock', target, on}` (`setStock`).

- [ ] **Step 1: Write the failing tests** (`server.test.js`, starts the server with `--app woodr_screenlab --port 8190`):
  - both apps reach `running` in the `apps` message within 120 s;
  - the HUD app's rev bar layer appears: after `{t:'sig', mode:'manual', v:{rpm:4000, speed:30, gear:'D3', coolant:90, oil:95, gLong:0, gLat:0, torque:100}}`, a `layer` with `target` `hud` from client `woodr_hud` arrives within 10 s, followed by its pixels;
  - `{t:'wheel', b:'menu'}` makes a `hud` layer of class `alert` appear (the HUD menu) within 5 s;
  - `a new page gets the whole picture`: a second page connecting later receives every current layer and its last pixels before anything new;
  - `one app failing leaves the other running`: with `--app` set to a temporary app folder whose `main.js` throws, `apps` reports that app `exited` with its text and `woodr_hud` stays `running`.
- [ ] **Step 2: Run:** `node tools/design-center/test/server.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.** The server talks to each emulator as a page does (Node's `WebSocket` to `ws://127.0.0.1:<port>/ws`), keeps each emulator's `status`, and passes pixels through without decoding them. README: how to run it, what is exact and what is a stand-in, the placeholders, the Windows python note.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Design Center: the HUD app and a centre-screen app together, with one panel"`

### Task 5: The page: cluster and HUD panes, the panel

**Files:**
- Create: `web/design-center/index.html`, `web/design-center/dc.js`, `web/design-center/stack.js`, `web/design-center/placeholder-cluster.png`, `web/design-center/placeholder-road.png`
- Test: `tools/design-center/test/stack.test.js`, then a page check with headless Edge (`tools/design-center/test/page_check.js`)

**Interfaces:**
- Consumes: Task 4's `/dc` messages.
- Produces: `stack.js` (works in the browser and in Node): `order(layers, target): Layer[]` (Task 3's order, `visible` 0 and states other than `shown` left out); `hudVisible(rect): rect|null` (the part inside the HUD window); `panelClip(rect): rect|null` (cut at y 646).

- [ ] **Step 1: Write the failing tests** `stack.test.js`: `order` on a mixed list across two clients and classes gives the Task 3 order and drops hidden, waiting and suspended layers; `hudVisible({x:0,y:0,w:800,h:480})` is `{x:120,y:100,w:570,h:278}`, and a rect wholly outside the window gives `null`; `panelClip({x:0,y:600,w:100,h:100})` is `{x:0,y:600,w:100,h:46}`.
- [ ] **Step 2: Run:** `node tools/design-center/test/stack.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** `stack.js`, then the page: the centre screen as an iframe of `hello.centre`; the cluster pane (1920 x 720 scaled to fit) with the placeholder cluster behind the layers, clipped at y 646; the HUD pane (800 x 480) with the placeholder road, layers drawn into an off-screen canvas and added with `globalCompositeOperation = 'lighter'` (black adds nothing) and only the window shown at full strength (the rest at 15 % so a design spilling out of it is visible); each layer drawn with its rect, `opacity`, `rotate`, `sx`, `sy`, `px`, `py`, and `imageSmoothingEnabled` from `sampling`. "Uncalibrated" in each pane's corner. The panel: signal sliders and a Demo / Manual switch (as the kit's emulator), the four wheel buttons with keys `M`, `ArrowUp`, `ArrowDown`, `Enter` while the page has focus, a "Stock pop-up on the HUD" switch, the gate indicators, each app's status.
- [ ] **Step 4: Run** `stack.test.js` (PASS), then `page_check.js`: starts the server with `--app woodr_screenlab`, opens the page in headless Edge, sets manual rpm 5000, presses the wheel menu, waits 5 s, saves `preview/design-center/page-check.png` and checks that the HUD pane's window has non-black pixels and the "uncalibrated" labels are present. Look at the picture.
- [ ] **Step 5: Commit** `git commit -m "Design Center: the cluster and HUD panes and the panel"`

### Task 6: Test cards, one client copy, first run

**Files:**
- Create: `tools/design-center/testcard.js` (Node 8 compatible; runs on the PC against the stand-in and, in phase 2, on the car)
- Modify: `apps/woodr_screenlab/cluster_render_client.js`, `apps/woodr_devhud/cluster_render_client.js` (replaced by `apps/woodr_hud/cluster_render_client.js`)
- Modify: `README.md` (a "Design Center" line under developer tools)
- Test: `tools/design-center/test/testcard.test.js`

**Interfaces:**
- Consumes: `cluster_render_client.js` (HUD app's copy), Task 2's service.
- Produces: `node tools/design-center/testcard.js [socketPath]` draws on `hud` and `panel`: a 50 px grid with labelled coordinates, eight colour bars (white, grey 50 %, red, green, blue, yellow, cyan, magenta), text at 12, 16, 24 and 36 px, and a bar moving at 10, 20 and 30 updates a second on three layers with those `fps`. Without a path it uses the client's default (the car's socket).

- [ ] **Step 1: Write the failing test** `testcard.test.js`: against a `ClusterService`, the test card makes exactly these layers: on `hud` a card (grid, bars and text in one image), bar10, bar20, bar30; on `panel` a card and bar30. Over 3 s, the `pixels` counts of hud's bar10, bar20 and bar30 are within 10 % of 30, 60 and 90.
- [ ] **Step 2: Run:** `node tools/design-center/test/testcard.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** `testcard.js` with the kit's canvas (`kit/runtime/canvas.js`) and the HUD app's client copy. Replace the two older client copies. Run every existing test that touches those apps (`node tools/test_hud_cold.js`, `node tools/test_hud_wheel.js`).
- [ ] **Step 4: Run** all Design Center tests: `for t in tools/design-center/test/*.test.js; do node $t || exit 1; done`. Expected: all pass. Then run the Design Center with `--app woodr_launch`, open the page, and look at all three screens.
- [ ] **Step 5: Commit** `git commit -m "Design Center: test cards, one cluster client copy, first run"`
