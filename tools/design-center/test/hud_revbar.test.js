'use strict';
/* node tools/design-center/test/hud_revbar.test.js
 * HUD's rev bar drawn by the cluster (apps/woodr_hud/revfx.js) under the Design Center, in headless Edge: with the
 * engine running the app puts one effect layer on the HUD, its shader compiles, the bar is drawn and grows with the
 * revs, and it costs messages, not pixels. The picture is saved to preview/design-center/hud-revbar.png.
 * Skipped where no Edge is installed. */
const { ROOT, start, stop, check, done, edgePath, browser, fs, path } = require('./helpers');

const PORT = 8194;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => { const end = Date.now() + (ms || 5000); while (Date.now() < end) { const v = await fn(); if (v) return v; await wait(100); } throw new Error('timed out: ' + (what || 'condition')); };

(async () => {
    if (!edgePath()) { console.log('skip: no Edge or Chrome installed'); console.log('all ok'); process.exit(0); }
    const srv = start(['tools/design-center/server.js', '--app', 'woodr_screenlab', '--hud', 'woodr_hud', '--port', String(PORT)]);
    let b = null;
    try {
        b = await browser('http://127.0.0.1:' + PORT + '/', { debugPort: 9359, width: 1600, height: 1000 });
        await until(async () => /woodr_hud running/.test(String(await b.ev('document.getElementById("apps") ? document.getElementById("apps").innerText : ""'))), 240000, 'the HUD app to run');
        const layers = async () => JSON.parse(await b.ev('JSON.stringify(Object.keys(DcPage.layers()).map(function(k){var l=DcPage.layers()[k].l;return {id:k,kind:l.kind,target:l.target,x:l.x,y:l.y,w:l.w,h:l.h,state:l.state};}))'));
        const fx = async () => (await layers()).filter((l) => /^woodr_hud:/.test(l.id) && l.kind === 'effect' && l.target === 'hud');
        const sig = (rpm) => b.ev('DcPage.send({t:"sig",mode:"manual",v:{rpm:' + rpm + ',speed:60,gear:"D3",coolant:90,oil:95,gLong:0,gLat:0,torque:0}})');
        /* lit pixels of the band inside the bar's layer: [white-ish, red-ish] */
        const lit = async (l) => JSON.parse(await b.ev('(function(){var d=document.getElementById("hud").getContext("2d").getImageData(' + l.x + ',' + (l.y + 18) + ',' + l.w + ',10).data,w=0,r=0;for(var i=0;i<d.length;i+=4){if(d[i]>180&&d[i+1]>180&&d[i+2]>180)w++;else if(d[i]>180&&d[i+1]<90)r++;}return JSON.stringify([w,r]);})()'));
        let bar = null;

        await check('engine running: one effect layer on the HUD, its shader compiled, no banner', async () => {
            await sig(3000);
            bar = (await until(async () => { const l = await fx(); return l.length ? l : null; }, 20000, 'the effect layer'))[0];
            await wait(1500);
            const l = await fx();
            if (l.length !== 1) throw new Error(l.length + ' effect layers');
            if (l[0].state === 'error') throw new Error('shader error: ' + await b.ev('document.getElementById("fxerr").textContent'));
            if (await b.ev('document.getElementById("fxbanner").hidden') !== true) throw new Error('banner: ' + await b.ev('document.getElementById("fxbanner").textContent'));
            if ((await layers()).some((q) => /^woodr_hud:/.test(q.id) && q.kind === 'image' && q.target === 'hud' && q.y === bar.y && q.w === bar.w)) throw new Error('the picture bar is up as well');
        });

        let low = null;
        await check('the bar is drawn: white up to the revs, none of it red at 3000', async () => {
            low = await lit(bar);
            if (!(low[0] > 300)) throw new Error('no white band: ' + JSON.stringify(low));
            if (low[1] > 20) throw new Error('red at 3000 rpm: ' + JSON.stringify(low));
            const shot = await b.ev('document.getElementById("hud").toDataURL("image/png")');
            const out = path.join(ROOT, 'preview', 'design-center', 'hud-revbar-3000.png');
            fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, Buffer.from(String(shot).split(',')[1], 'base64'));
        });

        await check('more revs: the band is longer and its end is red; the picture is saved', async () => {
            await sig(6600); await wait(1500);
            const high = await lit(bar);
            if (!(high[0] > low[0] * 1.3)) throw new Error('not longer: ' + JSON.stringify([low, high]));
            if (!(high[1] > 30)) throw new Error('no red: ' + JSON.stringify(high));
            const shot = await b.ev('document.getElementById("hud").toDataURL("image/png")');
            fs.writeFileSync(path.join(ROOT, 'preview', 'design-center', 'hud-revbar.png'), Buffer.from(String(shot).split(',')[1], 'base64'));
        });
    } catch (e) { await check('run', async () => { throw e; }); } finally { if (b) { try { await b.close(); } catch (e) { /* gone */ } } stop(srv); }
    done();
})();
