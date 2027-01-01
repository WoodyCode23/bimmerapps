'use strict';
/**
 * themelight.js - the cabin light in the colour nearest the Cluster app's theme, and your own light back afterwards.
 *
 * It is a long temporary effect (light.js temp / back). Because it can outlive this app (the car is switched off with
 * a theme on), your own light is kept in a file until it has been put back. A colour you choose yourself while a theme
 * is on, here, with the stalk or in BMW's menu, wins until you pick another theme. Rev-follow and the garage go first.
 */
const fs = require('fs');
const { slotOf } = require('./light');
/* the car's own presets; it has no orange, so the fire is red and the brass is the warm white */
const PRESETS = { space: 5, deep: 6, storm: 9, volcano: 3, aurora: 10, sound: 8, steam: 7 };
const MISSES = 10, MISSES_START = 60, SETTLE_MS = 6000;
const MENU = 'statusMenuAmbientePanoramicRoofInteriorLighting';

class ThemeLight {
    /** o = { light, file, read() the cluster's file or null, busy() another effect is on, log } */
    constructor(o) {
        this.o = o; this.n = 0; this.skip = null; this.reached = false; this.at = 0; this.missed = 0; this.heard = false; this.want = null;
        const saved = this._load();
        if (saved) o.light.held = saved;          /* read at the car's first report (light.js) */
    }
    _load() { try { const s = JSON.parse(fs.readFileSync(this.o.file, 'utf8')); return s && s.n && s.base ? s : null; } catch (e) { return null; } }
    _save() { try { fs.writeFileSync(this.o.file + '.tmp', JSON.stringify({ n: this.n, base: this.o.light.base })); fs.renameSync(this.o.file + '.tmp', this.o.file); return true; } catch (e) { return false; } }
    _forget() { try { fs.unlinkSync(this.o.file); } catch (e) { /* none */ } }
    _look() {
        const c = this.o.read();
        if (c) { this.missed = 0; this.heard = true; this.want = c.on === true && c.light === true && Object.prototype.hasOwnProperty.call(PRESETS, c.theme) ? c.theme : null; }
        else if (++this.missed >= (this.heard ? MISSES : MISSES_START)) this.want = null;
        else if (!this.heard && this.n) return undefined;      /* just started: the cluster may still be on its way */
        return this.want;
    }
    /** once a second */
    tick(now) {
        const L = this.o.light;
        if (!L.proxy || !L.state.seen) return;
        if (L.resumed) { this.n = L.resumed; L.resumed = 0; this.at = now; }
        else if (L.held === null && this._load() && !this.n) this._forget();
        const id = this._look();
        if (id === undefined || this.o.busy()) return;
        if (this.n) {
            const raw = L.state.raw[MENU], slot = slotOf(raw);
            if (slot === this.n) this.reached = true;
            const own = !L.inEffect, menu = this.reached && raw !== undefined && raw !== null && slot !== this.n && Math.abs(now - this.at) > SETTLE_MS;
            if (own || menu) {
                if (menu && !own) L.adopt();
                this.n = 0; this.skip = id; this._forget();
                this.o.log.info('theme light: you chose a colour, yours stays until the next theme');
            }
        }
        if (this.skip && this.skip !== id) this.skip = null;
        const n = id && id !== this.skip ? PRESETS[id] : 0;
        if (n === this.n) return;
        if (!n) { this.n = 0; L.back('theme off'); this._forget(); return; }
        const was = this.n;
        L.temp(n, null, 'theme ' + id);
        this.n = n; this.reached = false; this.at = now;
        if (!this._save() && !was) this.o.log.warn('theme light: your own colour could not be kept in a file');
    }
    /** after another effect: back to the theme's colour if one is on, else to your own light */
    rest(why) {
        const L = this.o.light;
        if (!this.n) { L.back(why); return; }
        L.temp(this.n, L.baseBrightness(), 'back to the theme (' + why + ')');
        this.reached = false; this.at = Date.now();
    }
}
module.exports = { ThemeLight: ThemeLight, PRESETS: PRESETS };
