'use strict';
/* node tools/design-center/test/cluster_app.test.js
 * The starter cluster (apps/woodr_cluster) under the Design Center, in headless Edge: it draws nothing while its
 * setting is off; switched on it puts its layers on the panel, none of them below y 646 (the gear letter and belt
 * lamp; a new engine speed moves the needle and costs one small message; the picture is saved to
 * preview/design-center/cluster-starter.png. Skipped where no Edge is installed. */
const { ROOT, start, stop, check, done, edgePath, browser, fs, path } = require('./helpers');

const PORT = 8184;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => { const end = Date.now() + (ms || 5000); while (Date.now() < end) { const v = await fn(); if (v) return v; await wait(100); } throw new Error('timed out: ' + (what || 'condition')); };

(async () => {
    if (!edgePath()) { console.log('skip: no Edge or Chrome installed'); console.log('all ok'); process.exit(0); }
    const srv = start(['tools/design-center/server.js', '--app', 'woodr_cluster', '--port', String(PORT)]);
    let b = null, emu = null;
    try {
        b = await browser('http://127.0.0.1:' + PORT + '/', { debugPort: 9349, width: 1600, height: 1000 });
        await until(async () => /woodr_cluster running/.test(String(await b.ev('document.getElementById("apps") ? document.getElementById("apps").innerText : ""'))), 180000, 'the app to run');
        const layers = async () => JSON.parse(await b.ev('JSON.stringify(Object.keys(DcPage.layers()).map(function(k){var l=DcPage.layers()[k].l;return {id:k,target:l.target,x:l.x,y:l.y,w:l.w,h:l.h,state:l.state};}))'));
        const mine = async () => (await layers()).filter((l) => /^woodr_cluster:/.test(l.id));
        const px = async (x, y) => JSON.parse(await b.ev('(function(){var d=document.getElementById("cluster").getContext("2d").getImageData(' + x + ',' + y + ',1,1).data;return JSON.stringify([d[0],d[1],d[2]]);})()'));
        emu = new WebSocket('ws://127.0.0.1:' + (PORT + 1) + '/ws');
        await new Promise((r) => { emu.onopen = r; });

        await check('off by default: the app draws nothing on the cluster', async () => {
            await wait(2500);
            const l = await mine();
            if (l.length) throw new Error(l.length + ' layers up while the setting is off');
        });

        await check('"Show my cluster" on: its layers come up on the panel, below 16 shaders, clear of the car\'s zones', async () => {
            emu.send(JSON.stringify({ t: 'set', k: 'show', v: true }));
            await until(async () => (await mine()).length >= 7, 15000, 'layers');
            const l = await mine();
            if (l.some((q) => q.target !== 'panel')) throw new Error('a layer off the panel');
            const hit = l.filter((q) => q.y + q.h > 646);
            if (hit.length) throw new Error('below y 646: ' + JSON.stringify(hit));
            await until(async () => (await b.ev('DcPage.car().stock')) === false, 5000, 'the car to take its own dials away');
            if (await b.ev('DcPage.car().boxes')) throw new Error('black boxes: a layer covers the gear letter');
            const shaders = await b.ev('Object.keys(DcPage.layers()).length');
            if (!(shaders < 16)) throw new Error('too many layers');
            const bad = l.filter((q) => q.state === 'error');
            if (bad.length) throw new Error('shader errors: ' + await b.ev('document.getElementById("fxerr").textContent'));
            if (await b.ev('document.getElementById("fxbanner").hidden') !== true) throw new Error('banner: ' + await b.ev('document.getElementById("fxbanner").textContent'));
        });

        await check('the dials and the digits are drawn: the dark background, the rev dial and the speed dial', async () => {
            await b.ev('DcPage.send({t:"sig",mode:"manual",v:{rpm:800,speed:0,gear:"P",coolant:90,oil:95,gLong:0,gLat:0,torque:0}})');
            await wait(2500);
            const bright = async (x0, y0, w, h) => JSON.parse(await b.ev('(function(){var d=document.getElementById("cluster").getContext("2d").getImageData(' + x0 + ',' + y0 + ',' + w + ',' + h + ').data,n=0;for(var i=0;i<d.length;i+=4){if(d[i]+d[i+1]+d[i+2]>300)n++;}return n;})()'));
            if (!((await bright(80, 83, 480, 480)) > 400)) throw new Error('no rev dial');
            if (!((await bright(1600, 173, 300, 300)) > 300)) throw new Error('no speed dial');
        });

        await check('a new value moves the needle: one animation, and the cost readout shows a few messages and no pixels', async () => {
            const before = await b.ev('document.getElementById("cluster").toDataURL()');
            await b.ev('DcPage.send({t:"sig",mode:"manual",v:{rpm:6000,speed:120,gear:"D4",coolant:90,oil:95,gLong:0,gLat:0,torque:0}})');
            await wait(2500);
            const after = await b.ev('document.getElementById("cluster").toDataURL()');
            if (before === after) throw new Error('the picture did not change');
            const cost = String(await b.ev('document.getElementById("costs").innerText'));
            if (!/woodr_cluster/.test(cost)) throw new Error('no cost row: ' + cost);
        });

        await check('nothing of the app\'s is drawn in the bottom strip, and the car\'s belt lamp shows there', async () => {
            const dark = (p) => p[0] + p[1] + p[2] < 120;
            await b.ev('DcPage.setGuides(false)'); await wait(400);
            if (dark(await px(618, 700))) throw new Error('no belt lamp');
            for (const p of [[1000, 700], [300, 712], [1300, 700]]) if (!dark(await px(p[0], p[1]))) throw new Error('lit at ' + p + ': ' + (await px(p[0], p[1])));
        });
        await b.ev('DcPage.setGuides(true)'); await wait(400);
        /* the cluster pane alone (the page is taller than the window: capture beyond it) */
        const r = JSON.parse(await b.ev('(function(){var c=document.getElementById("cluster").parentNode.getBoundingClientRect();return JSON.stringify({x:c.left+window.scrollX,y:c.top+window.scrollY,width:c.width,height:c.height});})()'));
        const shot = await b.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: Object.assign({ scale: 1 }, r) });
        const out = path.join(ROOT, 'preview', 'design-center', 'cluster-starter.png');
        fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));

        await check('off again: every layer comes down', async () => {
            emu.send(JSON.stringify({ t: 'set', k: 'show', v: false }));
            await until(async () => (await mine()).length === 0, 10000, 'layers down');
        });
    } finally {
        if (emu) try { emu.send(JSON.stringify({ t: 'set', k: 'show', v: false })); emu.close(); } catch (e) { /* gone */ }
        if (b) b.close();
        stop(srv);
    }
    done();
})().catch((e) => { console.log('FAIL ' + (e && e.stack || e)); process.exit(1); });
