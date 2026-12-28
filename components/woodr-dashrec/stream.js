'use strict';
/**
 * stream.js - from the camera unit's packets to pictures, and from pictures to an MPEG transport stream.
 *
 *   Frames   [length][packet] bytes from camtap, in any chunks -> packets
 *   Pictures packets (RTP carrying H.264, or plain H.264) -> { nals, key, ticks (90 kHz, only ever growing), broken }
 *   Ts       pictures -> transport stream bytes: one video stream, as BMW's own clips have
 *
 * No timers, no files. Node 8.
 */
const START = Buffer.from([0, 0, 0, 1]), AUD = Buffer.from([0, 0, 0, 1, 9, 0xf0]);

class Frames {
    constructor(onPacket) { this.on = onPacket; this.rest = null; }
    push(b) {
        if (this.rest) { b = Buffer.concat([this.rest, b]); this.rest = null; }
        let p = 0;
        while (b.length - p >= 4) {
            const n = b.readUInt32LE(p);
            if (n === 0 || n > 65536) throw new Error('camtap: out of step');
            if (b.length - p - 4 < n) break;
            this.on(b.slice(p + 4, p + 4 + n)); p += 4 + n;
        }
        if (p < b.length) this.rest = Buffer.from(b.slice(p));
    }
}

class Pictures {
    /** onPicture(p); now() in ms, used when the packets carry no time */
    constructor(onPicture, now) {
        this.on = onPicture; this.now = now || Date.now; this.lost = 0; this.packets = 0; this.kind = '';
        this.nals = []; this.key = false; this.slice = false; this.broken = false; this.fu = null;
        this.seq = -1; this.ts = -1; this.ticks = 0; this.sps = null; this.pps = null; this.tail = null; this.started = 0;
    }
    push(b) {
        if (!b.length) return;
        this.packets++;
        if (!this.kind) this.kind = (b[0] & 0xc0) === 0x80 ? 'rtp' : 'plain';
        if (this.kind === 'rtp') this._rtp(b); else this._plain(b);
    }
    _nal(n) {
        if (!n.length) return;
        const t = n[0] & 31;
        if (t === 9) return;                                  /* the writer puts its own */
        if (t === 7) this.sps = Buffer.from(n); else if (t === 8) this.pps = Buffer.from(n);
        if (t === 5) this.key = true;
        if (t >= 1 && t <= 5) this.slice = true;
        this.nals.push(n);
    }
    _end() {
        if (this.slice) {
            if (this.key) {
                /* a file may start here: it needs the picture's description in it */
                const has = (t) => this.nals.some((n) => (n[0] & 31) === t);
                if (!has(8) && this.pps) this.nals.unshift(this.pps);
                if (!has(7) && this.sps) this.nals.unshift(this.sps);
            }
            this.on({ nals: this.nals, key: this.key && !!this.sps && !!this.pps && !this.broken, ticks: this.ticks, broken: this.broken });
            this.nals = []; this.key = this.slice = this.broken = false;
        }
        this.fu = null;
    }
    _rtp(b) {
        if (b.length < 13 || (b[0] & 0xc0) !== 0x80) return;
        let at = 12 + (b[0] & 15) * 4, end = b.length;
        if (b[0] & 0x10) { if (at + 4 > end) return; at += 4 + b.readUInt16BE(at + 2) * 4; }
        if (b[0] & 0x20) end -= b[end - 1];
        if (at >= end) return;
        const seq = b.readUInt16BE(2), ts = b.readUInt32BE(4), mark = (b[1] & 0x80) !== 0;
        if (this.seq >= 0) {
            const gap = (seq - this.seq - 1) & 0xffff;
            if (gap > 0x8000) return;                         /* old or doubled */
            if (gap) { this.lost += gap; this.fu = null; this.broken = true; }
        }
        this.seq = seq;
        if (ts !== this.ts) {
            const hole = this.broken; this._end(); this.broken = hole;
            if (this.ts >= 0) { let d = (ts - this.ts) | 0; if (d <= 0 || d > 90000 * 5) d = 6000; this.ticks += d; }
            this.ts = ts;
        }
        const t = b[at] & 31;
        if (t >= 1 && t <= 23) this._nal(b.slice(at, end));
        else if (t === 24) { for (let p = at + 1; p + 2 <= end;) { const n = b.readUInt16BE(p); p += 2; if (!n || p + n > end) break; this._nal(b.slice(p, p + n)); p += n; } }
        else if (t === 28 && at + 2 < end) {
            const h = b[at + 1];
            if (h & 0x80) this.fu = [Buffer.from([(b[at] & 0xe0) | (h & 31)])];
            if (this.fu) { this.fu.push(b.slice(at + 2, end)); if (h & 0x40) { const n = Buffer.concat(this.fu); this.fu = null; this._nal(n); } }
            else this.broken = true;
        }
        if (mark && this.slice && !this.fu) this._end();
    }
    /** plain H.264 in any chunks; the time is when it came */
    _plain(b) {
        const d = this.tail ? Buffer.concat([this.tail, b]) : b;
        let from = -1, i = 0;
        for (;;) {
            i = d.indexOf(START.slice(1), i);
            if (i < 0) break;
            if (from >= 0) { let e = i; while (e > from && d[e - 1] === 0) e--; this._whole(d.slice(from, e)); }
            from = i + 3; i = from;
        }
        this.tail = Buffer.from(from >= 0 ? d.slice(from - 3) : d);
        if (this.tail.length > 4194304) { this.tail = null; this.broken = true; }
    }
    _whole(n) {
        if (!n.length) return;
        const t = n[0] & 31;
        /* a new picture: its first slice starts at block 0, or the description before it */
        if (this.slice && (t === 7 || t === 9 || ((t === 1 || t === 5) && (n[1] & 0x80)))) {
            this._end();
            if (!this.started) this.started = this.now();
            this.ticks = Math.max(this.ticks + 1, Math.round((this.now() - this.started) * 90));
        }
        this._nal(n);
    }
}

let crcTable = null;
function crc(b) {
    if (!crcTable) { crcTable = []; for (let i = 0; i < 256; i++) { let c = i << 24; for (let k = 0; k < 8; k++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1; crcTable.push(c >>> 0); } }
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) c = ((c << 8) ^ crcTable[((c >>> 24) ^ b[i]) & 255]) >>> 0;
    return c;
}
const VIDEO = 0x100, PMT = 0x1000;
function table(pid, body) {
    const s = Buffer.concat([Buffer.from(body), Buffer.alloc(4)]);
    s.writeUInt32BE(crc(s.slice(0, s.length - 4)), s.length - 4);
    const p = Buffer.alloc(188, 0xff);
    p[0] = 0x47; p[1] = 0x40 | (pid >> 8); p[2] = pid & 255; p[3] = 0x10; p[4] = 0; s.copy(p, 5);
    return p;
}
const PAT = table(0, [0, 0xb0, 13, 0, 1, 0xc1, 0, 0, 0, 1, 0xe0 | (PMT >> 8), PMT & 255]);
const PMTP = table(PMT, [2, 0xb0, 18, 0, 1, 0xc1, 0, 0, 0xe0 | (VIDEO >> 8), VIDEO & 255, 0xf0, 0, 0x1b, 0xe0 | (VIDEO >> 8), VIDEO & 255, 0xf0, 0]);

class Ts {
    constructor() { this.cc = 0; this.tables = 0; }
    /** one picture shown at `ticks` (90 kHz, from 0) as whole packets */
    picture(nals, ticks, key) {
        const parts = [AUD]; nals.forEach((n) => { parts.push(START, n); });
        const pts = ticks + 63000, hi = Math.floor(pts / 1073741824) & 7, lo = pts % 1073741824;
        const pes = Buffer.concat([Buffer.from([0, 0, 1, 0xe0, 0, 0, 0x84, 0x80, 5, 0x21 | (hi << 1), (lo >>> 22) & 255, ((lo >>> 14) & 0xfe) | 1, (lo >>> 7) & 255, ((lo << 1) & 0xfe) | 1])].concat(parts));
        const head = key || this.tables++ % 8 === 0, count = Math.ceil((pes.length + 8) / 184);
        const out = Buffer.allocUnsafe((count + (head ? 2 : 0)) * 188);
        let o = 0, at = 0;
        if (head) { PAT.copy(out, 0); PMTP.copy(out, 188); const c = this.tcc = ((this.tcc || 0) + 1) & 15; out[3] = out[191] = 0x10 | c; o = 376; }
        for (let k = 0; k < count; k++, o += 188) {
            const first = k === 0, left = pes.length - at;
            let af = first ? 8 : 0;                          /* the first packet carries the clock */
            if (left < 184 - af) af = 184 - left;
            out[o] = 0x47; out[o + 1] = (first ? 0x40 : 0) | (VIDEO >> 8); out[o + 2] = VIDEO & 255; out[o + 3] = (af ? 0x30 : 0x10) | this.cc;
            this.cc = (this.cc + 1) & 15;
            if (af) {
                out[o + 4] = af - 1;
                if (af > 1) { out[o + 5] = first ? 0x10 | (key ? 0x40 : 0) : 0; out.fill(0xff, o + 6, o + 4 + af); }
                if (first) { const base = ticks; out.writeUInt32BE(Math.floor(base / 2) >>> 0, o + 6); out[o + 10] = ((base & 1) << 7) | 0x7e; out[o + 11] = 0; }
            }
            const n = 184 - af; pes.copy(out, o + 4 + af, at, at + n); at += n;
        }
        return out;
    }
}

module.exports = { Frames: Frames, Pictures: Pictures, Ts: Ts };
