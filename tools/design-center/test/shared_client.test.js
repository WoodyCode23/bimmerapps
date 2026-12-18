'use strict';
/* node tools/design-center/test/shared_client.test.js
 * The shared cluster-render client and text helper (kit/runtime): present, with their licence headers, loadable. */
const { ROOT, check, done, path, fs } = require('./helpers');

(async () => {
    const dir = path.join(ROOT, 'kit', 'runtime');
    await check('the shared client and text helper keep their licence headers', async () => {
        const c = fs.readFileSync(path.join(dir, 'cluster_render_client.js'), 'utf8'), t = fs.readFileSync(path.join(dir, 'cluster_render_text.js'), 'utf8');
        if (c.indexOf('SPDX-License-Identifier: MPL-2.0') < 0 || c.indexOf('Robert Nisipeanu') < 0) throw new Error('client header');
        if (t.indexOf('SPDX-License-Identifier: GPL-3.0-or-later') < 0 || t.indexOf('Robert Nisipeanu') < 0) throw new Error('text header');
    });
    await check('the shared client has what a custom cluster uses: effect, asset, bind, animate, value, link, text, cutout', async () => {
        const { ClusterRender } = require(path.join(dir, 'cluster_render_client.js'));
        const cr = new ClusterRender('t', 'x');
        ['effect', 'asset', 'bind', 'uniform', 'animate', 'stop', 'value', 'setValue', 'link', 'font', 'text', 'setText', 'cutout'].forEach((m) => { if (typeof cr[m] !== 'function') throw new Error('no ' + m); });
        const { Font, Text } = require(path.join(dir, 'cluster_render_text.js'));
        if (typeof Font.fromGrid !== 'function' || typeof Text !== 'function') throw new Error('text helper');
    });
    done();
})();
