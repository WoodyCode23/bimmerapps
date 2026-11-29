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

let failed = 0;
async function check(name, fn) {
    try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e && e.stack || e).split('\n').slice(0, 3).join('\n     ')); }
}
function done() { console.log(failed ? 'FAILED: ' + failed : 'all ok'); process.exit(failed ? 1 : 0); }

module.exports = { ROOT, python, start, stop, page, check, done, fs, path };
