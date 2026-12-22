/* stack.js - the Design Center's stacking and clipping rules, shared by the page and its tests (Node). As the
 * cluster renderer documents them: classes bottom to top, then z, then the newer layer on top; only shown layers draw.
 * The HUD shows only a window of its 800 x 480 picture. The cluster draws a layer anywhere on its 1920 x 720; what goes
 * wrong below y 646 is in car.js. */
(function (root) {
    'use strict';
    var CLASSES = ['ambient', 'content', 'overlay', 'alert'];
    var HUD_WINDOW = { x: 120, y: 100, w: 570, h: 278 };
    var PANEL_BOTTOM = 646;
    /* the owner's G80 M3, measured on the car: what a cluster theme must keep clear (target pixels, x and y from the
     * top-left). The car draws its gear letter and belt lamp over a theme; a theme over the gear letter's window brings
     * up black boxes (car.js). An earlier guide at x 1406-1597, y 342-419 was one of those boxes, not a place to avoid. */
    var GUIDES = [
        { id: 'bottom', label: 'BMW bottom strip: keep clear (y 646 and below)', x: 0, y: 646, w: 1920, h: 74 },
        { id: 'gear', label: 'Gear letter: covering it brings the black boxes', x: 1380, y: 656, w: 80, h: 64 },
        { id: 'belt', label: 'Belt lamp (x 587-626, y 663-700)', x: 587, y: 663, w: 39, h: 37 },
        { id: 'park', label: 'PARK lamp', x: 1840, y: 215, w: 80, h: 36 },
        { id: 'camera', label: 'Behind the driver camera', x: 757, y: 0, w: 434, h: 135 }
    ];

    function above(o, l) {
        var a = CLASSES.indexOf(o['class']), b = CLASSES.indexOf(l['class']);
        return a !== b ? a > b : o.z !== l.z ? o.z > l.z : o.seq > l.seq;
    }
    /** the target's layers that draw, bottom to top */
    function order(layers, target) {
        return layers.filter(function (l) { return l.target === target && l.visible && l.state === 'shown'; })
            .sort(function (p, q) { return above(p, q) ? 1 : above(q, p) ? -1 : 0; });
    }
    function cut(r, c) {
        var x = Math.max(r.x, c.x), y = Math.max(r.y, c.y), x2 = Math.min(r.x + r.w, c.x + c.w), y2 = Math.min(r.y + r.h, c.y + c.h);
        return x2 > x && y2 > y ? { x: x, y: y, w: x2 - x, h: y2 - y } : null;
    }
    function hudVisible(r) { return cut(r, HUD_WINDOW); }

    /** the guides a rect on the cluster overlaps (their ids) */
    function guideHits(r) { return GUIDES.filter(function (g) { return !!cut(r, g); }).map(function (g) { return g.id; }); }

    var api = { GUIDES: GUIDES, guideHits: guideHits, order: order, hudVisible: hudVisible, HUD_WINDOW: HUD_WINDOW, PANEL_BOTTOM: PANEL_BOTTOM, CLASSES: CLASSES };
    if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.DcStack = api;
})(this);
