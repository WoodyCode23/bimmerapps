'use strict';
/* node tools/design-center/test/cluster_service.test.js
 * The cluster-render stand-in against the apps' own client (apps/woodr_hud/cluster_render_client.js). */
const net = require('net');
const os = require('os');
const { ROOT, check, done, path, start, stop } = require('./helpers');
const { ClusterService } = require('../cluster-service');
const { ClusterRender } = require(path.join(ROOT, 'apps', 'woodr_hud', 'cluster_render_client.js'));

let n = 0;
const sockPath = () => process.platform === 'win32' ? '\\\\.\\pipe\\dc-test-' + process.pid + '-' + (++n) : path.join(os.tmpdir(), 'dc-test-' + process.pid + '-' + (++n) + '.sock');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => { const end = Date.now() + (ms || 3000); while (Date.now() < end) { const v = fn(); if (v) return v; await wait(10); } throw new Error('timed out: ' + (what || 'condition')); };
async function rig() {
    const svc = new ClusterService({ path: sockPath() });
    await svc.listen();
    const ev = { layer: [], drop: [], pixels: [], client: [] };
    svc.on('layer', (l) => ev.layer.push(Object.assign({}, l)));
    svc.on('drop', (id) => ev.drop.push(id));
    svc.on('pixels', (id, rects, px) => ev.pixels.push({ id, rects, px }));
    svc.on('client', (name, s) => ev.client.push(name + ':' + s));
    const client = (name) => { const c = new ClusterRender(name || 'app', svc.path); c.got = []; ['ready', 'layer', 'target', 'budget', 'refused', 'status'].forEach((e) => c.on(e, (...a) => c.got.push([e].concat(a)))); c.connect(); return c; };
    return { svc, ev, client };
}
const rgba = (w, h, seed) => { const b = Buffer.alloc(w * h * 4); for (let i = 0; i < b.length; i++) b[i] = (i * 7 + seed) & 255; return b; };
/** apply a pixels event (whole image or rects) to a buffer of width w */
function apply(buf, w, e) {
    if (!e.rects) { e.px.copy(buf); return; }
    let off = 0;
    e.rects.forEach((r) => { for (let y = 0; y < r.h; y++) { e.px.copy(buf, ((r.y + y) * w + r.x) * 4, off, off + r.w * 4); off += r.w * 4; } });
}

(async () => {
    await check('hello: ready with the iDrive 7 targets, backend id7 and a 5000 KB/s budget', async () => {
        const { svc, client } = await rig();
        const c = client('woodr_hud');
        await until(() => c.ready, 3000, 'ready');
        if (c.targets !== 'map:1088x480,panel:1920x720,hud:800x480' || c.backend !== 'id7') throw new Error(c.targets + ' ' + c.backend);
        const b = await until(() => c.got.filter((g) => g[0] === 'budget')[0], 2000, 'budget');
        if (b[1] !== 5000) throw new Error('budget ' + b[1]);
        c.close(); await svc.close();
    });

    await check('image layer round trip: the fields as sent, the same bytes, and the layer shown', async () => {
        const { svc, ev, client } = await rig();
        const c = client('woodr_hud');
        await until(() => c.ready);
        const ref = c.image({ target: 'hud', klass: 'overlay', z: 7, x: 10, y: 20, w: 100, h: 30, iw: 100, ih: 30, fps: 8, sampling: 'nearest' });
        const img = rgba(100, 30, 3);
        c.pixels(ref, null, img);
        const p = await until(() => ev.pixels[0], 3000, 'pixels');
        const l = ev.layer.filter((x) => x.id === 'woodr_hud:' + ref).pop();
        const want = { target: 'hud', kind: 'image', class: 'overlay', z: 7, x: 10, y: 20, w: 100, h: 30, iw: 100, ih: 30, fps: 8, sampling: 'nearest', client: 'woodr_hud' };
        Object.keys(want).forEach((k) => { if (l[k] !== want[k]) throw new Error(k + ': ' + l[k]); });
        const got = Buffer.alloc(img.length); apply(got, 100, p);
        if (!got.equals(img)) throw new Error('bytes differ');
        await until(() => c.got.some((g) => g[0] === 'layer' && g[1] === ref && g[2] === 'shown'), 2000, 'shown');
        c.close(); await svc.close();
    });

    await check('rect updates match the client\'s image', async () => {
        const { svc, ev, client } = await rig();
        const c = client('a');
        await until(() => c.ready);
        const W = 64, H = 32, ref = c.image({ target: 'panel', x: 0, y: 0, w: W, h: H, iw: W, ih: H });
        const mine = rgba(W, H, 1);
        c.pixels(ref, null, mine); await wait(60);
        [[{ x: 3, y: 4, w: 10, h: 5 }, 9], [{ x: 40, y: 0, w: 24, h: 32 }, 11], [{ x: 0, y: 30, w: 64, h: 2 }, 13]].forEach((u) => {
            const r = u[0], part = rgba(r.w, r.h, u[1]);
            for (let y = 0; y < r.h; y++) part.copy(mine, ((r.y + y) * W + r.x) * 4, y * r.w * 4, (y + 1) * r.w * 4);
            c.pixels(ref, [r], part);
        });
        await wait(60);
        const whole = rgba(W, H, 17); whole.copy(mine); c.pixels(ref, null, whole);
        await wait(150);
        const shown = Buffer.alloc(W * H * 4);
        ev.pixels.forEach((e) => apply(shown, W, e));
        if (!shown.equals(mine)) throw new Error('the page copy differs from the client\'s image');
        if (!svc.image('a:' + ref).equals(mine)) throw new Error('the service\'s own copy differs');
        c.close(); await svc.close();
    });

    await check('set and drop', async () => {
        const { svc, ev, client } = await rig();
        const c = client('a');
        await until(() => c.ready);
        const ref = c.image({ target: 'hud', w: 4, h: 4, iw: 4, ih: 4 });
        c.pixels(ref, null, rgba(4, 4, 1));
        await until(() => ev.pixels.length);
        c.set(ref, { visible: false });
        await until(() => ev.layer.some((l) => l.id === 'a:' + ref && l.visible === 0 && l.state === 'hidden'), 2000, 'hidden');
        c.drop(ref);
        await until(() => ev.drop.indexOf('a:' + ref) >= 0, 2000, 'drop');
        c.close(); await svc.close();
    });

    await check('limits: the 65th layer of one client is refused with "too many layers"', async () => {
        const { svc, client } = await rig();
        const c = client('a');
        await until(() => c.ready);
        for (let i = 0; i < 65; i++) c.image({ target: 'hud', w: 2, h: 2, iw: 2, ih: 2 });
        await until(() => c.got.some((g) => g[0] === 'refused' && g[3] === 'too many layers'), 3000, 'refusal');
        c.close(); await svc.close();
    });

    await check('a kind not built yet is refused with a reason, not dropped silently', async () => {
        const { svc, client } = await rig();
        const c = client('a');
        await until(() => c.ready);
        c.video({ target: 'map', vw: 1088, vh: 480 });
        await until(() => c.got.some((g) => g[0] === 'refused' && /not in the Design Center yet/.test(g[3])), 3000, 'refusal');
        c.close(); await svc.close();
    });

    await check('drops a gone client\'s layers', async () => {
        const { svc, ev, client } = await rig();
        const c = client('gone');
        await until(() => c.ready);
        const r1 = c.image({ target: 'hud', w: 2, h: 2, iw: 2, ih: 2 }), r2 = c.image({ target: 'panel', w: 2, h: 2, iw: 2, ih: 2 });
        await until(() => ev.layer.length >= 2);
        c.close();
        await until(() => ev.drop.indexOf('gone:' + r1) >= 0 && ev.drop.indexOf('gone:' + r2) >= 0 && ev.client.indexOf('gone:off') >= 0, 3000, 'drops');
        if (svc.snapshot().layers.length) throw new Error('layers left');
        await svc.close();
    });

    await check('a bad client does not take others down', async () => {
        const { svc, client } = await rig();
        const good = client('good');
        await until(() => good.ready);
        const bad = net.connect(svc.path);
        await new Promise((r) => bad.on('connect', r));
        const head = Buffer.alloc(5); head.writeUInt32LE(5529664 + 2, 0); head[4] = 0x46;
        bad.write(head);
        await until(() => bad.destroyed || bad.readableEnded, 3000, 'bad client cut off').catch(async () => { await new Promise((r) => bad.on('close', r)); });
        good.status();
        await until(() => good.got.some((g) => g[0] === 'status'), 3000, 'the good client still answered');
        good.close(); await svc.close();
    });

    await check('shim: an app with no path reaches the service through NODE_OPTIONS and DC_CLUSTER_SOCK', async () => {
        const { svc, ev } = await rig();
        const code = "const {ClusterRender}=require(" + JSON.stringify(path.join(ROOT, 'apps', 'woodr_hud', 'cluster_render_client.js')) + ");const c=new ClusterRender('shimmed');c.on('ready',()=>{c.image({target:'hud',w:2,h:2,iw:2,ih:2});setTimeout(()=>process.exit(0),300)});c.connect();setTimeout(()=>process.exit(3),5000)";
        const ch = start(['-e', code], { NODE_OPTIONS: '--require ' + JSON.stringify(path.join(__dirname, '..', 'shim.js')).slice(1, -1), DC_CLUSTER_SOCK: svc.path });
        await until(() => ev.client.indexOf('shimmed:on') >= 0 && ev.layer.length, 6000, 'the shimmed app\'s layer').catch((e) => { throw new Error(e.message + '\n' + ch.out); });
        stop(ch); await svc.close();
    });
    done();
})();
