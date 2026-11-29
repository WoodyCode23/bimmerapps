'use strict';
/* node tools/design-center/test/testcard.test.js
 * The test card makes its layers on the HUD and the cluster, and its moving bars update at 10, 20 and 30 a second. */
const os = require('os');
const { check, done, start, stop, path } = require('./helpers');
const { ClusterService } = require('../cluster-service');

const sock = process.platform === 'win32' ? '\\\\.\\pipe\\dc-card-' + process.pid : path.join(os.tmpdir(), 'dc-card-' + process.pid + '.sock');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
    const svc = new ClusterService({ path: sock });
    await svc.listen();
    const layers = {}, writes = [];
    svc.on('layer', (l) => { layers[l.id] = l; });
    svc.on('pixels', (id) => writes.push({ id, at: Date.now() }));
    const card = start(['tools/design-center/testcard.js', sock]);
    try {
        await check('the test card\'s layers: on the HUD a card and bars at 10, 20 and 30; on the cluster a card and a bar at 30', async () => {
            await wait(2500);
            const ls = Object.keys(layers).map((k) => layers[k]).filter((l) => l.client === 'testcard');
            const sig = (t) => ls.filter((l) => l.target === t).map((l) => l.fps).sort((a, b) => a - b).join(',');
            if (sig('hud') !== '0,10,20,30') throw new Error('hud: ' + sig('hud') + '\n' + card.out);
            if (sig('panel') !== '0,30') throw new Error('panel: ' + sig('panel'));
        });
        await check('the bars write about 30, 60 and 90 times in 3 s (within 10 %)', async () => {
            const hudBars = Object.keys(layers).map((k) => layers[k]).filter((l) => l.client === 'testcard' && l.target === 'hud' && l.fps > 0);
            if (hudBars.length !== 3) throw new Error(hudBars.length + ' bars on the HUD, not 3');
            const t0 = Date.now();
            await wait(3000);
            hudBars.forEach((l) => {
                const n = writes.filter((w) => w.id === l.id && w.at >= t0 && w.at < t0 + 3000).length, want = l.fps * 3;
                if (Math.abs(n - want) > want * 0.1) throw new Error('bar at ' + l.fps + ': ' + n + ' writes in 3 s');
            });
        });
    } finally {
        stop(card);
        await svc.close();
    }
    done();
})();
