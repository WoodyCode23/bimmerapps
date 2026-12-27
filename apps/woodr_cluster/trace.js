'use strict';
/**
 * trace.js - records what the car sends and when, so the Design Center can play a real drive (tools/design-center).
 *
 * Off unless a file named cluster.trace is in the shared folder (/dev/shm/woody, gone at a restart), put there by hand.
 * Then the next 10 minutes of driving go to trace.json in the app's own folder: engine speed, road speed and gear with
 * their arrival times in ms from the start. No place, no date, nothing else, and it goes nowhere by itself.
 */
const fs = require('fs');
const path = require('path');
const SHARED = process.env.WOODY_SHM || '/dev/shm/woody', LENGTH_MS = 10 * 60000, LOOK_MS = 10000;

class Trace {
    constructor(dir, log) { this.dir = dir; this.log = log; this.rows = null; this.looked = 0; this.t0 = 0; this.was = ''; this.done = false; }
    sample(d, now) {
        now = now || Date.now();
        if (this.done || !d || !this.dir) return;
        if (!this.rows) {
            if (now - this.looked < LOOK_MS) return;
            this.looked = now;
            if (!(d.speed > 3) || !fs.existsSync(path.join(SHARED, 'cluster.trace'))) return;
            this.rows = []; this.t0 = now; this.log.info('trace: recording the car\'s values for the Design Center');
        }
        const v = [typeof d.rpm === 'number' ? Math.round(d.rpm) : null, typeof d.speed === 'number' ? Math.round(d.speed * 64) / 64 : null, (d.stage || '') + (d.gear || '')];
        const key = v.join();
        if (key !== this.was) { this.was = key; this.rows.push([now - this.t0].concat(v)); }
        if (now - this.t0 < LENGTH_MS) return;
        this.done = true;
        const text = JSON.stringify({ about: 'ms, rpm, km/h, gear', rows: this.rows }), n = this.rows.length;
        this.rows = null;
        fs.writeFile(path.join(this.dir, 'trace.json'), text, (e) => this.log.info('trace: ' + (e ? 'not written: ' + e.message : n + ' values written')));
    }
}

module.exports = { Trace };
