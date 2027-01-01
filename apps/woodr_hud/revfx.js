'use strict';
/**
 * revfx.js - the rev bar drawn by the cluster itself (HUD 0.10).
 *
 * The older bar (strip.js drawBar) is a picture: every change of the revs sends pixels to the display, up to 30
 * times a second, over the one link the cluster's map also uses. This one is an effect layer: a small shader the
 * cluster's own graphics chip draws at its own frame rate, with the bar's length as one number (u_fill) that the
 * renderer moves by itself between the car's reports (cluster-render PROTOCOL.md "Animations": nothing is sent
 * per frame). A report from the car is one short message; the blink at the shift point is one looping animation.
 *
 * The look is strip.js's: the band leaning right, white, yellow, red, a gap at every 1000 rpm, the numbers 1 to 7
 * over it (their shapes go once as a small picture: red channel the numbers, green the half-way ticks).
 *
 * On the car since 2026-12-27. If the renderer refuses the layer or its shader, `failed` is set and HUD goes back to
 * the picture for the rest of the run.
 */
const { RPM_FULL, band, barMasks } = require('./strip');
const { rgb } = require('./palette');

const BAR_FS = `#version 100
precision mediump float;
uniform sampler2D u_nums;
uniform float u_fill;
uniform float u_on;
uniform vec4 u_geo;
uniform vec4 u_zone;
uniform vec4 u_low;
uniform vec4 u_high;
uniform vec4 u_off;
uniform vec4 u_edge;
varying vec2 v_uv;
const vec3 YELLOW = vec3(1.0, 0.827, 0.302);
const vec3 ACCENT = vec3(1.0, 0.122, 0.239);
const vec3 TRACK = vec3(0.29, 0.071, 0.125);
const vec3 DIM = vec3(0.553, 0.557, 0.588);
void main() {
    vec2 p = v_uv * u_geo.xy;
    float y0 = u_geo.z, y1 = u_geo.y - 1.0, lean = u_geo.w, span = u_geo.x - lean - 1.0;
    float fill = clamp(u_fill, 0.0, 1.0);
    vec4 c = vec4(0.0);
    if (p.y >= y0 && p.y <= y1) {
        float f = (p.x - lean * (y1 - p.y) / (y1 - y0)) / span;
        if (f >= 0.0 && f <= 1.0) {
            vec3 col = f < u_zone.y ? u_off.rgb : TRACK;
            if (f <= fill) {
                vec3 base = mix(u_low.rgb, u_high.rgb, f / max(u_zone.x, 0.01));
                base = mix(base, u_edge.rgb, u_edge.a * (1.0 - smoothstep(0.0, 0.1, fill - f)));
                col = f < u_zone.x ? base : (f < u_zone.y ? YELLOW : ACCENT);
                if (p.y > y0 + (y1 - y0) * 0.55) col *= 0.75;
                if (fill * span > 4.0 && (fill - f) * span < 3.0) col = u_edge.rgb;
            }
            float k = f * u_zone.w;
            float near = floor(k + 0.5);
            if (near > 0.5 && near < u_zone.w - 0.1 && abs(k - near) * span / u_zone.w < 1.0) col = vec3(0.0);
            c = vec4(col, 1.0);
        }
    } else if (u_zone.z > 0.5 && p.y < y0) {
        vec4 m = texture2D(u_nums, v_uv);
        float at = (p.x - lean - 1.0) / span;
        float mark = floor(at * u_zone.w + 0.5) / u_zone.w;
        vec3 ncol = mark >= u_zone.y - 0.001 ? ACCENT : (mark <= fill ? vec3(1.0) : DIM);
        vec3 tcol = at >= u_zone.y - 0.001 ? ACCENT : DIM;
        float a = max(m.r, m.g);
        c = vec4(m.r >= m.g ? ncol : tcol, a);
    }
    gl_FragColor = vec4(c.rgb, c.a * u_on);
}`;

/* without a theme: white, no glow */
const PLAIN = { low: [0.902, 0.902, 0.918, 1], high: [0.902, 0.902, 0.918, 1], off: [0.165, 0.165, 0.192, 1], edge: [1, 1, 1, 0] };
function colours(p) { return p ? { low: rgb(p.low).concat(1), high: rgb(p.high).concat(1), off: rgb(p.off).concat(1), edge: rgb(p.edge).concat(0.6) } : PLAIN; }

const MIN_GAP_MS = 25;     /* two values closer than this (a speed and an engine speed together) count as one */
const LEAD = 0.9;          /* how much of the revs' own movement is guessed ahead: with less, a steady pull lags and steps */
const RATE_MS = 50;        /* how long the revs' own speed is averaged over */
const STEPS = 6;           /* straight pieces a curve is sent as */

const clamp01 = (v) => (v > 0 ? (v < 1 ? v : 1) : 0);

class RevFx {
    constructor(cr, log, Canvas) {
        this.cr = cr; this.log = log; this.Canvas = Canvas;
        this.layer = 0; this.nums = 0; this.geom = ''; this.zone = ''; this.pal = null; this.failed = false;
        this.anim = 0; this.blinkAnim = 0; this.blinking = false;
        this.path = null;                 /* the keys last sent: { t, keys: [[ms, fill], ...] } */
        this.last = null; this.lastAt = 0; this.rate = 0; this.every = 0; this.n = 0; this.sent = 0;
        if (cr && cr.on) {
            cr.on('layer', (ref, state, why) => { if (ref === this.layer && state === 'error') this._fail('layer error' + (why ? ': ' + why : '')); });
            cr.on('refused', (op, ref, why) => { if (ref && (ref === this.layer || ref === this.nums)) this._fail(op + ' refused' + (why ? ': ' + why : '')); });
            cr.on('ready', () => { this.path = null; });      /* a reconnect: the client sends the layer again, the keys start afresh */
        }
    }
    _fail(why) {
        if (this.failed) return;
        this.failed = true;
        this.log.warn('rev bar: the cluster does not take the shader bar (' + why + '), back to the picture');
        this.hide();
    }
    /** where the bar is now, as the renderer plays the keys last sent (0..1 of the band) */
    at(now) {
        const p = this.path;
        if (!p) return this.shown === undefined ? 0 : this.shown;
        const s = now - p.t, k = p.keys;
        if (s <= 0) return k[0][1];
        for (let i = 1; i < k.length; i++) if (s < k[i][0]) return k[i - 1][1] + (k[i][1] - k[i - 1][1]) * (s - k[i - 1][0]) / (k[i][0] - k[i - 1][0]);
        return k[k.length - 1][1];
    }
    /** how fast the bar moves now (band lengths a ms), from the same keys */
    speedAt(now) { return this.path ? (this.at(now + 8) - this.at(now)) / 8 : 0; }
    /**
     * A new report from the car. The bar leaves with the speed it already has and arrives, when the next report is
     * due, where the revs are expected to be, moving as fast as they do: one curve after another without a corner.
     * (0.10.0 joined straight lines and timed the reports by a 33 ms look at the value: the bar changed its speed
     * at every report, "jumpy" on the car 2026-12-27.) If the next report is late the bar coasts to a stop.
     */
    _report(rpm, when, now, zones, span) {
        const dt = when - this.lastAt, near = this.last !== null && dt > 15 && dt < 300;
        if (near) { this.every = this.every ? this.every * 0.9 + dt * 0.1 : dt; this.n++; }
        /* the reports' spacing shakes by the unit's load, the revs do not: the usual spacing counts for half */
        let rate = near ? (rpm - this.last) / (dt * 0.5 + this.every * 0.5) : 0;                  /* rpm a ms */
        if (Math.abs(rate) > 20) rate = 0;
        /* eased by time, not by count: values 30 ms apart each count for less than ones 110 ms apart */
        const w = near ? 1 - Math.exp(-dt / RATE_MS) : 1;
        this.rate = this.rate * (1 - w) + rate * w;
        this.last = rpm; this.lastAt = when;
        const T = Math.max(120, Math.min(180, Math.round(this.every || 100))), full = RPM_FULL;
        const top = Math.max(rpm, zones.shift || full), lim = (v) => clamp01(Math.max(0, Math.min(top, v)) / full);
        const still = Math.abs(this.rate) < 0.2, v = still ? 0 : this.rate * LEAD;
        const p0 = this.at(now), v0 = this.speedAt(now) * T, p1 = lim(rpm + v * T), v1 = p1 * full >= top || p1 <= 0 ? 0 : v / full * T;
        const keys = [[0, p0]];
        for (let i = 1; i <= STEPS; i++) {
            const u = i / STEPS, u2 = u * u, u3 = u2 * u;
            const y = p0 * (2 * u3 - 3 * u2 + 1) + v0 * (u3 - 2 * u2 + u) + p1 * (3 * u2 - 2 * u3) + v1 * (u3 - u2);
            keys.push([Math.round(T * u), Math.min(top / full, clamp01(y))]);
        }
        for (let i = 1; i <= 3; i++) { const u = i / 3; keys.push([Math.round(T * (1 + u)), Math.min(top / full, clamp01(p1 + v1 * (u - u * u / 2)))]); }
        const px = (x) => Math.round(x * span), rest = px(p0);
        if (this.path && keys.every((k) => px(k[1]) === rest) && px(this.at(now + 1000)) === rest) return;
        this.anim = this.cr.animate(this.layer, { property: 'uniform', name: 'u_fill', anim: this.anim || undefined,
            keys: keys.map((k) => k[0] + ':' + k[1].toFixed(4)).join(' ') }) || this.anim;
        this.path = { t: now, keys: keys };
        this.sent++;
    }
    hide() {
        if (this.layer && this.cr) { try { this.cr.drop(this.layer); } catch (e) { /* going */ } }
        if (this.nums && this.cr) { try { this.cr.drop(this.nums); } catch (e) { /* going */ } }
        this.layer = 0; this.nums = 0; this.geom = ''; this.zone = ''; this.anim = 0; this.blinkAnim = 0; this.blinking = false; this.path = null;
    }
    _make(g) {
        const cr = this.cr, b = band(g.w, g.h);
        this.layer = cr.effect({ target: 'hud', klass: 'overlay', z: 7, x: g.x, y: g.y, w: g.w, h: g.h, fs: BAR_FS, blend: 'alpha' });
        if (!this.layer) { this._fail('no layer'); return false; }
        if (b.tall) {
            this.nums = cr.asset({ target: 'hud', w: g.w, h: g.h, sampling: 'nearest' });
            if (!this.nums) { this._fail('no asset'); return false; }
            cr.pixels(this.nums, null, barMasks(g.w, g.h, this.Canvas));
            cr.bind(this.layer, 'u_nums', this.nums);
        }
        cr.uniform(this.layer, 'u_geo', [g.w, g.h, b.y0, b.lean]);
        cr.uniform(this.layer, 'u_on', [1]);
        cr.uniform(this.layer, 'u_fill', [this.at(Date.now())]);
        this.zone = ''; this.pal = null; this.path = null; this.anim = 0; this.blinkAnim = 0; this.blinking = false;
        this.log.info('rev bar: drawn by the cluster (shader layer ' + this.layer + ')');
        return true;
    }
    /**
     * g: the layer's place { x, y, w, h }; rpm: the car's latest engine speed (or the test's); zones: { yellow, red,
     * shift } rpm; flash: at the shift point. Called often (every 16 ms or so): a message goes only when the car
     * reported a new value, the zones moved or the blink starts or stops. at: when that value arrived (now, if absent).
     */
    show(g, rpm, zones, flash, now, at, palette) {
        if (this.failed || !this.cr) return false;
        const geom = JSON.stringify(g);
        if (geom !== this.geom) { const keep = this.at(now); this.hide(); this.shown = keep; this.geom = geom; if (!this._make(g)) return false; }
        const cr = this.cr, b = band(g.w, g.h);
        const pal = palette ? palette.id : 'plain';
        if (pal !== this.pal) {
            const c = colours(palette);
            ['low', 'high', 'off', 'edge'].forEach((k) => cr.uniform(this.layer, 'u_' + k, c[k]));
            this.pal = pal;
        }
        const zone = zones.yellow + '|' + zones.red;
        if (zone !== this.zone) {
            cr.uniform(this.layer, 'u_zone', [clamp01(zones.yellow / RPM_FULL), clamp01(zones.red / RPM_FULL), b.tall ? 1 : 0, RPM_FULL / 1000]);
            this.zone = zone;
        }
        if (typeof rpm === 'number' && isFinite(rpm) && (this.last === null || (rpm !== this.last && now - this.lastAt >= MIN_GAP_MS) || now - this.lastAt >= 500)) this._report(rpm, at || now, now, zones, b.span);
        if (!!flash !== this.blinking) {
            this.blinking = !!flash;
            if (flash) this.blinkAnim = cr.animate(this.layer, { property: 'uniform', name: 'u_on', loop: true, interp: 'step', anim: this.blinkAnim || undefined, keys: '0:1 120:0 240:1' }) || this.blinkAnim;
            else { if (this.blinkAnim) cr.stop(this.layer, this.blinkAnim); cr.uniform(this.layer, 'u_on', [1]); }
        }
        return true;
    }
}

module.exports = { RevFx: RevFx, BAR_FS: BAR_FS };
