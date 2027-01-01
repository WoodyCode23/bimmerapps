'use strict';
/**
 * match.js - tells the other Woody apps which theme is on, so the head-up display and the cabin lights can match it.
 *
 * cluster.theme.json: { on, theme, hud, light }, written when it changes and again every BEAT_MS. A reader that finds
 * it old knows this app is gone and goes back to its own look.
 */
const BEAT_MS = 5000, FILE = 'cluster.theme.json';
class Match {
    constructor(shared) { this.shared = shared; this.last = ''; this.at = 0; }
    /** match: 'all' | 'hud' | 'off' */
    tick(now, showing, theme, match) {
        const on = showing === true && match !== 'off';
        const o = { on: on, theme: theme, hud: on, light: on && match !== 'hud' }, key = JSON.stringify(o);
        if (key === this.last && (!on || Math.abs(now - this.at) < BEAT_MS)) return false;
        if (this.shared.write(FILE, o) === false) return false;
        this.last = key; this.at = now;
        return true;
    }
}
module.exports = { Match: Match, FILE: FILE, BEAT_MS: BEAT_MS };
