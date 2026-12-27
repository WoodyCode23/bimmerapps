'use strict';
/* apps/woodr_hud/rpmfast.js: the display data's revs are used only when they are the same revs and come faster. */
const assert = require('assert');
const { RpmFast } = require('../apps/woodr_hud/rpmfast');
let failed = 0;
const t = (name, fn) => { try { fn(); console.log('ok ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + e.message); } };
/* ms of drive with the revs going up and down slowly; fastMs / slowMs apart, raw = f(rpm) */
function run(fastMs, slowMs, raw, ms) {
    const r = new RpmFast({ info: () => {} }), rpm = (x) => Math.round(2500 + 1000 * Math.sin(x / 3000));
    let x;
    for (x = 1000000; x < 1000000 + ms; x++) { if (x % slowMs === 0) r.slow(rpm(x), x); if (fastMs && x % fastMs === 7 % fastMs) r.fast(raw(rpm(x)), x); }
    return { r: r, now: x, want: rpm(x) };
}
t('the same revs, faster: used, and right', () => { const a = run(40, 120, (v) => v, 40000), g = a.r.get(a.now); assert(a.r.using); assert(Math.abs(g.rpm - a.want) < 60); });
t('a quarter-rpm scale is found', () => { const a = run(40, 120, (v) => v * 4, 40000); assert.strictEqual(a.r.scale, 0.25); assert(a.r.using); assert(Math.abs(a.r.get(a.now).rpm - a.want) < 60); });
t('the same revs, no faster: the usual signal stays', () => { const a = run(120, 120, (v) => v, 40000); assert(!a.r.using); });
t('something else in the field is never used', () => { const a = run(40, 120, (v) => 9000 - v, 40000); assert(!a.r.using); });
t('no display data at all: the usual signal', () => { const a = run(0, 120, null, 20000); assert(Math.abs(a.r.get(a.now).rpm - a.want) < 60); });
t('gone quiet: back to the usual signal at once', () => { const a = run(40, 120, (v) => v, 40000); a.r.slow(4000, a.now + 1000); assert.strictEqual(a.r.get(a.now + 1001).rpm, 4000); });
t('parted from the usual signal: dropped', () => { const a = run(40, 120, (v) => v, 40000); let x = a.now; for (let i = 0; i < 40; i++) { x += 40; if (i % 3 === 0) a.r.slow(2500 + (i % 2), x); a.r.fast(5000 + i, x); } assert(!a.r.using); });
/* speed every 40 ms, revs every 90; ratio by gear */
function drive(ms, k, kmh) {
    const r = new RpmFast({ info: () => {} }); let worst = 0, sum = 0, n = 0, plain = 0;
    for (let x = 1; x < ms; x++) {
        if (x % 40 === 0) r.speed(kmh(x), x); if (x % 90 === 0) r.slow(kmh(x) * k(x), x);
        if (x > 1500 && x % 10 === 0) { const e = Math.abs(r.get(x).rpm - kmh(x) * k(x)); worst = Math.max(worst, e); sum += e; plain += Math.abs(r.usual - kmh(x) * k(x)); n++; }
    }
    return { r: r, worst: worst, mean: sum / n, plain: plain / n };
}
t('in gear, the road speed fills in: well under the error of the reports alone', () => { const a = drive(8000, () => 60, (x) => 40 + x * 0.008); assert(a.r.ratio() > 0); assert(a.mean < a.plain * 0.65, a.mean + ' ' + a.plain); });
t('a shift: never worse than the reports alone by more than a little', () => { const a = drive(8000, (x) => (x < 4000 ? 70 : x < 4250 ? 70 - (x - 4000) * 0.08 : 50), (x) => 50 + x * 0.006); assert(a.mean < a.plain * 1.02, a.mean + ' ' + a.plain); assert(a.r.ratio() > 0, 'locked again in the new gear'); });
t('standing, revving: only the reports count', () => { const r = new RpmFast({ info: () => {} }); for (let i = 0; i < 20; i++) { r.speed(0, i * 90); r.slow(900 + i * 100, i * 90 + 1); } assert.strictEqual(r.ratio(), 0); assert.strictEqual(r.get(1712).rpm, 2800); });
console.log(failed ? 'FAILED: ' + failed : 'all ok'); process.exit(failed ? 1 : 0);
