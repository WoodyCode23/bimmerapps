'use strict';
/**
 * demo.js - made-up revs and speed for filming a theme while the car is parked. Only with the selector in P and the
 * car standing still; it ends the moment either changes, when the car's own values stop coming, or after 10 minutes.
 */
const LOOP_MS = 16000, MAX_MS = 600000;
const GEARS = [[0, 0, 800, 800, 0, 0], [1500, 1, 1200, 7300, 0, 55], [3500, 2, 4300, 7300, 55, 95], [6000, 3, 4700, 7400, 95, 140], [9000, 4, 5000, 7600, 140, 190], [12000, 4, 7600, 800, 190, 0]];

/** the made-up values, t ms into the loop */
function at(t) {
    t = t % LOOP_MS;
    let i = 0; while (i + 1 < GEARS.length && GEARS[i + 1][0] <= t) i++;
    const g = GEARS[i], end = i + 1 < GEARS.length ? GEARS[i + 1][0] : LOOP_MS, k = (t - g[0]) / (end - g[0]), e = i === 5 ? k * k * (3 - 2 * k) : 1 - Math.pow(1 - k, 1.6);
    return { rpm: Math.round(g[2] + (g[3] - g[2]) * e), speed: g[4] + (g[5] - g[4]) * e, stage: i === 0 ? 'P' : 'D', gear: g[1] };
}

class Demo {
    /** o: { on(), off(), draw(values) } */
    constructor(o) { this.o = o; this.car = {}; this.carAt = 0; this.from = 0; }
    real(d, now) {
        if (!d) return;
        if (typeof d.speed === 'number') { this.car.speed = d.speed; this.carAt = now; }
        if (d.stage !== undefined) this.car.stage = d.stage;
    }
    get parked() { return this.car.stage === 'P' && typeof this.car.speed === 'number' && this.car.speed < 0.5; }
    /** true while it draws */
    tick(now) {
        if (!this.o.on()) { this.from = 0; return false; }
        if (!this.parked || now - this.carAt > 15000 || (this.from && now - this.from > MAX_MS)) { this.from = 0; this.o.off(); return false; }
        if (!this.from) this.from = now;
        this.o.draw(at(now - this.from));
        return true;
    }
}

module.exports = { Demo, at };
