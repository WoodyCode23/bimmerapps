'use strict';
/* apps/woodr_dashcam/length.js and sound.js, against a microphone file written round and round as on the car */
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const { Length } = require('../apps/woodr_dashcam/length'), { Sound, RING } = require('../apps/woodr_dashcam/sound');
let failed = 0; const t = (n, f) => { try { f(); console.log('ok ' + n); } catch (e) { failed++; console.log('FAIL ' + n + '\n     ' + e.message); } };
const log = { info() {}, warn() {} }, own = () => ({ past: 20, future: 20 });
t('as set: the two numbers, whatever happens', () => { const l = new Length(() => 'set', own, log); l.begin(l.next()); l.ended(null); l.ended(null); assert.deepStrictEqual(l.next(), { past: 20, future: 20 }); });
t('3 minutes, and it stays while the car takes it', () => { const l = new Length(() => '180', own, log); assert.deepStrictEqual(l.next(), { past: 20, future: 160 }); l.begin(l.next()); l.ended(160500); assert.strictEqual(l.next().future, 160); });
t('one early end is forgiven, two in a row step down, to 40 s at the least', () => {
    const l = new Length(() => '180', own, log), go = (ms) => { l.begin(l.next()); l.ended(ms); };
    go(30000); assert.strictEqual(l.next().future, 160); go(160000); go(null); assert.strictEqual(l.next().future, 160); go(null); assert.strictEqual(l.next().future, 100);
    for (let i = 0; i < 12; i++) go(null); assert.deepStrictEqual(l.next(), { past: 20, future: 20 });
});
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snd-')), file = path.join(dir, 'u.pcm'), ring = Buffer.alloc(RING + 1);
let w = 0, total = 0;            /* every sample is its own number, so a hole or a repeat shows */
const smp = (i) => ((i * 7919) % 65521) - 32760;
const write = (n) => { for (let i = 0; i < n; i += 2) { ring.writeInt16LE(smp(total++), w); w = (w + 2) % RING; } fs.writeFileSync(file, ring); };
t('three minutes round the ring: every sample once, in order, over uneven looks', () => {
    write(RING + 12288); let on = true, now = 1e6; const s = new Sound({ file: file, dir: path.join(dir, 'out'), log: log, on: () => on });
    s.tick(now); const from = total;
    for (let i = 0; i < 180; i++) { const step = [1000, 1000, 1500, 700, 3000][i % 5]; now += step; write(Math.round(step * 32 / 4096) * 4096); s.tick(now); }
    const all = Buffer.concat(s.parts.map((p) => p.d)); let k = total - all.length / 2; assert(all.length > 0.98 * Math.min(s.keepBytes, (total - from) * 2), 'got ' + all.length);
    for (let i = 0; i < all.length; i += 2) if (all.readInt16LE(i) !== smp(k++)) throw new Error('wrong sample at ' + i);
    assert(Math.abs(s.cut(now, 120).length - 120 * 32000) < 4); const c = s.cut(now - 10000, 60); assert.strictEqual(c.readInt16LE(c.length - 2), smp(total - 160000 - 1));
    on = false; s.tick(now + 1000); assert.strictEqual(s.parts.length, 0, 'switched off: forgotten');
});
t('no file: nothing recorded, no clip sound', () => { const s = new Sound({ file: path.join(dir, 'none'), dir: dir, log: log, on: () => true }); assert.throws(() => s.tick(1)); assert.strictEqual(s.cut(1, 40), null); });
t('sounds go with their clips; a clear takes all; an unreadable clip folder deletes nothing', () => {
    const out = path.join(dir, 'snd'), a = path.join(dir, 'clips'), k = path.join(dir, 'kept'); [out, a, k, path.join(a, 'A'), path.join(k, 'B')].forEach((d) => fs.mkdirSync(d));
    const s = new Sound({ file: file, dir: out, log: log, on: () => true }), now = Date.now() + 3600000, ls = () => fs.readdirSync(out).sort().join();
    ['A', 'B', 'C'].forEach((n) => fs.writeFileSync(s.file4(n), 'x'));
    assert.strictEqual(s.sweep([path.join(dir, 'nope'), k], now), 0); assert.strictEqual(s.sweep([a, k], Date.now()), 0, 'too new');
    assert.strictEqual(s.sweep([a, k], now), 1); assert.strictEqual(ls(), 'A.wav,B.wav'); assert.strictEqual(s.clear(), 2); assert.strictEqual(ls(), '');
});
console.log(failed ? 'FAILED: ' + failed : 'all ok'); process.exit(failed ? 1 : 0);
