/* stack.js - the Design Center's stacking and clipping rules, shared by the page and its tests (Node). As the
 * cluster renderer documents them: classes bottom to top, then z, then the newer layer on top; only shown layers draw.
 * The HUD shows only a window of its 800 x 480 picture; the cluster's layers stop at y 646. */
(function (root) {
    'use strict';
    var CLASSES = ['ambient', 'content', 'overlay', 'alert'];
    var HUD_WINDOW = { x: 120, y: 100, w: 570, h: 278 };
    var PANEL_BOTTOM = 646;
    /* the owner's G80 M3, measured on the car: what a cluster theme must keep clear (target pixels, x and y from the
     * top-left; the gear box and the belt lamp are the car's own and are drawn over a theme) */
    var GUIDES = [
        { id: 'bottom', label: 'BMW bottom strip: keep clear (y 646 and below)', x: 0, y: 646, w: 1920, h: 74 },
        { id: 'gear', label: 'Gear box (x 1406-1597, y 342-419)', x: 1406, y: 342, w: 191, h: 77 },
        { id: 'belt', label: 'Belt lamp (x 587-626, y 663-700)', x: 587, y: 663, w: 39, h: 37 }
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
    function panelClip(r) { return cut(r, { x: -1e6, y: -1e6, w: 2e6, h: 1e6 + PANEL_BOTTOM }); }

    /** the guides a rect on the cluster overlaps (their ids) */
    function guideHits(r) { return GUIDES.filter(function (g) { return !!cut(r, g); }).map(function (g) { return g.id; }); }

    var api = { GUIDES: GUIDES, guideHits: guideHits, order: order, hudVisible: hudVisible, panelClip: panelClip, HUD_WINDOW: HUD_WINDOW, PANEL_BOTTOM: PANEL_BOTTOM, CLASSES: CLASSES };
    if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.DcStack = api;
})(this);
