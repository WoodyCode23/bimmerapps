'use strict';
/* node tools/design-center/test/car_page.test.js
 * The car's own cluster on the page, in headless Edge, with one test client: the dials move with the values, a
 * whole-panel layer takes them away, covering the gear letter brings the black boxes, which stay until a door opens;
 * a restart. Pictures in preview/design-center/car-*.png. Skipped where no Edge is installed. */
const { ROOT, start, stop, check, done, edgePath, browser, path } = require('./helpers');
const { ClusterRender } = require('../../../kit/runtime/cluster_render_client');
const PORT = 8187;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return; await wait(80); } throw new Error('timed out: ' + what); };
const solid = (r, g, b, a) => 'precision mediump float;\nvoid main(){ gl_FragColor = vec4(' + [r, g, b, a].map((x) => x.toFixed(2)).join(',') + '); }';

(async () => {
    if (!edgePath()) { console.log('skip: no Edge or Chrome installed'); console.log('all ok'); process.exit(0); }
    const srv = start(['tools/design-center/server.js', '--no-apps', '--port', String(PORT)]);
    let b = null, cr = null;
    try {
        b = await browser('http://127.0.0.1:' + PORT + '/', { debugPort: 9352, width: 1600, height: 1000 });
        await until(() => /stand-in: (\S+)/.test(srv.out), 10000, 'the server');
        await until(async () => (await b.ev('typeof DcPage')) === 'object', 10000, 'the page');
        cr = new ClusterRender('car_test', { path: /stand-in: (\S+)/.exec(srv.out)[1] });
        cr.connect();
        const state = async () => JSON.parse(await b.ev('JSON.stringify(DcPage.car())'));
        const px = async (x, y) => JSON.parse(await b.ev('JSON.stringify(Array.from(document.getElementById("cluster").getContext("2d").getImageData(' + x + ',' + y + ',1,1).data).slice(0,3))'));
        const shot = async (n) => {
            const u = await b.ev('document.getElementById("cluster").toDataURL("image/png")');
            require('fs').writeFileSync(path.join(ROOT, 'preview', 'design-center', 'car-' + n + '.png'), Buffer.from(u.split(',')[1], 'base64'));
        };
        const manual = (rpm, speed, gear) => b.ev('DcPage.send({t:"sig",mode:"manual",v:{rpm:' + rpm + ',speed:' + speed + ',gear:"' + gear + '"}})');

        await check('it starts on the drive, and the dials have its values', async () => { await until(async () => (await state()).v.rpm > 0, 5000, 'values'); });
        await check('manual: the pointer is where the value is', async () => {
            await manual(5000, 0, 'D3');
            await until(async () => { const p = await px(1620, 143); return p[0] > 180 && p[1] < 150; }, 5000, 'the pointer at 5000');
            await shot('stock');
        });
        await check('a small see-through layer: the dials stay under it', async () => {
            const ref = cr.effect({ target: 'panel', x: 1550, y: 100, w: 150, h: 100, fs: solid(0, 0, 1, 0.5) });
            await until(async () => (await px(1690, 105))[2] > 90, 5000, 'the layer');
            if (!(await state()).stock) throw new Error('the dials went'); 
            cr.drop(ref);
        });
        await check('the whole panel to y 646, see-through: black behind it, the strip and gear letter stay, no boxes', async () => {
            const ref = cr.effect({ target: 'panel', x: 0, y: 0, w: 1920, h: 646, fs: solid(0, 0, 1, 0.3) });
            await until(async () => !(await state()).stock, 5000, 'the dials to go');
            await wait(200);
            const p = await px(1620, 143);
            if (p[0] > 40) throw new Error('the pointer still shows: ' + p);
            if ((await state()).boxes) throw new Error('boxes');
            await shot('panel646');
            cr.drop(ref);
            await until(async () => (await state()).stock, 5000, 'the dials back');
        });
        await check('the gear letter covered: black boxes, still there after the layer, gone when a door opens', async () => {
            const ref = cr.effect({ target: 'panel', x: 0, y: 0, w: 1920, h: 720, fs: solid(0.2, 0.2, 0.6, 1) });
            await until(async () => (await state()).boxes, 5000, 'boxes');
            await until(async () => { const p = await px(900, 330); return p[2] < 30; }, 3000, 'a black box drawn');
            await shot('boxes');
            cr.drop(ref);
            await until(async () => (await state()).stock, 5000, 'the dials back');
            if (!(await state()).boxes) throw new Error('the boxes went by themselves');
            await b.ev('document.getElementById("door").click()'); await wait(200);
            if ((await state()).boxes) throw new Error('a door did not clear them');
        });
        await check('a restart: dark, the app told its layer waits, then everything back', async () => {
            const seen = [], ref = cr.effect({ target: 'panel', x: 800, y: 300, w: 100, h: 100, fs: solid(0, 1, 0, 1) });
            cr.on('layer', (r, s) => { if (r === ref) seen.push(s); });
            await until(async () => (await px(850, 350))[1] > 240, 5000, 'the layer');
            await b.ev('document.getElementById("restart").click()');
            await until(async () => (await state()).away && (await px(850, 350))[1] < 20, 3000, 'dark');
            await until(async () => !(await state()).away && (await px(850, 350))[1] > 240, 15000, 'back');
            if (seen.indexOf('waiting') < 0 || seen[seen.length - 1] !== 'shown') throw new Error('the app saw ' + seen);
        });
        const err = await b.ev('document.getElementById("err").textContent');
        if (err) console.log('page: ' + err);
    } finally { if (cr) cr.close(); if (b) b.close(); stop(srv); }
    done();
})().catch((e) => { console.log('FAIL ' + (e && e.stack || e)); process.exit(1); });
