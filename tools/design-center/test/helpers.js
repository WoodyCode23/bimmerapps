'use strict';
/* Small helpers shared by the Design Center's tests: start a process, talk to a page WebSocket, wait for a message. */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..', '..', '..');

/** A Python 3 the kit's build can be run with: EMU_PYTHON if set, else the one `py -3` names (Windows), else python3. */
function python() {
    if (process.env.EMU_PYTHON) return process.env.EMU_PYTHON;
    if (process.platform === 'win32') {
        try { return require('child_process').execFileSync('py', ['-3', '-c', 'import sys;print(sys.executable)']).toString().trim(); } catch (e) { /* none */ }
    }
    return 'python3';
}

/** start `node <args>` from the repository root; its output is kept in .out for a failure message */
function start(args, env) {
    /* the tests of drawing and protocol want a car that does nothing by itself; conditions.test.js asks for one that does */
    if (/design-center\/server\.js$/.test(args[0]) && args.indexOf('--car') < 0) args = args.concat(['--car', 'perfect']);
    const ch = spawn(process.execPath, args, { cwd: ROOT, env: Object.assign({}, process.env, env || {}), stdio: ['ignore', 'pipe', 'pipe'] });
    ch.out = '';
    ch.stdout.on('data', (d) => { ch.out += d; });
    ch.stderr.on('data', (d) => { ch.out += d; });
    return ch;
}
function stop(ch) { try { if (process.platform === 'win32') require('child_process').execFileSync('taskkill', ['/pid', String(ch.pid), '/t', '/f'], { stdio: 'ignore' }); else ch.kill(); } catch (e) { /* gone */ } }

/** a WebSocket to a page server, retried until it opens; .msgs keeps every text message, .wait(pred, ms) waits for one */
function page(url, ms) {
    const until = Date.now() + (ms || 30000);
    return new Promise((resolve, reject) => {
        const tryOnce = () => {
            const ws = new WebSocket(url);
            ws.binaryType = 'arraybuffer';
            ws.msgs = []; ws.bins = []; ws.waiters = [];
            ws.onmessage = (e) => {
                if (typeof e.data === 'string') {
                    let m = null; try { m = JSON.parse(e.data); } catch (x) { return; }
                    ws.msgs.push(m);
                    ws.waiters = ws.waiters.filter((w) => !(w.pred(m) && (w.done(m), true)));
                } else ws.bins.push(Buffer.from(e.data));
            };
            ws.wait = (pred, ms2) => new Promise((res, rej) => {
                const hit = ws.msgs.filter(pred)[0];
                if (hit) { res(hit); return; }
                const w = { pred, done: (m) => { clearTimeout(t); res(m); } };
                const t = setTimeout(() => { ws.waiters = ws.waiters.filter((x) => x !== w); rej(new Error('no such message within ' + ms2 + ' ms')); }, ms2);
                ws.waiters.push(w);
            });
            ws.json = (o) => ws.send(JSON.stringify(o));
            ws.onopen = () => resolve(ws);
            ws.onerror = () => { if (Date.now() > until) reject(new Error('no page server at ' + url)); else setTimeout(tryOnce, 500); };
        };
        tryOnce();
    });
}

/** headless Edge (or null where it is not installed) */
function edgePath() {
    return ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', '/usr/bin/microsoft-edge', '/usr/bin/chromium', '/usr/bin/google-chrome']
        .filter((p) => fs.existsSync(p))[0] || null;
}
/**
 * A headless browser on `url`: { ev(expr) -> value, shot(file), close() }. WebGL goes through the software
 * renderer, so it works without a GPU.
 */
async function browser(url, o) {
    o = o || {};
    const http = require('http'), os = require('os'), { spawn } = require('child_process');
    const dbg = o.debugPort || 9347, W = o.width || 1600, H = o.height || 1000;
    const get = (u) => new Promise((res, rej) => http.get(u, (r) => { let s = ''; r.on('data', (d) => { s += d; }); r.on('end', () => res(s)); }).on('error', rej));
    const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-edge-'));
    const br = spawn(edgePath(), ['--headless=new', '--no-first-run', '--user-data-dir=' + prof, '--remote-debugging-port=' + dbg, '--window-size=' + W + ',' + H,
        '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', 'about:blank'], { stdio: 'ignore' });
    let tabs = null;
    for (let i = 0; i < 60 && !tabs; i++) { await new Promise((r) => setTimeout(r, 250)); try { tabs = JSON.parse(await get('http://127.0.0.1:' + dbg + '/json')); } catch (e) { /* not yet */ } }
    if (!tabs) { br.kill(); throw new Error('the browser did not start'); }
    const ws = new WebSocket(tabs.filter((t) => t.type === 'page')[0].webSocketDebuggerUrl);
    await new Promise((r) => { ws.onopen = r; });
    let id = 0; const waiting = {};
    ws.onmessage = (m) => { const j = JSON.parse(m.data); if (j.id && waiting[j.id]) { waiting[j.id](j.result || j.error); delete waiting[j.id]; } };
    const send = (method, params) => new Promise((res) => { const n = ++id; waiting[n] = res; ws.send(JSON.stringify({ id: n, method, params: params || {} })); });
    const b = {
        send,
        ev: async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('page: ' + JSON.stringify(r.exceptionDetails.exception || r.exceptionDetails).slice(0, 300)); return r.result ? r.result.value : JSON.stringify(r); },
        shot: async (file, clip) => { const r = await send('Page.captureScreenshot', Object.assign({ format: 'png' }, clip ? { clip: Object.assign({ scale: 1 }, clip) } : {})); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, Buffer.from(r.data, 'base64')); return file; },
        close: () => { try { ws.close(); } catch (e) { /* gone */ } try { br.kill(); } catch (e) { /* gone */ } },
    };
    await send('Page.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url });
    return b;
}

let failed = 0;
async function check(name, fn) {
    try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e && e.stack || e).split('\n').slice(0, 3).join('\n     ')); }
}
function done() { console.log(failed ? 'FAILED: ' + failed : 'all ok'); process.exit(failed ? 1 : 0); }

module.exports = { ROOT, python, start, stop, page, check, done, fs, path, edgePath, browser };
