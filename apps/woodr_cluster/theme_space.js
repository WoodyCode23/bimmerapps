'use strict';
/**
 * theme_space.js - "Space": a star field that streams past as fast as the car goes, the revs as a glowing orbit
 * around a planet on the left, the speed as one around a moon on the right, the speed and gear in the middle.
 *
 * Drawn like theme.js: shader layers only, one small message per new value, and one small number about 30 times a second
 * for the moving background. The letters and
 * numbers go to the cluster once as three small one-byte pictures (about 620 KB together, sent when it is switched on).
 *
 * A look (looks.js) puts another scene, dial and colours on the same layers; without one it is Space.
 *
 * It keeps theme.js's rules: nothing below y 646, nothing that matters behind the PARK lamp or the driver camera,
 * few shaders (4), signals in and pixels out. Node 8.
 */
const { Glide } = require('./glide');

const LAYOUT = {
    back: { x: 0, y: 0, w: 1920, h: 646 },
    rev: { cx: 320, cy: 323, d: 480, max: 8000, red: 7200, color: [0.35, 0.8, 1.0, 1.0], planet: [0.16, 0.32, 0.62, 1.0] },
    speed: { cx: 1636, cy: 323, d: 400, color: [0.75, 0.55, 1.0, 1.0], planet: [0.42, 0.38, 0.46, 1.0] },
    readout: { x: 800, y: 196, w: 321, h: 200 },
    gear: { x: 915, y: 430, w: 90, h: 168 },
    /* with the middle open for the map: the speed on the moon, the gear on the planet */
    openReadout: { x: 1636 - 72, y: 323 - 45, w: 144, h: 90 },
    openGear: { x: 320 - 38, y: 323 - 71, w: 76, h: 142 },
};
const DIAL = { mph: { max: 200, step: 40 }, kmh: { max: 320, step: 40 } };
const CELL = { w: 64, h: 120, chars: '0123456789PRN- ' };           /* the digit picture: one row of cells */
const BLANK = 14;
/* The stars' travel is sent this often, as a plain number. It was one renderer animation a second, 4 s ahead: on a G80 the
 * cluster did not play it, so the stars stood still and jumped once a second (measured from a video, 2026-12-31). */
const FLY_MS = 33, LATE_MS = 250;

const HEAD = ['#ifdef GL_FRAGMENT_PRECISION_HIGH', 'precision highp float;', '#else', 'precision mediump float;', '#endif', 'varying vec2 v_uv;'];

/* The sky. u_travel: how far the ship has gone (only its fraction counts, so it may jump from 1 to 0); u_warp: 0
 * standing to 1 at full speed, which stretches the stars into streaks. */
const SKY_FS = HEAD.concat([
    'uniform float u_travel;',
    'uniform float u_warp;',
    'uniform float u_open;',
    'float hash(vec2 p) { p = fract(p * vec2(0.1031, 0.1130)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }',
    'void main() {',
    '    vec2 p = (v_uv - vec2(0.5, 0.47)) * vec2(2.97, 1.0);',
    '    float r = length(p) + 0.001;',
    '    vec2 out1 = p / r;',
    '    vec3 c = mix(vec3(0.010, 0.012, 0.035), vec3(0.030, 0.012, 0.050), v_uv.y);',
    '    float n = sin(p.x * 2.1 + 1.3) * sin(p.y * 3.7 + p.x) + 0.5 * sin(p.x * 5.3 - p.y * 4.1);',
    '    c += vec3(0.10, 0.03, 0.16) * smoothstep(0.2, 1.4, n) + vec3(0.0, 0.05, 0.11) * smoothstep(0.2, 1.4, -n);',
    '    for (int i = 0; i < 3; i++) {',
    '        float k = float(i);',
    '        float z = fract(u_travel + k * 0.3333);',
    '        vec2 q = p * mix(15.0, 2.0, z) + vec2(k * 17.0 + 31.0, k * 9.0 + 47.0);',
    '        vec2 id = floor(q);',
    '        float h = hash(id);',
    '        vec2 f = fract(q) - 0.5 - (vec2(fract(h * 17.3), fract(h * 41.7)) - 0.5) * 0.5;',
    '        float along = dot(f, out1), across = dot(f, vec2(-out1.y, out1.x));',
    '        float d = length(vec2(along / (1.0 + u_warp * 5.0 * min(r, 1.0)), across));',
    '        float s = smoothstep(0.02 + 0.05 * fract(h * 7.1), 0.0, d) * step(0.45, h);',
    '        float near = smoothstep(0.0, 0.25, z) * smoothstep(1.0, 0.75, z);',
    '        c += s * near * mix(vec3(0.65, 0.8, 1.0), vec3(1.0, 0.85, 0.65), fract(h * 5.7)) * (0.7 + 0.5 * u_warp);',
    '    }',
    '    c *= 0.25 + 0.75 * smoothstep(0.22, 0.62, length(p * vec2(0.85, 1.0)));',            /* a calm dark middle: the speed is read there */
    '    c += vec3(0.03, 0.05, 0.10) * u_warp * smoothstep(0.7, 0.0, r);',
    '    vec2 o = abs((v_uv - vec2(0.528, 0.580)) / vec2(0.163, 0.385));',      /* the opening for the map, soft at the edge */
    '    float a = 1.0 - u_open * smoothstep(1.0, 0.90, pow(pow(o.x, 5.0) + pow(o.y, 5.0), 0.2));',
    '    gl_FragColor = vec4(min(c, 1.0) * a, a);',
    '}',
]).join('\n');

/* A planet with its orbit: the orbit fills from the lower left round to the lower right (270 degrees) with a bright
 * comet at the end. u_a = (major ticks, where the red starts 0 to 1, picture on 0/1, 0). u_labels: the numbers. */
const ORBIT_FS = HEAD.concat([
    'uniform sampler2D u_labels;',
    'uniform float u_fill;',
    'uniform vec4 u_a;',
    'uniform vec4 u_color;',
    'uniform vec4 u_planet;',
    'void main() {',
    '    vec2 p = (v_uv - 0.5) * 2.0;',
    '    float r = length(p);',
    '    float f = (degrees(atan(p.x, -p.y)) + 135.0) / 270.0;',
    '    float inside = step(0.0, f) * step(f, 1.0);',
    '    vec3 red = vec3(1.0, 0.18, 0.12);',
    '    vec3 hot = f >= u_a.y ? red : mix(u_color.rgb, vec3(1.0, 0.55, 0.2), smoothstep(u_a.y - 0.25, u_a.y, f));',
    '    vec4 c = vec4(0.0, 0.0, 0.02, 0.55) * smoothstep(0.99, 0.95, r);',
    '    float lit = step(f, u_fill) * inside;',
    '    float ring = smoothstep(0.045, 0.025, abs(r - 0.86));',
    '    c = mix(c, vec4(hot * (lit > 0.5 ? 1.0 : 0.20), 1.0), ring * inside);',
    '    float halo = smoothstep(0.14, 0.0, abs(r - 0.86)) * lit * 0.35;',
    '    c.rgb += hot * halo; c.a = max(c.a, halo);',
    '    float a = radians(u_fill * 270.0 - 135.0);',
    '    float d = length(p - vec2(sin(a), -cos(a)) * 0.86);',
    '    float comet = smoothstep(0.13, 0.0, d);',
    '    c.rgb += vec3(1.0, 0.97, 0.9) * comet; c.a = max(c.a, comet);',
    '    float m = f * u_a.x;',
    '    float tick = step(abs(fract(m + 0.5) - 0.5) / u_a.x * 4.712 * r, 0.010) * step(0.74, r) * step(r, 0.80) * inside;',
    '    c = mix(c, vec4(f >= u_a.y - 0.002 ? red : vec3(0.85, 0.9, 1.0), 1.0), tick);',
    '    if (r < 0.42) {',
    '        vec2 s = p / 0.42;',
    '        float z = sqrt(max(0.0, 1.0 - dot(s, s)));',
    '        float light = clamp(dot(vec3(s, z), vec3(-0.55, -0.50, 0.67)), 0.0, 1.0);',
    '        float bands = 0.82 + 0.18 * sin(s.y * 11.0 + sin(s.x * 3.0 + s.y * 5.0) * 1.4);',
    '        vec3 body = u_planet.rgb * bands * (0.10 + 1.15 * light) + u_color.rgb * pow(1.0 - z, 3.0) * (0.15 + 0.7 * light);',
    '        c = mix(c, vec4(body, 1.0), smoothstep(1.0, 0.97, length(s)));',
    '    }',
    '    float t = texture2D(u_labels, v_uv).r * u_a.z;',
    '    c = mix(c, vec4(vec3(0.92, 0.95, 1.0), 1.0), t);',
    '    gl_FragColor = vec4(min(c.rgb, 1.0) * c.a, c.a);',
    '}',
]).join('\n');

/* Digits out of the picture: up to four cells across, codes in u_d, with a soft glow under them. */
const DIGITS_FS = HEAD.concat([
    'uniform sampler2D u_font;',
    'uniform vec4 u_d;',
    'uniform vec4 u_color;',
    'uniform float u_cells;',
    'void main() {',
    '    float x = v_uv.x * u_cells, lane = floor(x);',
    '    float code = lane < 0.5 ? u_d.x : lane < 1.5 ? u_d.y : lane < 2.5 ? u_d.z : u_d.w;',
    '    float a = texture2D(u_font, vec2((code + clamp(fract(x), 0.02, 0.98)) / ' + CELL.chars.length + '.0, v_uv.y)).r;',
    '    gl_FragColor = vec4(u_color.rgb * mix(1.0, 0.72, v_uv.y) * a, a);',
    '}',
]).join('\n');

/** one byte a pixel out of a canvas: what was drawn */
function mask(cv, w, h) { const out = Buffer.alloc(w * h); for (let i = 0; i < w * h; i++) out[i] = cv.d[i * 4 + 3]; return out; }
function digitsPicture(Canvas) {
    const n = CELL.chars.length, cv = new Canvas(CELL.w * n, CELL.h);
    for (let i = 0; i < n; i++) if (CELL.chars[i] !== ' ') cv.text(CELL.chars[i], (i + 0.5) * CELL.w, CELL.h * 0.86, CELL.h * 0.98, '#ffffff', { font: 'bold', align: 'center', literal: true });
    return mask(cv, CELL.w * n, CELL.h);
}
/** the numbers around a dial of d pixels, `every` apart up to max, and its name at the bottom */
function labelsPicture(Canvas, d, max, every, scale, name) {
    const cv = new Canvas(d, d), size = Math.round(d * 0.066);
    for (let v = 0; v <= max; v += every) {
        const a = (v / max * 270 - 135) * Math.PI / 180, r = d / 2 * 0.62;
        cv.text(String(v / scale), d / 2 + Math.sin(a) * r, d / 2 - Math.cos(a) * r + size * 0.36, size, '#ffffff', { font: 'bold', align: 'center', literal: true });
    }
    cv.text(name, d / 2, d * 0.86, Math.round(d * 0.048), '#ffffff', { align: 'center', literal: true });
    return mask(cv, d, d);
}

/** the digit codes for a speed, right aligned */
function speedCodes(v) {
    const n = Math.max(0, Math.min(999, Math.round(v))), h = Math.floor(n / 100), t = Math.floor(n / 10) % 10;
    return [h > 0 ? h : BLANK, h > 0 || t > 0 ? t : BLANK, n % 10, BLANK];
}
function gearCode(stage, gear) {
    if (stage === 'P') return 10;
    if (stage === 'R') return 11;
    if (stage === 'N') return 12;
    return typeof gear === 'number' && gear >= 1 && gear <= 9 ? gear : 13;
}
/** how far the ship goes in a second (star depths) and how stretched the stars are, for a road speed in km/h */
function warpOf(kmh) { const k = Math.max(0, Math.min(1, kmh / 200)); return { rate: 0.015 + 0.55 * k, warp: k }; }

class SpaceTheme {
    /** o: { ClusterRender, Canvas, log, name, unit() }; draws nothing until show(true) */
    constructor(o, look) {
        this.look = look || null; this.title = look ? look.title : 'Space';
        this.o = o; this.log = o.log; this.unit = o.unit || (() => 'kmh');
        this.cr = null; this.refs = []; this.states = {}; this.glides = {}; this.timer = null; this.kmh = 0;
    }
    get on() { return !!this.cr; }
    info() { return { layers: this.refs.length, shaders: this.refs.length ? 3 : 0, states: this.states }; }
    show(on) {
        if (on === this.on) return;
        if (!on) { this._down(); return; }
        if (!this.o.ClusterRender) { this.log.warn('cluster: cluster_render_client missing'); return; }
        const cr = this.cr = new this.o.ClusterRender(this.o.name || 'woodr_cluster');
        cr.on('layer', (ref, s, why) => { this.states[ref] = s; if (s === 'error') this.log.warn('cluster: layer ' + ref + ' ' + s + (why ? ' (' + why + ')' : '')); });
        cr.on('refused', (op, ref, why) => this.log.warn('cluster: ' + op + ' ' + ref + ' refused: ' + why));
        cr.on('ready', () => { Object.keys(this.glides).forEach((k) => this.glides[k].again()); });
        cr.connect();
        this._up();
        this.log.info('cluster: ' + this.title + ' up (' + this.refs.length + ' layers, 3 shaders)');
    }
    _asset(w, h, px) {
        const ref = this.cr.asset({ target: 'panel', format: 'r8', w: w, h: h, sampling: 'bilinear' });
        if (ref) this.cr.pixels(ref, null, px);
        return ref;
    }
    _up() {
        const cr = this.cr, L = LAYOUT, C = this.o.Canvas, mph = this.unit() === 'mph', dial = mph ? DIAL.mph : DIAL.kmh;
        const quad = (o) => { const r = cr.effect(Object.assign({ target: 'panel' }, o)); if (r) this.refs.push(r); return r; };
        this.sky = quad({ klass: 'ambient', x: L.back.x, y: L.back.y, w: L.back.w, h: L.back.h, fs: this.look ? this.look.back : SKY_FS, blend: 'premultiplied' });
        const open = this.o.open ? this.o.open() === true : false;
        this.place = open ? L.openReadout : L.readout;
        cr.uniform(this.sky, 'u_open', [open ? 1 : 0]);
        this.travel = 0; this.travelAt = Date.now(); this.rate = 0;
        cr.uniform(this.sky, 'u_travel', [0]); cr.uniform(this.sky, 'u_warp', [0]);
        const orbit = (name, g, max, every, scale, title, red) => {
            const r = quad({ klass: 'content', z: 0, x: g.cx - g.d / 2, y: g.cy - g.d / 2, w: g.d, h: g.d, fs: this.look ? this.look.dial : ORBIT_FS, blend: 'premultiplied' });
            const pic = this._asset(g.d, g.d, labelsPicture(C, g.d, max, every, scale, title));
            if (pic) cr.bind(r, 'u_labels', pic);
            cr.uniform(r, 'u_a', [max / every, red, pic ? 1 : 0, 0]);
            cr.uniform(r, 'u_color', this.look ? this.look[name] : g.color); cr.uniform(r, 'u_planet', g.planet); cr.uniform(r, 'u_fill', [0]);
            this.glides[name] = new Glide(cr, r, 'u_fill', max);
        };
        orbit('rev', L.rev, L.rev.max, 1000, 1000, 'RPM x1000', L.rev.red / L.rev.max);
        orbit('speed', L.speed, dial.max, dial.step, 1, mph ? 'MPH' : 'KM/H', 2);
        if (this.look) { cr.uniform(this.sky, 'u_revs', [0]); this.glides.scene = new Glide(cr, this.sky, 'u_revs', L.rev.max); }
        const font = this._asset(CELL.w * CELL.chars.length, CELL.h, digitsPicture(C));
        const digits = (g, cells, color, codes) => {
            const r = quad({ klass: 'overlay', x: g.x, y: g.y, w: g.w, h: g.h, fs: DIGITS_FS, blend: 'premultiplied' });
            if (font) cr.bind(r, 'u_font', font);
            cr.uniform(r, 'u_color', color); cr.uniform(r, 'u_cells', [cells]); cr.uniform(r, 'u_d', codes);
            return r;
        };
        this.speedRef = digits(this.place, 3, this.look ? this.look.number : [0.95, 0.97, 1.0, 1.0], speedCodes(0));
        this.gearRef = digits(open ? L.openGear : L.gear, 1, this.look ? (open ? this.look.number : this.look.gear) : open ? [0.95, 0.97, 1.0, 1.0] : [0.55, 0.85, 1.0, 1.0], [13, BLANK, BLANK, BLANK]);
        this.digits = speedCodes(0).join(); this.gearKey = 13; this.blanks = 0; this._centre(speedCodes(0));
        this._fly();
        this.timer = setInterval(() => this._fly(), FLY_MS);
        if (this.timer.unref) this.timer.unref();
    }
    _down() {
        if (this.timer) clearInterval(this.timer);
        this.timer = null; this.glides = {};
        if (this.cr) { try { this.cr.close(); } catch (e) { /* leaving */ } }
        this.cr = null; this.refs = []; this.states = {}; this.sky = this.speedRef = this.gearRef = 0; this.warp = undefined;
    }
    /** the number stays in the middle whether it has one, two or three digits */
    _centre(dig) {
        const blanks = dig.slice(0, 3).filter((c) => c === BLANK).length;
        if (blanks !== this.blanks) { this.blanks = blanks; this.cr.set(this.speedRef, { x: Math.round(this.place.x - blanks * this.place.w / 6) }); }
    }
    /** the stars go on from where they are, by the time that really went by, at the speed the car has now */
    _fly() {
        if (!this.cr || !this.sky) return;
        const now = Date.now(), dt = Math.max(0, Math.min(LATE_MS, now - this.travelAt)) / 1000, w = warpOf(this.kmh);
        if (this.look) w.rate = this.look.clock[0] + this.look.clock[1] * w.warp;
        this.rate += (w.rate - this.rate) * Math.min(1, dt * 5);
        this.travel = (this.travel + this.rate * dt) % 1; this.travelAt = now;
        this.cr.uniform(this.sky, 'u_travel', [Math.round(this.travel * 1e5) / 1e5]);
        if (this.warp === undefined || Math.abs(w.warp - this.warp) > 0.004) { this.warp = w.warp; this.cr.uniform(this.sky, 'u_warp', [Math.round(w.warp * 1000) / 1000]); }
    }
    /** the car's values; each changed value is one small message */
    sample(d) {
        if (!this.cr || !d) return;
        const now = Date.now();
        if (typeof d.rpm === 'number') { this.glides.rev.set(d.rpm, now); if (this.glides.scene) this.glides.scene.set(d.rpm, now); }
        if (typeof d.speed === 'number') {
            this.kmh = d.speed;
            const v = this.unit() === 'mph' ? d.speed * 0.621371 : d.speed, dig = speedCodes(v);
            this.glides.speed.set(v, now);
            if (dig.join() !== this.digits) { this.digits = dig.join(); this.cr.uniform(this.speedRef, 'u_d', dig); this._centre(dig); }
        }
        const g = gearCode(d.stage, d.gear);
        if (g !== this.gearKey) { this.gearKey = g; this.cr.uniform(this.gearRef, 'u_d', [g, BLANK, BLANK, BLANK]); }
    }
}

module.exports = { SpaceTheme, LAYOUT, speedCodes, gearCode, warpOf, SHADERS: { SKY_FS, ORBIT_FS, DIGITS_FS } };
