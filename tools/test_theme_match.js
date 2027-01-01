'use strict';
/* The HUD and the cabin light follow the Cluster app's theme. Run: npx -y node@8.16.2 tools/test_theme_match.js */
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const A = path.join(__dirname, '..', 'apps');
const { Match } = require(A + '/woodr_cluster/match'), { Follow, PALETTES } = require(A + '/woodr_hud/palette');
const { ThemeLight, PRESETS } = require(A + '/woodr_ambient/themelight'), { Light } = require(A + '/woodr_ambient/light');
const { LOOKS } = require(A + '/woodr_cluster/looks');
const strip = require(A + '/woodr_hud/strip'), { Canvas } = require('../kit/runtime/canvas');
let failed = 0; const t = (n, f) => { try { f(); console.log('ok ' + n); } catch (e) { failed++; console.log('FAIL ' + n + '\n  ' + e.stack); } };
const MENU = 'statusMenuAmbientePanoramicRoofInteriorLighting', CMENU = MENU.replace('status', 'control');
const BRI = 'statusBrightnessValueBrightnessOffsetAmbientePanoramicRoofInteriorLighting';
const log = { info() {}, warn() {} };

t('every theme has its HUD colours and its cabin colour', () => {
    ['space'].concat(Object.keys(LOOKS)).forEach((k) => { assert(PALETTES[k], k); assert(PRESETS[k] >= 1 && PRESETS[k] <= 12, k); });
});
t('the cluster says it once, then every 5 s; off once', () => {
    const w = [], m = new Match({ write: (f, o) => { w.push(o); } });
    for (let i = 0; i < 11; i++) m.tick(1000 * i, true, 'volcano', 'all');
    assert.strictEqual(w.length, 3); assert.deepStrictEqual(w[0], { on: true, theme: 'volcano', hud: true, light: true });
    m.tick(11000, true, 'volcano', 'hud'); assert.strictEqual(w.pop().light, false);
    const n = w.length; for (let i = 0; i < 20; i++) m.tick(12000 + 1000 * i, false, 'volcano', 'all');
    assert.strictEqual(w.length, n + 1); assert.strictEqual(w.pop().on, false);
});
t('the HUD follows, survives a missed look, goes back when the cluster is gone', () => {
    let o = { on: true, hud: true, theme: 'space' }; const f = new Follow(() => o);
    assert.strictEqual(f.look().id, 'space'); o = null; assert(f.look()); f.look(); f.look(); assert.strictEqual(f.look(), null);
    ['starter', 'constructor'].forEach((k) => { o = { on: true, hud: true, theme: k }; assert.strictEqual(f.look(), null); });
});
t('the red and yellow zones are the same in every theme (picture bar)', () => {
    const draw = (p) => { const c = new Canvas(546, 30); strip.drawBar(c, 546, 30, 530, { yellow: 5500, red: 6300 }, p); const i = (22 * 546 + 430) * 4, j = (22 * 546 + 500) * 4; return [].slice.call(c.d, i, i + 3).concat([].slice.call(c.d, j, j + 3)).join(); };
    const plain = draw(null); Object.keys(PALETTES).forEach((k) => assert.strictEqual(draw(PALETTES[k]), plain, k));
});

/* a car: takes writes, reports them back */
function rig(file, menu, clusterFirst) {
    const r = { c: clusterFirst || null, writes: [], busy: false, now: 1e6 };
    const light = r.light = new Light({ log, signals: {} });
    r.report = () => {
        const n = Number(/(\d+)$/.exec(r.menu)[1]);
        light.state.raw = { [MENU]: r.menu, [BRI]: r.bri }; light.state.seen++;
        if (light.held) { if (n === light.held.n && !light.inEffect) { light.base = light.held.base; light.inEffect = true; light.resumed = n; light.state.own = light.base.own || null; } light.held = null; }
        if (n <= 12) { light.state.slot = n; if (!light.inEffect) light.state.own = n; }
    };
    light._queue = (q) => { r.writes.push(q); if (/^FARB/.test(q[CMENU])) r.menu = q[CMENU]; const b = q[BRI.replace('status', 'control')]; if (b !== 255) r.bri = b; };
    light.proxy = {}; r.menu = menu; r.bri = 128;
    r.theme = new ThemeLight({ light, log, file, read: () => r.c, busy: () => r.busy });
    r.report();
    r.run = (s) => { for (let i = 0; i < s; i++) { r.now += 1000; r.theme.tick(r.now); r.report(); } };
    return r;
}
const on = (theme) => ({ on: true, hud: true, light: true, theme });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-')), file = path.join(dir, 'own.json');
const fresh = () => { try { fs.unlinkSync(file); } catch (e) { /* none */ } };
t('theme on, changed, off: one write each, your colour back', () => {
    fresh(); const r = rig(file, 'FARBAUSWAHL_12', on('space'));
    r.run(20); assert.strictEqual(r.menu, 'FARBAUSWAHL_5'); assert.strictEqual(r.writes.length, 1);
    r.c = on('volcano'); r.run(20); assert.strictEqual(r.menu, 'FARBAUSWAHL_3'); assert.strictEqual(r.writes.length, 2);
    r.c = { on: false }; r.run(20); assert.strictEqual(r.menu, 'FARBAUSWAHL_12'); assert.strictEqual(r.writes.length, 3); assert(!fs.existsSync(file));
});
t('a menu that follows the driving mode is put back too', () => {
    fresh(); const r = rig(file, 'FARBAUSWAHL_14', on('volcano')); r.run(5); r.c = { on: false }; r.run(5); assert.strictEqual(r.menu, 'FARBAUSWAHL_14');
});
t('switched off with a theme on: the next start still knows your colour', () => {
    fresh(); const a = rig(file, 'FARBAUSWAHL_12', on('volcano')); a.run(5); assert(fs.existsSync(file));
    const b = rig(file, a.menu, null); b.run(20); assert.strictEqual(b.writes.length, 0, 'waits for the cluster');
    b.c = on('volcano'); b.run(5); assert.strictEqual(b.writes.length, 0);
    b.c = { on: false }; b.run(3); assert.strictEqual(b.menu, 'FARBAUSWAHL_12');
    fresh(); const c = rig(file, 'FARBAUSWAHL_12', on('volcano')); c.run(5);
    const d = rig(file, c.menu, null); d.run(70); assert.strictEqual(d.menu, 'FARBAUSWAHL_12', 'the cluster never came');
    fresh(); const e = rig(file, 'FARBAUSWAHL_12', on('volcano')); e.run(5);
    const f = rig(file, 'FARBAUSWAHL_10', null); f.run(70); assert.strictEqual(f.menu, 'FARBAUSWAHL_10', 'changed meanwhile: left alone'); assert(!fs.existsSync(file));
});
t('a colour you choose wins until the next theme', () => {
    fresh(); let r = rig(file, 'FARBAUSWAHL_12', on('space')); r.run(20);
    r.menu = 'FARBAUSWAHL_10'; r.report(); r.run(20); assert.strictEqual(r.menu, 'FARBAUSWAHL_10', 'BMW menu');
    r.c = on('volcano'); r.run(3); assert.strictEqual(r.menu, 'FARBAUSWAHL_3'); r.c = { on: false }; r.run(3); assert.strictEqual(r.menu, 'FARBAUSWAHL_10');
    fresh(); r = rig(file, 'FARBAUSWAHL_12', on('space')); r.run(5); r.light.preset(8); r.report(); r.run(20); assert.strictEqual(r.menu, 'FARBAUSWAHL_8', 'this app');
});
t('rev-follow goes first, then the theme again at your brightness', () => {
    fresh(); const r = rig(file, 'FARBAUSWAHL_12', on('space')); r.run(5);
    r.busy = true; r.light.temp(3, 254, 'rev'); r.report(); r.run(20); assert.strictEqual(r.menu, 'FARBAUSWAHL_3');
    r.busy = false; r.theme.rest('below'); r.report(); r.run(20); assert.strictEqual(r.menu, 'FARBAUSWAHL_5'); assert.strictEqual(r.bri, 128);
    r.c = { on: false }; r.run(3); assert.strictEqual(r.menu, 'FARBAUSWAHL_12'); assert.strictEqual(r.bri, 128);
});
t('light.js itself: a report after a restart resumes the effect (the rig above copies this)', () => {
    let cb; const l = new Light({ log, signals: { watch: (i, n, h) => { cb = h.statusAmbientLightInteriorColour; return Promise.resolve({ proxy: {} }); } } });
    l.held = { n: 3, base: { own: 12, raw: {} } }; l.start(); cb({ [MENU]: 'FARBAUSWAHL_3' });
    assert(l.inEffect); assert.strictEqual(l.resumed, 3); assert.strictEqual(l.state.own, 12);
});
fresh(); fs.rmdirSync(dir);
console.log(failed ? failed + ' failed' : 'all ok'); process.exit(failed ? 1 : 0);
