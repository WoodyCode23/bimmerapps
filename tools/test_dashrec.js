'use strict';
/* components/woodr-dashrec: a real H.264 stream (made with ffmpeg) sent as the car's bus sends it; the files must join without a hole */
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), { spawn, spawnSync } = require('child_process');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'dashrec-')), wait = (ms) => new Promise((r) => setTimeout(r, ms));
const { Pictures, Frames, Ts } = require('../components/woodr-dashrec/stream');
let failed = 0; const t = async (n, f) => { try { await f(); console.log('ok ' + n); } catch (e) { failed++; console.log('FAIL ' + n + '\n     ' + (e.stack || e)); } };
const ff = (a) => { const r = spawnSync('ffmpeg', ['-v', 'error', '-y'].concat(a), { encoding: 'utf8', maxBuffer: 1e8 }); if (r.status !== 0) throw new Error(r.stderr || String(r.error)); return r.stdout; };
const md5s = (f) => ff(['-i', f, '-f', 'framemd5', '-']).split('\n').filter((l) => l && l[0] !== '#').map((l) => l.split(',').pop().trim());
const nals = (b) => { const o = []; let i = b.indexOf('\0\0\x01', 0, 'latin1'); while (i >= 0) { const n = b.indexOf('\0\0\x01', i + 3, 'latin1'); let e = n < 0 ? b.length : n; while (e > i + 3 && b[e - 1] === 0) e--; o.push(b.slice(i + 3, e)); i = n; } return o; };
function rtp(list) {               /* one datagram a packet, FU-A over 1400 bytes, the marker on a picture's last */
    const out = []; let seq = 65500, ts = 4294960000, first = true;
    const send = (pl, mark) => { const h = Buffer.alloc(12); h[0] = 0x80; h[1] = (mark ? 128 : 0) | 96; h.writeUInt16BE(seq++ & 65535, 2); h.writeUInt32BE(ts >>> 0, 4); out.push(Buffer.concat([h, pl])); };
    list.forEach((n) => {
        const ty = n[0] & 31, vcl = ty === 1 || ty === 5;
        if (n.length <= 1400) send(n, vcl); else for (let p = 1; p < n.length; p += 1398) send(Buffer.concat([Buffer.from([(n[0] & 0xe0) | 28, (p === 1 ? 128 : 0) | (p + 1398 >= n.length ? 64 : 0) | ty]), n.slice(p, p + 1398)]), vcl && p + 1398 >= n.length);
        if (vcl) ts = (ts + 6000) % 4294967296;
    });
    return out;
}
(async () => {
    if (spawnSync('ffmpeg', ['-version']).status !== 0) { console.log('skip: no ffmpeg\nall ok'); return; }
    const src = path.join(T, 's.h264'); ff(['-f', 'lavfi', '-i', 'testsrc2=size=1280x960:rate=15', '-t', '20', '-c:v', 'libx264', '-profile:v', 'baseline', '-g', '15', '-x264-params', 'slices=1:scenecut=0', '-b:v', '12M', '-f', 'h264', src]);
    const want = md5s(src), pk = rtp(nals(fs.readFileSync(src)));
    const framed = path.join(T, 'bus'), len = (b) => { const l = Buffer.alloc(4); l.writeUInt32LE(b.length, 0); return l; };
    fs.writeFileSync(framed, Buffer.concat([].concat.apply([], pk.map((b) => [len(b), b]))));
    await t('pictures out of packets, across the wrap of both counters, in odd chunks', async () => {
        const got = [], p = new Pictures((x) => got.push(x)), f = new Frames((b) => p.push(Buffer.from(b))), d = fs.readFileSync(framed);
        for (let i = 0; i < d.length; i += 7919) f.push(d.slice(i, i + 7919));
        assert.strictEqual(got.length, want.length); assert.strictEqual(p.lost, 0); assert.strictEqual(got[14].ticks, 14 * 6000); assert.strictEqual(got.filter((x) => x.key).length, 20);
    });
    await t('lost packets: counted, that picture marked, never the start of a file', async () => {
        const got = [], p = new Pictures((x) => got.push(x)); pk.forEach((b, i) => { if (i % 211 !== 100) p.push(b); });
        assert(p.lost > 5); assert(got.some((x) => x.broken)); assert(got.every((x) => !(x.key && x.broken)));
    });
    await t('plain H.264 as well', async () => {
        const got = []; let n = 0; const p = new Pictures((x) => got.push(x), () => ++n * 1000 / 15), d = fs.readFileSync(src); for (let i = 0; i < d.length; i += 5000) p.push(d.slice(i, i + 5000));
        assert(Math.abs(got.length - want.length) <= 2); const w = new Ts(); fs.writeFileSync(path.join(T, 'p.ts'), Buffer.concat(got.map((x) => w.picture(x.nals, x.ticks, x.key)))); assert.deepStrictEqual(md5s(path.join(T, 'p.ts')).slice(0, 290), want.slice(0, 290));
    });
    const shm = path.join(T, 'shm'), dir = path.join(T, 'keep'); fs.mkdirSync(shm); fs.mkdirSync(dir);
    const tap = path.join(T, 'tap.js'); fs.writeFileSync(tap, 'const fs=require("fs"),d=fs.readFileSync(process.argv[2]);let p=0;const s=Math.ceil(d.length/200);const t=setInterval(()=>{process.stdout.write(d.slice(p,p+s));p+=s;if(p>=d.length)clearInterval(t);},40);setInterval(()=>{},1000);');
    fs.mkdirSync(path.join(dir, '01.01.2026_10_00_00_Event.rec')); fs.writeFileSync(path.join(dir, '01.01.2026_10_00_00_Event.rec', 'video.ts'), Buffer.alloc(3e6)); fs.mkdirSync(path.join(dir, '01.01.2026_11_00_00_Event.rec')); fs.writeFileSync(path.join(dir, '01.01.2026_11_00_00_Event.rec', 'video.ts'), 'x');
    const ask = (on) => fs.writeFileSync(path.join(shm, 'dashcam.rec.json'), JSON.stringify({ on: on, seconds: 5, tz: 300 })), rep = () => JSON.parse(fs.readFileSync(path.join(shm, 'dashcam.recording.json'), 'utf8'));
    const env = Object.assign({}, process.env, { WOODY_SHM: shm, DASHREC_DIR: dir, DASHREC_FAKE: '1', DASHREC_TAP: JSON.stringify([process.execPath, tap, framed]) });
    const sv = spawn(process.execPath, [path.join(__dirname, '../components/woodr-dashrec/recorder.js')], { env: env }); let out = ''; sv.stdout.on('data', (b) => { out += b; }); sv.stderr.on('data', (b) => { out += b; });
    const files = () => fs.readdirSync(dir).filter((n) => /_Event$/.test(n) && !/2026_10_00/.test(n)).sort().map((n) => path.join(dir, n, fs.readdirSync(path.join(dir, n))[0]));
    try {
        await t('not asked: nothing runs; a file cut off by a power loss is kept, an empty one is not', async () => { await wait(2500); assert.strictEqual(rep().state, 'off'); assert.deepStrictEqual(fs.readdirSync(dir), ['01.01.2026_10_00_00_Event']); });
        await t('asked: it records', async () => { ask(true); await wait(4000); assert.strictEqual(rep().state, 'recording', JSON.stringify(rep()) + out); assert(/_Event$/.test(rep().current)); });
        await t('the files together are the stream: every picture once, in order, none missing', async () => {
            await wait(10500); const l = files(); assert.strictEqual(l.length, 4, l.join() + out); assert(/\(5sec\)\.ts$/.test(l[0]), l[0]);
            const got = [].concat.apply([], l.map(md5s)); assert.strictEqual(got.length, want.length); assert.deepStrictEqual(got, want); assert.strictEqual(rep().lost, 0);
        });
        await t('ffmpeg finds no fault, 15 pictures a second, and our own rewrap plays it', async () => {
            const f = files()[1], r = spawnSync('ffmpeg', ['-v', 'warning', '-i', f, '-f', 'null', '-'], { encoding: 'utf8' }); assert.strictEqual(r.stderr.trim(), '');
            const q = JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', f], { encoding: 'utf8' }).stdout).streams; assert.strictEqual(q.length, 1); assert.strictEqual(q[0].avg_frame_rate, '15/1');
            const m = require('../components/studio-core/tsmp4').rewrap(new Uint8Array(fs.readFileSync(f))); assert(m.ok, m.error); assert.strictEqual(m.frames, 75); assert(Math.abs(m.dur - 5) < 0.1);
        });
        await t('the stream went quiet: waiting, nothing half written; no longer asked: off', async () => { assert.strictEqual(rep().state, 'waiting'); assert(!fs.readdirSync(dir).some((n) => /\.rec$/.test(n))); ask(false); await wait(1600); assert.strictEqual(rep().state, 'off'); });
    } finally { sv.kill(); }
    console.log(failed ? 'FAILED: ' + failed + '\n' + out : 'all ok'); process.exit(failed ? 1 : 0);
})();
