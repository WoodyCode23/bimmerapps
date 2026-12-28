'use strict';
/**
 * drive.js - one drive for all three screens: the car's own dials on the page and both apps read the same values.
 * at(t) is the drive at t seconds, always the same for the same t: idle in P, away through the gears, a cruise, hard
 * braking to a stop, round again every LOOP_S seconds. Values as the emulator's 'sig' message takes them (km/h).
 */
const LOOP_S = 60;
const SHIFT = 7000;                                        /* rpm at which it changes up */
const RATIO = [0, 165, 104, 75, 58, 46, 38, 32, 27];       /* rpm per km/h in each gear: made up, near enough to a G80's */

/** km/h over the loop: [second, speed], straight lines between */
const PLAN = [[0, 0], [6, 0], [9, 60], [13, 112], [18, 160], [23, 192], [27, 150], [33, 112], [42, 112], [45, 140], [52, 0], [LOOP_S, 0]];

function speedAt(t) {
    for (let i = 1; i < PLAN.length; i++) {
        if (t <= PLAN[i][0]) { const a = PLAN[i - 1], b = PLAN[i]; return a[1] + (b[1] - a[1]) * (t - a[0]) / (b[0] - a[0]); }
    }
    return 0;
}

function at(sec) {
    const t = ((sec % LOOP_S) + LOOP_S) % LOOP_S;
    const speed = speedAt(t), ahead = speedAt(Math.min(LOOP_S, t + 0.25)), g = (ahead - speed) / 3.6 / 0.25 / 9.81;
    const parked = t < 4 || t > 56;
    /* pulling: the lowest gear under the shift speed; cruising or slowing: the highest that keeps 1800 rpm */
    let n = 1;
    if (g > 0.05) { while (n < 8 && speed * RATIO[n] > SHIFT) n++; } else { n = 8; while (n > 1 && speed * RATIO[n] < 1800) n--; }
    const rpm = parked ? 850 : Math.max(850, Math.min(7200, speed * RATIO[n]));
    return { rpm: Math.round(rpm), speed: Math.round(speed * 64) / 64, gear: parked ? 'P' : 'D' + n, coolant: 90, oil: 95,
        gLong: Math.round(g * 100) / 100, gLat: 0, torque: g > 0.05 ? 550 : speed > 0 ? 120 : 40 };
}

module.exports = { at, LOOP_S };
