'use strict';
/* node tools/design-center/test/car.test.js
 * The car around the layers (web/design-center/car.js), the shared drive (drive.js) and the cluster's restart. */
const { check, done } = require('./helpers');
const os = require('os'), path = require('path');
const Car = require('../../../web/design-center/car.js');
const Drive = require('../drive');
const { ClusterService } = require('../cluster-service');

const L = (o) => Object.assign({ target: 'panel', visible: 1, state: 'shown', opacity: 1, x: 0, y: 0, w: 100, h: 100 }, o);
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((what || '') + ' ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); };

(async () => {
    await check('the three layers tried on the car do here what they did there', () => {
        eq(Car.judge([L({ x: 660, y: 260, w: 600, h: 200 })]), { stock: true, gear: false }, 'a card');
        eq(Car.judge([L({ w: 1920, h: 646 })]), { stock: false, gear: false }, 'the panel down to y 646');
        eq(Car.judge([L({ w: 1920, h: 720 })]), { stock: false, gear: true }, 'the whole panel');
    });
    await check('hidden, waiting, see-through and HUD layers do nothing to the car; a scaled layer counts as drawn', () => {
        eq(Car.judge([L({ w: 1920, h: 720, visible: 0 }), L({ w: 1920, h: 720, state: 'waiting' }), L({ w: 1920, h: 720, opacity: 0 }), L({ w: 1920, h: 720, target: 'hud' })]), { stock: true, gear: false });
        eq(Car.judge([L({ w: 480, h: 180, sx: 4, sy: 4, px: 0, py: 0 })]), { stock: false, gear: true });
    });
    await check('a dial passes through its marks and moves steadily between them', () => {
        [Car.MPH, Car.RPM].forEach((dial) => dial.forEach((m) => { const p = Car.at(dial, m[0]); eq([p.x, p.y, p.nx, p.ny].map(Math.round), m.slice(1)); }));
        for (let v = 0; v < 8000; v += 50) { const a = Car.at(Car.RPM, v), b = Car.at(Car.RPM, v + 50), d = Math.hypot(a.x - b.x, a.y - b.y); if (d < 2 || d > 14) throw new Error('a jump of ' + d + ' at ' + v); }
    });
    await check('the drive: in range, parked only when stopped, up through the gears, the same every time', () => {
        const gears = new Set();
        for (let t = 0; t < Drive.LOOP_S; t += 0.05) {
            const d = Drive.at(t);
            if (d.rpm < 800 || d.rpm > 7200 || d.speed < 0 || d.speed > 200) throw new Error(t + ' ' + JSON.stringify(d));
            if (d.gear === 'P' && d.speed > 0) throw new Error('P while moving at ' + t);
            gears.add(d.gear);
        }
        if (!gears.has('D1') || !gears.has('D4')) throw new Error('gears ' + Array.from(gears));
        eq(Drive.at(12.3), Drive.at(12.3 + Drive.LOOP_S));
    });
    await check('a cluster restart: away at once, back by itself, and a second one meanwhile changes nothing', async () => {
        const svc = new ClusterService({ path: path.join(os.tmpdir(), 'none') }), seen = [];
        svc.on('cluster', (e) => seen.push(e.away));
        svc.restart(60); svc.restart(5000);
        eq(svc._targetState('panel'), 'waiting');
        await new Promise((r) => setTimeout(r, 150));
        eq(seen, [true, false]); eq(svc._targetState('panel'), 'idle');
    });
    done();
})();
