/* gl.js - the Design Center page's drawing of cluster layers with WebGL: image layers, effect layers (the app's own
 * GLSL ES 1.00 shaders, or 3.00 with WebGL2), text layers, blend presets, colour masks and cut-outs, over the stock
 * picture, in the renderer's stacking order. The animations are played here from their keys, at the display's frame
 * rate. One Pane per target (cluster, HUD). Pure maths: fx.js. */
(function () {
    'use strict';
    var Fx = window.DcFx;

    var DEFAULT_VS = '#version 100\nattribute vec2 a_position;\nuniform mat4 u_mvp;\nvarying vec2 v_uv;\nvoid main() {\n    v_uv = vec2(a_position.x, 1.0 - a_position.y);\n    gl_Position = u_mvp * vec4(a_position, 0.0, 1.0);\n}\n';
    var IMAGE_FS = '#version 100\nprecision mediump float;\nuniform sampler2D u_image;\nuniform float u_opacity;\nvarying vec2 v_uv;\nvoid main() {\n    vec4 c = texture2D(u_image, v_uv);\n    gl_FragColor = vec4(c.rgb, c.a * u_opacity);\n}\n';
    var TEXT_VS100 = '#version 100\nattribute vec2 a_pos;\nattribute vec2 a_uv;\nuniform mat4 u_mvp;\nvarying vec2 v_uv;\nvoid main() { v_uv = a_uv; gl_Position = u_mvp * vec4(a_pos, 0.0, 1.0); }\n';
    var TEXT_FS100 = '#version 100\nprecision mediump float;\nuniform sampler2D u_atlas;\nuniform vec4 u_color;\nuniform float u_sdf;\nvarying vec2 v_uv;\nvoid main() {\n    float t = texture2D(u_atlas, v_uv).r;\n    float cov = u_sdf > 0.0 ? smoothstep(0.42, 0.58, t) : t;\n    gl_FragColor = vec4(u_color.rgb * u_color.a * cov, u_color.a * cov);\n}\n';
    var TEXT_VS300 = '#version 300 es\nin vec2 a_pos;\nin vec2 a_uv;\nuniform mat4 u_mvp;\nout vec2 v_uv;\nvoid main() { v_uv = a_uv; gl_Position = u_mvp * vec4(a_pos, 0.0, 1.0); }\n';
    var TEXT_FS300 = '#version 300 es\nprecision mediump float;\nuniform sampler2D u_atlas;\nuniform vec4 u_color;\nuniform float u_sdf;\nin vec2 v_uv;\nout vec4 o;\nvoid main() {\n    float t = texture(u_atlas, v_uv).r;\n    float w = max(fwidth(t), 0.001);\n    float cov = u_sdf > 0.0 ? smoothstep(0.5 - w, 0.5 + w, t) : t;\n    o = vec4(u_color.rgb * u_color.a * cov, u_color.a * cov);\n}\n';
    var RESERVED = { u_mvp: 1, u_mv: 1, u_m: 1, u_v: 1, u_p: 1, u_normal: 1 };
    var IDENT = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

    function Pane(target, W, H) {
        this.target = target; this.W = W; this.H = H;
        this.canvas = document.createElement('canvas');
        this.canvas.width = W; this.canvas.height = H;
        var o = { alpha: false, stencil: true, antialias: false, preserveDrawingBuffer: true, premultipliedAlpha: false, powerPreference: 'low-power' };
        var gl = this.canvas.getContext('webgl2', o);
        this.gl2 = !!gl;
        if (!gl) gl = this.canvas.getContext('webgl', o) || this.canvas.getContext('experimental-webgl', o);
        this.gl = gl;
        if (!gl) return;
        this.tex = {};                       /* id -> { t, w, h, fmt, bpp, sampling, wu, wv, an, mips } */
        this.progs = {};                     /* source key -> { p, uniforms, error } */
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        this.quad = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
        this.dyn = gl.createBuffer();
        this.dummy = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this.dummy);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        this.image = this.program(IMAGE_FS, DEFAULT_VS);
        this.text = this.gl2 ? this.program(TEXT_FS300, TEXT_VS300, { a_pos: 0, a_uv: 1 }) : this.program(TEXT_FS100, TEXT_VS100, { a_pos: 0, a_uv: 1 });
        this.aniso = gl.getExtension('EXT_texture_filter_anisotropic');
        this.minmax = this.gl2 ? null : gl.getExtension('EXT_blend_minmax');
        this.bgTex = null; this.bgImg = null;
    }

    /* ---------------- programs ---------------- */

    /** compile and link; cached by source. Returns { p, uniforms, error } (error: the compiler's log, else '') */
    Pane.prototype.program = function (fs, vs, attribs) {
        var gl = this.gl, key = fs + '\u0000' + vs;
        if (this.progs[key]) return this.progs[key];
        var res = { p: null, uniforms: [], error: '' };
        this.progs[key] = res;
        var is300 = /^\s*#version\s+300\s+es/m.test(fs);
        if (is300 && !this.gl2) { res.error = 'this shader is GLSL ES 3.00 (#version 300 es) and needs WebGL2, which this browser does not give'; return res; }
        function sh(type, src, what) {
            var s = gl.createShader(type);
            gl.shaderSource(s, src); gl.compileShader(s);
            if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { res.error = (res.error ? res.error + '\n' : '') + what + ': ' + gl.getShaderInfoLog(s); return null; }
            return s;
        }
        var v = sh(gl.VERTEX_SHADER, vs, 'vertex shader'), f = sh(gl.FRAGMENT_SHADER, fs, 'fragment shader');
        if (!v || !f) return res;
        var p = gl.createProgram();
        gl.attachShader(p, v); gl.attachShader(p, f);
        var at = attribs || { a_position: 0 };
        Object.keys(at).forEach(function (n) { gl.bindAttribLocation(p, at[n], n); });
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { res.error = 'link: ' + gl.getProgramInfoLog(p); return res; }
        res.p = p;
        var n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
        for (var i = 0; i < n; i++) {
            var u = gl.getActiveUniform(p, i);
            res.uniforms.push({ name: u.name.replace(/\[0\]$/, ''), glName: u.name, type: u.type, size: u.size, loc: gl.getUniformLocation(p, u.name) });
        }
        return res;
    };

    /* ---------------- textures ---------------- */

    var SAMPLING = {
        nearest: ['NEAREST', 'NEAREST', false], bilinear: ['LINEAR', 'LINEAR', false], nearest_mips: ['NEAREST_MIPMAP_NEAREST', 'NEAREST', true],
        bilinear_mips: ['LINEAR_MIPMAP_NEAREST', 'LINEAR', true], trilinear: ['LINEAR_MIPMAP_LINEAR', 'LINEAR', true],
        min_linear_mag_nearest: ['LINEAR', 'NEAREST', false], min_nearest_mag_linear: ['NEAREST', 'LINEAR', false]
    };
    var WRAP = { clamp: 'CLAMP_TO_EDGE', repeat: 'REPEAT', mirror: 'MIRRORED_REPEAT' };

    /** a texture of w x h for an asset or an image layer; info: { bpp, sampling, wrap_u, wrap_v, anisotropy } */
    Pane.prototype.makeTex = function (id, w, h, info) {
        var gl = this.gl, old = this.tex[id];
        if (old && old.w === w && old.h === h && old.bpp === info.bpp) { old.info = info; this.setSampler(old); return old; }
        if (old) gl.deleteTexture(old.t);
        var fmt = info.bpp === 1 ? gl.LUMINANCE : gl.RGBA;
        var t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, fmt, w, h, 0, fmt, gl.UNSIGNED_BYTE, null);
        var e = { t: t, w: w, h: h, fmt: fmt, bpp: info.bpp, info: info, applied: '', ready: false };
        this.tex[id] = e;
        this.setSampler(e);
        return e;
    };
    Pane.prototype.setSampler = function (e) {
        var gl = this.gl, i = e.info, s = SAMPLING[i.sampling] || SAMPLING.nearest;
        var mips = s[2] && this.gl2;                 /* WebGL1 cannot mipmap a texture that is not a power of two */
        var key = [i.sampling, i.wrap_u, i.wrap_v, i.anisotropy, mips].join();
        if (e.applied === key) return;
        e.applied = key; e.mips = mips;
        gl.bindTexture(gl.TEXTURE_2D, e.t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl[mips ? s[0] : s[0].split('_')[0]]);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl[s[1]]);
        var wu = WRAP[i.wrap_u || 'clamp'], wv = WRAP[i.wrap_v || 'clamp'];
        if (!this.gl2 && !(isPow2(e.w) && isPow2(e.h))) { wu = wv = 'CLAMP_TO_EDGE'; }
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl[wu]);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl[wv]);
        if (this.aniso && i.anisotropy > 1) gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(i.anisotropy, gl.getParameter(this.aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
        if (mips && e.ready) gl.generateMipmap(gl.TEXTURE_2D);
    };
    function isPow2(n) { return n > 0 && (n & (n - 1)) === 0; }

    /** rows packed rect after rect, as the stand-in's pixels event carries them (no rects: the whole texture) */
    Pane.prototype.write = function (id, rects, bytes) {
        var e = this.tex[id], gl = this.gl;
        if (!e) return false;
        gl.bindTexture(gl.TEXTURE_2D, e.t);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        var o = 0, list = rects && rects.length ? rects : [{ x: 0, y: 0, w: e.w, h: e.h }];
        for (var i = 0; i < list.length; i++) {
            var r = list[i], n = r.w * r.h * e.bpp;
            if (o + n > bytes.length) break;
            gl.texSubImage2D(gl.TEXTURE_2D, 0, r.x, r.y, r.w, r.h, e.fmt, gl.UNSIGNED_BYTE, bytes.subarray(o, o + n));
            o += n;
        }
        e.ready = true;
        if (e.mips) gl.generateMipmap(gl.TEXTURE_2D);
        return true;
    };
    Pane.prototype.dropTex = function (id) { var e = this.tex[id]; if (e) { this.gl.deleteTexture(e.t); delete this.tex[id]; } };

    /* ---------------- state ---------------- */

    var GLN = { zero: 'ZERO', one: 'ONE', src_alpha: 'SRC_ALPHA', one_minus_src_alpha: 'ONE_MINUS_SRC_ALPHA', dst_alpha: 'DST_ALPHA', one_minus_dst_alpha: 'ONE_MINUS_DST_ALPHA' };
    Pane.prototype.setBlend = function (look) {
        var gl = this.gl, b = Fx.blendState(look), self = this;
        gl.colorMask(b.mask.r, b.mask.g, b.mask.b, b.mask.a);
        if (!b.on) { gl.disable(gl.BLEND); return; }
        gl.enable(gl.BLEND);
        function op(n) {
            if (n === 'subtract') return gl.FUNC_SUBTRACT;
            if (n === 'reverse_subtract') return gl.FUNC_REVERSE_SUBTRACT;
            if (n === 'min') return self.gl2 ? gl.MIN : (self.minmax ? self.minmax.MIN_EXT : gl.FUNC_ADD);
            if (n === 'max') return self.gl2 ? gl.MAX : (self.minmax ? self.minmax.MAX_EXT : gl.FUNC_ADD);
            return gl.FUNC_ADD;
        }
        gl.blendEquationSeparate(op(b.rgb[2]), op(b.a[2]));
        gl.blendFuncSeparate(gl[GLN[b.rgb[0]]], gl[GLN[b.rgb[1]]], gl[GLN[b.a[0]]], gl[GLN[b.a[1]]]);
    };

    /* ---------------- drawing ---------------- */

    function bindQuad(self) {
        var gl = self.gl;
        gl.bindBuffer(gl.ARRAY_BUFFER, self.quad);
        gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.disableVertexAttribArray(1);
    }

    /** a layer's values for this frame: the layer's own fields with its animations applied */
    function effective(entry, now) {
        var eff = {}, active = false;
        Object.keys(entry.anims).forEach(function (k) {
            var an = entry.anims[k], ms = now - an.start, a = an.a;
            if (Fx.animActive(a, ms)) active = true;
            if (a.property === 'rotate') eff.rotate = Fx.evalAnim(a, ms)[0];
            else if (a.property === 'translate') { var t = Fx.evalAnim(a, ms); eff.tx = t[0]; eff.ty = t[1]; }
            else if (a.property === 'scale') { var s = Fx.evalAnim(a, ms); eff.sx = s[0]; eff.sy = s[1]; }
            else if (a.property === 'uniform') { (eff.u = eff.u || {})[a.name] = Fx.evalAnim(a, ms); }
        });
        eff.active = active;
        return eff;
    }
    function valueNow(val, now) {
        var cur = val.v, keys = Object.keys(val.anims);
        for (var i = 0; i < keys.length; i++) { var an = val.anims[keys[i]]; cur = Fx.evalAnim(an.a, now - an.start); }
        return cur;
    }

    /**
     * Draws the target. m: { order: layer entries bottom to top, values, fonts, assets, cutouts: [rect], bg: Image or
     * null, clipBottom: pixels from the top that layers may cover, or 0, now: ms, onShader(id, ok, log) }.
     * Returns { moving }: true while an animation or a clock is running (the page keeps drawing).
     */
    Pane.prototype.draw = function (m) {
        var gl = this.gl, W = this.W, H = this.H, now = m.now, moving = false, self = this;
        if (!gl) return { moving: false };
        gl.disable(gl.SCISSOR_TEST); gl.disable(gl.STENCIL_TEST); gl.disable(gl.BLEND);
        gl.colorMask(true, true, true, true);
        gl.viewport(0, 0, W, H);
        gl.clearColor(0, 0, 0, 1); gl.clearStencil(0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
        if (m.bg && (m.bg.getContext || (m.bg.complete && m.bg.naturalWidth))) this.drawPicture(m.bg);
        if (m.clipBottom) { gl.enable(gl.SCISSOR_TEST); gl.scissor(0, H - m.clipBottom, W, m.clipBottom); }
        if (m.cutouts && m.cutouts.length) {
            gl.enable(gl.STENCIL_TEST);
            gl.stencilFunc(gl.ALWAYS, 1, 0xff); gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
            gl.colorMask(false, false, false, false); gl.disable(gl.BLEND);
            m.cutouts.forEach(function (r) { self.drawImageQuad(self.dummy, Fx.placement({ x: r.x, y: r.y, w: r.w, h: r.h }), r.w, r.h, 1); });
            gl.colorMask(true, true, true, true);
            gl.stencilFunc(gl.NOTEQUAL, 1, 0xff); gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
        }
        m.order.forEach(function (entry) {
            var eff = effective(entry, now), l = entry.l;
            gl.colorMask(true, true, true, true);
            if (eff.active) moving = true;
            var place = Fx.placement(l, eff);
            if (l.kind === 'image') {
                var t = self.tex[entry.l.id];
                if (!t || !t.ready) return;
                t.info = { bpp: 4, sampling: l.sampling === 'bilinear' ? 'bilinear' : 'nearest', wrap_u: 'clamp', wrap_v: 'clamp', anisotropy: 1 };
                self.setSampler(t);
                gl.enable(gl.BLEND); gl.blendEquationSeparate(gl.FUNC_ADD, gl.FUNC_ADD);
                gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
                self.drawImageQuad(t.t, place, l.w, l.h, l.opacity === undefined ? 1 : l.opacity);
            } else if (l.kind === 'effect') {
                if (self.drawEffect(entry, place, eff, m)) moving = true;
            } else if (l.kind === 'text') {
                self.drawText(entry, place, eff, m);
            }
        });
        gl.disable(gl.SCISSOR_TEST); gl.disable(gl.STENCIL_TEST); gl.disable(gl.BLEND); gl.colorMask(true, true, true, true);
        return { moving: moving };
    };

    Pane.prototype.drawPicture = function (img) {
        var gl = this.gl;
        if (this.bgImg !== img) {
            if (this.bgTex) gl.deleteTexture(this.bgTex);
            this.bgTex = gl.createTexture(); this.bgImg = img;
            gl.bindTexture(gl.TEXTURE_2D, this.bgTex);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        }
        else if (img.getContext) {           /* a canvas: what is on it now */
            gl.bindTexture(gl.TEXTURE_2D, this.bgTex); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
        }
        gl.disable(gl.BLEND);
        this.drawImageQuad(this.bgTex, Fx.placement({ x: 0, y: 0, w: this.W, h: this.H }), this.W, this.H, 1);
    };

    Pane.prototype.drawImageQuad = function (tex, place, w, h, opacity) {
        var gl = this.gl, P = this.image;
        if (!P.p) return;
        gl.useProgram(P.p);
        bindQuad(this);
        P.uniforms.forEach(function (u) {
            if (u.name === 'u_mvp') gl.uniformMatrix4fv(u.loc, false, new Float32Array(Fx.effectMvp(place, w, h, this.W, this.H)));
            else if (u.name === 'u_opacity') gl.uniform1f(u.loc, opacity);
            else if (u.name === 'u_image') gl.uniform1i(u.loc, 0);
        }, this);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    var FN = { 5126: 'f', 35664: 'f', 35665: 'f', 35666: 'f' };         /* FLOAT, FLOAT_VEC2..4 */
    var COMP = { 5126: 1, 35664: 2, 35665: 3, 35666: 4, 5124: 1, 35670: 1, 35667: 2, 35668: 3, 35669: 4, 35676: 16, 35674: 4, 35675: 9 };

    /** an effect layer; true while it has a running clock */
    Pane.prototype.drawEffect = function (entry, place, eff, m) {
        var gl = this.gl, l = entry.l, src = entry.src;
        if (!src) return false;
        var P = this.program(src.fs, src.vs || DEFAULT_VS);
        if (m.onShader && !entry.reported) { entry.reported = true; m.onShader(l.id, !P.error, P.error); }
        if (!P.p) return false;
        gl.useProgram(P.p);
        bindQuad(this);
        this.setBlend(l.look);
        var self = this, unit = 0, now = m.now, clock = false;
        var elapsed = (now - entry.madeAt) / 1000;
        P.uniforms.forEach(function (u) {
            var name = u.name;
            if (u.type === gl.SAMPLER_2D) {
                var aid = entry.binds[name], t = aid && self.tex[aid];
                gl.activeTexture(gl.TEXTURE0 + unit);
                gl.bindTexture(gl.TEXTURE_2D, t && t.ready ? t.t : self.dummy);
                if (t && t.ready) self.setSampler(t);
                gl.uniform1i(u.loc, unit++);
                return;
            }
            if (name === 'u_mvp') { gl.uniformMatrix4fv(u.loc, false, new Float32Array(Fx.effectMvp(place, l.w, l.h, self.W, self.H))); return; }
            if (RESERVED[name]) { gl.uniformMatrix4fv(u.loc, false, new Float32Array(IDENT)); return; }
            var comps = COMP[u.type];
            if (!comps) return;
            var want = comps * u.size, v = null;
            if (name === 'u_time' && (l.time || l.time_fps)) {
                var tt = l.time ? elapsed % 3600 : Math.floor(elapsed * l.time_fps) / l.time_fps;
                v = [tt]; clock = true;
            } else if (entry.links[name] && m.values[entry.links[name]]) v = valueNow(m.values[entry.links[name]], now);
            else if (eff.u && eff.u[name]) v = eff.u[name];
            else if (entry.uniforms[name]) v = entry.uniforms[name].v;
            var arr = new Float32Array(want);
            if (v) for (var i = 0; i < want && i < v.length; i++) arr[i] = v[i];
            if (u.type === gl.FLOAT || u.type === gl.FLOAT_VEC2 || u.type === gl.FLOAT_VEC3 || u.type === gl.FLOAT_VEC4) {
                (comps === 1 ? gl.uniform1fv : comps === 2 ? gl.uniform2fv : comps === 3 ? gl.uniform3fv : gl.uniform4fv).call(gl, u.loc, arr);
            } else if (u.type === gl.FLOAT_MAT4) gl.uniformMatrix4fv(u.loc, false, arr);
            else if (u.type === gl.INT || u.type === gl.BOOL) gl.uniform1iv(u.loc, new Int32Array(Array.prototype.map.call(arr, Math.round)));
        });
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.activeTexture(gl.TEXTURE0);
        return clock;
    };

    Pane.prototype.drawText = function (entry, place, eff, m) {
        var gl = this.gl, l = entry.l, font = m.fonts[l.font], P = this.text;
        if (!font || !P.p) return;
        var t = this.tex[font.asset];
        if (!t || !t.ready) return;
        var key = [l.text, l.size, l.spacing, l.align, l.w, l.h, l.max, font.id].join('\u0001');
        if (entry.tkey !== key) {
            entry.tkey = key;
            entry.tl = Fx.layoutText(font, { w: t.w, h: t.h }, l.text || '', l);
            var q = entry.tl.quads, a = new Float32Array(q.length * 24), o = 0;
            q.forEach(function (g) {
                [[g.x, g.y, g.u0, g.v0], [g.x + g.w, g.y, g.u1, g.v0], [g.x, g.y + g.h, g.u0, g.v1], [g.x + g.w, g.y, g.u1, g.v0], [g.x + g.w, g.y + g.h, g.u1, g.v1], [g.x, g.y + g.h, g.u0, g.v1]]
                    .forEach(function (p) { a[o++] = p[0]; a[o++] = p[1]; a[o++] = p[2]; a[o++] = p[3]; });
            });
            entry.tverts = a;
        }
        if (!entry.tverts.length) return;
        gl.useProgram(P.p);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.dyn);
        gl.bufferData(gl.ARRAY_BUFFER, entry.tverts, gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
        gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
        var color = (eff.u && eff.u.u_color) || l.color || [1, 1, 1, 1], self = this;
        P.uniforms.forEach(function (u) {
            if (u.name === 'u_mvp') gl.uniformMatrix4fv(u.loc, false, new Float32Array(Fx.localMvp(place, self.W, self.H)));
            else if (u.name === 'u_color') gl.uniform4f(u.loc, color[0], color[1], color[2], color[3]);
            else if (u.name === 'u_sdf') gl.uniform1f(u.loc, font.sdf || 0);
            else if (u.name === 'u_atlas') gl.uniform1i(u.loc, 0);
        });
        t.info = Object.assign({}, t.info, { sampling: 'bilinear' });
        this.setSampler(t);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t.t);
        gl.enable(gl.BLEND); gl.blendEquationSeparate(gl.FUNC_ADD, gl.FUNC_ADD);
        gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.drawArrays(gl.TRIANGLES, 0, entry.tverts.length / 4);
        gl.disableVertexAttribArray(1);
    };

    window.DcGL = { Pane: Pane };
})();
