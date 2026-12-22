'use strict';
/* node tools/design-center/test/fx.test.js
 * The page's drawing maths (web/design-center/fx.js): animation playback, blend presets, where a quad lands, text layout,
 * and the car guides (stack.js). */
const { check, done, ROOT, path } = require('./helpers');
const Fx = require(path.join(ROOT, 'web', 'design-center', 'fx.js'));
const S = require(path.join(ROOT, 'web', 'design-center', 'stack.js'));

const near = (a, b, e) => Math.abs(a - b) <= (e || 1e-6);
const anim = (t, v, width, o) => Object.assign({ t, v, width: width || 1, loop: 0, step: false }, o || {});

(async () => {
    await check('animations play from their keys: linear, held after the last key, before the first key the first', async () => {
        const a = anim([100, 300], [10, 30]);
        if (Fx.evalAnim(a, 0)[0] !== 10 || !near(Fx.evalAnim(a, 200)[0], 20) || Fx.evalAnim(a, 5000)[0] !== 30) throw new Error('linear');
        const v3 = anim([0, 100], [0, 0, 0, 10, 20, 30], 3);
        const r = Fx.evalAnim(v3, 50);
        if (r.length !== 3 || !near(r[0], 5) || !near(r[2], 15)) throw new Error('vec3');
    });
    await check('animations: loop starts again at the first key, step holds the earlier key', async () => {
        const a = anim([0, 500, 1000], [0, 100, 0], 1, { loop: 1 });
        if (!near(Fx.evalAnim(a, 250)[0], 50) || !near(Fx.evalAnim(a, 1250)[0], 50) || !near(Fx.evalAnim(a, 1500)[0], 100)) throw new Error('loop');
        const s = anim([0, 100, 200], [0, 1, 2], 1, { step: true });
        if (Fx.evalAnim(s, 99)[0] !== 0 || Fx.evalAnim(s, 100)[0] !== 1 || Fx.evalAnim(s, 150)[0] !== 1 || Fx.evalAnim(s, 999)[0] !== 2) throw new Error('step');
        if (!Fx.animActive(a, 99999) || Fx.animActive(anim([0, 10], [0, 1]), 11) || !Fx.animActive(anim([0, 10], [0, 1]), 5)) throw new Error('active');
    });
    await check('blend presets: alpha, add, none, premultiplied, max, min, subtract; custom factors and a colour mask', async () => {
        const B = Fx.blendState;
        const al = B({ blend: 'alpha' });
        if (!al.on || al.rgb[0] !== 'src_alpha' || al.rgb[1] !== 'one_minus_src_alpha' || al.rgb[2] !== 'add') throw new Error('alpha');
        const ad = B({ blend: 'add' });
        if (ad.rgb[0] !== 'src_alpha' || ad.rgb[1] !== 'one') throw new Error('add');
        if (B({ blend: 'none' }).on) throw new Error('none');
        const pm = B({ blend: 'premultiplied' });
        if (pm.rgb[0] !== 'one' || pm.rgb[1] !== 'one_minus_src_alpha') throw new Error('premultiplied');
        if (B({ blend: 'max' }).rgb[2] !== 'max' || B({ blend: 'min' }).rgb[2] !== 'min' || B({ blend: 'subtract' }).rgb[2] !== 'reverse_subtract') throw new Error('ops');
        const c = B({ blend: 'add', blend_src: 'one', blend_dst_alpha: 'zero', blend_op: 'subtract', color_mask: 'rb' });
        if (c.rgb[0] !== 'one' || c.rgb[1] !== 'one' || c.rgb[2] !== 'subtract' || c.a[1] !== 'zero' || c.mask.g || c.mask.a || !c.mask.r || !c.mask.b) throw new Error(JSON.stringify(c));
        if (B({}).mask.r !== true || B({ color_mask: 'none' }).mask.r) throw new Error('mask defaults');
    });
    await check('placement: a rect maps to the target; a turn is clockwise about the pivot; the pivot defaults to the centre', async () => {
        const m = Fx.placement({ x: 100, y: 50, w: 40, h: 20 });
        let p = Fx.apply(m, 0, 0); if (p[0] !== 100 || p[1] !== 50) throw new Error('top-left');
        p = Fx.apply(m, 40, 20); if (p[0] !== 140 || p[1] !== 70) throw new Error('bottom-right');
        /* a needle: pivot at its bottom centre, turned 90 degrees clockwise, the tip (top centre) goes right */
        const n = Fx.placement({ x: 500, y: 100, w: 10, h: 100, px: 5, py: 100, rotate: 90 });
        const tip = Fx.apply(n, 5, 0);
        if (!near(tip[0], 605) || !near(tip[1], 200)) throw new Error('tip ' + tip);
        const pivot = Fx.apply(n, 5, 100); if (!near(pivot[0], 505) || !near(pivot[1], 200)) throw new Error('pivot stays ' + pivot);
        /* an animated rotate replaces the layer's own, an animated translate moves it, a scale about the centre */
        const e = Fx.placement({ x: 0, y: 0, w: 100, h: 100, rotate: 45 }, { rotate: 0, tx: 7, ty: -3, sx: 2, sy: 2 });
        const q = Fx.apply(e, 0, 0); if (!near(q[0], -50 + 7) || !near(q[1], -50 - 3)) throw new Error('scaled ' + q);
    });
    await check('u_mvp: a_position (0,1) is the rect\'s top-left (v_uv 0,0) and (1,0) its bottom-right, in clip space', async () => {
        const W = 1920, H = 720, m = Fx.placement({ x: 960, y: 360, w: 960, h: 360 });
        const M = Fx.effectMvp(m, 960, 360, W, H);
        const mul = (ax, ay) => [M[0] * ax + M[4] * ay + M[12], M[1] * ax + M[5] * ay + M[13]];
        let c = mul(0, 1); if (!near(c[0], 0) || !near(c[1], 0)) throw new Error('top-left ' + c);
        c = mul(1, 0); if (!near(c[0], 1) || !near(c[1], -1)) throw new Error('bottom-right ' + c);
        c = mul(0, 0); if (!near(c[0], 0) || !near(c[1], -1)) throw new Error('bottom-left ' + c);
        const L = Fx.localMvp(m, W, H), at = (x, y) => [L[0] * x + L[4] * y + L[12], L[1] * x + L[5] * y + L[13]];
        c = at(0, 0); if (!near(c[0], 0) || !near(c[1], 0)) throw new Error('local origin ' + c);
    });
    await check('text layout: scaled to the size, whole pixels, kerning and spacing between characters, aligned, cut at the rect', async () => {
        const font = { line: 10, glyphs: { 65: [0, 0, 8, 10, 0, 0, 10], 66: [8, 0, 8, 10, 1, 0, 10], 32: [0, 0, 0, 0, 0, 0, 5] }, kerning: { '65,66': -2 } };
        const atlas = { w: 16, h: 10 };
        const t = Fx.layoutText(font, atlas, 'AB', { size: 20, spacing: 3, w: 200, h: 20, align: 'left', max: 64 });
        /* A at 0 (advance 20), then kerning -4 and spacing 3: B at 19 + its left 2 */
        if (t.quads.length !== 2 || t.quads[0].x !== 0 || t.quads[0].w !== 16 || t.quads[1].x !== 21) throw new Error(JSON.stringify(t.quads.map((q) => q.x)));
        if (!near(t.width, 20 - 4 + 3 + 20)) throw new Error('width ' + t.width);
        const r = Fx.layoutText(font, atlas, 'AB', { size: 20, spacing: 0, w: 100, h: 20, align: 'right', max: 64 });
        if (r.quads[1].x + r.quads[1].w > 100 + 1e-6 || r.quads[0].x < 100 - r.width - 1) throw new Error('right ' + JSON.stringify(r.quads));
        const c = Fx.layoutText(font, atlas, 'A', { size: 10, spacing: 0, w: 100, h: 10, align: 'center', max: 64 });
        if (c.quads[0].x !== 45) throw new Error('centre ' + c.quads[0].x);
        const cut = Fx.layoutText(font, atlas, 'AA', { size: 10, spacing: 0, w: 14, h: 10, align: 'left', max: 64 });
        if (cut.quads.length !== 2 || !near(cut.quads[1].w, 4) || !near(cut.quads[1].u1, 4 / 16)) throw new Error('cut ' + JSON.stringify(cut.quads[1]));
        const lim = Fx.layoutText(font, atlas, 'AAAA', { size: 10, spacing: 0, w: 100, h: 10, align: 'left', max: 2 });
        if (lim.quads.length !== 2 || lim.glyphs !== 4) throw new Error('max');
        const sp = Fx.layoutText(font, atlas, 'A A?', { size: 10, spacing: 0, w: 100, h: 10, align: 'left', max: 64 });
        if (sp.quads.length !== 2 || sp.quads[1].x !== 15 || !near(sp.width, 10 + 5 + 10 + 5)) throw new Error('space ' + sp.quads[1].x + ' ' + sp.width);
    });
    await check('car guides: the bottom strip, the gear letter, the lamps and the camera as measured; a rect that touches one says which', async () => {
        const by = {}; S.GUIDES.forEach((g) => { by[g.id] = g; });
        if (by.bottom.y !== 646 || by.bottom.y + by.bottom.h !== 720 || by.bottom.w !== 1920) throw new Error('bottom');
        if (by.gear.x !== 1380 || by.gear.x + by.gear.w !== 1460 || by.gear.y !== 656 || by.gear.y + by.gear.h !== 720) throw new Error('gear');
        if (by.belt.x !== 587 || by.belt.x + by.belt.w !== 626 || by.belt.y !== 663 || by.belt.y + by.belt.h !== 700) throw new Error('belt');
        if (S.guideHits({ x: 0, y: 0, w: 1920, h: 645 }).join() !== 'park,camera') throw new Error('a theme above 646 meets only the PARK lamp and the camera');
        if (S.guideHits({ x: 1406, y: 342, w: 191, h: 77 }).length) throw new Error('the old gear box is free to use');
        if (S.guideHits({ x: 100, y: 100, w: 300, h: 300 }).length) throw new Error('clear');
        if (S.guideHits({ x: 600, y: 640, w: 10, h: 40 }).join() !== 'bottom,belt') throw new Error('belt ' + S.guideHits({ x: 600, y: 640, w: 10, h: 40 }));
    });
    done();
})();
