'use strict';
const { ROOT, start, stop, check, done, edgePath, browser, fs, path } = require('./helpers');

const PORT = 8186;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => { const end = Date.now() + (ms || 5000); while (Date.now() < end) { const v = await fn(); if (v) return v; await wait(100); } throw new Error('timed out: ' + (what || 'condition')); };

(async () => {
    if (!edgePath()) { console.log('skip: no Edge or Chrome installed'); console.log('all ok'); process.exit(0); }
    const srv = start(['tools/design-center/server.js', '--app', 'woodr_cluster', '--port', String(PORT)]);
    let b = null, emu = null;
    /* the Space theme (apps/woodr_cluster/theme_space.js) in headless Edge; pictures in preview/design-center/space-*.png */
    try {
        b = await browser('http://127.0.0.1:' + PORT + '/', { debugPort: 9351, width: 1600, height: 1000 });
        await until(async () => /woodr_cluster running/.test(String(await b.ev('document.getElementById("apps") ? document.getElementById("apps").innerText : ""'))), 180000, 'the app to run');
        const layers = async () => JSON.parse(await b.ev('JSON.stringify(Object.keys(DcPage.layers()).map(function(k){var l=DcPage.layers()[k].l;return {id:k,y:l.y,h:l.h,state:l.state};}))'));
        const mine = async () => (await layers()).filter((l) => /^woodr_cluster:/.test(l.id));
        const sig = (v) => b.ev('DcPage.send({t:"sig",mode:"manual",v:' + JSON.stringify(Object.assign({ coolant: 90, oil: 95, gLong: 0, gLat: 0, torque: 0 }, v)) + '})');
        const save = async (name) => {
            const url = await b.ev('document.getElementById("cluster").toDataURL("image/png")'), out = path.join(ROOT, 'preview', 'design-center', name);
            fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, Buffer.from(url.split(',')[1], 'base64'));
        };
        emu = new WebSocket('ws://127.0.0.1:' + (PORT + 1) + '/ws');
        await new Promise((r) => { emu.onopen = r; });
        await check('Space comes up: five layers, every shader compiles, nothing below y 646', async () => {
            emu.send(JSON.stringify({ t: 'set', k: 'theme', v: 'space' })); emu.send(JSON.stringify({ t: 'set', k: 'open', v: false })); await wait(500);       /* the settings outlive a run */
            emu.send(JSON.stringify({ t: 'set', k: 'show', v: true }));
            await until(async () => (await mine()).length === 5, 20000, 'layers');
            await sig({ rpm: 800, speed: 0, gear: 'P' }); await wait(3000);
            const l = await mine(), bad = l.filter((q) => q.state === 'error' || q.y + q.h > 646);
            if (bad.length) throw new Error(JSON.stringify(bad) + ' ' + await b.ev('document.getElementById("fxerr").textContent'));
            await b.ev('DcPage.setGuides(false)'); await wait(300); await save('space-parked.png');
        });
        await check('driving: the picture moves by itself, the numbers follow', async () => {
            await sig({ rpm: 5200, speed: 120, gear: 'D4' }); await wait(3000); await save('space-driving.png');
            const a = await b.ev('document.getElementById("cluster").toDataURL()'); await wait(400);
            await until(async () => a !== await b.ev('document.getElementById("cluster").toDataURL()'), 5000, 'the stars to move');
            await sig({ rpm: 7400, speed: 200, gear: 'D5' }); await wait(2500); await save('space-red.png');
        });
        await check('the middle open for the map: see-through there, the sky beside it, speed and gear on the moon and planet', async () => {
            emu.send(JSON.stringify({ t: 'set', k: 'open', v: true })); await wait(1500);
            await until(async () => (await mine()).length === 5, 15000, 'layers again'); await sig({ rpm: 5200, speed: 120, gear: 'D4' }); await wait(2500);
            const bad = (await mine()).filter((q) => q.state === 'error'); if (bad.length) throw new Error(JSON.stringify(bad)); await save('space-waze.png');
        });
        await check('another theme: Space comes down, the starter goes up; off: nothing is left', async () => {
            emu.send(JSON.stringify({ t: 'set', k: 'theme', v: 'starter' }));
            await until(async () => (await mine()).length === 7, 15000, 'the starter');
            emu.send(JSON.stringify({ t: 'set', k: 'show', v: false }));
            await until(async () => (await mine()).length === 0, 10000, 'layers down');
        });
    } finally {
        if (emu) try { emu.close(); } catch (e) { /* gone */ }
        if (b) await b.close();
        stop(srv);
    }
    done();
})().catch((e) => { console.log('FAIL ' + (e && e.stack || e)); process.exit(1); });
