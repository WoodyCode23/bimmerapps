'use strict';
/* node tools/design-center/test/page_check.js
 * The page in headless Edge: starts the Design Center with Screen Lab (or DC_APP), turns the engine to 5000 rpm in Manual, presses
 * the wheel's menu button, and saves preview/design-center/page-check.png. Checks the HUD window has light in it and
 * both panes say "uncalibrated". Look at the picture too. */
const { ROOT, start, stop, check, done, fs, path } = require('./helpers');
const { spawn } = require('child_process');
const http = require('http');

const PORT = 8180, DBG = 9346, APP = process.env.DC_APP || 'woodr_screenlab';
const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].filter((p) => fs.existsSync(p))[0];
const get = (u) => new Promise((res, rej) => http.get(u, (r) => { let s = ''; r.on('data', (d) => { s += d; }); r.on('end', () => res(s)); }).on('error', rej));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
    const srv = start(['tools/design-center/server.js', '--app', APP, '--port', String(PORT)]);
    const prof = fs.mkdtempSync(path.join(require('os').tmpdir(), 'dc-edge-'));
    const br = spawn(edge, ['--headless=new', '--no-first-run', '--user-data-dir=' + prof, '--remote-debugging-port=' + DBG, '--window-size=1600,1000', 'about:blank'], { stdio: 'ignore' });
    try {
        await check('the page shows the HUD app\'s light inside the HUD window, and both panes say uncalibrated', async () => {
            let tabs = null;
            for (let i = 0; i < 60 && !tabs; i++) { await wait(250); try { tabs = JSON.parse(await get('http://127.0.0.1:' + DBG + '/json')); } catch (e) { /* not yet */ } }
            const ws = new WebSocket(tabs.filter((t) => t.type === 'page')[0].webSocketDebuggerUrl);
            await new Promise((r) => { ws.onopen = r; });
            let id = 0; const waiting = {};
            ws.onmessage = (m) => { const j = JSON.parse(m.data); if (j.id && waiting[j.id]) { waiting[j.id](j.result || j.error); delete waiting[j.id]; } };
            const send = (method, params) => new Promise((res) => { const n = ++id; waiting[n] = res; ws.send(JSON.stringify({ id: n, method, params: params || {} })); });
            const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); return r.result ? r.result.value : JSON.stringify(r); };
            await send('Page.enable');
            await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
            await send('Page.navigate', { url: 'http://127.0.0.1:' + PORT + '/' });
            const end = Date.now() + 180000;
            while (Date.now() < end && !/woodr_hud running/.test(String(await ev('document.getElementById("apps").innerText')))) await wait(1000);
            await ev('DcPage.send({t:"sig",mode:"manual",v:{rpm:5000,speed:60,gear:"D3",coolant:90,oil:95,gLong:0,gLat:0,torque:300}})');
            await wait(3000);
            await ev('DcPage.send({t:"wheel",b:"menu"})');
            await wait(3000);
            const lit = await ev('(function(){var g=document.getElementById("hud").getContext("2d"),d=g.getImageData(120,100,570,278).data,n=0;for(var i=0;i<d.length;i+=4){if(d[i]+d[i+1]+d[i+2]>420)n++;}return n;})()');
            const labels = await ev('document.querySelectorAll(".uncal").length');
            const layers = await ev('Object.keys(DcPage.layers()).join(" ")');
            const shot = await send('Page.captureScreenshot', { format: 'png' });
            const out = path.join(ROOT, 'preview', 'design-center', 'page-check.png');
            fs.mkdirSync(path.dirname(out), { recursive: true });
            fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
            console.log('     layers: ' + layers + ' | bright pixels in the HUD window: ' + lit + ' | picture: ' + out);
            ws.close();
            if (!(lit > 200)) throw new Error('the HUD window is dark (' + lit + ' bright pixels)');
            if (labels !== 2) throw new Error(labels + ' uncalibrated labels');
        });
    } finally {
        try { br.kill(); } catch (e) { /* gone */ }
        stop(srv);
    }
    done();
})();
