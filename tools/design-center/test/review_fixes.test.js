'use strict';
/* node tools/design-center/test/review_fixes.test.js
 * The final review's findings, each pinned: the server survives bad requests, refuses other sites, names its pipe,
 * says why an emulator died and needs a Node with WebSocket; the stand-in refuses odd targets and keeps same-named
 * clients apart. */
const net = require('net');
const os = require('os');
const http = require('http');
const { ROOT, check, done, start, stop, page, path } = require('./helpers');
const { ClusterService } = require('../cluster-service');
const { ClusterRender } = require(path.join(ROOT, 'apps', 'woodr_hud', 'cluster_render_client.js'));

const PORT = 8260;
let n = 0;
const sockPath = () => process.platform === 'win32' ? '\\\\.\\pipe\\dc-rev-' + process.pid + '-' + (++n) : path.join(os.tmpdir(), 'dc-rev-' + process.pid + '-' + (++n) + '.sock');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => { const end = Date.now() + (ms || 3000); while (Date.now() < end) { const v = fn(); if (v) return v; await wait(20); } throw new Error('timed out: ' + (what || 'condition')); };
const get = (p, headers) => new Promise((res) => {
    const r = http.get({ host: '127.0.0.1', port: PORT, path: p, headers: Object.assign({ Host: '127.0.0.1:' + PORT }, headers || {}) }, (x) => { x.resume(); res(x.statusCode); });
    r.on('error', () => res(0));
});
function upgrade(origin) {
    return new Promise((res) => {
        const s = net.connect(PORT, '127.0.0.1', () => s.write('GET /dc HTTP/1.1\r\nHost: 127.0.0.1:' + PORT + '\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nOrigin: ' + origin + '\r\n\r\n'));
        let got = '';
        s.on('data', (d) => { got += d; });
        s.on('close', () => res(got));
        s.on('error', () => res(got));
        setTimeout(() => { s.destroy(); res(got); }, 1500);
    });
}

(async () => {
    await check('the stand-in refuses a target that is only an object property ("__proto__", "constructor")', async () => {
        const svc = new ClusterService({ path: sockPath() }); await svc.listen();
        const c = new ClusterRender('a', svc.path); const got = []; c.on('refused', (op, ref, reason) => got.push(reason)); c.connect();
        await until(() => c.ready);
        c.image({ target: '__proto__', iw: 2, ih: 2 }); c.image({ target: 'constructor', iw: 2, ih: 2 });
        await until(() => got.length >= 2, 2000, 'two refusals');
        if (svc.snapshot().layers.length) throw new Error('a layer was made');
        c.close(); await svc.close();
    });

    await check('two clients with the same name keep their own layers when one leaves', async () => {
        const svc = new ClusterService({ path: sockPath() }); await svc.listen();
        const a = new ClusterRender('x', svc.path), b = new ClusterRender('x', svc.path); a.connect(); b.connect();
        await until(() => a.ready && b.ready);
        a.image({ target: 'hud', iw: 2, ih: 2 }); b.image({ target: 'hud', iw: 2, ih: 2 });
        await until(() => svc.snapshot().layers.length === 2, 2000, 'two layers');
        a.close();
        await wait(300);
        if (svc.snapshot().layers.length !== 1) throw new Error(svc.snapshot().layers.length + ' layers left, not 1');
        b.close(); await svc.close();
    });

    await check('without a WebSocket in Node, the server stops at once and says which Node it needs', async () => {
        const s = start(['--no-experimental-websocket', 'tools/design-center/server.js', '--no-apps', '--port', String(PORT + 5)]);
        const code = await new Promise((r) => { s.on('exit', r); setTimeout(() => r('still running'), 8000); });
        stop(s);
        if (code !== 1 || !/Node 22/.test(s.out)) throw new Error('exit ' + code + ': ' + s.out.slice(-300));
    });

    const srv = start(['tools/design-center/server.js', '--no-apps', '--port', String(PORT)]);
    try {
        await check('the server prints the stand-in\'s pipe or socket, for the test card', async () => {
            await until(() => /cluster renderer stand-in: \S+/.test(srv.out), 10000, 'the line').catch((e) => { throw new Error(e.message + '\n' + srv.out); });
        });
        await check('a malformed address gets 400 and the server keeps running', async () => {
            const s1 = await get('/%');
            const s2 = await get('/');
            if (s1 !== 400 || s2 !== 200) throw new Error('/% -> ' + s1 + ', / -> ' + s2);
        });
        await check('a page from another site cannot open /dc; the Design Center\'s own page can', async () => {
            const bad = await upgrade('http://evil.example');
            const good = await upgrade('http://127.0.0.1:' + PORT);
            if (/101 Switching/.test(bad)) throw new Error('another site was let in');
            if (!/101 Switching/.test(good)) throw new Error('our own page was refused: ' + good.slice(0, 80));
        });
    } finally { stop(srv); }

    await check('an emulator that dies says why on the page (its last output, e.g. the port in use)', async () => {
        const blocker = net.createServer().listen(PORT + 21, '127.0.0.1');
        const s = start(['tools/design-center/server.js', '--app', 'woodr_screenlab', '--port', String(PORT + 20)]);
        let p = null;
        try {
            p = await page('ws://127.0.0.1:' + (PORT + 20) + '/dc', 20000);
            const m = await p.wait((x) => x.t === 'apps' && x.apps.some((a) => a.id === 'woodr_screenlab' && a.status === 'exited'), 60000);
            const a = m.apps.filter((x) => x.id === 'woodr_screenlab')[0];
            if (!/EADDRINUSE|in use/i.test(a.text)) throw new Error('text: ' + a.text);
        } finally { if (p) p.close(); stop(s); blocker.close(); }
    });
    done();
})();
