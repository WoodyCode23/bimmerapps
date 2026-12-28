'use strict';
/* node tools/design-center/test/cluster_protocol.test.js
 * The pure protocol checks of the stand-in: animation keys, eased curves sampled into linear keys, shader scanning,
 * render state, glyph tables. */
const { check, done } = require('./helpers');
const P = require('../cluster-protocol');

const throws = (fn, re) => { try { fn(); } catch (e) { if (!re || re.test(e.message)) return; throw new Error('wrong error: ' + e.message); } throw new Error('did not throw'); };
const near = (a, b, e) => Math.abs(a - b) <= (e || 1e-6);

(async () => {
    await check('keys: t:v[,v,v,v] pairs parse; bad ones are refused with the renderer\'s wording', async () => {
        const a = P.parseKeys('0:0 250:90.5 500:-10');
        if (a.width !== 1 || a.t.join() !== '0,250,500' || a.v.join() !== '0,90.5,-10') throw new Error(JSON.stringify(a));
        const b = P.parseKeys('0:1,2,3 100:4,5,6');
        if (b.width !== 3 || b.v.length !== 6) throw new Error('vec3 keys');
        ['', '0:', 'x:1', '5:1 5:2', '5:1 4:2', '0:1,2 10:3', '0:1,2,3,4,5', '0:1e999', '0:abc'].forEach((s) => throws(() => P.parseKeys(s), /^keys are t:v/));
        let many = ''; for (let i = 0; i < 257; i++) many += i + ':0 ';
        throws(() => P.parseKeys(many), /^keys are t:v/);
        many = ''; for (let i = 0; i < 256; i++) many += i + ':0 ';
        if (P.parseKeys(many).t.length !== 256) throw new Error('256 keys are allowed');
    });
    await check('curves: linear and step are kept; ease_in, ease_out, ease_in_out and smooth are sampled into linear keys', async () => {
        const k = P.parseKeys('0:0 1000:100');
        if (P.sampleCurve('linear', k) !== k || P.sampleCurve('step', k) !== k) throw new Error('linear/step changed');
        const e = P.sampleCurve('ease_in', k);
        if (e.t.length !== 17 || e.t[0] !== 0 || e.t[16] !== 1000) throw new Error('ease_in keys ' + e.t.length);
        if (!near(e.v[8], 100 * 0.125) || !near(e.v[16], 100)) throw new Error('ease_in values ' + e.v[8]);
        const o = P.sampleCurve('ease_out', k);
        if (!near(o.v[8], 100 * (1 - 0.125))) throw new Error('ease_out ' + o.v[8]);
        const io = P.sampleCurve('ease_in_out', k);
        if (!near(io.v[8], 50) || !near(io.v[4], 100 * 4 * 0.25 * 0.25 * 0.25)) throw new Error('ease_in_out ' + io.v[4]);
        const s = P.sampleCurve('smooth', P.parseKeys('0:0 500:100 1000:0'));
        if (s.t.length !== 33 || !near(s.v[16], 100) || !near(s.v[32], 0)) throw new Error('smooth ' + s.t.length + ' ' + s.v[16]);
        /* times are ascending and at least 1 ms apart */
        const tight = P.sampleCurve('ease_in', P.parseKeys('0:0 3:9'));
        if (tight.t.join() !== '0,1,2,3') throw new Error('short segment ' + tight.t.join());
        /* at most 1,024 keys in all */
        let big = ''; for (let i = 0; i < 200; i++) big += (i * 100) + ':' + (i % 7) + ' ';
        const sampled = P.sampleCurve('smooth', P.parseKeys(big));
        if (sampled.t.length > 1024) throw new Error(sampled.t.length + ' keys');
        for (let i = 1; i < sampled.t.length; i++) if (sampled.t[i] <= sampled.t[i - 1]) throw new Error('keys not ascending at ' + i);
        throws(() => P.sampleCurve('smooth', P.parseKeys('0:-3.4e38 10:3.4e38 20:-3.4e38')), /^the curve leaves the numbers a key holds/);
    });
    await check('animation widths: rotate 1, translate and scale 3, uniform 1, 3 or 4', async () => {
        if (P.animationError('effect', 'rotate', 1) || P.animationError('effect', 'translate', 3) || P.animationError('effect', 'uniform', 4)) throw new Error('good ones refused');
        if (!/rotate takes 1/.test(P.animationError('effect', 'rotate', 3))) throw new Error('rotate 3');
        if (!/take 3 values/.test(P.animationError('effect', 'scale', 1))) throw new Error('scale 1');
        if (!/1, 3 or 4/.test(P.animationError('effect', 'uniform', 2))) throw new Error('uniform 2');
    });
    await check('shader scan: version, uniforms with types and array sizes, comments ignored', async () => {
        const s = P.scanShader('#version 100\nprecision mediump float;\nuniform sampler2D u_a; uniform highp vec4 u_text[2];\n// uniform float u_no;\n/* uniform float u_no2; */ uniform float u_x, u_y;\nvarying vec2 v_uv; void main(){}');
        if (s.version !== 100 || s.uniforms.u_a.type !== 'sampler2D' || s.uniforms.u_text.type !== 'vec4' || s.uniforms.u_text.count !== 2 || !s.uniforms.u_text.array) throw new Error(JSON.stringify(s));
        if (s.uniforms.u_no || s.uniforms.u_no2 || !s.uniforms.u_x || !s.uniforms.u_y || s.uniforms.u_y.array) throw new Error('comments or lists ' + JSON.stringify(Object.keys(s.uniforms)));
        if (P.scanShader('#version 300 es\nprecision highp float; out vec4 o; void main(){}').version !== 300) throw new Error('300 es');
        if (P.scanShader('precision mediump float; void main(){}').version !== 100) throw new Error('no #version is 1.00');
        if (!P.scanShader('#version 120\nvoid main(){}').error) throw new Error('#version 120 should be refused');
        if (!P.scanShader('#version 300\nvoid main(){}').error) throw new Error('#version 300 without es should be refused');
    });
    await check('render state: presets, custom factors, colour mask; bad names and blend none with factors are refused', async () => {
        let r = P.applyLook(P.DEFAULT_LOOK, { blend: 'add' });
        if (r.look.blend !== 'add' || r.look.color_mask !== 'rgba') throw new Error('add');
        r = P.applyLook(r.look, { blend_src: 'one', blend_dst: 'one_minus_src_alpha', color_mask: 'rgb' });
        if (r.look.blend_src !== 'one' || r.look.color_mask !== 'rgb' || r.look.blend !== 'add') throw new Error('custom');
        r = P.applyLook(r.look, { blend: 'premultiplied' });
        if (r.look.blend_src !== undefined || r.look.blend !== 'premultiplied') throw new Error('a preset clears the custom factors');
        if (!P.applyLook(P.DEFAULT_LOOK, { blend: 'screen' }).error) throw new Error('bad preset');
        if (!P.applyLook(P.DEFAULT_LOOK, { blend_src: 'src_color' }).error) throw new Error('bad factor');
        if (!P.applyLook(P.DEFAULT_LOOK, { blend_op: 'multiply' }).error) throw new Error('bad op');
        if (!P.applyLook(P.DEFAULT_LOOK, { color_mask: 'rr' }).error || !P.applyLook(P.DEFAULT_LOOK, { color_mask: 'x' }).error) throw new Error('bad mask');
        if (P.applyLook(P.DEFAULT_LOOK, { color_mask: 'none' }).error) throw new Error('mask none');
        if (!P.applyLook(P.DEFAULT_LOOK, { blend: 'none', blend_src: 'one' }).error) throw new Error('none with factors');
    });
    await check('fonts: glyph tables and kerning are checked as the renderer does', async () => {
        const g = P.parseGlyphs('65:0,0,8,8,0,0,9 66:8,0,8,8,0,0,9', 16, 8);
        if (g.size !== 2 || g.get(65)[6] !== 9) throw new Error('glyphs');
        throws(() => P.parseGlyphs('65:0,0,8,8,0,0,9 65:8,0,8,8,0,0,9', 16, 8), /glyph 65 comes twice/);
        throws(() => P.parseGlyphs('65:10,0,8,8,0,0,9', 16, 8), /glyph 65: its box is outside the atlas/);
        throws(() => P.parseGlyphs('65:0,0,8,8,0,0,3000', 16, 8), /advance/);
        const k = P.parseKerning('65,66:-2', g);
        if (k.get('65,66') !== -2) throw new Error('kerning');
        throws(() => P.parseKerning('65,67:-2', g), /kerning 65,67: a glyph the font lacks/);
        if (P.textError('a'.repeat(1025)) !== 'text is at most 1024 bytes of UTF-8' || P.textError('\ud800') !== 'text is not UTF-8' || P.textError('ok é')) throw new Error('strings');
    });
    done();
})();
