'use strict';
/* The shader rev bar (apps/woodr_hud/revfx.js): what it sends, and when. Run: npx -y node@8.16.2 tools/test_hud_revfx.js */
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const { Canvas } = require(path.join(ROOT, 'kit/runtime/canvas'));
const { RevFx, BAR_FS } = require(path.join(ROOT, 'apps/woodr_hud/revfx'));
const { barMasks, band } = require(path.join(ROOT, 'apps/woodr_hud/strip'));
let failed = 0;
const t = (name, fn) => { try { fn(); console.log('ok ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e && e.message)); } };
function fake() {
    const calls = [], on = {}; let ref = 0;
    const rec = (op) => function () { calls.push([op].concat([].slice.call(arguments))); return op === 'effect' || op === 'asset' || op === 'animate' ? ++ref : true; };
    const cr = { calls: calls, handlers: on, on: (ev, fn) => { on[ev] = fn; } };
    ['effect', 'asset', 'pixels', 'bind', 'uniform', 'animate', 'stop', 'drop'].forEach((op) => { cr[op] = rec(op); });
    return cr;
}
const log = { info: () => {}, warn: () => {} };
const G = { x: 132, y: 112, w: 546, h: 30 }, Z = { yellow: 5500, red: 6300, shift: 6800 };
const count = (cr, op) => cr.calls.filter((c) => c[0] === op).length;

t('the shader is small and GLSL ES 1.00', () => {
    assert(BAR_FS.indexOf('#version 100') === 0); assert(Buffer.byteLength(BAR_FS) < 4096);
    assert(!/[^\x00-\x7f]/.test(BAR_FS), 'plain ASCII only');
});
t('the masks: numbers in red, ticks in green, the band left empty', () => {
    const m = barMasks(G.w, G.h, Canvas), b = band(G.w, G.h);
    assert.strictEqual(m.length, G.w * G.h * 4);
    let r = 0, g = 0, below = 0;
    for (let y = 0; y < G.h; y++) for (let x = 0; x < G.w; x++) { const i = (y * G.w + x) * 4; if (m[i]) { r++; if (y > b.y0 + 2) below++; } if (m[i + 1]) g++; }
    assert(r > 50, 'numbers drawn'); assert(g >= 7 * 3, 'ticks drawn'); assert.strictEqual(below, 0);
});
t('first show: one layer, one asset sent once, the uniforms', () => {
    const cr = fake(), fx = new RevFx(cr, log, Canvas);
    assert(fx.show(G, 3000, Z, false, 1000));
    assert.strictEqual(count(cr, 'effect'), 1); assert.strictEqual(count(cr, 'asset'), 1); assert.strictEqual(count(cr, 'pixels'), 1);
    const e = cr.calls.find((c) => c[0] === 'effect')[1];
    assert.strictEqual(e.target, 'hud'); assert.strictEqual(e.w, G.w); assert.strictEqual(e.fs, BAR_FS);
    assert(cr.calls.some((c) => c[0] === 'uniform' && c[2] === 'u_zone'));
});
t('nothing is sent while the car reports nothing new', () => {
    const cr = fake(), fx = new RevFx(cr, log, Canvas);
    fx.show(G, 3000, Z, false, 1000);
    const n = cr.calls.length;
    for (let i = 1; i <= 10; i++) fx.show(G, 3000, Z, false, 1000 + i * 33);
    assert.strictEqual(cr.calls.length, n);
});
t('a new report is one animation of u_fill, aimed ahead while the revs climb, never past the shift point', () => {
    const cr = fake(), fx = new RevFx(cr, log, Canvas);
    let now = 1000, rpm = 3000;
    fx.show(G, rpm, Z, false, now);
    for (let i = 0; i < 20; i++) { now += 66; rpm += 150; const n = count(cr, 'animate'); fx.show(G, rpm, Z, false, now); assert.strictEqual(count(cr, 'animate'), n + 1); fx.show(G, rpm, Z, false, now + 33); assert.strictEqual(count(cr, 'animate'), n + 1); }
    const last = cr.calls.filter((c) => c[0] === 'animate').pop()[2];
    assert.strictEqual(last.property, 'uniform'); assert.strictEqual(last.name, 'u_fill');
    const keys = last.keys.split(' ').map((k) => k.split(':').map(Number));
    assert(keys.length <= 12); assert(keys[6][1] > rpm / 7200, 'aimed ahead'); for (let i = 1; i < keys.length; i++) { assert(keys[i][0] > keys[i - 1][0]); assert(keys[i][1] >= keys[i - 1][1] - 1e-4, 'climbs all the way'); }
    for (let i = 0; i < 10; i++) { now += 66; rpm = Math.min(7100, rpm + 400); fx.show(G, rpm, Z, false, now); }
    const k2 = cr.calls.filter((c) => c[0] === 'animate').pop()[2].keys.split(' ').map((k) => Number(k.split(':')[1]));
    k2.forEach((v) => assert(v <= Math.max(rpm, Z.shift) / 7200 + 1e-4));
    assert(Math.abs(fx.at(now + 1000) - k2[k2.length - 1]) < 1e-4, 'it rests on the last key');
});
t('the blink is one looping animation, and one stop', () => {
    const cr = fake(), fx = new RevFx(cr, log, Canvas);
    fx.show(G, 6900, Z, true, 1000);
    for (let i = 1; i < 30; i++) fx.show(G, 6900, Z, true, 1000 + i * 33);
    const blinks = cr.calls.filter((c) => c[0] === 'animate' && c[2].name === 'u_on');
    assert.strictEqual(blinks.length, 1); assert.strictEqual(blinks[0][2].loop, true);
    fx.show(G, 6900, Z, false, 3000);
    assert.strictEqual(count(cr, 'stop'), 1);
});
t('a refusal sets failed, takes the layer down and show() says no', () => {
    const cr = fake(), fx = new RevFx(cr, log, Canvas);
    fx.show(G, 3000, Z, false, 1000);
    cr.handlers.refused('effect', fx.layer, 'shader');
    assert(fx.failed); assert(count(cr, 'drop') >= 1);
    assert.strictEqual(fx.show(G, 3000, Z, false, 2000), false);
});
t('a new place makes a new layer and keeps where the bar was', () => {
    const cr = fake(), fx = new RevFx(cr, log, Canvas);
    fx.show(G, 3600, Z, false, 1000); fx.show(G, 3600, Z, false, 2000);
    const was = fx.at(2000);
    fx.show({ x: 132, y: 126, w: 546, h: 14 }, 3600, Z, false, 2033);
    assert.strictEqual(count(cr, 'effect'), 2); assert.strictEqual(count(cr, 'asset'), 1, 'the slim band has no numbers');
    assert(Math.abs(fx.at(2033) - was) < 1e-6);
});
console.log(failed ? 'FAILED: ' + failed : 'all ok');
process.exit(failed ? 1 : 0);
