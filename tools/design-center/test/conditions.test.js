'use strict';
/* node tools/design-center/test/conditions.test.js
 * The car's lag, waits and faults (conditions.js) on the stand-in, with a real client. */
const os = require('os');
const { ROOT, check, done, path } = require('./helpers');
const { ClusterService } = require('../cluster-service');
const { Conditions, FIGURES } = require('../conditions');
const { ClusterRender } = require(path.join(ROOT, 'kit', 'runtime', 'cluster_render_client.js'));
let n = 0;
const sock = () => process.platform === 'win32' ? '\\\\.\\pipe\\dc-cond-' + process.pid + '-' + (++n) : path.join(os.tmpdir(), 'dc-cond-' + process.pid + '-' + (++n) + '.sock');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return; await wait(5); } throw new Error('timed out: ' + what); };
async function rig(o) {
    const svc = new ClusterService(Object.assign({ path: sock() }, o)); await svc.listen();
    const said = [], cond = new Conditions({ svc, seed: 7, say: (e) => said.push(e) });
    const c = new ClusterRender('t', svc.path), seen = [];
    c.on('layer', (ref, s, why) => seen.push({ at: Date.now(), ref, s, why })); c.connect();
    await until(() => c.ready, 3000, 'the client');
    return { svc, cond, c, seen, said, end: async () => { cond.set('perfect'); c.close(); await svc.close(); } };
}
const px = (w, h) => Buffer.alloc(w * h * 4, 200);
const img = (c, target, w, h, o) => { const r = c.image(Object.assign({ target, w, h, iw: w, ih: h }, o)); c.pixels(r, null, px(w, h)); return r; };
const FS = 'precision mediump float;\nvoid main(){ gl_FragColor = vec4(1.0); }';

(async () => {
    await Promise.all([
        check('perfect: a layer is shown at once; real: it waits for the display first, and a second layer does not', async () => {
            const { cond, c, seen, end } = await rig();
            const a = img(c, 'panel', 10, 10); await until(() => seen.some((e) => e.ref === a && e.s === 'shown'), 500, 'shown');
            if (seen.some((e) => e.ref === a && e.s === 'waiting')) throw new Error('waited in perfect');
            cond.set('real');
            const t0 = Date.now(), b = img(c, 'hud', 10, 10);
            await until(() => seen.some((e) => e.ref === b && e.s === 'shown'), 1500, 'shown in real');
            const w = seen.filter((e) => e.ref === b && e.s !== 'stalled'); if (w[0].s !== 'waiting' || !/acquiring/.test(w[0].why)) throw new Error(JSON.stringify(w));
            if (Date.now() - t0 < 35) throw new Error('too soon');
            const d = img(c, 'hud', 10, 10); await until(() => seen.some((e) => e.ref === d && e.s === 'shown'), 500, 'the second');
            if (seen.some((e) => e.ref === d && e.s === 'waiting')) throw new Error('the second waited');
            await end();
        }),
        check('the Waze map shares the link: it takes the waits, a small layer still gets its writes, and holds are counted', async () => {
            const { svc, cond, c, end } = await rig(); cond.set('real');
            const r = c.image({ target: 'hud', w: 200, h: 50, iw: 200, ih: 50, fps: 30 }); let got = 0;
            svc.on('pixels', () => { got++; });
            const p = setInterval(() => c.pixels(r, null, px(200, 50)), 33); await wait(4000); clearInterval(p);
            const used = svc.spent.filter((s) => Date.now() - s[0] < 1000).reduce((a, s) => a + s[1], 0);
            if (used > 5200000 || used < 3500000) throw new Error('link use ' + used);
            if (got < 40) throw new Error('only ' + got + ' of our writes in 4 s');
            if (!svc.tick().clients[0].held) throw new Error('no holds counted');
            await end();
        }),
        check('the HUD blank: the page is told, the app is not', async () => {
            const { svc, cond, c, seen, end } = await rig(), b = []; svc.on('blank', (e) => b.push(e.on));
            const r = c.effect({ target: 'hud', x: 0, y: 0, w: 9, h: 9, fs: FS }); await until(() => seen.some((e) => e.ref === r && e.s === 'shown'), 900, 'shown');
            const before = seen.length; cond.blank(); await until(() => b.length === 2, 6000, 'blank and back');
            if (b.join() !== 'true,false' || seen.length !== before) throw new Error(b + ' ' + JSON.stringify(seen.slice(before)));
            await end();
        }),
        check('two pop-ups over each other: the HUD comes back once, after the second', async () => {
            const { svc, cond, end } = await rig(); cond.popup('a'); await wait(1000); cond.popup('b'); await wait(1500);
            if (!svc.stock.hud) throw new Error('given back by the first'); await wait(1000); if (svc.stock.hud) throw new Error('never given back');
            await end();
        }),
        check('an old renderer drops a target after its time and brings it back; the layer hears both', async () => {
            const { svc, c, seen, end } = await rig(), said = [];
            svc.setConditions({ appear: () => 20, dropAfter: 300, dropFor: 400, say: (w) => said.push(w) });
            const r = img(c, 'panel', 10, 10); await until(() => seen.filter((e) => e.ref === r && e.s === 'shown').length === 2, 3000, 'back');
            const s = seen.filter((e) => e.ref === r && e.s !== 'stalled').map((e) => e.s).join(); if (s !== 'waiting,shown,waiting,shown') throw new Error(s);
            if (said[0] !== 'drop') throw new Error('not said'); await end();
        }),
        check('after a restart a target has to be acquired again', async () => {
            const { svc, cond, c, seen, end } = await rig(); cond.set('real'); const r = img(c, 'panel', 10, 10);
            await until(() => seen.some((e) => e.s === 'shown'), 1500, 'shown'); const t0 = Date.now(); svc.restart(100);
            await until(() => seen.filter((e) => e.ref === r && e.s === 'shown').length === 2, 3000, 'back');
            if (!seen.some((e) => /away/.test(e.why)) || seen[seen.length - 1].at - t0 < 135) throw new Error(JSON.stringify(seen)); await end();
        }),
        check('the same seed gives the same car; leaving a profile stops it; every figure says where it is from', async () => {
            const svc = new ClusterService({ path: sock() }), run = () => { const c = new Conditions({ svc, seed: 3 }); c.set('bad'); const v = [1, 2, 3, 4].map(() => c.pick('gapMs')); c.set('perfect'); if (c.timers.size || svc.cond || svc.load) throw new Error('still going'); return v.join(); };
            if (run() !== run()) throw new Error('different');
            if (FIGURES.some((f) => ['measured', 'reported', 'guess'].indexOf(f.from) < 0)) throw new Error('from');
        }),
    ]);
    done();
})().catch((e) => { console.log('FAIL ' + (e && e.stack || e)); process.exit(1); });
