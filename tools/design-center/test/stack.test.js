'use strict';
/* node tools/design-center/test/stack.test.js
 * The page's stacking and clipping rules (web/design-center/stack.js), the same file the browser runs. */
const { check, done } = require('./helpers');
const S = require('../../../web/design-center/stack.js');

const L = (id, o) => Object.assign({ id, target: 'hud', class: 'content', z: 0, seq: 0, visible: 1, state: 'shown' }, o);
const same = (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(JSON.stringify(a) + ' != ' + JSON.stringify(b)); };

(async () => {
    await check('order: class, then z, then the newer on top; only shown layers of the target', () => {
        const list = [
            L('a:1', { class: 'alert', seq: 1 }), L('b:1', { class: 'overlay', z: 7, seq: 2 }), L('a:2', { class: 'overlay', z: 7, seq: 3 }),
            L('b:2', { class: 'content', z: 900, seq: 4 }), L('b:3', { seq: 5, visible: 0, state: 'hidden' }), L('a:3', { seq: 6, state: 'waiting' }),
            L('a:4', { seq: 7, state: 'suspended' }), L('p:1', { target: 'panel', seq: 8 }),
        ];
        same(S.order(list, 'hud').map((l) => l.id), ['b:2', 'b:1', 'a:2', 'a:1']);
        same(S.order(list, 'panel').map((l) => l.id), ['p:1']);
    });
    await check('the HUD window: x 120..690, y 100..378', () => {
        same(S.hudVisible({ x: 0, y: 0, w: 800, h: 480 }), { x: 120, y: 100, w: 570, h: 278 });
        same(S.hudVisible({ x: 0, y: 0, w: 100, h: 90 }), null);
        same(S.hudVisible({ x: 600, y: 300, w: 200, h: 100 }), { x: 600, y: 300, w: 90, h: 78 });
    });
    await check('the cluster panel stops at y 646', () => {
        same(S.panelClip({ x: 0, y: 600, w: 100, h: 100 }), { x: 0, y: 600, w: 100, h: 46 });
        same(S.panelClip({ x: 0, y: 650, w: 100, h: 10 }), null);
        same(S.panelClip({ x: 5, y: 5, w: 10, h: 10 }), { x: 5, y: 5, w: 10, h: 10 });
    });
    done();
})();
