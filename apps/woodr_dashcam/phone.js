'use strict';
/**
 * phone.js - "Send clips to my phone": a page the car serves, for a little while, to a phone on its own Wi-Fi.
 *
 * Found on the car (2026-11-17, proven with the Home Assistant app's set-up page): while wireless CarPlay is
 * connected the phone sits on the car's own Wi-Fi side (interface wlan_bridge, the car at 172.16.222.97), and an
 * app may listen there, with no root step, on the few ports the car's firewall lets in (9877, 9874, 9871 are free).
 * On the home Wi-Fi or a phone's hotspot the head unit accepts nothing incoming, so then there is no page.
 * This borrows apps/woodr_hass/setup.js's approach (that file is not shared: each app is its own package).
 *
 *   const p = new Phone({ roots: () => [{ id, dir }], highlights: () => ({ name: true }), tmpDir, log });
 *   p.on('change', () => redraw)
 *   p.start() -> Promise<boolean>     open the page (false: nothing to listen on, see p.why)
 *   p.stop()
 *   p.state    off | starting | open | closed (too many wrong codes) | timeout | failed
 *   p.code     the 6 digits to show on the car's screen         p.url   "http://172.16.222.97:9877/" once open
 *   p.until    when it closes (ms)                              p.note  a line for the screen (port taken, etc)
 *
 * What it answers: the code form at /, POST /login, then with the session cookie the clip list (/api/clips),
 * thumbnails (/thumb/<name>.jpg), a rewrap status (/api/prepare?clip=<name>) and the rewrapped video
 * (/clip/<name>.mp4, with Range; ?dl=1 asks the phone to save it). Only GET, HEAD and the one POST. It never
 * writes, deletes or changes a clip or a setting. The code is never in a URL; the session is a random cookie.
 * Wrong codes: 5 in a minute closes the page for good (it has to be opened again from the car). Open 10 minutes,
 * longer while a download or a rewrap is running. Plain HTTP on the car's own Wi-Fi: anyone who is on that Wi-Fi
 * and sees the traffic could read what goes over it, which is why the code and the time limit exist.
 *
 * No kit imports (tools/test_dashcam_phone.js runs it under plain Node). Nothing here throws out of a callback.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const EventEmitter = require('events');
const clipsMod = require('./phone_clips');
const { Rewrap } = require('./rewrap');
const { HTML } = require('./phone_page');

const BRIDGE = 'wlan_bridge';
const PORTS = [9877, 9874, 9871];
const OPEN_MS = 10 * 60 * 1000;
const BUSY_EXTEND_MS = 2 * 60 * 1000;     /* while a rewrap or a download runs the page stays open at least this much longer */
const MAX_TRIES = 5;
const TRY_WINDOW_MS = 60 * 1000;
const MAX_SESSIONS = 4;
const CHUNK = 128 * 1024;

/** 6 digits, no modulo bias */
function newCode() {
    let s = '';
    while (s.length < 6) { const b = crypto.randomBytes(8); for (let i = 0; i < 8 && s.length < 6; i++) if (b[i] < 250) s += String(b[i] % 10); }
    return s;
}

/** same length work whatever the guess is */
function sameCode(a, b) {
    const x = Buffer.from(String(a)), y = Buffer.from(String(b));
    if (x.length !== y.length) { crypto.timingSafeEqual(y, y); return false; }
    return crypto.timingSafeEqual(x, y);
}

/** the car's own addresses, the wireless CarPlay side first, never loopback or link-local */
function addresses(ifaces) {
    const out = [];
    const all = ifaces || os.networkInterfaces();
    Object.keys(all).forEach((name) => (all[name] || []).forEach((a) => {
        const v4 = a && (a.family === 'IPv4' || a.family === 4);
        if (!v4 || a.internal || /^127\.|^169\.254\./.test(a.address)) return;
        out.push({ address: a.address, iface: name, rank: name === BRIDGE ? 0 : 5 });
    }));
    return out.sort((x, y) => x.rank - y.rank);
}

function parseRange(h, size) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(h || '').trim());
    if (!m || (m[1] === '' && m[2] === '')) return null;       /* not a single range: send it all */
    let a, b;
    if (m[1] === '') { const n = +m[2]; if (n === 0) return { bad: true }; a = Math.max(0, size - n); b = size - 1; }
    else { a = +m[1]; b = m[2] === '' ? size - 1 : Math.min(+m[2], size - 1); }
    if (a >= size || a > b) return { bad: true };
    return { start: a, end: b };
}

class Phone extends EventEmitter {
    constructor(opts) {
        super();
        opts = opts || {};
        this.opts = opts;
        this.log = opts.log || { info() {}, warn() {} };
        this.roots = opts.roots || (() => []);
        this.highlights = opts.highlights || (() => ({}));
        this.rewrap = opts.rewrap || new Rewrap({ dir: opts.tmpDir || path.join(os.tmpdir(), 'dashcam-phone'), log: this.log, maxTsBytes: opts.maxTsBytes, idleMs: opts.idleMs, remux: opts.remux });
        this.server = null; this.port = 0; this.code = ''; this.until = 0; this.url = '';
        this.state = 'off'; this.why = ''; this.note = ''; this.timer = null;
        this.sessions = []; this.tries = []; this.sockets = new Set(); this.streams = 0; this.cache = null;
    }

    start() {
        this.stop();
        this.rewrap.reset();
        this.code = newCode(); this.tries = []; this.sessions = []; this.why = ''; this.note = ''; this.url = ''; this.state = 'starting';
        this.until = Date.now() + (this.opts.openMs || OPEN_MS);
        const ports = this.opts.ports || PORTS;
        const best = addresses(this.opts.ifaces).filter((a) => a.rank === 0)[0];
        this.host = this.opts.host || (best && best.address) || '';
        if (!this.host) { this.state = 'failed'; this.why = 'no phone link'; this.note = 'No phone is on the car\'s own Wi-Fi: connect it by wireless CarPlay first'; this.log.warn('phone: ' + this.note); this.emit('change'); return Promise.resolve(false); }
        const taken = [];
        const tryPort = (i) => new Promise((resolve) => {
            if (i >= ports.length) { resolve(false); return; }
            const srv = http.createServer((req, res) => { try { this._serve(req, res); } catch (e) { try { res.statusCode = 500; res.end(); } catch (x) { /* gone */ } } });
            srv.maxConnections = 16;
            srv.on('error', (e) => {
                try { srv.close(); } catch (x) { /* not open */ }
                this.why = e.code || e.message;
                taken.push(ports[i]);
                tryPort(i + 1).then(resolve);
            });
            srv.listen(ports[i], this.host, () => { this.server = srv; srv.removeAllListeners('error'); srv.on('error', () => {}); this.port = srv.address().port; this.address = srv.address().address; resolve(true); });
        });
        return tryPort(0).then((ok) => {
            if (!ok) {
                this.state = 'failed';
                this.note = 'Could not open the page: port' + (taken.length > 1 ? 's ' : ' ') + taken.join(', ') + (taken.length > 1 ? ' are' : ' is') + ' in use (' + this.why + '). Close the other app\'s page (Home Assistant set-up) and try again';
                this.log.warn('phone: ' + this.note); this.emit('change'); return false;
            }
            if (this.state !== 'starting') { this.stop(); return false; }
            this.state = 'open';
            this.url = 'http://' + this.address + ':' + this.port + '/';
            if (taken.length) this.note = 'Port ' + taken.join(', ') + ' was in use (another app\'s page?): using ' + this.port;
            const tick = () => {
                try {
                    if (this.rewrap.busy || this.streams > 0) this.until = Math.max(this.until, Date.now() + (this.opts.busyExtendMs || BUSY_EXTEND_MS));
                    if (Date.now() > this.until) { this.log.info('phone: page closed (time)'); this.stop('timeout'); this.emit('change'); } else this.emit('change');
                } catch (e) { /* log only */ }
            };
            this.timer = setInterval(tick, this.opts.tickMs || 5000);
            if (this.timer.unref) this.timer.unref();
            this.log.info('phone: page open at ' + this.url + ' for ' + Math.round((this.until - Date.now()) / 60000) + ' min');
            this.emit('change');
            return true;
        });
    }

    /** close the page and forget every session; why: the state to leave ('off' by default) */
    stop(why) {
        if (this.timer) { clearInterval(this.timer); this.timer = null; }
        if (this.server) { try { this.server.close(); } catch (e) { /* closed */ } this.server = null; }
        this.sockets.forEach((s) => { try { s.destroy(); } catch (e) { /* gone */ } });
        this.sockets.clear();
        this.sessions = []; this.streams = 0; this.cache = null;
        try { this.rewrap.stop(); } catch (e) { this.log.warn('phone: ' + e); }
        if (this.state === 'open' || this.state === 'starting' || why) this.state = why || 'off';
        this.url = '';
    }

    /** back to the plain screen (after a closed or failed page was read) */
    dismiss() { this.stop(); this.state = 'off'; this.note = ''; this.why = ''; this.emit('change'); }

    /** time left in whole seconds */
    left() { return this.state === 'open' ? Math.max(0, Math.round((this.until - Date.now()) / 1000)) : 0; }

    /* ---- requests ---- */

    _authed(req) {
        const m = /(?:^|;\s*)s=([0-9a-f]{48})(?:;|$)/.exec(String(req.headers.cookie || ''));
        if (!m) return false;
        const t = Buffer.from(m[1]);
        let ok = false;
        this.sessions.forEach((s) => { if (sameCode(s, t.toString())) ok = true; });
        return ok;
    }

    _json(res, status, obj, headers) {
        const body = Buffer.from(JSON.stringify(obj));
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Length', body.length);
        Object.keys(headers || {}).forEach((k) => res.setHeader(k, headers[k]));
        res.end(body);
    }

    _serve(req, res) {
        if (req.socket && !this.sockets.has(req.socket)) { this.sockets.add(req.socket); req.socket.once('close', () => this.sockets.delete(req.socket)); }
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
        const parts = String(req.url || '').split('?');
        const url = parts[0], query = parts[1] || '';
        if (this.state !== 'open' || Date.now() > this.until) { this._json(res, 410, { closed: true }); return; }
        const method = req.method;

        if (url === '/login' && method === 'POST') { this._login(req, res); return; }
        if (method !== 'GET' && method !== 'HEAD') { res.statusCode = 405; res.setHeader('Allow', 'GET, HEAD'); res.end(); return; }
        if (url === '/') {
            const body = Buffer.from(HTML);
            res.statusCode = 200; res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.setHeader('Content-Length', body.length);
            res.end(method === 'HEAD' ? undefined : body); return;
        }
        if (!this._authed(req)) { this._json(res, 401, { login: true }); return; }

        if (url === '/api/clips') { this._json(res, 200, { clips: this._clips() }); return; }
        let m;
        if ((m = /^\/thumb\/([^/]+)\.jpg$/.exec(url))) { this._thumb(req, res, m[1]); return; }
        if (url === '/api/prepare') {
            const q = /(?:^|&)clip=([^&]*)/.exec(query);
            let name = '';
            try { name = q ? decodeURIComponent(q[1]) : ''; } catch (e) { /* bad escape */ }
            const src = clipsMod.find(this.roots(), name, 'ts');
            if (!src) { this._json(res, 404, { state: 'error', error: 'No such clip' }); return; }
            const job = this.rewrap.want(name, src);
            this._json(res, 200, { state: job.state, pct: job.pct, error: job.error, bytes: job.bytes });
            return;
        }
        if ((m = /^\/clip\/([^/]+)\.mp4$/.exec(url))) {
            let name = m[1];
            try { name = decodeURIComponent(name); } catch (e) { /* matched below */ }
            this._clip(req, res, name, /(?:^|&)dl=1(?:&|$)/.test(query));
            return;
        }
        this._json(res, 404, { error: 'not found' });
    }

    _clips() {
        if (this.cache && Date.now() - this.cache.at < 3000) return this.cache.v;
        let hl = {};
        try { hl = this.highlights() || {}; } catch (e) { /* none */ }
        const v = clipsMod.list(this.roots(), hl).map((c) => {
            const p = clipsMod.parseName(c.name);
            return { name: c.name, date: p.y + '-' + p.mo + '-' + p.d, time: p.h + ':' + p.mi + ':' + p.s, seconds: c.seconds, bytes: c.bytes,
                thumb: c.hasThumb, highlight: c.highlight, crash: c.kind === 'Crash', where: c.where };
        });
        this.cache = { at: Date.now(), v: v };
        return v;
    }

    _login(req, res) {
        const now = Date.now();
        this.tries = this.tries.filter((t) => now - t < TRY_WINDOW_MS);
        if (this.tries.length >= MAX_TRIES) { this._lock(res); return; }
        const chunks = []; let size = 0, over = false;
        req.on('data', (b) => { size += b.length; if (size > 256) { over = true; } else chunks.push(b); });
        req.on('end', () => {
            try {
                if (over) { res.statusCode = 413; res.end(); return; }
                if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) { res.statusCode = 415; res.end(); return; }
                let code = '';
                try { code = String(JSON.parse(Buffer.concat(chunks).toString('utf8')).code || ''); } catch (e) { /* bad body: a wrong try */ }
                if (sameCode(code.replace(/\s/g, ''), this.code)) {
                    const tok = crypto.randomBytes(24).toString('hex');
                    this.sessions.push(tok); if (this.sessions.length > MAX_SESSIONS) this.sessions.shift();
                    this.tries = [];
                    this.log.info('phone: a phone entered the code');
                    this._json(res, 200, { ok: true }, { 'Set-Cookie': 's=' + tok + '; Path=/; HttpOnly; SameSite=Strict' });
                    this.emit('change');
                    return;
                }
                this.tries.push(Date.now());
                if (this.tries.length >= MAX_TRIES) { this._lock(res); return; }
                this._json(res, 403, { ok: false, left: MAX_TRIES - this.tries.length });
            } catch (e) { try { res.statusCode = 500; res.end(); } catch (x) { /* gone */ } }
        });
    }

    _lock(res) {
        this.log.warn('phone: closed after ' + MAX_TRIES + ' wrong codes');
        this._json(res, 423, { closed: true });
        /* after the answer is out: closing destroys the connection */
        setImmediate(() => { this.stop('closed'); this.emit('change'); });
    }

    /** a file served whole or in a range, one reused buffer, waiting for each write to be flushed */
    _send(req, res, file, size, type, extra, job) {
        const range = parseRange(req.headers.range, size);
        if (range && range.bad) { res.statusCode = 416; res.setHeader('Content-Range', 'bytes */' + size); res.end(); return; }
        const start = range ? range.start : 0, end = range ? range.end : size - 1;
        res.statusCode = range ? 206 : 200;
        res.setHeader('Content-Type', type);
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Content-Length', size === 0 ? 0 : end - start + 1);
        if (range) res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + size);
        Object.keys(extra || {}).forEach((k) => res.setHeader(k, extra[k]));
        if (req.method === 'HEAD' || size === 0) { res.end(); return; }
        let fd = -1, pos = start, done = false;
        const buf = Buffer.allocUnsafe(CHUNK);
        const downloading = !!job;
        if (downloading) { this.streams++; this.rewrap.lease(job); }
        const finish = () => {
            if (done) return; done = true;
            if (fd >= 0) { try { fs.closeSync(fd); } catch (e) { /* closed */ } fd = -1; }
            if (downloading) { this.streams = Math.max(0, this.streams - 1); this.rewrap.unlease(); }
        };
        try { fd = fs.openSync(file, 'r'); } catch (e) { finish(); try { res.destroy(); } catch (x) { /* gone */ } return; }
        res.on('close', finish); res.on('error', finish);
        const pump = () => {
            if (done) return;
            if (pos > end) { finish(); res.end(); return; }
            const want = Math.min(CHUNK, end - pos + 1);
            fs.read(fd, buf, 0, want, pos, (err, n) => {
                if (done) return;
                if (err || n <= 0) { finish(); try { res.destroy(); } catch (x) { /* gone */ } return; }
                pos += n;
                res.write(buf.slice(0, n), () => { setImmediate(pump); });
            });
        };
        pump();
    }

    _thumb(req, res, name) {
        let n = name;
        try { n = decodeURIComponent(name); } catch (e) { /* matched below */ }
        const f = clipsMod.find(this.roots(), n, 'jpg');
        if (!f || f.bytes > 4 * 1048576) { this._json(res, 404, { error: 'no picture' }); return; }
        this._send(req, res, f.path, f.bytes, 'image/jpeg', {}, null);
    }

    _clip(req, res, name, download) {
        const src = clipsMod.find(this.roots(), name, 'ts');
        if (!src) { this._json(res, 404, { error: 'No such clip' }); return; }
        const job = this.rewrap.want(name, src);
        if (job.state === 'error') { this._json(res, 500, { error: job.error }); return; }
        let gone = false;
        req.on('close', () => { gone = true; });
        const go = () => {
            if (gone || this.state !== 'open') return;
            if (job.state === 'error') { this._json(res, 500, { error: job.error }); return; }
            if (job.state !== 'ready') { setTimeout(go, 250); return; }
            const extra = download ? { 'Content-Disposition': 'attachment; filename="' + clipsMod.fileName(name) + '"' } : {};
            this._send(req, res, job.path, job.bytes, 'video/mp4', extra, job);
        };
        go();
    }
}

module.exports = { Phone: Phone, addresses: addresses, newCode: newCode, sameCode: sameCode, parseRange: parseRange, PORTS: PORTS, OPEN_MS: OPEN_MS, MAX_TRIES: MAX_TRIES };
