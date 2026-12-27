'use strict';
/**
 * theme.js - a starter custom instrument cluster, built only from shader layers the cluster's GPU draws.
 *
 *   a dark background (ambient), a rev dial on the left and a speed dial on the right, each with a needle the
 *   renderer turns by itself, and a speed readout with the gear under it in the middle.
 *
 * COPY THIS to start your own: change the numbers in LAYOUT, the colours and the four shaders below.
 *
 * What it costs the cluster's link (about 5,000 KB/s shared with the map): nothing per frame. The shaders and layers
 * are sent once; every needle move is one `animate` message (the needle's own animation replaced by one from where it
 * is to where the car's value is); a readout changes with one `uniform` message when its digits change. No pixels are
 * uploaded at all: dials, needles and digits are drawn by shaders.
 *
 * Rules this file keeps (they come from the car, see tools/design-center/README.md):
 *   - everything stays above y 646: BMW's bottom strip holds the car's gear letter and lamps, and covering it leaves
 *     stray black boxes;
 *   - nothing that matters behind the PARK lamp (x 1840 to 1920, y 215 to 251) or the driver camera (x 757 to 1191,
 *     y 0 to 135), or in the top corners, which the hood hides;
 *   - few shaders (4 here): the cluster compiles each new shader inside one frame, and too many at once restart it;
 *   - read-only: signals in, pixels out. Nothing here sends anything to the car.
 *
 * Node 8 (the head unit): no optional chaining, no `??`, no fs.rmSync.
 */

/** where everything goes on the 1920 x 720 panel */
const LAYOUT = {
    back: { x: 0, y: 0, w: 1920, h: 646 },
    rev: { cx: 320, cy: 323, d: 480, max: 8000, redFrom: 7200, majors: 8, minors: 4, color: [0.25, 0.85, 1.0, 1.0] },
    speed: { cx: 1750, cy: 323, d: 300, max: 300, redFrom: 99999, majors: 10, minors: 3, color: [1.0, 0.55, 0.15, 1.0] },
    readout: { x: 845, y: 200, w: 330, h: 200, color: [1.0, 0.75, 0.2, 1.0] },
    gear: { x: 980, y: 430, w: 64, h: 116, color: [0.9, 0.93, 1.0, 1.0] },
};
const SWEEP = { from: -135, to: 135 };          /* degrees: the needle at 0 and at the dial's maximum */
const MIN_SEND_MS = 50;                           /* a needle's animation is replaced at most this often */
const MIN_STEP_DEG = 0.3;                         /* ...and only when it would move this far */

/* The background: a dark gradient with a soft glow behind each dial. No texture, no pixels. */
const BACK_FS = [
    'precision mediump float;',
    'varying vec2 v_uv;',
    'void main() {',
    '    vec3 c = mix(vec3(0.012, 0.016, 0.03), vec3(0.03, 0.04, 0.07), v_uv.y);',
    '    float l = length((v_uv - vec2(0.17, 0.5)) * vec2(1.9, 1.0));',
    '    float r = length((v_uv - vec2(0.91, 0.5)) * vec2(1.9, 1.0));',
    '    c += vec3(0.0, 0.05, 0.08) * smoothstep(0.55, 0.0, l) + vec3(0.08, 0.04, 0.0) * smoothstep(0.4, 0.0, r);',
    '    gl_FragColor = vec4(c, 1.0);',
    '}',
].join('\n');

/* A dial face for both gauges: a disc, a ring (red from u_a.z), major and minor ticks over the sweep of the needle
 * (-135 to +135 degrees), a hub. u_a = (major ticks, minor ticks between two majors, where the red starts 0 to 1). */
const DIAL_FS = [
    'precision mediump float;',
    'uniform vec4 u_a;',
    'uniform vec4 u_color;',
    'varying vec2 v_uv;',
    'void main() {',
    '    vec2 p = (v_uv - 0.5) * 2.0;',
    '    float r = length(p);',
    '    float deg = degrees(atan(p.x, -p.y));',
    '    float f = (deg + 135.0) / 270.0;',
    '    float inSweep = step(0.0, f) * step(f, 1.0);',
    '    vec4 c = vec4(0.0);',
    '    if (r < 0.985) c = vec4(0.01, 0.015, 0.03, 0.7);',
    '    float ring = step(0.93, r) * step(r, 0.975) * inSweep;',
    '    vec3 ringCol = f >= u_a.z ? vec3(1.0, 0.16, 0.12) : u_color.rgb * 0.55;',
    '    c = mix(c, vec4(ringCol, 1.0), ring);',
    '    float m = f * u_a.x, n = f * u_a.x * u_a.y;',
    '    float dm = abs(fract(m + 0.5) - 0.5) / u_a.x * 4.712 * r;',
    '    float dn = abs(fract(n + 0.5) - 0.5) / (u_a.x * u_a.y) * 4.712 * r;',
    '    float major = step(dm, 0.012) * step(0.78, r) * step(r, 0.91) * inSweep;',
    '    float minor = step(dn, 0.007) * step(0.85, r) * step(r, 0.91) * inSweep;',
    '    vec3 tickCol = f >= u_a.z ? vec3(1.0, 0.3, 0.25) : vec3(0.92, 0.94, 0.98);',
    '    c = mix(c, vec4(tickCol, 1.0), max(major, minor * 0.7));',
    '    c = mix(c, vec4(u_color.rgb, 1.0), step(r, 0.05));',
    '    gl_FragColor = vec4(c.rgb * c.a, c.a);',
    '}',
].join('\n');

/* A needle pointing up with its pivot at the bottom centre of its quad: a tapered bar with a soft edge. */
const NEEDLE_FS = [
    'precision mediump float;',
    'uniform vec4 u_color;',
    'varying vec2 v_uv;',
    'void main() {',
    '    float w = mix(0.2, 1.0, v_uv.y);',
    '    float d = abs(v_uv.x - 0.5) * 2.0 - w;',
    '    float a = clamp(-d * 5.0, 0.0, 1.0) * u_color.a;',
    '    gl_FragColor = vec4(u_color.rgb * a, a);',
    '}',
].join('\n');

/* Seven-segment digits, up to four cells across the quad: codes in u_d (0-9, 10 blank, 11 P, 12 r, 13 n, 14 dash).
 * An unlit segment shows as a faint ghost. */
const READOUT_FS = [
    'precision mediump float;',
    'uniform vec4 u_d;',
    'uniform vec4 u_color;',
    'uniform float u_cells;',
    'varying vec2 v_uv;',
    'float mask(float d) {',
    '    if (d < 0.5) return 63.0;',
    '    if (d < 1.5) return 6.0;',
    '    if (d < 2.5) return 91.0;',
    '    if (d < 3.5) return 79.0;',
    '    if (d < 4.5) return 102.0;',
    '    if (d < 5.5) return 109.0;',
    '    if (d < 6.5) return 125.0;',
    '    if (d < 7.5) return 7.0;',
    '    if (d < 8.5) return 127.0;',
    '    if (d < 9.5) return 111.0;',
    '    if (d < 10.5) return 0.0;',
    '    if (d < 11.5) return 115.0;',
    '    if (d < 12.5) return 80.0;',
    '    if (d < 13.5) return 84.0;',
    '    return 64.0;',
    '}',
    'float seg(vec2 p, float x0, float x1, float y0, float y1) { return step(x0, p.x) * step(p.x, x1) * step(y0, p.y) * step(p.y, y1); }',
    'float lit(float bits, float bit) { return mod(floor(bits / bit), 2.0); }',
    'void main() {',
    '    float x = v_uv.x * u_cells;',
    '    float cell = floor(x);',
    '    vec2 p = vec2(fract(x), v_uv.y);',
    '    float lane = cell;',
    '    float code = lane < 0.5 ? u_d.x : lane < 1.5 ? u_d.y : lane < 2.5 ? u_d.z : u_d.w;',
    '    float bits = mask(code);',
    '    float on = 0.0, any = 0.0, s;',
    '    s = seg(p, 0.18, 0.82, 0.04, 0.13); any += s; on += s * lit(bits, 1.0);',
    '    s = seg(p, 0.80, 0.96, 0.10, 0.50); any += s; on += s * lit(bits, 2.0);',
    '    s = seg(p, 0.80, 0.96, 0.50, 0.90); any += s; on += s * lit(bits, 4.0);',
    '    s = seg(p, 0.18, 0.82, 0.87, 0.96); any += s; on += s * lit(bits, 8.0);',
    '    s = seg(p, 0.04, 0.20, 0.50, 0.90); any += s; on += s * lit(bits, 16.0);',
    '    s = seg(p, 0.04, 0.20, 0.10, 0.50); any += s; on += s * lit(bits, 32.0);',
    '    s = seg(p, 0.18, 0.82, 0.455, 0.545); any += s; on += s * lit(bits, 64.0);',
    '    float a = clamp(on, 0.0, 1.0) + clamp(any - on, 0.0, 1.0) * 0.07;',
    '    gl_FragColor = vec4(u_color.rgb * a, a);',
    '}',
].join('\n');

/** the degrees of the needle for a value on a dial that runs 0 to max */
function angleOf(value, max) {
    const f = Math.max(0, Math.min(1, value / max));
    return SWEEP.from + (SWEEP.to - SWEEP.from) * f;
}

/** The digit codes the speed readout shows (in either unit): right aligned, no leading zeros (10 is a blank). */
function speedDigits(kmh) {
    const v = Math.max(0, Math.min(999, Math.round(kmh)));
    const h = Math.floor(v / 100), t = Math.floor(v / 10) % 10, u = v % 10;
    return [h > 0 ? h : 10, h > 0 || t > 0 ? t : 10, u, 10];
}
/** The gear readout's code: a gear 1-9 in drive, P, r or n by the selector, a dash when the car has not said. */
function gearCode(stage, gear) {
    if (stage === 'P') return 11;
    if (stage === 'R') return 12;
    if (stage === 'N') return 13;
    if (typeof gear === 'number' && gear >= 1 && gear <= 9) return gear;
    if (stage === 'D') return 14;
    return 14;
}

/** One needle: remembers where the renderer has it, and replaces its animation when the car's value moves. */
class Needle {
    constructor(cr, ref, max, clock) {
        this.cr = cr; this.ref = ref; this.max = max; this.clock = clock;
        this.anim = 0; this.angle = SWEEP.from;        /* where the last animation was sent to */
        this.from = SWEEP.from; this.since = clock(); this.ms = 1;
        this.timer = null; this.want = null; this.lastSend = 0; this.sent = 0;
    }
    /** where the needle is now, as the renderer plays the last animation (linear from `from` to `angle` over `ms`) */
    at() {
        const k = Math.max(0, Math.min(1, (this.clock() - this.since) / this.ms));
        return this.from + (this.angle - this.from) * k;
    }
    /** the car's new value; sends at most one animation each MIN_SEND_MS, the newest value winning */
    set(value) {
        this.want = value;
        if (this.timer) return;
        const wait = Math.max(0, MIN_SEND_MS - (this.clock() - this.lastSend));
        this.timer = setTimeout(() => this.flush(), wait);
        if (this.timer.unref) this.timer.unref();
    }
    flush() {
        this.timer = null;
        if (this.want === null) return;
        const now = this.clock(), to = angleOf(this.want, this.max), here = this.at();
        this.want = null;
        if (Math.abs(to - this.angle) < MIN_STEP_DEG) return;
        const ms = Math.round(Math.max(60, Math.min(250, now - this.lastSend + 20)));   /* whole ms: the renderer refuses a key time with a fraction */
        this.from = here; this.angle = to; this.since = now; this.ms = ms; this.lastSend = now;
        this.anim = this.cr.animate(this.ref, { property: 'rotate', anim: this.anim, keys: '0:' + here.toFixed(1) + ' ' + ms + ':' + to.toFixed(1) });
        this.sent++;
    }
    stop() { if (this.timer) clearTimeout(this.timer); this.timer = null; this.want = null; }
}

class Theme {
    /** o: { ClusterRender, log, name }; draws nothing until show(true) */
    constructor(o) {
        this.ClusterRender = o.ClusterRender; this.log = o.log; this.name = o.name || 'woodr_cluster';
        this.unit = o.unit || (() => 'kmh');           /* 'mph' or 'kmh': the car always sends km/h */
        this.cr = null; this.refs = []; this.needles = {}; this.digits = ''; this.gearKey = null;
        this.refs2 = {};
        this.t0 = process.hrtime();
        this.clock = () => { const d = process.hrtime(this.t0); return d[0] * 1000 + d[1] / 1e6; };
        this.states = {};
    }
    get on() { return !!this.cr; }
    /** how many layers the theme has up, and how many distinct shaders they use */
    info() { return { layers: this.refs.length, shaders: this.refs.length ? 4 : 0, states: this.states }; }

    show(on) {
        if (on === this.on) return;
        if (!on) { this._down(); return; }
        if (!this.ClusterRender) { this.log.warn('cluster: cluster_render_client missing'); return; }
        this.cr = new this.ClusterRender(this.name);
        this.cr.on('layer', (ref, s, why) => { this.states[ref] = s; if (s === 'error' || s === 'stalled') this.log.warn('cluster: layer ' + ref + ' ' + s + (why ? ' (' + why + ')' : '')); });
        this.cr.on('refused', (op, ref, why) => this.log.warn('cluster: ' + op + ' ' + ref + ' refused: ' + why));
        this.cr.connect();
        this._up();
        this.log.info('cluster: up (' + this.refs.length + ' layers, 4 shaders)');
    }

    /** the dial's top and the readout in the chosen unit */
    _mph() { return this.unit() === 'mph'; }
    _speed(kmh) { return this._mph() ? kmh * 0.621371 : kmh; }

    _up() {
        const cr = this.cr, L = LAYOUT;
        const quad = (o) => { const r = cr.effect(o); if (r) this.refs.push(r); return r; };
        quad({ target: 'panel', klass: 'ambient', x: L.back.x, y: L.back.y, w: L.back.w, h: L.back.h, fs: BACK_FS });
        [['rev', L.rev], ['speed', L.speed]].forEach((pair) => {
            const name = pair[0], g = name === 'speed' && this._mph() ? Object.assign({}, pair[1], { max: 200, majors: 10 }) : pair[1], r = g.d / 2;
            const dial = quad({ target: 'panel', klass: 'content', z: 0, x: g.cx - r, y: g.cy - r, w: g.d, h: g.d, fs: DIAL_FS });
            cr.uniform(dial, 'u_a', [g.majors, g.minors, Math.min(2, g.redFrom / g.max), 0]);
            cr.uniform(dial, 'u_color', g.color);
            const nl = Math.round(r * 0.8), nw = Math.max(10, Math.round(g.d * 0.034));
            const needle = quad({ target: 'panel', klass: 'content', z: 1, x: g.cx - nw / 2, y: g.cy - nl, w: nw, h: nl, px: nw / 2, py: nl, rotate: SWEEP.from, fs: NEEDLE_FS, blend: 'premultiplied' });
            cr.uniform(needle, 'u_color', g.color);
            this.needles[name] = new Needle(cr, needle, g.max, this.clock);
        });
        this.speedRef = quad({ target: 'panel', klass: 'overlay', x: L.readout.x, y: L.readout.y, w: L.readout.w, h: L.readout.h, fs: READOUT_FS, blend: 'premultiplied' });
        cr.uniform(this.speedRef, 'u_color', L.readout.color);
        cr.uniform(this.speedRef, 'u_cells', [3]);
        cr.uniform(this.speedRef, 'u_d', speedDigits(0));
        this.gearRef = quad({ target: 'panel', klass: 'overlay', x: L.gear.x, y: L.gear.y, w: L.gear.w, h: L.gear.h, fs: READOUT_FS, blend: 'premultiplied' });
        cr.uniform(this.gearRef, 'u_color', L.gear.color);
        cr.uniform(this.gearRef, 'u_cells', [1]);
        cr.uniform(this.gearRef, 'u_d', [14, 10, 10, 10]);
        this.digits = speedDigits(0).join(); this.gearKey = 14;
    }

    _down() {
        Object.keys(this.needles).forEach((k) => this.needles[k].stop());
        this.needles = {};
        if (this.cr) { try { this.cr.close(); } catch (e) { /* leaving */ } }
        this.cr = null; this.refs = []; this.states = {}; this.speedRef = 0; this.gearRef = 0;
    }

    /** the car's values (Car.data(): rpm, speed in km/h, stage, gear); each changed value is one small message */
    sample(d) {
        if (!this.cr || !d) return;
        if (typeof d.rpm === 'number' && this.needles.rev) this.needles.rev.set(d.rpm);
        if (typeof d.speed === 'number' && this.needles.speed) {
            const v = this._speed(d.speed);
            this.needles.speed.set(v);
            const dig = speedDigits(v);
            if (dig.join() !== this.digits) { this.digits = dig.join(); this.cr.uniform(this.speedRef, 'u_d', dig); }
        }
        const g = gearCode(d.stage, d.gear);
        if (g !== this.gearKey && this.gearRef) { this.gearKey = g; this.cr.uniform(this.gearRef, 'u_d', [g, 10, 10, 10]); }
    }
}

module.exports = { Theme, Needle, LAYOUT, angleOf, speedDigits, gearCode, SHADERS: { BACK_FS, DIAL_FS, NEEDLE_FS, READOUT_FS }, SWEEP };
