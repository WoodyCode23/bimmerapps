'use strict';
const { ROOT, start, stop, check, done, edgePath, browser, fs, path } = require('./helpers');
const { LOOKS } = require('../../../apps/woodr_cluster/looks');

/* every look of apps/woodr_cluster/looks.js in headless Edge; pictures in preview/design-center/<look>-*.png. One look only: LOOK=storm */
const PORT = 8206;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await wait(100); } throw new Error('timed out: ' + what); };

(async () => {
    if (!edgePath()) { console.log('skip: no Edge or Chrome installed'); console.log('all ok'); process.exit(0); }
    const srv = start(['tools/design-center/server.js', '--app', 'woodr_cluster', '--port', String(PORT)]);
    let b = null, emu = null;
    try {
        b = await browser('http://127.0.0.1:' + PORT + '/', { debugPort: 9361, width: 1600, height: 1000 });
        await until(async () => /woodr_cluster running/.test(String(await b.ev('document.getElementById("apps") ? document.getElementById("apps").innerText : ""'))), 180000, 'the app to run');
        const mine = async () => JSON.parse(await b.ev('JSON.stringify(Object.keys(DcPage.layers()).map(function(k){var l=DcPage.layers()[k].l;return {id:k,y:l.y,h:l.h,state:l.state};}))')).filter((l) => /^woodr_cluster:/.test(l.id));
        const sig = (v) => b.ev('DcPage.send({t:"sig",mode:"manual",v:' + JSON.stringify(Object.assign({ coolant: 90, oil: 95, gLong: 0, gLat: 0, torque: 0 }, v)) + '})');
        const shot = () => b.ev('document.getElementById("cluster").toDataURL("image/png")');
        const save = async (name) => { const f = path.join(ROOT, 'preview', 'design-center', name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.from((await shot()).split(',')[1], 'base64')); };
        emu = new WebSocket('ws://127.0.0.1:' + (PORT + 1) + '/ws');
        await new Promise((r) => { emu.onopen = r; });
        const set = (k, v) => emu.send(JSON.stringify({ t: 'set', k: k, v: v }));
        await b.ev('DcPage.setGuides(false)');
        set('show', false); await until(async () => (await mine()).length === 0, 15000, 'a clean start');
        for (const k of Object.keys(LOOKS)) {
            if (process.env.LOOK && process.env.LOOK !== k) continue;
            await check(LOOKS[k].title + ': draws, moves, stays above y 646, with the middle open and closed', async () => {
                set('theme', k); set('open', true); set('show', true); await wait(1500);
                const good = async () => { await until(async () => (await mine()).length === 5, 20000, 'layers'); await wait(1500); const bad = (await mine()).filter((q) => q.state === 'error' || q.y + q.h > 646); if (bad.length) throw new Error(JSON.stringify(bad) + ' ' + await b.ev('document.getElementById("fxerr").textContent')); };
                await sig({ rpm: 800, speed: 0, gear: 'P' }); await good(); await save(k + '-parked.png');
                await sig({ rpm: 4200, speed: 100, gear: 'D4' }); await wait(2500); await save(k + '-driving.png');
                const a = await shot(); await until(async () => a !== await shot(), 5000, 'it to move');
                await sig({ rpm: 7600, speed: 190, gear: 'D5' }); await wait(2500); await save(k + '-red.png');
                set('open', false); await wait(1500); await sig({ rpm: 4200, speed: 100, gear: 'D4' }); await good(); await save(k + '-closed.png');
                set('show', false); await until(async () => (await mine()).length === 0, 15000, 'layers down');
            });
        }
    } finally {
        if (emu) try { emu.close(); } catch (e) { /* gone */ }
        if (b) await b.close();
        stop(srv);
    }
    done();
})().catch((e) => { console.log('FAIL ' + (e && e.stack || e)); process.exit(1); });
