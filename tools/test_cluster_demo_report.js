'use strict';
const assert = require('assert'); let failed = 0; const t = (n, f) => { try { f(); console.log('ok ' + n); } catch (e) { failed++; console.log('FAIL ' + n + '\n     ' + e.message); } };
const { Demo, at } = require('../apps/woodr_cluster/demo'), { clean } = require('../apps/woodr_dashcam/contreport');
t('the demo loop: stays in range and reaches the redline', () => { let top = 0; for (let i = 0; i < 32000; i += 50) { const v = at(i); assert(v.rpm >= 700 && v.rpm <= 7800 && v.speed >= 0 && v.speed <= 200, JSON.stringify(v)); top = Math.max(top, v.rpm); } assert(top > 7400); });
t('only parked; out of P, moving, silent or 10 minutes: off', () => {
    const mk = () => { const s = { on: true, n: 0 }; s.d = new Demo({ on: () => s.on, off: () => { s.on = false; }, draw: () => { s.n++; } }); return s; };
    let s = mk(); assert(!s.d.tick(1) && !s.on, 'nothing known yet: off');
    s = mk(); s.d.real({ speed: 0, stage: 'P' }, 1000); assert(s.d.tick(1100) && s.n === 1); s.d.real({ speed: 3 }, 1200); assert(!s.d.tick(1300) && !s.on);
    s = mk(); s.d.real({ speed: 0, stage: 'P' }, 1000); s.d.tick(1100); s.d.real({ speed: 0, stage: 'R' }, 1200); assert(!s.d.tick(1300) && !s.on);
    s = mk(); s.d.real({ speed: 0, stage: 'P' }, 1000); assert(s.d.tick(2000)); assert(!s.d.tick(17000) && !s.on);
    s = mk(); for (let n = 1000; n < 700000; n += 1000) { s.d.real({ speed: 0, stage: 'P' }, n); s.d.tick(n); } assert(!s.on);
});
t('a made-up report cannot name a path or a wild time', () => {
    const now = 1e12, ok = { state: 'recording', at: now, current: '28.12.2026_01_05_56_Event', since: now - 5000, seconds: 60, last: { name: '28.12.2026_01_04_56_Event', at: now - 65000, seconds: 60 } };
    assert.strictEqual(clean(ok, now).last.name, ok.last.name);
    assert.strictEqual(clean(Object.assign({}, ok, { last: { name: '../../x_Event', at: now, seconds: 1 } }), now).last, null);
    assert.strictEqual(clean(Object.assign({}, ok, { current: '../x' }), now).state, 'waiting'); assert.strictEqual(clean(Object.assign({}, ok, { at: now - 60000 }), now), null);
    assert.strictEqual(clean(Object.assign({}, ok, { last: { name: ok.last.name, at: now, seconds: 1e9 } }), now).last, null);
});
console.log(failed ? 'FAILED: ' + failed : 'all ok'); process.exit(failed ? 1 : 0);
