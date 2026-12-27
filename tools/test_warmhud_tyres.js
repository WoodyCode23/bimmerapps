'use strict';
/* apps/woodr_warmhud/hud.js: the tyre switch works at any moment of the drive. */
const assert = require('assert'), path = require('path'), fs = require('fs'), os = require('os'), Module = require('module');
const ROOT = path.join(__dirname, '..');
process.env.WOODY_SHM = fs.mkdtempSync(path.join(os.tmpdir(), 'warm-'));
const load = Module._resolveFilename;
Module._resolveFilename = function (r) { const a = [].slice.call(arguments); if (/^\.\/kit\//.test(r)) a[0] = path.join(ROOT, 'kit/runtime', r.slice(6)); return load.apply(this, a); };
const { WarmHud } = require(path.join(ROOT, 'apps/woodr_warmhud/hud'));
let failed = 0, now = 1e9; Date.now = () => now;
const t = (name, fn) => { try { fn(); console.log('ok ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + e.message); } };
function make(set) {
    const s = Object.assign({ hud: true, tyres: true, readyAt: 90, trans: true, transReady: 70, tyreReady: 25, hideWhenReady: '30', pressureWarn: '0' }, set);
    const h = new WarmHud({ settings: { get: (k) => s[k] }, log: { info: () => {}, warn: () => {} } }, 'x');
    h.cr = { image: () => 1, set: () => {}, pixels: () => true, drop: () => {}, close: () => {} }; h.claim = { hold: () => {} };
    const go = (secs, d) => { for (let i = 0; i < secs; i++) { now += 1000; h.update(Object.assign({ engineOn: true, coolant: 90, units: {} }, d)); } };
    return { h: h, s: s, go: go };
}
const WARM = { oil: 95, trans: 80, tyres: { minT: 10, minCorner: 'FLH' } }, HOT = { oil: 95, trans: 80, tyres: { minT: 30, minCorner: 'FLH' } }, COLD = { oil: 40, trans: 30, tyres: { minT: 10, minCorner: 'FLH' } };
t('oil and gearbox warm, tyres cold: the tyre stage shows', () => { const a = make(); a.go(3, COLD); a.go(3, WARM); assert.strictEqual(a.h.phase, 'tyres'); assert(a.h.layer); });
t('switched off in the tyre stage: gone at once', () => { const a = make(); a.go(3, COLD); a.go(3, WARM); a.s.tyres = false; a.go(1, WARM); assert.strictEqual(a.h.phase, 'done'); assert(!a.h.layer); });
t('switched back on: shows again', () => { const a = make(); a.go(3, COLD); a.go(3, WARM); a.s.tyres = false; a.go(5, WARM); a.s.tyres = true; a.go(1, WARM); assert.strictEqual(a.h.phase, 'tyres'); assert(a.h.layer); a.go(20, WARM); assert.strictEqual(a.h.phase, 'tyres'); });
t('switched on after the warm-up finished, tyres warm: a look, then off', () => { const a = make({ tyres: false }); a.go(3, COLD); a.go(60, HOT); assert.strictEqual(a.h.phase, 'done'); a.s.tyres = true; a.go(2, HOT); assert.strictEqual(a.h.phase, 'tyres'); assert(a.h.layer); a.go(60, HOT); assert.strictEqual(a.h.phase, 'done'); assert(!a.h.layer); });
t('off from the start: never a tyre stage', () => { const a = make({ tyres: false }); a.go(3, COLD); a.go(3, WARM); assert.strictEqual(a.h.phase, 'ready'); a.go(60, WARM); assert(!a.h.layer); });
t('switched off while the oil is cold: the oil stays', () => { const a = make(); a.go(3, COLD); a.s.tyres = false; a.go(2, COLD); assert.strictEqual(a.h.phase, 'oil'); assert(a.h.layer); });
t('paused: nothing shows; resumed: as before', () => { const a = make(); a.go(3, COLD); a.h.user = 'hide'; a.go(2, COLD); assert(!a.h.layer); a.h.user = null; a.go(2, COLD); assert(a.h.layer); });
console.log(failed ? 'FAILED: ' + failed : 'all ok'); process.exit(failed ? 1 : 0);
