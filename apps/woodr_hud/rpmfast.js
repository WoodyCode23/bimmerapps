'use strict';
/**
 * rpmfast.js - the engine speed from the car's display data, when that comes more often than the usual signal.
 *
 * The usual one (CDS statusEngineSpeed2) gives a new value about every 120 ms on a G80 (measured 2026-12-27). BMW's
 * DisplayDataServer sends the head-up display its own values in one struct (functionalLibraryData), an `rpm` among
 * them. How often it comes, and its scale, are not documented, so nothing is assumed: it is used only after it has
 * been seen to say the same as the usual signal, at a known scale, and to change clearly more often. It is dropped
 * again when the two part or it goes quiet. What was measured is logged. Read-only.
 *
 * (On the car, 2026-12-27: display data 6 new values a second, the usual signal 11, the road speed 25.) So the road
 * speed fills in between: with a gear driving and the clutch or converter closed, the revs are the speed times a
 * fixed ratio. Once the last reports agree on that ratio, each new speed moves the revs on from the last report;
 * a shift, a slipping wheel or a stop breaks the agreement at the next report and the reports stand alone again.
 */
const IFACE = 'de.bmw.infotainment.displaydataserver.DisplayDataServer', FIELD = 'functionalLibraryData';
const SCALES = [1, 0.25, 0.5, 10, 50], NEED = 40, LOCK_N = 4, LOCK_SPREAD = 0.015, LOCK_MIN_KMH = 15, ANCHOR_MS = 400, QUIET_MS = 400, TELL_MS = 10 * 60000;

class RpmFast {
    constructor(log) {
        this.log = log; this.scale = 0; this.using = false; this.value = null; this.at = 0;
        this.usual = null; this.usualAt = 0; this.usualBefore = null; this.usualBeforeAt = 0;
        this.fits = SCALES.map(() => 0); this.seen = 0; this.apart = 0;
        this.kmh = null; this.kmhAt = 0; this.anchorKmh = null; this.ratios = []; this.lockedFor = 0;
        this.nFast = 0; this.nUsual = 0; this.from = 0; this.told = 0; this.raw = null;
    }
    start(signals) {
        return Promise.resolve().then(() => signals.watch(IFACE, '1', { [FIELD]: (v) => this.fast(v && v.rpm, Date.now()) }, this.log))
            .then((s) => { this.log.info('display data revs' + (s && s.error ? ' not available: ' + s.error : ': listening')); return s; });
    }
    /** a new road speed (km/h) */
    speed(kmh, now) { if (typeof kmh === 'number' && isFinite(kmh)) { this.kmh = kmh; this.kmhAt = now; } }
    /** the revs per km/h while the last reports agree on it, else 0 */
    ratio() {
        const r = this.ratios;
        if (r.length < LOCK_N) return 0;
        const lo = Math.min.apply(null, r), hi = Math.max.apply(null, r);
        return hi - lo <= lo * LOCK_SPREAD ? r[r.length - 1] : 0;
    }
    /** a new value of the usual signal */
    slow(rpm, now) {
        if (typeof rpm !== 'number' || !isFinite(rpm)) return;
        if (rpm !== this.usual) this.nUsual++;
        this.usualBefore = this.usual; this.usualBeforeAt = this.usualAt;
        this.usual = rpm; this.usualAt = now;
        this.anchorKmh = this.kmh;
        if (this.kmh !== null && this.kmh >= LOCK_MIN_KMH && now - this.kmhAt < 150 && rpm > 900) { this.ratios.push(rpm / this.kmh); if (this.ratios.length > LOCK_N) this.ratios.shift(); }
        else this.ratios = [];
        this._judge(now);
    }
    /** a struct from the display data */
    fast(raw, now) {
        if (typeof raw !== 'number' || !isFinite(raw) || raw >= 65530) return;
        if (raw === this.raw) return;                       /* the struct also comes for its other fields */
        this.raw = raw; this.nFast++;
        const steady = this.usual !== null && this.usualBefore !== null && now - this.usualAt < 300 && Math.abs(this.usual - this.usualBefore) < 150;
        if (steady && this.usual > 500) {
            const near = (k) => Math.abs(raw * k - this.usual) <= Math.max(60, this.usual * 0.04);
            this.seen++;
            SCALES.forEach((k, i) => { if (near(k)) this.fits[i]++; });
            if (this.scale) this.apart = near(this.scale) ? 0 : this.apart + 1;
        }
        if (this.scale) { this.value = raw * this.scale; this.at = now; }
        this._judge(now);
    }
    _judge(now) {
        if (!this.from) this.from = now;
        if (!this.scale && this.seen >= NEED) {
            const best = this.fits.indexOf(Math.max.apply(null, this.fits));
            if (this.fits[best] >= this.seen * 0.8) this.scale = SCALES[best];
            else { this.fits = SCALES.map(() => 0); this.seen = 0; }
        }
        if (this.scale && this.apart >= 8) {
            this.log.info('display data revs: no longer the same as the usual signal, left alone');
            this.scale = 0; this.using = false; this.value = null; this.apart = 0; this.seen = 0; this.fits = SCALES.map(() => 0);
        }
        const span = now - this.from;
        if (span < 10000) return;
        /* judged on stretches in which the revs moved: a steady engine says nothing about either rate */
        if (this.nUsual >= 20) {
            const was = this.using;
            this.using = !!this.scale && this.nFast > this.nUsual * 1.3;
            if (this.using !== was || now - this.told > TELL_MS) {
                this.told = now;
                this.log.info('revs: usual signal ' + (this.nUsual * 1000 / span).toFixed(1) + ' new values a second, display data ' + (this.nFast * 1000 / span).toFixed(1)
                    + ' (scale ' + (this.scale || '?') + '): using ' + (this.using ? 'the display data' : 'the usual signal'));
            }
        }
        this.from = now; this.nFast = 0; this.nUsual = 0;
    }
    /** { rpm, at } to draw now, or null when nothing is known */
    get(now) {
        if (this.using && this.value !== null && now - this.at < QUIET_MS && this.at >= this.usualAt - 200) return { rpm: this.value, at: this.at };
        const k = this.kmhAt > this.usualAt && now - this.usualAt < ANCHOR_MS && this.anchorKmh !== null ? this.ratio() : 0;
        if (k) return { rpm: Math.max(0, this.usual + (this.kmh - this.anchorKmh) * k), at: this.kmhAt };
        return this.usual === null ? null : { rpm: this.usual, at: this.usualAt };
    }
}

module.exports = { RpmFast: RpmFast, IFACE: IFACE, FIELD: FIELD };
