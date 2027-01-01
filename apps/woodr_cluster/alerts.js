'use strict';
/**
 * alerts.js - keeps the place of BMW's own messages (Check Control: low temperature, tyre pressure, doors) clear.
 *
 * The cluster shows them at the bottom in the middle, UNDER whatever an app draws on its panel, so a theme hid their
 * upper part (seen on Ryan's G80, 2026-12-31). The renderer can leave a window open through every layer
 * (cluster-render "Cut-outs", 0.8.15 and newer); what the cluster draws there itself then shows.
 *
 * The window is shut ONLY while the car's list of messages is being heard and is empty. Not heard yet, signal gone,
 * values that make no sense, a message listed: open. So a car without the signal always shows the messages, at the
 * price of a plain patch in the theme.
 *
 * The signal (KombiIF statusMenuCCMessage, numberCheckControlMessage1 to 3, a number while its message is listed) and
 * about where the messages appear were found by james10424 (idrive7-custom) and ALMSTRA (idv7lol); this code is our own.
 */
const WINDOW = { x: 690, y: 540, w: 680, h: 180 };
const ID = 7, LINGER_MS = 2000;                         /* stays open this long after the last message went */
const IFACE = 'de.bmw.infotainment.KombiIF', FIELD = 'statusMenuCCMessage';
const KEYS = ['numberCheckControlMessage1', 'numberCheckControlMessage2', 'numberCheckControlMessage3'];

/** the messages listed, or null when the value does not say: 0 and 65534 are an empty place, 65535 is "not available" */
function listed(v) {
    if (!v || typeof v !== 'object') return null;
    const n = KEYS.map((k) => v[k]).filter((x) => typeof x === 'number' && isFinite(x));
    if (!n.length || n.every((x) => x >= 65535)) return null;
    return n.filter((x) => x > 0 && x < 65534);
}

class Alerts {
    /** o: { log, cr() -> the renderer connection in use, or null } */
    constructor(o) { this.o = o; this.ids = null; this.clearAt = 0; this.cr = null; this.shown = null; this.said = {}; this.n = 0; }
    /** the car's list changed; null: it went away */
    feed(v, now) {
        const ids = v === null ? null : listed(v), s = v === null ? 'gone' : JSON.stringify(v);
        if (!this.said[s] && this.n < 40) { this.said[s] = true; this.n++; this.o.log.info('alerts: ' + s.slice(0, 200)); }
        if (ids && !ids.length && (!this.ids || this.ids.length)) this.clearAt = now;
        this.ids = ids; this.tick(now);
    }
    open(now) { return !this.ids || this.ids.length > 0 || now - this.clearAt < LINGER_MS; }
    /** for the app's screen */
    says() { return !this.ids ? 'BMW\'s messages: their place stays open (the car\'s list is not heard).' : this.ids.length ? 'BMW has a message up: its place is open.' : 'BMW\'s messages: none now. Their place opens by itself.'; }
    /** the window as it should be now, on the connection in use (a theme change makes a new one) */
    tick(now) {
        const cr = this.o.cr(), open = this.open(now);
        if (cr === this.cr && open === this.shown) return;
        if (!cr) { this.cr = null; this.shown = null; return; }
        this.cr = cr; this.shown = open;
        cr.cutout('panel', open ? WINDOW : null, ID);
        this.o.log.info('alerts: the messages\' place is ' + (open ? 'open' + (this.ids ? ' for ' + (this.ids.join(', ') || 'a moment more') : ' (the car\'s list is not heard)') : 'covered by the theme, nothing listed'));
    }
    start(signals) {
        this.timer = setInterval(() => this.tick(Date.now()), 250); if (this.timer.unref) this.timer.unref();
        if (!signals || !signals.watch) return;
        const h = {}; h[FIELD] = (v) => this.feed(v, Date.now());
        Promise.resolve(signals.watch(IFACE, '1', h, this.o.log)).then((sub) => {
            this.sub = sub;
            const t = setInterval(() => { if (sub && sub.available === false && this.ids) this.feed(null, Date.now()); }, 1000); if (t.unref) t.unref();
        }).catch((e) => this.o.log.warn('alerts: ' + (e && e.message || e)));
    }
}

module.exports = { Alerts, listed, WINDOW, ID, LINGER_MS };
