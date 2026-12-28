'use strict';
/**
 * length.js - how long the next clip is.
 *
 * Between two clips the car's video buffer restarts, and that moment is lost (BMW's buffer, not ours to change), so
 * longer clips mean fewer holes. How long a store the buffer accepts is not known: a length is tried, and after two
 * stores in a row that were refused or ended early the next shorter one is used until the app starts again.
 */
const STEPS = [180, 120, 80, 40];

class Length {
    /** get(): the setting, 'set' or seconds; own(): { past, future } from the two number settings */
    constructor(get, own, log) { this.get = get; this.own = own; this.log = log; this.limit = Infinity; this.bad = 0; this.asked = null; }
    /** { past, future } in seconds for the next store */
    next() {
        const want = Number(this.get()), own = this.own();
        if (!(want > 0)) return own;
        const total = Math.min(want, this.limit), past = Math.min(20, own.past);
        return { past: past, future: total - past };
    }
    begin(p) { this.asked = p; }
    /** a store of ours ended: ms it took (null: refused) */
    ended(ms) {
        const p = this.asked; this.asked = null;
        if (!p || !(Number(this.get()) > 0)) return;
        if (ms !== null && ms >= p.future * 800) { this.bad = 0; return; }
        this.bad++;
        const total = p.past + p.future;
        this.log.info('clip length: ' + total + ' s ' + (ms === null ? 'refused' : 'ended after ' + Math.round(ms / 1000) + ' of ' + p.future + ' s') + ' (' + this.bad + ')');
        if (this.bad < 2) return;
        const lower = STEPS.filter((s) => s < total)[0];
        if (lower) { this.limit = lower; this.bad = 0; this.log.warn('clip length: the car does not take ' + total + ' s, using ' + lower + ' s'); }
    }
}

module.exports = { Length: Length, STEPS: STEPS };
