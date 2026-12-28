'use strict';
/**
 * cluster-protocol.js - the pure parts of the cluster-render protocol the Design Center's stand-in checks: animation
 * keys and the eased curves sampled into linear keys, a shader's version and uniforms, blend and colour-mask fields,
 * numbers lists, font glyph tables, strings. No sockets here, so each is tested alone.
 *
 * Written for this repository from the renderer's published protocol (robertnisipeanu/idrive-apps,
 * native/cluster-render/PROTOCOL.md, version 1); no code from it. Refusal wording follows the renderer's where the
 * protocol names it.
 */

const LIMITS = {
    clientLayers: 64, layers: 96, clientAssets: 16, assets: 32, clientValues: 32, values: 128, clientFonts: 8,
    uniformNames: 32, uniformNumbers: 4096, uniformArray: 1024, shaderBytes: 65536, animations: 16, keys: 256,
    sampledKeys: 1024, curveSteps: 16, binds: 32, links: 32, cutouts: 8, glyphs: 1024, kerning: 4096, textBytes: 1024,
    textGlyphs: 256, assetSide: 2048, fontLine: 2048,
};

/** a list of at most `max` finite numbers separated by white space; null when it is anything else */
function numbers(text, max) {
    if (typeof text === 'number') text = String(text);
    if (typeof text !== 'string') return null;
    const parts = text.split(/\s+/).filter((s) => s.length);
    if (parts.length > max) return null;
    const out = [];
    for (let i = 0; i < parts.length; i++) {
        if (!/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(parts[i])) return null;
        const n = Number(parts[i]);
        if (!isFinite(n)) return null;
        out.push(n);
    }
    return out;
}

const KEYS_ERR = 'keys are t:v[,v,v,v] separated by spaces, t in ms ascending, every key as many values';
/** "t:v[,v,v,v] t:v ...": { t: [ms], v: [flat values], width }; throws an Error with the renderer's wording */
function parseKeys(text) {
    const t = [], v = [];
    let width = 0;
    const toks = String(text === undefined ? '' : text).split(/[ \t]+/).filter((s) => s.length);
    for (let i = 0; i < toks.length; i++) {
        const m = /^(\d+):(.+)$/.exec(toks[i]);
        if (!m) throw new Error(KEYS_ERR);
        const ms = Number(m[1]);
        if (ms > 0xffffffff || (t.length && ms <= t[t.length - 1]) || t.length >= LIMITS.keys) throw new Error(KEYS_ERR);
        const vals = m[2].split(',');
        if (vals.length > 4) throw new Error(KEYS_ERR);
        for (let j = 0; j < vals.length; j++) {
            if (!/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(vals[j]) || !isFinite(Number(vals[j]))) throw new Error(KEYS_ERR);
            v.push(Number(vals[j]));
        }
        if (width && vals.length !== width) throw new Error(KEYS_ERR);
        width = vals.length;
        t.push(ms);
    }
    if (!t.length) throw new Error(KEYS_ERR);
    return { t: t, v: v, width: width };
}

const INTERPS = ['linear', 'step', 'ease_in', 'ease_out', 'ease_in_out', 'smooth'];
const FLT_MAX = 3.4028234663852886e38;
const holds = (x) => isFinite(x) && Math.abs(x) <= FLT_MAX;
function ease(kind, u) {
    if (kind === 'ease_in') return u * u * u;
    if (kind === 'ease_out') { const w = 1 - u; return 1 - w * w * w; }
    return u < 0.5 ? 4 * u * u * u : 1 - 4 * (1 - u) * (1 - u) * (1 - u);
}
/**
 * A curve sampled into linear keys, as the renderer plays it: each segment in up to 16 steps (fewer when the keys are
 * many: at most 1,024 keys in all, and at least a millisecond apart). Throws when the curve leaves the range of a float.
 */
function sampleCurve(interp, a) {
    const n = a.t.length, w = a.width;
    if (interp === 'linear' || interp === 'step' || n < 2) return a;
    const steps = Math.max(1, Math.min(LIMITS.curveSteps, Math.floor((LIMITS.sampledKeys - 1) / (n - 1))));
    const t = [], v = [], key = (k, i) => a.v[k * w + i];
    for (let k = 0; k + 1 < n; k++) {
        const t0 = a.t[k], t1 = a.t[k + 1], s = Math.min(t1 - t0, steps);
        for (let j = 0; j < s; j++) {
            const u = j / s;
            t.push(t0 + Math.floor((t1 - t0) * j / s));
            for (let i = 0; i < w; i++) {
                const p1 = key(k, i), p2 = key(k + 1, i);
                let x;
                if (interp !== 'smooth') x = p1 + (p2 - p1) * ease(interp, u);
                else {
                    const dt = t1 - t0;
                    const m1 = k > 0 ? (p2 - key(k - 1, i)) / (t1 - a.t[k - 1]) * dt : p2 - p1;
                    const m2 = k + 2 < n ? (key(k + 2, i) - p1) / (a.t[k + 2] - t0) * dt : p2 - p1;
                    if (!holds(m1) || !holds(m2)) throw new Error('the curve leaves the numbers a key holds: keys too far apart for ' + interp);
                    const u2 = u * u, u3 = u2 * u;
                    x = (2 * u3 - 3 * u2 + 1) * p1 + (u3 - 2 * u2 + u) * m1 + (-2 * u3 + 3 * u2) * p2 + (u3 - u2) * m2;
                }
                if (!holds(x)) throw new Error('the curve leaves the numbers a key holds: keys too far apart for ' + interp);
                v.push(x);
            }
        }
    }
    t.push(a.t[n - 1]);
    for (let i = 0; i < w; i++) v.push(key(n - 1, i));
    return { t: t, v: v, width: w };
}

/** the animation as a quad (image, effect, text) takes it: an error text, or '' */
function animationError(kind, property, width) {
    if (property === 'rotate') return width === 1 ? '' : 'a quad\'s rotate takes 1 value (degrees clockwise)';
    if (property === 'translate' || property === 'scale') return width === 3 ? '' : 'translate and scale take 3 values';
    if (property === 'uniform') return width === 1 || width === 3 || width === 4 ? '' : 'a uniform takes 1, 3 or 4 values';
    return 'property must be rotate, translate, scale or uniform';
}

/* ---------------- shaders ---------------- */

const GLSL_TYPES = { float: 1, vec2: 2, vec3: 3, vec4: 4, mat4: 16 };
/**
 * What the stand-in needs to know of a shader's source: its GLSL ES version (100 or 300) and its uniforms
 * (name -> { type, count }; count 0: an array of a size it could not read). An error text in .error when the
 * version is not one the renderer takes.
 */
function scanShader(src) {
    const text = String(src).replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
    const out = { version: 100, uniforms: {}, error: '' };
    const v = /^\s*#\s*version\s+(\d+)(\s+es)?/m.exec(text);
    if (v) {
        if (v[1] === '300' && v[2]) out.version = 300;
        else if (v[1] === '100') out.version = 100;
        else out.error = 'a shader is GLSL ES 1.00, or 3.00 where it starts #version 300 es';
    }
    const re = /\buniform\s+(?:(?:lowp|mediump|highp)\s+)?([A-Za-z_]\w*)\s+([^;]+);/g;
    let m;
    while ((m = re.exec(text))) {
        const type = m[1];
        m[2].split(',').forEach((d) => {
            const dm = /^\s*([A-Za-z_]\w*)\s*(?:\[\s*(\w*)\s*\])?\s*(?:=.*)?$/.exec(d);
            if (!dm) return;
            const size = dm[2] === undefined ? 1 : /^\d+$/.test(dm[2]) ? Number(dm[2]) : 0;
            out.uniforms[dm[1]] = { type: type, count: size, array: dm[2] !== undefined };
        });
    }
    return out;
}

/* ---------------- render state ---------------- */

const BLEND_PRESETS = ['alpha', 'add', 'none', 'premultiplied', 'max', 'min', 'subtract'];
const FACTORS = ['zero', 'one', 'src_alpha', 'one_minus_src_alpha', 'dst_alpha', 'one_minus_dst_alpha'];
const BLEND_OPS = ['add', 'subtract', 'reverse_subtract', 'min', 'max'];
const CUSTOM = ['blend_src', 'blend_dst', 'blend_src_alpha', 'blend_dst_alpha', 'blend_op', 'blend_op_alpha'];
const STENCIL = ['stencil_func', 'stencil_ref', 'stencil_mask', 'stencil_fail', 'stencil_depth_fail', 'stencil_pass'];
const DEFAULT_LOOK = { blend: 'alpha', color_mask: 'rgba' };
/**
 * An effect layer's render state with the message's blend and color_mask fields applied (the fields sent change, the
 * others stay; a preset replaces the custom factors). Returns { look } or { error }.
 */
function applyLook(look, m) {
    const next = Object.assign({}, look);
    if (m.blend !== undefined) {
        if (BLEND_PRESETS.indexOf(m.blend) < 0) return { error: 'blend must be ' + BLEND_PRESETS.join(', ') };
        CUSTOM.forEach((k) => { delete next[k]; });
        next.blend = m.blend;
    }
    for (let i = 0; i < CUSTOM.length; i++) {
        const k = CUSTOM[i];
        if (m[k] === undefined) continue;
        const ok = k.indexOf('_op') > 0 ? BLEND_OPS.indexOf(m[k]) >= 0 : FACTORS.indexOf(m[k]) >= 0;
        if (!ok) return { error: k + ' must be ' + (k.indexOf('_op') > 0 ? BLEND_OPS : FACTORS).join(', ') };
        next[k] = m[k];
    }
    if (m.color_mask !== undefined) {
        const s = String(m.color_mask);
        if (!(s === 'none' || (/^[rgba]+$/.test(s) && new Set(s.split('')).size === s.length))) return { error: 'color_mask is some of r, g, b, a, each once, or none' };
        next.color_mask = s;
    }
    if (next.blend === 'none' && CUSTOM.some((k) => next[k] !== undefined)) return { error: 'blend none takes no blend_ fields' };
    return { look: next };
}

/* ---------------- fonts and strings ---------------- */

/** "code:x,y,w,h,left,top,advance ..." -> Map code -> [x, y, w, h, left, top, advance]; throws with the renderer's wording */
function parseGlyphs(text, atlasW, atlasH) {
    const glyphs = new Map();
    const toks = String(text || '').split(/\s+/).filter((s) => s.length);
    if (toks.length > LIMITS.glyphs) throw new Error('a font has at most ' + LIMITS.glyphs + ' glyphs');
    toks.forEach((tok) => {
        const m = /^(\d+):(-?\d+(?:,-?\d+){6})$/.exec(tok);
        if (!m) throw new Error('glyphs are code:x,y,w,h,left,top,advance separated by spaces');
        const code = Number(m[1]), g = m[2].split(',').map(Number);
        if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) throw new Error('glyph ' + code + ': not a Unicode scalar value');
        if (glyphs.has(code)) throw new Error('glyph ' + code + ' comes twice');
        if (g[0] < 0 || g[1] < 0 || g[2] < 0 || g[3] < 0 || g[0] + g[2] > atlasW || g[1] + g[3] > atlasH) throw new Error('glyph ' + code + ': its box is outside the atlas');
        if (Math.abs(g[4]) > 2048 || Math.abs(g[5]) > 2048 || g[6] < 0 || g[6] > 2048) throw new Error('glyph ' + code + ': left and top are -2048 to 2048, advance 0 to 2048');
        glyphs.set(code, g);
    });
    if (!glyphs.size) throw new Error('a font needs glyphs');
    return glyphs;
}
/** "first,second:amount ..." -> Map 'first,second' -> amount */
function parseKerning(text, glyphs) {
    const out = new Map();
    const toks = String(text || '').split(/\s+/).filter((s) => s.length);
    if (toks.length > LIMITS.kerning) throw new Error('a font has at most ' + LIMITS.kerning + ' kerning pairs');
    toks.forEach((tok) => {
        const m = /^(\d+),(\d+):(-?\d+)$/.exec(tok);
        if (!m) throw new Error('kerning is first,second:amount separated by spaces');
        if (!glyphs.has(Number(m[1])) || !glyphs.has(Number(m[2]))) throw new Error('kerning ' + m[1] + ',' + m[2] + ': a glyph the font lacks');
        if (Math.abs(Number(m[3])) > 2048) throw new Error('kerning ' + m[1] + ',' + m[2] + ': -2048 to 2048');
        out.set(m[1] + ',' + m[2], Number(m[3]));
    });
    return out;
}
/** an error text for a text layer's string, or '' */
function textError(s) {
    if (Buffer.byteLength(s, 'utf8') > LIMITS.textBytes) return 'text is at most ' + LIMITS.textBytes + ' bytes of UTF-8';
    if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s)) return 'text is not UTF-8';
    return '';
}

module.exports = { LIMITS, numbers, parseKeys, sampleCurve, animationError, scanShader, applyLook, parseGlyphs, parseKerning, textError,
    INTERPS, GLSL_TYPES, BLEND_PRESETS, FACTORS, BLEND_OPS, CUSTOM, STENCIL, DEFAULT_LOOK, KEYS_ERR };
