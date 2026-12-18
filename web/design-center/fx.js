/* fx.js - the Design Center page's pure drawing maths, shared by the page and its tests (Node): how the renderer plays
 * an animation from its keys, what a blend preset means, where a quad lands (its matrix), and how a text layer lays a
 * string out. No WebGL here; gl.js draws with these. */
(function (root) {
    'use strict';

    /* ---------------- animations ---------------- */

    /**
     * The values of animation a (t: ms, v: flat values, width, loop, step) ms after it started: linear between keys,
     * or the earlier key's values with step; before the first key the first, after the last the last (held), or from
     * the first key again with loop.
     */
    function evalAnim(a, ms) {
        var n = a.t.length, w = a.width, last = a.t[n - 1], T = ms, out = [], i, k;
        if (a.loop && last > 0) T = ms % last;
        if (T <= a.t[0] || n === 1) { for (i = 0; i < w; i++) out.push(a.v[i]); return out; }
        if (T >= last) { for (i = 0; i < w; i++) out.push(a.v[(n - 1) * w + i]); return out; }
        k = 0;
        while (k + 2 < n && a.t[k + 1] <= T) k++;
        var f = a.step ? 0 : (T - a.t[k]) / (a.t[k + 1] - a.t[k]);
        for (i = 0; i < w; i++) out.push(a.v[k * w + i] + (a.v[(k + 1) * w + i] - a.v[k * w + i]) * f);
        return out;
    }

    /** true while an animation still moves at ms (a looping one always; a held one stops at its last key) */
    function animActive(a, ms) { return a.t.length > 1 && (!!a.loop || ms < a.t[a.t.length - 1]); }

    /* ---------------- blending ---------------- */

    var PRESETS = {
        alpha: { rgb: ['src_alpha', 'one_minus_src_alpha', 'add'], a: ['one', 'one_minus_src_alpha', 'add'] },
        add: { rgb: ['src_alpha', 'one', 'add'], a: ['zero', 'one', 'add'] },
        premultiplied: { rgb: ['one', 'one_minus_src_alpha', 'add'], a: ['one', 'one_minus_src_alpha', 'add'] },
        max: { rgb: ['one', 'one', 'max'], a: ['one', 'one', 'max'] },
        min: { rgb: ['one', 'one', 'min'], a: ['one', 'one', 'min'] },
        subtract: { rgb: ['src_alpha', 'one', 'reverse_subtract'], a: ['zero', 'one', 'add'] }
    };
    /**
     * A layer's look (blend preset, custom factors and operations, colour mask) as { on, rgb: [src, dst, op],
     * a: [src, dst, op], mask: { r, g, b, a } }; on false: written over (blend none).
     */
    function blendState(look) {
        look = look || {};
        var name = look.blend || 'alpha', mask = look.color_mask === undefined ? 'rgba' : String(look.color_mask);
        var m = { r: mask.indexOf('r') >= 0, g: mask.indexOf('g') >= 0, b: mask.indexOf('b') >= 0, a: mask.indexOf('a') >= 0 };
        if (name === 'none') return { on: false, mask: m };
        var p = PRESETS[name] || PRESETS.alpha;
        var s = { on: true, rgb: p.rgb.slice(), a: p.a.slice(), mask: m };
        if (look.blend_src) s.rgb[0] = look.blend_src;
        if (look.blend_dst) s.rgb[1] = look.blend_dst;
        if (look.blend_op) s.rgb[2] = look.blend_op;
        if (look.blend_src_alpha) s.a[0] = look.blend_src_alpha;
        if (look.blend_dst_alpha) s.a[1] = look.blend_dst_alpha;
        if (look.blend_op_alpha) s.a[2] = look.blend_op_alpha;
        return s;
    }

    /* ---------------- where a quad lands ---------------- */

    /**
     * The layer's rect as the renderer draws it: an affine [a, b, c, d, e, f] taking a point in the rect (pixels from
     * its top-left) to the target's pixels: scale about the pivot, turn clockwise about it, then the rect's place plus
     * an animated translate. l: x y w h rotate sx sy px py; eff (optional): rotate, sx, sy, tx, ty from animations.
     */
    function placement(l, eff) {
        eff = eff || {};
        var w = l.w, h = l.h, px = l.px === undefined ? w / 2 : l.px, py = l.py === undefined ? h / 2 : l.py;
        var rot = (eff.rotate === undefined ? (l.rotate || 0) : eff.rotate) * Math.PI / 180;
        var sx = eff.sx === undefined ? (l.sx === undefined ? 1 : l.sx) : eff.sx, sy = eff.sy === undefined ? (l.sy === undefined ? 1 : l.sy) : eff.sy;
        var c = Math.cos(rot), s = Math.sin(rot);
        /* p' = R * S * (p - pivot) + pivot + (x, y) + t */
        var a = c * sx, b = s * sx, cc = -s * sy, d = c * sy;
        var e = (l.x + px + (eff.tx || 0)) - (a * px + cc * py), f = (l.y + py + (eff.ty || 0)) - (b * px + d * py);
        return [a, b, cc, d, e, f];
    }
    function apply(m, x, y) { return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]; }

    /**
     * u_mvp for an effect quad: a_position (0..1, y up: y 1 is the quad's top, where v_uv is 0) to clip space of a
     * target W x H pixels, y down. Column-major, as GLSL takes it.
     */
    function effectMvp(m, w, h, W, H) {
        /* local = (ax * w, (1 - ay) * h); target px = m * local; clip = (px / W * 2 - 1, 1 - py / H * 2) */
        var kx = 2 / W, ky = -2 / H;
        var A = m[0] * w, B = m[1] * w, C = -m[2] * h, D = -m[3] * h, E = m[2] * h + m[4], F = m[3] * h + m[5];
        return [A * kx, B * ky, 0, 0, C * kx, D * ky, 0, 0, 0, 0, 1, 0, E * kx - 1, F * ky + 1, 0, 1];
    }
    /** the same for geometry given in the rect's own pixels (text glyphs, image quads): local px to clip */
    function localMvp(m, W, H) {
        var kx = 2 / W, ky = -2 / H;
        return [m[0] * kx, m[1] * ky, 0, 0, m[2] * kx, m[3] * ky, 0, 0, 0, 0, 1, 0, m[4] * kx - 1, m[5] * ky + 1, 0, 1];
    }

    /* ---------------- text ---------------- */

    /**
     * One line of text as the renderer lays it out: the font scaled to size (0: the layer's height), each glyph's
     * top-left on whole pixels, kerning and spacing between characters (none after the last), aligned in the rect by
     * whole pixels, cut at the rect's edges (the atlas box with them), at most `max` glyphs. font: { line, glyphs:
     * { code: [x, y, w, h, left, top, advance] }, kerning: { 'a,b': n } }, atlas { w, h }. Returns { quads: [{ x, y, w,
     * h, u0, v0, u1, v1 }] in the rect's pixels, width, glyphs: the count it would draw }.
     */
    function layoutText(font, atlas, text, o) {
        var size = o.size > 0 ? o.size : o.h, s = size / font.line, spacing = o.spacing || 0, max = o.max || 64;
        var chars = Array.from(String(text)), items = [], pen = 0, prev = -1, space = font.glyphs[32], i, code, g;
        for (i = 0; i < chars.length; i++) {
            code = chars[i].codePointAt(0); g = font.glyphs[code];
            if (prev >= 0) {
                var kk = font.kerning[prev + ',' + code];
                if (kk && g && font.glyphs[prev]) pen += kk * s;
                pen += spacing;
            }
            if (g) { items.push({ g: g, at: pen }); pen += g[6] * s; }
            else if (space) pen += space[6] * s;
            prev = code;
        }
        var width = pen, x0 = o.align === 'center' ? Math.round((o.w - width) / 2) : o.align === 'right' ? Math.round(o.w - width) : 0;
        var quads = [], count = 0;
        for (i = 0; i < items.length; i++) {
            g = items[i].g;
            if (!(g[2] > 0 && g[3] > 0)) continue;
            count++;
            if (count > max) continue;
            var qx = Math.round(x0 + items[i].at + g[4] * s), qy = Math.round(g[5] * s), qw = g[2] * s, qh = g[3] * s;
            var u0 = g[0] / atlas.w, v0 = g[1] / atlas.h, u1 = (g[0] + g[2]) / atlas.w, v1 = (g[1] + g[3]) / atlas.h;
            /* cut at the rect */
            var cx0 = Math.max(qx, 0), cy0 = Math.max(qy, 0), cx1 = Math.min(qx + qw, o.w), cy1 = Math.min(qy + qh, o.h);
            if (!(cx1 > cx0 && cy1 > cy0)) continue;
            var fu0 = (cx0 - qx) / qw, fu1 = (cx1 - qx) / qw, fv0 = (cy0 - qy) / qh, fv1 = (cy1 - qy) / qh;
            quads.push({ x: cx0, y: cy0, w: cx1 - cx0, h: cy1 - cy0, u0: u0 + (u1 - u0) * fu0, u1: u0 + (u1 - u0) * fu1, v0: v0 + (v1 - v0) * fv0, v1: v0 + (v1 - v0) * fv1 });
        }
        return { quads: quads, width: width, glyphs: count };
    }

    var api = { evalAnim: evalAnim, animActive: animActive, blendState: blendState, placement: placement, apply: apply, effectMvp: effectMvp, localMvp: localMvp, layoutText: layoutText, PRESETS: PRESETS };
    if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.DcFx = api;
})(this);
