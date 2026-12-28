'use strict';
/**
 * rewrap.js - one clip at a time from MPEG-TS to MP4 for the phone page, never on the car's flash.
 *
 * The vendored remuxer (ts_remux.js, unchanged) only writes its MP4 to a file path, in small steps with a
 * setImmediate between them, so the app's own screen keeps drawing. That file goes in a folder on /dev/shm (RAM,
 * gone at the next start; nothing here ever writes to the car's flash). To keep RAM use bounded:
 *
 *   - one rewrapped file exists at a time (the clip last asked for); asking for another clip removes it first;
 *   - a clip whose .ts is over maxTsBytes (default 420 MB, about 3 minutes of video) is refused;
 *   - the file goes after idleMs without a download (default 5 min), when the page closes, and on app exit;
 *   - the folder is emptied of leftovers when this starts.
 *
 * The file is what lets the page offer a real Content-Length and Range requests (Safari's inline player needs them).
 *
 *   const rw = new Rewrap({ dir, log });
 *   const job = rw.want(name, { path, bytes, mtime });   // a job object, see below; the same job for the same clip
 *   job.state   'queued' | 'working' | 'ready' | 'error'      job.pct 0..100    job.error    job.path    job.bytes
 *   rw.busy     true while a rewrap is running or waiting      rw.lease(job) / rw.unlease(job) around a download
 *   rw.stop()   cancels, removes the file
 *
 * No kit imports. Node 8 safe.
 */
const fs = require('fs');
const path = require('path');

const MAX_WAITING = 2;

class Rewrap {
    constructor(opts) {
        opts = opts || {};
        this.dir = opts.dir;
        this.log = opts.log || { info() {}, warn() {} };
        this.maxTsBytes = opts.maxTsBytes || 420 * 1048576;
        this.idleMs = opts.idleMs || 5 * 60 * 1000;
        this.remux = opts.remux || require('./ts_remux').remuxTsToMp4;
        this.current = null;          /* the job whose file is on disk (or being made) */
        this.queue = [];              /* jobs waiting for their turn */
        this.running = null;
        this.n = 0; this.leases = 0; this.cancelled = false; this.timer = null;
        this.lastLeaseAt = 0;
        this._clean();
    }

    get busy() { return !!this.running || this.queue.length > 0; }
    /** a download is being served from the file (or one has just been) */
    get active() { return this.leases > 0; }

    _clean() {
        try { fs.mkdirSync(this.dir, 0o700); } catch (e) { /* there, or the parent is missing: the first job says */ }
        try { fs.readdirSync(this.dir).forEach((f) => { if (/\.(mp4|part)$/.test(f)) { try { fs.unlinkSync(path.join(this.dir, f)); } catch (e) { /* in use */ } } }); } catch (e) { /* no folder */ }
    }

    _drop(job) {
        if (!job) return;
        if (job.path) { try { fs.unlinkSync(job.path); } catch (e) { /* gone */ } try { fs.unlinkSync(job.path + '.part'); } catch (e) { /* none */ } }
        if (this.current === job) this.current = null;
    }

    _arm() {
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => {
            this.timer = null;
            if (this.leases > 0 || this.running) { this._arm(); return; }
            if (this.current && this.current.state === 'ready') { this.log.info('phone: rewrapped clip removed (idle)'); this._drop(this.current); }
        }, this.idleMs);
        if (this.timer.unref) this.timer.unref();
    }

    /** the job for this clip: the one already made or running, else a new one (queued behind the running one) */
    want(name, src) {
        if (this.cancelled) return this._failed(name, 'The car has closed the page');
        const cur = this.current;
        if (cur && cur.name === name && cur.state !== 'error' && cur.mtime === src.mtime && cur.srcBytes === src.bytes) {
            if (cur.state === 'ready' && !fs.existsSync(cur.path)) this.current = null;
            else { if (cur.state === 'ready') this._arm(); return cur; }
        }
        /* a clip that just failed is not tried again at every poll of the page */
        const f = this.failed;
        if (f && f.name === name && f.mtime === src.mtime && f.srcBytes === src.bytes && Date.now() - f.at < 30000) return f;
        for (let i = 0; i < this.queue.length; i++) if (this.queue[i].name === name) return this.queue[i];
        if (src.bytes > this.maxTsBytes) return this._failed(name, 'This clip is too big to send (' + Math.round(src.bytes / 1048576) + ' MB; the limit is ' + Math.round(this.maxTsBytes / 1048576) + ' MB)');
        if (this.queue.length >= MAX_WAITING) return this._failed(name, 'The car is busy with other clips; try again in a minute');
        const job = { name: name, src: src.path, srcBytes: src.bytes, mtime: src.mtime, state: 'queued', pct: 0, error: '', path: '', bytes: 0, info: null };
        this.queue.push(job);
        this._pump();
        return job;
    }

    _failed(name, why) { return { name: name, state: 'error', pct: 0, error: why, path: '', bytes: 0 }; }

    _pump() {
        if (this.running || this.cancelled || !this.queue.length) return;
        const job = this.queue.shift();
        this.running = job;
        /* the previous clip's file goes before the next is made: never two in RAM */
        if (this.current && this.current !== job) this._drop(this.current);
        this.current = job;
        job.state = 'working';
        job.path = path.join(this.dir, (++this.n) + '.mp4');
        const t0 = Date.now();
        let p;
        try {
            try { fs.mkdirSync(this.dir, 0o700); } catch (e) { if (e.code !== 'EEXIST') throw e; }
            p = this.remux(job.src, job.path, { creationTimeMs: job.mtime, shouldCancel: () => this.cancelled, onProgress: (pct) => { job.pct = pct; } });
        } catch (e) { p = Promise.reject(e); }
        p.then((res) => {
            const st = fs.statSync(job.path);
            if (st.size > this.maxTsBytes + 1048576) throw new Error('the rewrapped clip came out too big');
            job.bytes = st.size; job.info = res; job.pct = 100; job.state = 'ready';
            this.log.info('phone: rewrapped ' + job.name + ' (' + Math.round(job.bytes / 1048576) + ' MB in ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s)');
            this._arm();
        }).catch((e) => {
            job.state = 'error'; job.error = 'Could not rewrap this clip: ' + String(e && e.message || e).slice(0, 120);
            this.log.warn('phone: rewrap ' + job.name + ': ' + (e && e.message || e));
            job.at = Date.now(); this.failed = job;
            this._drop(job);
        }).then(() => { this.running = null; this._pump(); });
    }

    lease(job) { this.leases++; this.lastLeaseAt = Date.now(); if (this.timer) this._arm(); return job; }
    unlease() { if (this.leases > 0) this.leases--; this.lastLeaseAt = Date.now(); this._arm(); }

    stop() {
        this.cancelled = true;
        this.queue = [];
        if (this.timer) { clearTimeout(this.timer); this.timer = null; }
        /* a running rewrap sees shouldCancel at its next step and removes its own .part; the finished file goes now */
        if (this.current && this.current.state !== 'working') this._drop(this.current);
        const cur = this.current;
        const wait = this.waitTimer = setInterval(() => { if (!this.running) { clearInterval(wait); this.waitTimer = null; this._drop(cur); this._clean(); } }, 100);
        if (wait.unref) wait.unref();
    }

    /** the page is open again: allow new work */
    reset() { this.cancelled = false; if (this.waitTimer) { clearInterval(this.waitTimer); this.waitTimer = null; } }
}

module.exports = { Rewrap: Rewrap, MAX_WAITING: MAX_WAITING };
