'use strict';
/* node tools/design-center/test/needle.test.js
 * The starter cluster's needle: every animation it sends is one the renderer takes (key times are whole ms). */
const { ROOT, check, done, path } = require('./helpers');
const { Needle, angleOf } = require(path.join(ROOT, 'apps', 'woodr_cluster', 'theme.js'));
const P = require('../cluster-protocol');

(async () => {
    await check('values at uneven times: every animation parses, and the last one goes to the last value', async () => {
        const t0 = process.hrtime(), clock = () => { const d = process.hrtime(t0); return d[0] * 1000 + d[1] / 1e6; }, sent = [];
        const n = new Needle({ animate: (ref, o) => { sent.push(o.keys); return 1; } }, 1, 8000, clock);
        for (let v = 1000; v <= 7000; v += 250) { n.set(v); await new Promise((r) => setTimeout(r, 71 + Math.random() * 40)); }
        await new Promise((r) => setTimeout(r, 150));
        if (sent.length < 15) throw new Error('only ' + sent.length + ' sent');
        const parsed = sent.map((k) => P.parseKeys(k));
        if (Math.abs(parsed[parsed.length - 1].v[1] - angleOf(7000, 8000)) > 0.2) throw new Error('ends at ' + sent[sent.length - 1]);
    });
    done();
})().catch((e) => { console.log('FAIL ' + (e && e.stack || e)); process.exit(1); });
