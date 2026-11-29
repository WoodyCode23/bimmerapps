'use strict';
/* node tools/design-center/test/cluster_timing.test.js
 * The stand-in writes at the car's pace (each layer's fps, the upload budget), stacks layers as the car does,
 * and lets the stock HMI's pop-up take the HUD from layers that yield. */
const os = require('os');
const { ROOT, check, done, path } = require('./helpers');
const { ClusterService } = require('../cluster-service');
const { ClusterRender } = require(path.join(ROOT, 'apps', 'woodr_hud', 'cluster_render_client.js'));

let n = 0;
const sockPath = () => process.platform === 'win32' ? '\\\\.\\pipe\\dc-timing-' + process.pid + '-' + (++n) : path.join(os.tmpdir(), 'dc-timing-' + process.pid + '-' + (++n) + '.sock');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => { const end = Date.now() + (ms || 3000); while (Date.now() < end) { const v = fn(); if (v) return v; await wait(10); } throw new Error('timed out: ' + (what || 'condition')); };
async function rig(o) {
    const svc = new ClusterService(Object.assign({ path: sockPath() }, o || {}));
    await svc.listen();
    const ev = { pixels: [], layer: [] };
    svc.on('pixels', (id, rects, px) => ev.pixels.push({ id, at: Date.now(), bytes: px.length, px }));
    svc.on('layer', (l) => ev.layer.push(l));
    const client = (name) => { const c = new ClusterRender(name, svc.path); c.got = []; ['layer', 'target'].forEach((e) => c.on(e, (...a) => c.got.push([e].concat(a)))); c.connect(); return c; };
    return { svc, ev, client };
}
const fill = (w, h, v) => Buffer.alloc(w * h * 4, v & 255);

(async () => {
    await check('fps cap: 40 updates in one second to an 8 fps layer give 7 to 9 writes, the last carrying the 40th image', async () => {
        const { svc, ev, client } = await rig();
        const c = client('a');
        await until(() => c.ready);
        const ref = c.image({ target: 'hud', w: 50, h: 20, iw: 50, ih: 20, fps: 8 });
        c.pixels(ref, null, fill(50, 20, 0));
        await until(() => ev.pixels.length);
        await wait(200);
        const t0 = Date.now(), before = ev.pixels.length;
        for (let i = 1; i <= 40; i++) { c.pixels(ref, null, fill(50, 20, i)); await wait(25); }
        const inSecond = ev.pixels.slice(before).filter((p) => p.at - t0 < 1000).length;
        await wait(300);
        const last = ev.pixels[ev.pixels.length - 1];
        if (inSecond < 7 || inSecond > 9) throw new Error(inSecond + ' writes in the second');
        if (last.px[0] !== 40) throw new Error('last image ' + last.px[0]);
        c.close(); await svc.close();
    });

    await check('budget: two whole-cluster layers updated flat out deliver about 5000 KB a second, never more than the budget plus one frame', async () => {
        const { svc, ev, client } = await rig();
        const c = client('a');
        await until(() => c.ready);
        const W = 1920, H = 720, a = c.image({ target: 'panel', w: W, h: H, iw: W, ih: H }), b = c.image({ target: 'panel', w: W, h: H, iw: W, ih: H });
        const img = fill(W, H, 1);
        const t0 = Date.now();
        const pump = setInterval(() => { img[0] = (img[0] + 1) & 255; c.pixels(a, null, img); c.pixels(b, null, img); }, 15);
        await wait(3000);
        clearInterval(pump);
        const sent = ev.pixels.filter((p) => p.at - t0 <= 3000).reduce((s, p) => s + p.bytes, 0);
        if (sent > 3 * 5000000 + W * H * 4) throw new Error(sent + ' bytes in 3 s: over the budget');
        if (sent < 2 * 5000000) throw new Error(sent + ' bytes in 3 s: well under the budget');
        c.close(); await svc.close();
    });

    await check('exclusive: a layer with exclusive 1 suspends the layers below it on its target', async () => {
        const { svc, client } = await rig();
        const c = client('a');
        await until(() => c.ready);
        const low = c.image({ target: 'hud', w: 4, h: 4, iw: 4, ih: 4, z: 1 }), top = c.image({ target: 'hud', w: 4, h: 4, iw: 4, ih: 4, z: 5, exclusive: true });
        c.pixels(low, null, fill(4, 4, 1)); c.pixels(top, null, fill(4, 4, 2));
        await until(() => c.got.some((g) => g[0] === 'layer' && g[1] === low && g[2] === 'suspended'), 2000, 'suspended');
        if (!c.got.some((g) => g[0] === 'layer' && g[1] === top && g[2] === 'shown')) throw new Error('the exclusive layer is not shown');
        c.close(); await svc.close();
    });

    await check('stacking order: class, then z, then the newer on top, across two clients', async () => {
        const { svc, client } = await rig();
        const a = client('a'), b = client('b');
        await until(() => a.ready && b.ready);
        a.image({ target: 'hud', klass: 'alert', z: 0, w: 2, h: 2, iw: 2, ih: 2 });          /* a:1 */
        b.image({ target: 'hud', klass: 'overlay', z: 7, w: 2, h: 2, iw: 2, ih: 2 });        /* b:1 */
        a.image({ target: 'hud', klass: 'overlay', z: 7, w: 2, h: 2, iw: 2, ih: 2 });        /* a:2, newer than b:1 */
        b.image({ target: 'hud', klass: 'content', z: 900, w: 2, h: 2, iw: 2, ih: 2 });      /* b:2 */
        await until(() => svc.snapshot().layers.length === 4);
        const got = svc.snapshot().layers.map((l) => l.id).join(' ');
        if (got !== 'b:2 b:1 a:2 a:1') throw new Error(got);
        a.close(); b.close(); await svc.close();
    });

    await check('stock pop-up: the HUD waits for the stock HMI where a layer yields, not where it does not', async () => {
        const { svc, client } = await rig();
        const c = client('a');
        await until(() => c.ready);
        const yields = c.image({ target: 'hud', w: 4, h: 4, iw: 4, ih: 4 }), stays = c.image({ target: 'hud', w: 4, h: 4, iw: 4, ih: 4, yield: false });
        c.pixels(yields, null, fill(4, 4, 1)); c.pixels(stays, null, fill(4, 4, 2));
        await until(() => c.got.filter((g) => g[0] === 'layer' && g[2] === 'shown').length >= 2);
        svc.setStock('hud', true);
        await until(() => c.got.some((g) => g[0] === 'target' && g[1] === 'hud' && g[2] === 'waiting' && g[3] === 'stock'), 2000, 'target waiting');
        await until(() => c.got.some((g) => g[0] === 'layer' && g[1] === yields && g[2] === 'waiting'), 2000, 'the yielding layer waits');
        if (c.got.some((g) => g[0] === 'layer' && g[1] === stays && g[2] === 'waiting')) throw new Error('the yield 0 layer waited');
        svc.setStock('hud', false);
        await until(() => c.got.filter((g) => g[0] === 'layer' && g[1] === yields && g[2] === 'shown').length >= 2, 2000, 'shown again');
        c.close(); await svc.close();
    });
    done();
})();
