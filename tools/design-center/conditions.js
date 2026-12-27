'use strict';
/**
 * conditions.js - what goes wrong and what takes time in the real car, played on the Design Center's stand-in.
 *
 *   perfect   nothing (the stand-in as it was)
 *   real      what was measured on the owner's G80 in November 2026, with the Waze map up; a guess where nothing was
 *   bad       the same car on a bad day: every fault often enough to see within a minute or two
 *
 * The 'measured' values were renewed from the logs of two drives, 2026-12-26 and 27 (medians; the bad day's map is the busiest
 * tenth). The renderer held all apps to 2000 KB/s there, so of the map's 29 frames a second about 16 got through. HUD pop-ups: 8 in
 * about 105 minutes of driving, gone after 0.8 s as a rule and 5 s at worst. No cluster restart in either log.
 *
 * FIGURES says for every value of the real car where it comes from: 'measured' on the car, 'reported' upstream, or 'guess'. What the bad
 * day changes is made up, and shown as 'made worse'. A recording from the car should replace the guesses. The chances come from a seeded generator, so a run can be had again.
 */
const FIGURES = [
    { key: 'lagMs', label: 'Engine to app, ms', real: 75, bad: 200, from: 'guess' },
    { key: 'appearMs', label: 'Layers appear after, ms', real: [13, 119], bad: [190, 900], from: 'measured' },
    { key: 'linkKBs', label: 'Link to the cluster, KB a second', real: 2000, bad: 2000, from: 'measured' },
    { key: 'mapKB', label: 'Waze map, KB a frame', real: 140, bad: 264, from: 'measured' },
    { key: 'mapFps', label: 'Waze map, frames a second offered', real: 29, bad: 29, from: 'measured' },
    { key: 'popupMs', label: 'HUD taken by the menu button, ms', real: 700, bad: 700, from: 'measured' },
    { key: 'backMs', label: '...and given back after, ms', real: 1500, bad: 1500, from: 'reported' },
    { key: 'popupEvery', label: 'Other HUD pop-ups, every s', real: 780, bad: 25, from: 'measured' },
    { key: 'blankEvery', label: 'HUD blank, app not told, every s', real: 700, bad: 40, from: 'guess' },
    { key: 'blankMs', label: '...for, ms', real: [500, 5000], bad: [2000, 8000], from: 'guess' },
    { key: 'gapEvery', label: 'Car signals stop, every s', real: 0, bad: 30, from: 'guess' },
    { key: 'gapMs', label: '...for, ms', real: [500, 2000], bad: [500, 3000], from: 'guess' },
    { key: 'restartEvery', label: 'Cluster restarts, every s', real: 0, bad: 150, from: 'measured' },
    { key: 'restartMs', label: '...dark for, ms', real: [8000, 60000], bad: [8000, 60000], from: 'reported' },
];
const DROP_AFTER = 10000, DROP_FOR = 30000;                /* cluster-render before 0.8.18, as its change log says */

function random(seed) {
    let a = seed >>> 0;
    return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

class Conditions {
    /** o: { svc, gap(ms): stop the car's signals, say(entry): one line for the page's log, seed } */
    constructor(o) {
        this.svc = o.svc; this.gap = o.gap || (() => {}); this.say = o.say || (() => {});
        this.seed = o.seed || 1; this.v = {}; this.timers = new Set(); this.popups = 0;
        this.set('perfect');
    }

    /** a profile, with an old renderer's dropping of layers or not, and the lag if it is not the profile's own */
    set(name, opt) {
        opt = opt || {};
        this.timers.forEach(clearTimeout); this.timers.clear();
        if (this.popups) { this.popups = 0; this.svc.setStock('hud', false); }
        this.svc.blank('hud', false);
        this.name = name === 'real' || name === 'bad' ? name : 'perfect';
        this.old = !!opt.old && this.name !== 'perfect';
        this.rand = random(this.seed);
        this.v = {};
        FIGURES.forEach((f) => { this.v[f.key] = this.name === 'perfect' ? 0 : f[this.name]; });
        if (typeof opt.lagMs === 'number' && isFinite(opt.lagMs)) this.v.lagMs = Math.max(0, Math.min(1000, opt.lagMs));
        const on = this.name !== 'perfect';
        this.svc.setConditions(on ? { budgetKBs: this.v.linkKBs, appear: () => this.pick('appearMs'), dropAfter: this.old ? DROP_AFTER : 0, dropFor: DROP_FOR,
            load: { bytes: this.v.mapKB * 1000, every: 1000 / this.v.mapFps }, say: (what, text) => this.tell(what, text) } : null);
        this.often('popupEvery', () => this.popup('a pop-up'));
        this.often('blankEvery', () => this.blank());
        this.often('gapEvery', () => this.signalGap());
        this.often('restartEvery', () => this.restart());
    }
    state() { return { name: this.name, old: this.old, lagMs: this.v.lagMs, figures: FIGURES.map((f) => ({ label: f.label, v: this.v[f.key], from: this.name === 'bad' && String(f.bad) !== String(f.real) ? 'made worse' : f.key === 'lagMs' && this.v.lagMs !== f.real ? 'set by you' : f.from })) }; }

    tell(what, text) { this.say({ what: what, text: text }); }
    later(ms, fn) { const t = setTimeout(() => { this.timers.delete(t); fn(); }, ms); this.timers.add(t); }
    /** a value of the profile in use, or of the real car when none is (the page's buttons work in 'perfect' too) */
    pick(key) {
        let x = this.v[key];
        if (!x) x = FIGURES.filter((f) => f.key === key)[0].real;
        return Array.isArray(x) ? Math.round(x[0] + this.rand() * (x[1] - x[0])) : x;
    }
    /** at random, on average every v[key] seconds, never two within a quarter of that */
    often(key, fn) {
        const mean = this.v[key] * 1000;
        if (!mean) return;
        const next = () => this.later(mean * (0.25 - 0.75 * Math.log(1 - this.rand())), () => { fn(); next(); });
        next();
    }

    popup(why) {
        const ms = this.pick('popupMs') + this.pick('backMs');
        this.popups++; this.svc.setStock('hud', true);
        this.tell('popup', 'HUD: BMW\'s own list or pop-up (' + why + '), layers that yield wait ' + ms + ' ms');
        this.later(ms, () => { if (--this.popups === 0) this.svc.setStock('hud', false); });
    }
    menuPressed() { if (this.name !== 'perfect') this.popup('the menu button'); }
    blank() {
        const ms = this.pick('blankMs');
        this.svc.blank('hud', true);
        this.tell('blank', 'HUD: nothing on the glass for ' + ms + ' ms, and the app still told "shown"');
        this.later(ms, () => this.svc.blank('hud', false));
    }
    signalGap() { const ms = this.pick('gapMs'); this.gap(ms); this.tell('gap', 'the car\'s signals stop for ' + ms + ' ms'); }
    restart() { if (this.svc.away) return; const ms = this.pick('restartMs'); this.svc.restart(ms); this.tell('restart', 'the cluster restarts: dark for ' + Math.round(ms / 1000) + ' s'); }
}

module.exports = { Conditions, FIGURES };
