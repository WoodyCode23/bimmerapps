'use strict';
/**
 * sound.js - the cabin's sound beside each clip, for the engine. Off unless switched on: it records everyone in the car.
 *
 * BMW's voice service keeps the last 31 s of the cabin microphone in /tmp/utterance.pcm (seen on a G80, 2026-12-27):
 * 1,000,000 bytes written round and round, 16 kHz mono signed 16 bit, plus one byte. This reads what is new once a
 * second and keeps the last few minutes in memory. When a clip is stored, the sound of its time is written as a WAV in
 * the app's own folder. The sound runs on while the video buffer restarts, so it has no hole between clips.
 *
 * Read-only towards the car. It lines up with the picture to about a second, not to the frame.
 */
const fs = require('fs');
const path = require('path');

const RATE = 16000, BPS = RATE * 2, RING = 1000000, BLOCK = 512, TICK_MS = 1000;
const CAP = 200 * 1048576;                          /* on the car: about 100 minutes, the oldest go first */

function wavHeader(bytes) {
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + bytes, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
    h.writeUInt32LE(RATE, 24); h.writeUInt32LE(BPS, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(bytes, 40);
    return h;
}

class Sound {
    /** o: { file, dir, log, on() } */
    constructor(o) {
        this.file = o.file || '/tmp/utterance.pcm'; this.dir = o.dir; this.log = o.log; this.on = o.on;
        this.prev = null; this.pos = -1; this.parts = []; this.bytes = 0; this.lastAt = 0; this.still = 0; this.said = ''; this.timer = null; this.keepBytes = 240 * BPS;
    }
    start() { this.timer = setInterval(() => { try { this.tick(Date.now()); } catch (e) { this._say('sound: ' + (e.code || e.message)); this._forget(); } }, TICK_MS); if (this.timer.unref) this.timer.unref(); }
    stop() { if (this.timer) clearInterval(this.timer); this.timer = null; this._forget(); }
    _say(s) { if (s !== this.said) { this.said = s; this.log.info(s); } }
    _forget() { this.prev = null; this.pos = -1; this.parts = []; this.bytes = 0; this.lastAt = 0; }
    _read() {
        const fd = fs.openSync(this.file, 'r');
        try { const b = this.spare || Buffer.alloc(RING); this.spare = null;      /* two buffers in turn: no new megabyte every second */
             let n = 0, k; while (n < RING && (k = fs.readSync(fd, b, n, RING - n, n)) > 0) n += k; return n === RING ? b : null; } finally { fs.closeSync(fd); }
    }
    /** how many bytes after `from` changed, round the ring: up to the last changed block of the first run */
    _changed(b, from, max) {
        let end = 0;
        for (let k = 0; k < max; k += BLOCK) {
            const i = (from + k) % RING, n = Math.min(BLOCK, RING - i);
            if (b.compare(this.prev, i, i + n, i, i + n) !== 0) end = k + n;
            else if (k - end > 16 * BLOCK) break;
        }
        return end;
    }
    tick(now) {
        if (!this.on()) { if (this.prev) this._forget(); return; }
        const b = this._read();
        if (!b) { this._say('sound: the microphone file is not as expected'); this._forget(); return; }
        /* more than most of a round has gone by: what is new cannot be told from what is old */
        if (this.prev && now - this.lastAt > 25000) this._forget();
        if (!this.prev) { this.prev = b; this.lastAt = now; return; }
        if (this.pos < 0) {
            /* where the writing is: a changed block after an unchanged one */
            let at = -1;
            for (let i = 0; i < RING; i += BLOCK) {
                const j = (i + RING - BLOCK) % RING - (((i + RING - BLOCK) % RING) % BLOCK), e = Math.min(RING, i + BLOCK), je = Math.min(RING, j + BLOCK);
                if (b.compare(this.prev, i, e, i, e) !== 0 && b.compare(this.prev, j, je, j, je) === 0) { at = i; break; }
            }
            if (at < 0) { this.prev = b; this.lastAt = now; return; }
            this.pos = at;
        }
        const n = this._changed(b, this.pos, Math.min(RING - 65536, Math.ceil((now - this.lastAt) / 1000 * BPS) + 65536)) & ~1;
        if (n > 0) {
            const e = this.pos + n, part = e <= RING ? b.slice(this.pos, e) : Buffer.concat([b.slice(this.pos), b.slice(0, e - RING)]);
            this.parts.push({ at: now, d: Buffer.from(part) }); this.bytes += n; this.pos = e % RING; this.still = 0;
            while (this.bytes - this.parts[0].d.length > this.keepBytes) this.bytes -= this.parts.shift().d.length;
            this._say('sound: recording');
        } else if (++this.still === 5) this._say('sound: the microphone is quiet (nothing new for 5 s)');
        this.spare = this.prev; this.prev = b; this.lastAt = now;
    }
    /** the sound of the `seconds` that ended at endAt, or null when most of it is missing */
    cut(endAt, seconds) {
        if (!this.parts.length) return null;
        const last = this.parts[this.parts.length - 1].at, all = Buffer.concat(this.parts.map((p) => p.d));
        const end = Math.max(0, Math.min(all.length, all.length - Math.round((last - endAt) / 1000 * RATE) * 2)), start = Math.max(0, end - Math.round(seconds * RATE) * 2);
        return end - start >= seconds * BPS * 0.5 ? all.slice(start, end) : null;
    }
    file4(name) { return path.join(this.dir, name + '.wav'); }
    save(name, endAt, seconds) {
        if (!this.on() || !/^[0-9A-Za-z._()-]{8,80}$/.test(name)) return false;
        const pcm = this.cut(endAt, seconds);
        if (!pcm) { this.log.info('sound: none for ' + name); return false; }
        try { fs.mkdirSync(this.dir, 0o700); } catch (e) { /* there */ }
        const f = this.file4(name);
        fs.writeFile(f, Buffer.concat([wavHeader(pcm.length), pcm]), { mode: 0o600 }, (e) => { if (e) this.log.warn('sound: ' + (e.code || e.message)); this.prune(); });
        return true;
    }
    prune() {
        let l = [];
        try { l = fs.readdirSync(this.dir).filter((n) => /\.wav$/.test(n)).map((n) => { const s = fs.statSync(path.join(this.dir, n)); return { n: n, size: s.size, at: s.mtime.getTime() }; }).sort((a, b) => a.at - b.at); } catch (e) { return; }
        let total = l.reduce((s, x) => s + x.size, 0);
        while (total > CAP && l.length) { const x = l.shift(); try { fs.unlinkSync(path.join(this.dir, x.n)); } catch (e) { /* gone */ } total -= x.size; }
    }
    /** the sounds whose clip is gone from every one of `dirs` go too (not in their first 10 minutes); a folder that cannot be read: nothing is deleted */
    sweep(dirs, now) {
        const have = {}; let l = [], n = 0;
        try { l = fs.readdirSync(this.dir).filter((f) => /\.wav$/.test(f)); } catch (e) { return 0; }
        if (!l.length) return 0;
        for (let i = 0; i < dirs.length; i++) { try { fs.readdirSync(dirs[i]).forEach((c) => { have[c] = true; }); } catch (e) { if (e.code !== 'ENOENT' || i === 0) return 0; } }
        l.forEach((f) => { const p = path.join(this.dir, f); try { if (!have[f.slice(0, -4)] && now - fs.statSync(p).mtime.getTime() > 600000) { fs.unlinkSync(p); n++; } } catch (e) { /* gone */ } });
        return n;
    }
    /** every stored sound, and what is in memory */
    clear() {
        this._forget(); let n = 0;
        try { fs.readdirSync(this.dir).filter((f) => /\.wav$/.test(f)).forEach((f) => { fs.unlinkSync(path.join(this.dir, f)); n++; }); } catch (e) { if (e.code !== 'ENOENT') this.log.warn('sound: clear: ' + (e.code || e.message)); }
        this.log.info('sound: ' + n + ' deleted'); return n;
    }
    /** the clip's sound into the clip's folder on the stick, once */
    copyTo(folder, name) {
        const src = this.file4(name), dest = path.join(folder, 'sound.wav');
        if (!fs.existsSync(src) || fs.existsSync(dest) || !fs.existsSync(folder)) return;
        fs.copyFile(src, dest, (e) => { if (e) this.log.warn('sound to the stick: ' + (e.code || e.message)); });
    }
}

module.exports = { Sound: Sound, RATE: RATE, RING: RING, wavHeader: wavHeader };
