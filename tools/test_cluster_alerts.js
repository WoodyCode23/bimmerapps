'use strict';
/* apps/woodr_cluster/alerts.js: BMW's messages stay readable; anything unknown leaves their place open. */
const assert = require('assert'); const { Alerts, listed, LINGER_MS, WINDOW } = require('../apps/woodr_cluster/alerts');
let failed = 0; const t = (n, f) => { try { f(); console.log('ok ' + n); } catch (e) { failed++; console.log('FAIL ' + n + '\n     ' + e.message); } };
const m = (a, b, c) => ({ numberCheckControlMessage1: a, numberCheckControlMessage2: b, numberCheckControlMessage3: c });
const mk = () => { const s = { calls: [] }; s.cr = { cutout: (g, r) => s.calls.push(r ? 'open' : 'shut') }; s.a = new Alerts({ log: { info() {}, warn() {} }, cr: () => s.cr }); return s; };
t('the list: empty places, messages, not available, nonsense', () => {
    assert.deepStrictEqual(listed(m(0, 65534, 0)), []); assert.deepStrictEqual(listed(m(275, 65534, 12)), [275, 12]);
    [m(65535, 65535, 65535), {}, null, 5, 'x', m('a', undefined, NaN)].forEach((v) => assert.strictEqual(listed(v), null, JSON.stringify(v)));
});
t('not heard: open from the start; empty: shut after a moment; a message: open at once; gone: shut again', () => {
    const s = mk(); s.a.tick(1000); assert.deepStrictEqual(s.calls, ['open']);
    s.a.feed(m(0, 0, 0), 2000); s.a.tick(2000 + LINGER_MS); assert.deepStrictEqual(s.calls, ['open', 'shut']);
    s.a.feed(m(44, 0, 0), 9000); assert.strictEqual(s.calls[2], 'open'); s.a.tick(900000); assert.strictEqual(s.calls.length, 3, 'open as long as it is listed');
    s.a.feed(m(0, 0, 0), 900100); assert.strictEqual(s.calls.length, 3); s.a.tick(900100 + LINGER_MS); assert.strictEqual(s.calls[3], 'shut');
});
t('the signal goes away or makes no sense: open', () => { [null, {}, m(65535, 65535, 65535)].forEach((v) => { const s = mk(); s.a.feed(m(0, 0, 0), 0); s.a.tick(LINGER_MS); s.a.feed(v, 9000); assert.deepStrictEqual(s.calls, ['open', 'shut', 'open']); }); });
t('another theme (a new connection) gets the window too; a theme off: nothing is sent', () => {
    const s = mk(); s.a.feed(m(7, 0, 0), 0); const two = []; s.cr = { cutout: (g, r) => two.push(r) }; s.a.tick(300); assert.deepStrictEqual(two, [WINDOW]);
    s.cr = null; s.a.tick(600); assert.strictEqual(two.length, 1);
});
console.log(failed ? 'FAILED: ' + failed : 'all ok'); process.exit(failed ? 1 : 0);
