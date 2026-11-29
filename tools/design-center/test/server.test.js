'use strict';
/* node tools/design-center/test/server.test.js
 * The Design Center's server: the HUD app and a centre-screen app together, one page connection. */
const { ROOT, check, done, start, stop, page, fs, path } = require('./helpers');

const PORT = 8190;
const isHud = (l) => l && l.target === 'hud' && l.client === 'woodr_hud';

(async () => {
    const srv = start(['tools/design-center/server.js', '--app', 'woodr_screenlab', '--port', String(PORT)]);
    let a = null, b = null;
    try {
        await check('both apps start', async () => {
            a = await page('ws://127.0.0.1:' + PORT + '/dc', 30000).catch((e) => { throw new Error(e.message + '\n' + srv.out.slice(-800)); });
            await a.wait((m) => m.t === 'apps' && m.apps.length === 2 && m.apps.every((x) => x.status === 'running'), 180000)
                .catch((e) => { throw new Error(e.message + '\n' + JSON.stringify(a.msgs.filter((m) => m.t === 'apps').pop()) + '\n' + srv.out.slice(-800)); });
        });
        await check('the HUD app\'s rev bar appears on the HUD pane with its pixels once the engine turns', async () => {
            a.json({ t: 'sig', mode: 'manual', v: { rpm: 4000, speed: 30, gear: 'D3', coolant: 90, oil: 95, gLong: 0, gLat: 0, torque: 100 } });
            const l = await a.wait((m) => m.t === 'layer' && isHud(m.layer) && m.layer.class === 'overlay', 15000);
            const id = Buffer.from(l.layer.id);
            const end = Date.now() + 5000;
            while (Date.now() < end && !a.bins.some((bin) => bin.readUInt32LE(0) === id.length && bin.slice(4, 4 + id.length).equals(id))) await new Promise((r) => setTimeout(r, 50));
            if (!a.bins.some((bin) => bin.readUInt32LE(0) === id.length && bin.slice(4, 4 + id.length).equals(id))) throw new Error('no pixels for ' + l.layer.id);
        });
        await check('the wheel\'s menu button opens the HUD menu (an alert layer on the HUD)', async () => {
            a.json({ t: 'wheel', b: 'menu' });
            await a.wait((m) => m.t === 'layer' && isHud(m.layer) && m.layer.class === 'alert' && m.layer.visible, 8000);
        });
        await check('a new page gets the whole picture: every current layer and its pixels first', async () => {
            b = await page('ws://127.0.0.1:' + PORT + '/dc', 5000);
            await b.wait((m) => m.t === 'hello', 3000);
            await new Promise((r) => setTimeout(r, 1500));
            const live = a.msgs.filter((m) => m.t === 'layer').reduce((o, m) => { o[m.layer.id] = m.layer; return o; }, {});
            a.msgs.filter((m) => m.t === 'drop').forEach((m) => { delete live[m.id]; });
            const got = b.msgs.filter((m) => m.t === 'layer').map((m) => m.layer.id);
            Object.keys(live).forEach((id) => { if (got.indexOf(id) < 0) throw new Error('missing ' + id); });
            if (!b.bins.length) throw new Error('no pixels');
        });
    } finally {
        if (a) a.close(); if (b) b.close();
        stop(srv);
    }

    /* an app that throws at start: reported, and the HUD app keeps running */
    const crash = path.join(ROOT, 'apps', 'zz_dc_crash');
    await check('one app failing leaves the other running', async () => {
        fs.mkdirSync(crash, { recursive: true });
        fs.writeFileSync(path.join(crash, 'app.json'), JSON.stringify({ id: 'zz_dc_crash', title: 'Crash test', version: '0.0.1', vendor: 'custom', mguHmi: ['ID7'], signals: {}, screens: [{ name: 'MAIN', kind: 'canvas', title: 'x', buttons: [] }], settings: [] }));
        fs.writeFileSync(path.join(crash, 'main.js'), "'use strict';\nthrow new Error('this app throws on purpose');\n");
        const s2 = start(['tools/design-center/server.js', '--app', 'zz_dc_crash', '--port', String(PORT + 10)]);
        let c = null;
        try {
            c = await page('ws://127.0.0.1:' + (PORT + 10) + '/dc', 30000);
            await c.wait((m) => m.t === 'apps' && m.apps.some((x) => x.id === 'woodr_hud' && x.status === 'running') && m.apps.some((x) => x.id === 'zz_dc_crash' && /exited|build-error/.test(x.status)), 180000)
                .catch((e) => { throw new Error(e.message + '\n' + JSON.stringify(c.msgs.filter((m) => m.t === 'apps').pop())); });
        } finally {
            if (c) c.close();
            stop(s2);
            fs.rmSync(crash, { recursive: true, force: true });
            fs.rmSync(path.join(ROOT, 'dist', 'zz_dc_crash'), { recursive: true, force: true });
        }
    });
    done();
})();
