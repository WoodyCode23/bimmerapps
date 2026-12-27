'use strict';
/**
 * glide.js - one number of a shader (a uniform, 0 to 1) that follows a value from the car without corners.
 *
 * The same motion as HUD's rev bar (apps/woodr_hud/revfx.js): each new value becomes one short curve that leaves with
 * the speed the number already has and arrives, about when the next value is due, where the value is expected to be.
 * The renderer plays the curve; nothing is sent per frame.
 */
const LEAD = 0.9, RATE_MS = 50, STEPS = 6, MIN_SEND_MS = 50;
const clamp01 = (v) => (v > 0 ? (v < 1 ? v : 1) : 0);

class Glide {
    constructor(cr, ref, name, max) {
        this.cr = cr; this.ref = ref; this.name = name; this.max = max;
        this.path = null; this.last = null; this.lastAt = 0; this.rate = 0; this.every = 0; this.anim = 0; this.sent = 0;
    }
    /** after a reconnect: the next value starts a new animation */
    again() { this.anim = 0; this.last = null; }
    at(now) {
        if (!this.path) return 0;
        const k = this.path.keys, s = now - this.path.t;
        if (s <= 0) return k[0][1];
        for (let i = 1; i < k.length; i++) if (s < k[i][0]) return k[i - 1][1] + (k[i][1] - k[i - 1][1]) * (s - k[i - 1][0]) / (k[i][0] - k[i - 1][0]);
        return k[k.length - 1][1];
    }
    set(value, now) {
        if (this.last !== null && (value === this.last || now - this.lastAt < MIN_SEND_MS) && now - this.lastAt < 500) return;
        const to = clamp01(value / this.max), dt = now - this.lastAt, near = this.last !== null && dt < 300;
        if (near) this.every = this.every ? this.every * 0.9 + dt * 0.1 : dt;
        const rate = near ? (value - this.last) / this.max / (dt * 0.5 + this.every * 0.5) : 0, w = near ? 1 - Math.exp(-dt / RATE_MS) : 1;
        this.rate = this.rate * (1 - w) + rate * w; this.last = value; this.lastAt = now;
        const T = Math.max(120, Math.min(180, Math.round(this.every || 100))), v = Math.abs(this.rate) < 2e-5 ? 0 : this.rate * LEAD;
        const p0 = this.at(now), v0 = (this.at(now + 8) - p0) / 8 * T, p1 = clamp01(to + v * T), v1 = p1 <= 0 || p1 >= 1 ? 0 : v * T, keys = [[0, p0]];
        for (let i = 1; i <= STEPS; i++) {
            const u = i / STEPS, u2 = u * u, u3 = u2 * u;
            keys.push([Math.round(T * u), clamp01(p0 * (2 * u3 - 3 * u2 + 1) + v0 * (u3 - 2 * u2 + u) + p1 * (3 * u2 - 2 * u3) + v1 * (u3 - u2))]);
        }
        for (let i = 1; i <= 3; i++) { const u = i / 3; keys.push([Math.round(T * (1 + u)), clamp01(p1 + v1 * (u - u * u / 2))]); }
        if (this.path && keys.every((k) => Math.abs(k[1] - p0) < 0.0008) && Math.abs(this.at(now + 1000) - p0) < 0.0008) return;
        this.anim = this.cr.animate(this.ref, { property: 'uniform', name: this.name, anim: this.anim || undefined, keys: keys.map((k) => k[0] + ':' + k[1].toFixed(4)).join(' ') }) || this.anim;
        this.path = { t: now, keys: keys }; this.sent++;
    }
}

module.exports = { Glide };
