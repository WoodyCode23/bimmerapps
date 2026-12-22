'use strict';
/**
 * server.js - the Design Center: the car's three screens on this computer.
 *
 *   node tools/design-center/server.js --app <centre-screen app> [--hud woodr_hud] [--port 8090]   ->  http://127.0.0.1:8090
 *
 * Runs, on this computer only (127.0.0.1):
 *   - the kit's emulator twice (kit/tools/emu.js): the centre-screen app on port+1 (shown in the page, exact: the
 *     car's own draw engine) and the HUD app on port+2. Both share one folder standing in for the head unit's
 *     /dev/shm/woody (WOODY_SHM), so the HUD menu sees the other app as on the car.
 *   - the cluster-render stand-in (cluster-service.js); shim.js points both apps' cluster client at it.
 *   - the page (web/design-center) and its WebSocket /dc:
 *       to the page:   {t:'hello', centre, hudApp, centreApp, targets, hudWindow, panelBottom, guides}  {t:'apps', apps}
 *                      {t:'layer', layer}  {t:'drop', id}  {t:'gate', menu, roll}  {t:'target', target, state}
 *                      what the stand-in tells (see cluster-service.js): {t:'effect'|'uniform'|'bind'|'link'|'anim'|'stop'|
 *                      'asset'|'value'|'font'|'cutout'|'note'|'stats', ...the event's fields}
 *                      binary: u32 id length | id (utf8) | u16 n | n x {u16 x, y, w, h} | pixels (RGBA, or R8 for an
 *                      r8 asset; n 0: whole)
 *                      {t:'cond', name, old, lagMs, figures}  {t:'happened', at, what, text}  {t:'blank', target, on}
 *                      {t:'sim', mode, v}  the car's values, for its own dials   {t:'cluster', away}  (it restarts)
 *       from the page: {t:'sig', mode: 'drive'|'manual'|'demo', v}  (to both apps; drive: drive.js)   {t:'restart'}
 *                      {t:'cond', name: 'perfect'|'real'|'bad', old, lagMs}   {t:'do', what: 'popup'|'blank'|'gap'}
 *                       {t:'wheel', b: 'menu'|'up'|'down'|'press'}  (to both apps)
 *                      {t:'stock', target, on}  (the stock HMI's pop-up takes the target)
 *                      {t:'shader', id, ok, log}  (the page compiled a layer's shader: its log when it did not)
 */
const fs = require('fs');
const os = require('os');
const http = require('http');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
if (typeof WebSocket === 'undefined') {
    console.error('design-center: needs Node 22 or newer (it talks to the emulators with Node\'s own WebSocket); this is Node ' + process.version);
    process.exit(1);
}
const { ClusterService, TARGETS, own } = require('./cluster-service');
const { accept } = require('./ws');
const Drive = require('./drive');
const { Conditions } = require('./conditions');
const STACK = require('../../web/design-center/stack.js');

const ROOT = path.resolve(__dirname, '..', '..');
const WEB = path.join(ROOT, 'web', 'design-center');
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i < 0 ? d : args[i + 1]; };
const PORT = Number(opt('--port', 8090));
const CENTRE = opt('--app', 'woodr_launch'), HUD = opt('--hud', 'woodr_hud');
const CAR = opt('--car', 'real'), SEED = Number(opt('--seed', 0)) || Date.now() % 100000;   /* conditions.js */
const NO_APPS = args.indexOf('--no-apps') >= 0;           /* the page and the stand-in only (tests, or apps run by hand) */
const SHM = path.join(ROOT, 'preview', 'design-center', 'shm');
const PIPE = process.platform === 'win32' ? '\\\\.\\pipe\\woody-dc-' + process.pid : path.join(os.tmpdir(), 'woody-dc-' + process.pid + '.sock');
const HUD_WINDOW = STACK.HUD_WINDOW, PANEL_BOTTOM = STACK.PANEL_BOTTOM, GATE_MS = 700;
const WHEEL = 'de.bmw.infotainment.controlelements.SteeringWheelPushButton';
const log = (s) => console.log('design-center: ' + s);

function python() {
    if (process.env.EMU_PYTHON) return process.env.EMU_PYTHON;
    if (process.platform === 'win32') { try { return execFileSync('py', ['-3', '-c', 'import sys;print(sys.executable)']).toString().trim(); } catch (e) { /* none */ } }
    return 'python3';
}

/* ---------------- the pages ---------------- */
const pages = new Set();
const toPages = (x) => pages.forEach((p) => p.send(x));
function pixelsMsg(id, rects, px) {
    const idb = Buffer.from(id, 'utf8'), n = rects ? rects.length : 0, h = Buffer.alloc(4 + idb.length + 2 + n * 8);
    h.writeUInt32LE(idb.length, 0); idb.copy(h, 4); h.writeUInt16LE(n, 4 + idb.length);
    (rects || []).forEach((r, i) => { const o = 6 + idb.length + i * 8; h.writeUInt16LE(r.x, o); h.writeUInt16LE(r.y, o + 2); h.writeUInt16LE(r.w, o + 4); h.writeUInt16LE(r.h, o + 6); });
    return Buffer.concat([h, px]);
}

/* ---------------- the cluster-render stand-in ---------------- */
const svc = new ClusterService({ path: PIPE });
/** one stand-in event as the page takes it (the same for a live event and for a late page's replay) */
function toPage(ws, name, a, b, c) {
    if (name === 'pixels') ws.send(pixelsMsg(a, b, c));
    else if (name === 'layer') ws.send({ t: 'layer', layer: a });
    else if (name === 'drop') ws.send({ t: 'drop', id: a });
    else if (name === 'target') ws.send({ t: 'target', target: a, state: b });
    else if (name === 'client' || name === 'warn') return;
    else ws.send(Object.assign({ t: name }, a));
}
['layer', 'drop', 'pixels', 'target', 'effect', 'uniform', 'bind', 'link', 'anim', 'stop', 'asset', 'value', 'font', 'cutout', 'note', 'stats', 'cluster', 'blank'].forEach((name) => {
    svc.on(name, (a, b, c) => pages.forEach((p) => toPage(p, name, a, b, c)));
});
svc.on('client', (name, s) => log('cluster client ' + name + ' ' + s));
svc.on('warn', (s) => log(s));

/* ---------------- the two apps, each in the kit's emulator ---------------- */
const apps = [{ id: CENTRE, port: PORT + 1, status: 'starting', text: '' }, { id: HUD, port: PORT + 2, status: 'starting', text: '' }];
const appsMsg = () => ({ t: 'apps', apps: apps.map((a) => ({ id: a.id, port: a.port, status: a.status, text: a.text })) });
function launch(a) {
    const env = Object.assign({}, process.env, {
        EMU_PREVIEW_ONLY: '1', EMU_PYTHON: python(), WOODY_SHM: SHM, DC_CLUSTER_SOCK: PIPE, EMU_CAR_RATES: '1',
        NODE_OPTIONS: ((process.env.NODE_OPTIONS || '') + ' --require ' + JSON.stringify(path.join(__dirname, 'shim.js'))).trim(),
    });
    a.proc = spawn(process.execPath, [path.join(ROOT, 'kit', 'tools', 'emu.js'), a.id, '--port', String(a.port)], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    a.tail = '';                                           /* its last output: why it stopped, for the page */
    const out = (d) => { a.tail = (a.tail + d).slice(-2000); String(d).split('\n').filter((x) => x.trim()).forEach((x) => console.log('  [' + a.id + '] ' + x)); };
    a.proc.stdout.on('data', out); a.proc.stderr.on('data', out);
    a.proc.on('exit', (code) => { a.status = 'exited'; a.text = 'its emulator stopped (' + code + '):\n' + a.tail; toPages(appsMsg()); });
    connectEmu(a);
}
/** the server talks to each emulator as a page does: its status, and signals and the wheel to it */
function connectEmu(a) {
    let ws;
    try { ws = new WebSocket('ws://127.0.0.1:' + a.port + '/ws'); } catch (e) { setTimeout(() => connectEmu(a), 500); return; }
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => { a.ws = ws; };
    ws.onmessage = (e) => {
        if (typeof e.data !== 'string') return;               /* the centre screen's frames: the page draws them from the emulator itself */
        let m; try { m = JSON.parse(e.data); } catch (x) { return; }
        if (m.t === 'status') { a.status = m.s; a.text = String(m.text || '').slice(-2000); toPages(appsMsg()); }
    };
    ws.onclose = () => { a.ws = null; if (a.status !== 'exited') setTimeout(() => connectEmu(a), 500); };
    ws.onerror = () => {};
}
const toApps = (m) => apps.forEach((a) => { if (a.ws && a.ws.readyState === 1) a.ws.send(JSON.stringify(m)); });

/* ---------------- the car's values: the drive, or what the page's sliders say ---------------- */
const sim = { mode: 'drive', t0: Date.now(), v: Drive.at(0) };
const simMsg = () => ({ t: 'sim', mode: sim.mode, v: sim.v });
const happened = [];                                      /* the last things that went wrong, for the page */
const cond = new Conditions({
    svc, seed: SEED,
    gap: (ms) => { gapUntil = Date.now() + ms; toApps({ t: 'sigpause', ms }); },
    say: (e) => { const m = Object.assign({ t: 'happened', at: Date.now() }, e); happened.push(m); if (happened.length > 40) happened.shift(); toPages(m); log('car: ' + e.text); },
});
let gapUntil = 0;
/** the car's values to the apps, as late as the car's own way to an app makes them; the car's dials get them at once */
function toAppsLate(m) {
    const go = () => { if (Date.now() >= gapUntil) toApps(m); };
    if (cond.v.lagMs) setTimeout(go, cond.v.lagMs); else go();
}
function setSim(m) {
    sim.mode = m.mode === 'manual' ? 'manual' : m.mode === 'drive' ? 'drive' : 'demo';
    if (sim.mode === 'drive') { sim.t0 = Date.now(); return; }
    /* the apps' own demos: nobody knows their values, so the car's dials stand still */
    sim.v = sim.mode === 'manual' ? m.v || {} : Object.assign(Drive.at(0), { rpm: 850, gear: 'P' });
    toAppsLate({ t: 'sig', mode: sim.mode, v: m.v || {} });
    toPages(simMsg());
}
setInterval(() => {
    if (sim.mode !== 'drive') return;
    sim.v = Drive.at((Date.now() - sim.t0) / 1000);
    toAppsLate({ t: 'sig', mode: 'manual', v: sim.v });
    toPages(simMsg());
}, 20).unref();

function feed(field, on, off, ms) {
    toApps({ t: 'feed', iface: WHEEL, field, value: on });
    setTimeout(() => toApps({ t: 'feed', iface: WHEEL, field, value: off }), ms);
}
const WHEEL_DO = {
    menu: () => { cond.menuPressed(); feed('statusSpecialFunctionButton', { operationPushButtonSpecialFunction: 'TASTER_GEDRUECKT' }, { operationPushButtonSpecialFunction: 'KEINE_AKTION' }, 150); },
    up: () => feed('statusRotarySteps', { operationStepsKnurlSteeringWheel: 128 }, { operationStepsKnurlSteeringWheel: 127 }, 100),
    down: () => feed('statusRotarySteps', { operationStepsKnurlSteeringWheel: 126 }, { operationStepsKnurlSteeringWheel: 127 }, 100),
    press: () => feed('statusRotaryPress', { operationPushButtonKnurlSteeringWheel: 'RAENDELRAD_GEDRUECKT' }, { operationPushButtonKnurlSteeringWheel: 0 }, 150),
};

/* ---------------- the wheel gate's files, as the HUD app writes them in the shared folder ---------------- */
const gate = { menu: false, roll: false };
setInterval(() => {
    const fresh = (f) => { try { return Date.now() - fs.statSync(path.join(SHM, f)).mtimeMs < GATE_MS; } catch (e) { return false; } };
    const g = { menu: fresh('wheelgate.menu'), roll: fresh('wheelgate.roll') };
    if (g.menu !== gate.menu || g.roll !== gate.roll) { Object.assign(gate, g); toPages(Object.assign({ t: 'gate' }, gate)); }
}, 200).unref();

/* ---------------- http and the page socket ---------------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };
const HOSTS = ['127.0.0.1:' + PORT, 'localhost:' + PORT];
const server = http.createServer((req, res) => {
    if (HOSTS.indexOf(String(req.headers.host)) < 0) { res.writeHead(403); res.end(); return; }
    let rel;
    try { rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html'; } catch (e) { res.writeHead(400); res.end(); return; }
    const file = path.resolve(WEB, rel);
    if (file !== WEB && file.indexOf(WEB + path.sep) !== 0) { res.writeHead(403); res.end(); return; }
    fs.readFile(file, (e, b) => {
        if (e) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(b);
    });
});
server.on('upgrade', (req, sock, head) => {
    /* this computer's page only: another site open in the browser could otherwise drive the apps and read their pixels */
    const origin = req.headers.origin;
    if (HOSTS.indexOf(String(req.headers.host)) < 0 || req.url !== '/dc' || (origin && HOSTS.map((h) => 'http://' + h).indexOf(origin) < 0)) { sock.destroy(); return; }
    const ws = accept(req, sock, head);
    if (!ws) return;
    pages.add(ws);
    ws.on('close', () => pages.delete(ws));
    ws.on('message', (m) => {
        try {
            if (m.t === 'shader' && typeof m.id === 'string') svc.shaderResult(m.id, !!m.ok, String(m.log || '').slice(0, 4000));
            else if (m.t === 'sig') setSim(m);
            else if (m.t === 'restart') cond.restart();
            else if (m.t === 'cond') { cond.set(m.name, { old: m.old, lagMs: m.lagMs }); toPages(Object.assign({ t: 'cond' }, cond.state())); }
            else if (m.t === 'do' && m.what === 'popup') cond.popup('the button here');
            else if (m.t === 'do' && m.what === 'blank') cond.blank();
            else if (m.t === 'do' && m.what === 'gap') cond.signalGap();
            else if (m.t === 'wheel' && WHEEL_DO[m.b]) WHEEL_DO[m.b]();
            else if (m.t === 'stock' && own(TARGETS, m.target)) svc.setStock(m.target, !!m.on);
        } catch (e) { log('page message: ' + e.message); }
    });
    /* the whole picture first: who is running, every layer and its pixels as the display has them */
    ws.send({ t: 'hello', centre: 'http://127.0.0.1:' + (PORT + 1) + '/', hudApp: HUD, centreApp: CENTRE, targets: svc.snapshot().targets, hudWindow: HUD_WINDOW, panelBottom: PANEL_BOTTOM, guides: STACK.GUIDES });
    ws.send(appsMsg());
    svc.replay((name, a, b, c) => toPage(ws, name, a, b, c));
    ws.send(Object.assign({ t: 'stats' }, svc.stats()));
    ws.send(Object.assign({ t: 'gate' }, gate));
    ws.send(simMsg());
    ws.send({ t: 'cluster', away: svc.away });
    Object.keys(svc.blanked).forEach((t) => ws.send({ t: 'blank', target: t, on: svc.blanked[t] }));
    ws.send(Object.assign({ t: 'cond' }, cond.state()));
    happened.forEach((m) => ws.send(m));
});

function stopAll() { apps.forEach((a) => { try { if (process.platform === 'win32' && a.proc) execFileSync('taskkill', ['/pid', String(a.proc.pid), '/t', '/f'], { stdio: 'ignore' }); else if (a.proc) a.proc.kill(); } catch (e) { /* gone */ } }); }
server.on('clientError', (e, sock) => { try { sock.destroy(); } catch (x) { /* gone */ } });
process.on('uncaughtException', (e) => log('error (kept running): ' + (e && e.stack || e)));
process.on('exit', stopAll);
process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));

fs.mkdirSync(SHM, { recursive: true });
svc.listen().then(() => {
    server.listen(PORT, '127.0.0.1', () => {
        log('http://127.0.0.1:' + PORT + '  (centre screen: ' + CENTRE + ', HUD: ' + HUD + ')');
        log('cluster renderer stand-in: ' + PIPE + '   (test cards: node tools/design-center/testcard.js ' + PIPE + ')');
        cond.set(CAR);
        log('the car: ' + cond.name + ' (--car perfect|real|bad), seed ' + SEED);
        if (!NO_APPS) apps.forEach(launch);
    });
}).catch((e) => { log('cannot start: ' + e.message); process.exit(1); });
