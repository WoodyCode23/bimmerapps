'use strict';
/**
 * recorder.js - the dash cam's continuous recording: the camera unit's stream, cut into files with nothing missing
 * between them. BMW's own video buffer stops for a moment after every clip; this never uses it.
 *
 * camtap hands over the stream as the car's media bus carries it; stream.js makes pictures of it. A file starts on a
 * whole picture and the next one starts on the picture after its last, so a drive plays through. Nothing is decoded.
 *
 * Runs only while the Dashcam app asks (/dev/shm/woody/dashcam.rec.json, that app's own user, renewed every few
 * seconds) and while the clip keeper is running, because the keeper is what removes the oldest clips. The files go in
 * the keeper's folder, named like BMW's clips, so highlights, the stick and the phone page treat them alike.
 * Reports in /dev/shm/woody/dashcam.recording.json. No position, speed or VIN is written.
 */
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { Frames, Pictures, Ts } = require('./stream');

const SHM = process.env.WOODY_SHM || '/dev/shm/woody';
const KEEP = process.env.DASHREC_DIR || '/var/opt/hdshare/ent/woody-dashcam';
const APPS = process.env.DASHREC_APPS || '/var/opt/public/oap';
const TAP = process.env.DASHREC_TAP ? JSON.parse(process.env.DASHREC_TAP) : [path.join(__dirname, 'bin', 'camtap')];
const FAKE = process.env.DASHREC_FAKE === '1';               /* tests: any owner's request, no free-space or keeper rule */
const REQ = path.join(SHM, 'dashcam.rec.json'), OUT = path.join(SHM, 'dashcam.recording.json'), KEEPER = path.join(SHM, 'dashcam.kept.json');
const FRESH_MS = 20000, QUIET_MS = 3000, MIN_FREE = 6 * 1073741824, MAX_WAITING = 24 * 1048576;
const NAME = /^\d\d\.\d\d\.\d{4}_\d\d_\d\d_\d\d_Event\.rec$/;

const log = (s) => console.log(s);
const pad = (n) => (n < 10 ? '0' : '') + n;
function clipName(ms, tzMin) {
    const d = new Date(ms - tzMin * 60000);
    return pad(d.getUTCDate()) + '.' + pad(d.getUTCMonth() + 1) + '.' + d.getUTCFullYear() + '_' + pad(d.getUTCHours()) + '_' + pad(d.getUTCMinutes()) + '_' + pad(d.getUTCSeconds()) + '_Event';
}
function appUid() {
    try {
        const dirs = fs.readdirSync(APPS).filter((d) => /^oap_\d+$/.test(d));
        for (let i = 0; i < dirs.length; i++) { try { if (JSON.parse(fs.readFileSync(path.join(APPS, dirs[i], 'source', 'package.json'), 'utf8')).name === 'woodr_dashcam') return Number(dirs[i].slice(4)); } catch (e) { /* not it */ } }
    } catch (e) { /* no apps */ }
    return -1;
}
/** what the app wants: { seconds, tz } or null */
function request(now) {
    let fd = -1;
    try {
        fd = fs.openSync(REQ, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
        const st = fs.fstatSync(fd);
        if (!st.isFile() || st.size > 4096 || Math.abs(now - st.mtime.getTime()) > FRESH_MS || (!FAKE && st.uid !== appUid())) return null;
        const j = JSON.parse(fs.readFileSync(fd, 'utf8')), s = Number(j.seconds), tz = Number(j.tz);
        return j.on === true ? { seconds: s >= 2 && s <= 180 ? s : 60, tz: tz >= -900 && tz <= 900 ? tz : new Date().getTimezoneOffset() } : null;
    } catch (e) { return null; } finally { if (fd >= 0) fs.closeSync(fd); }
}
function room() {
    if (FAKE) return '';
    try { if (Date.now() - fs.statSync(KEEPER).mtime.getTime() > 60000) return 'the clip keeper is not running'; } catch (e) { return 'the clip keeper is not running'; }
    try { const f = execFileSync('df', ['-k', KEEP], { encoding: 'utf8' }).trim().split('\n').pop().trim().split(/\s+/); if (Number(f[3]) * 1024 < MIN_FREE) return 'the car\'s disk is nearly full'; } catch (e) { return 'cannot read the free space'; }
    return '';
}

/** one file being written */
class File {
    constructor(at, tz, ticks) {
        let t = at; this.name = clipName(t, tz);
        while (fs.existsSync(path.join(KEEP, this.name)) || fs.existsSync(path.join(KEEP, this.name + '.rec'))) { t += 1000; this.name = clipName(t, tz); }
        this.at = at; this.from = ticks; this.last = ticks; this.pictures = 0; this.bytes = 0; this.missing = 0; this.failed = ''; this.ts = new Ts();
        this.dir = path.join(KEEP, this.name + '.rec');
        fs.mkdirSync(this.dir, 0o755);
        this.out = fs.createWriteStream(path.join(this.dir, 'video.ts'), { mode: 0o644, highWaterMark: 1048576 });
        this.out.on('error', (e) => { this.failed = e.code || e.message; });
    }
    get seconds() { return (this.last - this.from) / 90000; }
    /** false: the disk is behind, the picture is left out */
    add(p) {
        if (this.failed || this.out.writableLength > MAX_WAITING || (this.out._writableState && this.out._writableState.length > MAX_WAITING)) { this.missing++; return false; }
        const b = this.ts.picture(p.nals, p.ticks - this.from, p.key);
        this.out.write(b); this.bytes += b.length; this.pictures++; this.last = p.ticks; return true;
    }
    end(done) {
        const over = () => {
            if (this.over) return; this.over = true;
            try {
                if (this.failed || this.seconds < 1) { fs.unlinkSync(path.join(this.dir, 'video.ts')); fs.rmdirSync(this.dir); }
                else { fs.renameSync(path.join(this.dir, 'video.ts'), path.join(this.dir, 'video(' + Math.round(this.seconds) + 'sec).ts')); fs.renameSync(this.dir, path.join(KEEP, this.name)); }
            } catch (e) { log('finish ' + this.name + ': ' + (e.code || e.message)); }
            if (done) done(this);
        };
        this.out.on('close', over); this.out.end();
        if (this.failed) over();
    }
}

const S = { tap: null, pics: null, file: null, want: null, last: null, lastPicAt: 0, startedAt: 0, note: '', files: 0, retryAt: 0, fails: 0, behind: false, fps: 0, count: 0, countAt: 0 };

function finish(why) {
    const f = S.file; S.file = null;
    if (!f) return;
    f.end((x) => { S.files++; S.last = { name: x.name, at: x.at, seconds: Math.round(x.seconds * 10) / 10, pictures: x.pictures, bytes: x.bytes, missing: x.missing, failed: x.failed };
        log(x.name + ': ' + x.seconds.toFixed(1) + ' s, ' + x.pictures + ' pictures, ' + (x.bytes / 1048576).toFixed(0) + ' MB' + (x.missing ? ', ' + x.missing + ' left out' : '') + (x.failed ? ', FAILED ' + x.failed : '') + (why ? ' (' + why + ')' : '')); });
}
function onPicture(p) {
    const now = Date.now(); S.lastPicAt = now; S.count++;
    if (!S.want) return;
    /* the next file starts on this very picture, so the two join without a hole */
    if (p.key && (!S.file || (p.ticks - S.file.from) / 90000 >= S.want.seconds - 0.05 || S.file.failed)) {
        finish('');
        try { S.file = new File(now, S.want.tz, p.ticks); S.behind = false; } catch (e) { S.note = 'cannot write: ' + (e.code || e.message); return; }
    }
    if (!S.file) return;                                     /* before the first whole picture */
    if (S.behind && !p.key) { S.file.missing++; return; }    /* after a picture was left out, the next whole one */
    S.behind = !S.file.add(p);
}
function startTap() {
    const tap = spawn(TAP[0], TAP.slice(1), { stdio: ['ignore', 'pipe', 'pipe'] });
    S.tap = tap; S.startedAt = Date.now(); S.lastPicAt = 0; S.pics = new Pictures(onPicture);
    const frames = new Frames((b) => S.pics.push(Buffer.from(b)));
    tap.stdout.on('data', (b) => { if (S.tap !== tap) return; try { frames.push(b); } catch (e) { log(e.message); tap.kill(); } });
    tap.stderr.on('data', (b) => String(b).trim().split('\n').forEach((l) => log(l)));
    const over = (why) => { if (S.tap !== tap) return; S.tap = null; finish('the stream ended'); if (S.want) { S.fails++; S.retryAt = Date.now() + Math.min(60000, 3000 * S.fails); S.note = 'camera stream: ' + why; log(S.note); } };
    tap.on('error', (e) => over(e.code || e.message));
    tap.on('close', (c, s) => over('ended (' + (s || c) + ')'));
}
function stopTap() { const t = S.tap; S.tap = null; if (t) { t.kill('SIGTERM'); setTimeout(() => { try { t.kill('SIGKILL'); } catch (e) { /* gone */ } }, 2000).unref(); } finish('stopped'); }

function report(now, wanted) {
    if (now - S.countAt >= 5000) { S.fps = S.countAt ? Math.round(S.count / (now - S.countAt) * 10000) / 10 : 0; S.count = 0; S.countAt = now; }
    const live = !!S.file && now - S.lastPicAt < QUIET_MS;
    const o = { state: !S.want ? (wanted ? 'waiting' : 'off') : live ? 'recording' : 'waiting', current: S.file ? S.file.name : '', since: S.file ? S.file.at : 0, seconds: S.want ? S.want.seconds : 0, last: S.last, files: S.files,
        fps: S.fps, lost: S.pics ? S.pics.lost : 0, packets: S.pics ? S.pics.packets : 0, kind: S.pics ? S.pics.kind : '', note: wanted ? S.note : '', at: now };
    try { const t = OUT + '.tmp'; try { fs.unlinkSync(t); } catch (e) { /* none */ } fs.writeFileSync(t, JSON.stringify(o), { mode: 0o644, flag: 'wx' }); fs.renameSync(t, OUT); } catch (e) { /* no shared folder yet */ }
}
let roomAt = 0, full = '';
function tick() {
    const now = Date.now(), r = request(now);
    if (r && now - roomAt > 10000) { roomAt = now; full = room(); }
    S.want = r && !full ? r : null;
    if (r && full) S.note = full;
    if (S.want) {
        if (!S.tap && now >= S.retryAt) { try { startTap(); } catch (e) { S.note = String(e.message || e); S.retryAt = now + 30000; } }
        if (S.lastPicAt && now - S.lastPicAt < QUIET_MS) { S.note = ''; S.fails = 0; }
        /* the cameras belong to a parking view, or the unit is off: this file ends, the next starts by itself */
        if (S.file && now - S.lastPicAt > QUIET_MS) finish('no picture for 3 s');
    } else if (S.tap || S.file) stopTap();
    report(now, !!r);
}
/** files that a power cut left open: a transport stream is good up to where it stops */
function salvage() {
    let l = []; try { l = fs.readdirSync(KEEP).filter((n) => NAME.test(n)); } catch (e) { return; }
    l.forEach((n) => {
        const d = path.join(KEEP, n), v = path.join(d, 'video.ts');
        try {
            const size = fs.lstatSync(v).size;
            if (size > 2097152) { fs.renameSync(d, d.slice(0, -4)); log('kept after a power cut: ' + n.slice(0, -4)); } else { fs.unlinkSync(v); fs.rmdirSync(d); }
        } catch (e) { try { fs.rmdirSync(d); } catch (e2) { /* not empty */ } }
    });
}

if (require.main === module) {
    log('dashrec: ' + TAP.join(' ') + ' -> ' + KEEP);
    try { fs.mkdirSync(KEEP, 0o755); } catch (e) { /* there */ }
    salvage(); tick();
    setInterval(tick, 1000);
    const bye = () => { S.want = null; stopTap(); setTimeout(() => process.exit(0), 1500); };
    process.on('SIGTERM', bye); process.on('SIGINT', bye);
} else module.exports = { clipName: clipName };
