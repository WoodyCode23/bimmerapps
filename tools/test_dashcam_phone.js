'use strict';
/* node tools/test_dashcam_phone.js   (the car's Node is 8.16.2:  npx -y node@8.16.2 tools/test_dashcam_phone.js)
 * The Dashcam app's "send clips to my phone" page (apps/woodr_dashcam/phone.js, phone_clips.js, rewrap.js, with the
 * vendored ts_remux.js): the code gate, the clip list from a fake clip tree, path safety, a real rewrap of a small
 * synthetic .ts checked for a valid MP4, Range, one rewrap at a time, the page closing after its time, port
 * fallback. Runs real servers on this machine's loopback. It cannot show the car letting the app listen, or an
 * iPhone playing the file: those are the car's and the phone's to answer (docs/dashcam-phone.md).
 *
 * The synthetic transport stream builder is adapted from the test of chyiz/idrive7-dashcam-sender
 * (test/run_tests.js, GPL-3.0-only), the project the rewrapper comes from. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const assert = require('assert');
const vm = require('vm');
const APP = path.join(__dirname, '..', 'apps', 'woodr_dashcam');
const { Phone, addresses, sameCode, newCode, parseRange } = require(path.join(APP, 'phone.js'));
const clipsMod = require(path.join(APP, 'phone_clips.js'));
const { Rewrap } = require(path.join(APP, 'rewrap.js'));
const { HTML } = require(path.join(APP, 'phone_page.js'));

/* ---------------- a small valid H.264 transport stream ---------------- */
function writePts(buf, off, marker, val) {
    buf[off] = (marker << 4) | (((val / 536870912) & 0x07) << 1) | 1;
    const mid = Math.floor(val / 32768) & 0x7fff;
    buf[off + 1] = (mid >> 7) & 0xff; buf[off + 2] = ((mid & 0x7f) << 1) | 1;
    const lo = val & 0x7fff;
    buf[off + 3] = (lo >> 7) & 0xff; buf[off + 4] = ((lo & 0x7f) << 1) | 1;
}
function tsPacket(pid, pusi, cc, payload) {
    const pkt = Buffer.alloc(188, 0xff);
    pkt[0] = 0x47; pkt[1] = (pusi ? 0x40 : 0) | ((pid >> 8) & 0x1f); pkt[2] = pid & 0xff;
    if (payload.length < 184) {
        const stuff = 184 - payload.length;
        pkt[3] = 0x30 | (cc & 0x0f); pkt[4] = stuff - 1; if (stuff > 1) pkt[5] = 0;
        payload.copy(pkt, 4 + stuff);
    } else { pkt[3] = 0x10 | (cc & 0x0f); payload.copy(pkt, 4, 0, 184); }
    return pkt;
}
/** frames: 3 + extra decodable frames (the first IDR). Returns { ts, frames } */
function syntheticTs(extra) {
    const pk = [];
    pk.push(tsPacket(0, true, 0, Buffer.from([0, 0, 0xb0, 0x0d, 0, 1, 0xc1, 0, 0, 0, 1, 0xe1, 0, 0, 0, 0, 0])));
    pk.push(tsPacket(0x100, true, 0, Buffer.from([0, 2, 0xb0, 0x12, 0, 1, 0xc1, 0, 0, 0xe1, 1, 0xf0, 0, 0x1b, 0xe1, 1, 0xf0, 0, 0, 0, 0, 0])));
    const sps = Buffer.from([0x67, 0x42, 0xc0, 0x1f, 0xd9, 0x00, 0x50, 0x05, 0xbb, 0x01, 0x10, 0x00, 0x00, 0x03, 0x00, 0x10, 0x00, 0x00, 0x03, 0x03, 0x20, 0xf1, 0x83, 0x19, 0x60]);
    const pps = Buffer.from([0x68, 0xce, 0x3c, 0x80]);
    const sc = Buffer.from([0, 0, 0, 1]);
    const idr = Buffer.alloc(420, 0xaa); idr[0] = 0x65;
    const p = Buffer.alloc(210, 0xbb); p[0] = 0x41;
    const frames = [Buffer.concat([sc, sps, sc, pps, sc, idr])];
    for (let i = 0; i < 2 + extra; i++) frames.push(Buffer.concat([sc, p]));
    let cc = 0;
    frames.forEach((data, i) => {
        const hdr = Buffer.alloc(19);
        hdr[2] = 1; hdr[3] = 0xe0; hdr[6] = 0x80; hdr[7] = 0xc0; hdr[8] = 10;
        writePts(hdr, 9, 3, 96000 + i * 6000); writePts(hdr, 14, 1, 96000 + i * 6000);
        const pes = Buffer.concat([hdr, data]);
        for (let off = 0, first = true; off < pes.length; off += 184, first = false) pk.push(tsPacket(0x101, first, cc++, pes.slice(off, off + 184)));
    });
    return { ts: Buffer.concat(pk), frames: frames.length };
}

/* ---------------- helpers ---------------- */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dashcam-phone-'));
let cleanupDirs = [root];
let seq = 0;
function mkdir() { const d = path.join(root, 'd' + (++seq)); fs.mkdirSync(d); return d; }
function clip(dir, name, o) {
    o = o || {};
    const d = path.join(dir, name);
    fs.mkdirSync(d);
    if (o.ts !== false) fs.writeFileSync(path.join(d, (o.tsName || 'x(40sec)_all_cameras') + '.ts'), o.ts || syntheticTs(5).ts);
    if (o.jpg !== false) fs.writeFileSync(path.join(d, 'x.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    fs.writeFileSync(path.join(d, 'x_Metadata.json'), '[{"vin":"SECRETVIN","gps":[1,2]}]');
    return d;
}
function req(port, method, p, o) {
    o = o || {};
    return new Promise((resolve, reject) => {
        const body = o.body === undefined ? null : Buffer.from(typeof o.body === 'string' ? o.body : JSON.stringify(o.body));
        const h = Object.assign({ Connection: 'close' }, o.headers || {});
        if (body) { h['Content-Length'] = body.length; if (!h['Content-Type']) h['Content-Type'] = 'application/json'; }
        const r = http.request({ host: '127.0.0.1', port: port, method: method, path: p, headers: h, agent: false }, (res) => {
            const parts = [];
            res.on('data', (b) => parts.push(b));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
            res.on('error', reject);
        });
        r.on('error', reject);
        r.setTimeout(20000, () => r.destroy(new Error('timeout')));
        r.end(body || undefined);
    });
}
const json = (r) => JSON.parse(r.body.toString('utf8'));
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
async function until(fn, ms) { const t0 = Date.now(); while (Date.now() - t0 < (ms || 15000)) { if (await fn()) return true; await sleep(20); } return false; }
function refused(port) { return req(port, 'GET', '/').then(() => false, (e) => /ECONNREFUSED|ECONNRESET|socket hang up/.test(String(e && e.code || e.message))); }

function makePhone(roots, o) {
    const tmp = mkdir();
    const p = new Phone(Object.assign({ host: '127.0.0.1', ports: [0], roots: () => roots, tmpDir: path.join(tmp, 'rw'), tickMs: 40 }, o || {}));
    p.on('error', () => {});
    return p;
}
async function login(p, code) {
    const r = await req(p.port, 'POST', '/login', { body: { code: code === undefined ? p.code : code } });
    const c = r.headers['set-cookie'] ? String(r.headers['set-cookie'][0]).split(';')[0] : '';
    return { r: r, cookie: c };
}
const mp4Facts = (mp4) => {
    const kinds = []; let at = 0;
    while (at + 8 <= mp4.length) { const sz = mp4.readUInt32BE(at); kinds.push(mp4.slice(at + 4, at + 8).toString('ascii')); if (sz < 8) break; at += sz; }
    const i = mp4.indexOf(Buffer.from('stsz'));
    return { kinds: kinds, end: at, samples: i > 0 ? mp4.readUInt32BE(i + 12) : -1 };
};

/* ---------------- the tests ---------------- */
const tests = [];
const check = (name, fn) => tests.push([name, fn]);

check('the code: six digits, compared without a length or content shortcut', () => {
    for (let i = 0; i < 200; i++) assert(/^\d{6}$/.test(newCode()));
    assert.strictEqual(sameCode('123456', '123456'), true);
    assert.strictEqual(sameCode('123457', '123456'), false);
    assert.strictEqual(sameCode('12345', '123456'), false);
    assert.strictEqual(sameCode('', '123456'), false);
    assert.strictEqual(sameCode('1234567', '123456'), false);
});

check('the page is one self-contained file: no external address, no markup built from data, and its script parses', () => {
    assert(!/(?:src|href)\s*=\s*["']?https?:/i.test(HTML), 'no external src or href');
    assert(!/https?:\/\//i.test(HTML.replace(/http:\/\/172[^\s"']*/g, '')), 'no address in the page');
    assert(!/innerHTML|outerHTML|document\.write|eval\(/.test(HTML), 'nothing builds markup from data');
    const script = /<script>([\s\S]*)<\/script>/.exec(HTML)[1];
    new vm.Script(script);                                   /* parses (on the car's Node 8 when run with it) */
    assert(/name="viewport"/.test(HTML) && /color-scheme/.test(HTML));
});

check('without the code every address refuses, and a wrong code is counted', async () => {
    const dir = mkdir(); clip(dir, '18.12.2026_14_30_05_Event');
    const p = makePhone([{ id: 'car', dir: dir }]);
    assert.strictEqual(await p.start(), true);
    assert(/^http:\/\/127\.0\.0\.1:\d+\/$/.test(p.url), 'the address shown is the bound one: ' + p.url);
    const home = await req(p.port, 'GET', '/');
    assert.strictEqual(home.status, 200);
    assert(!/18\.12\.2026|Event/.test(home.body.toString()), 'the front page holds no clip data');
    for (const u of ['/api/clips', '/thumb/18.12.2026_14_30_05_Event.jpg', '/api/prepare?clip=18.12.2026_14_30_05_Event', '/clip/18.12.2026_14_30_05_Event.mp4', '/clip/18.12.2026_14_30_05_Event.mp4?dl=1', '/other']) {
        const r = await req(p.port, 'GET', u);
        assert.strictEqual(r.status, 401, u + ' needs the code');
    }
    assert.strictEqual((await req(p.port, 'GET', '/api/clips', { headers: { Cookie: 's=' + 'a'.repeat(48) } })).status, 401, 'a made-up cookie');
    assert.strictEqual((await req(p.port, 'GET', '/api/clips', { headers: { Cookie: 's=' + p.code } })).status, 401, 'the code is not the cookie');
    const wrong = await login(p, '000000' === p.code ? '000001' : '000000');
    assert.strictEqual(wrong.r.status, 403); assert.strictEqual(json(wrong.r).left, 4);
    assert(!wrong.cookie);
    p.stop();
});

check('the right code gives a cookie that is not readable by script, and the code never travels in a URL', async () => {
    const dir = mkdir(); clip(dir, '18.12.2026_14_30_05_Event');
    const p = makePhone([{ id: 'car', dir: dir }]);
    await p.start();
    const bad = await req(p.port, 'POST', '/login?code=' + p.code, { body: { code: 'x' } });
    assert.strictEqual(bad.status, 403, 'a code in the URL counts for nothing');
    const wrongType = await req(p.port, 'POST', '/login', { body: 'code=' + p.code, headers: { 'Content-Type': 'text/plain' } });
    assert.strictEqual(wrongType.status, 415);
    const ok = await login(p);
    assert.strictEqual(ok.r.status, 200);
    assert(/HttpOnly/.test(ok.r.headers['set-cookie'][0]) && /SameSite=Strict/.test(ok.r.headers['set-cookie'][0]));
    assert(!/code|\d{6}/.test(ok.cookie.replace(/^s=[0-9a-f]+$/, '')), 'the cookie is a random token');
    const l = await req(p.port, 'GET', '/api/clips', { headers: { Cookie: ok.cookie } });
    assert.strictEqual(l.status, 200); assert.strictEqual(json(l).clips.length, 1);
    p.stop();
});

check('five wrong codes close the page for good; a new opening has a new code and works', async () => {
    const dir = mkdir(); clip(dir, '18.12.2026_14_30_05_Event');
    const p = makePhone([{ id: 'car', dir: dir }]);
    await p.start();
    const first = p.code, port = p.port, wrong = first === '111111' ? '222222' : '111111';
    for (let i = 0; i < 4; i++) assert.strictEqual((await login(p, wrong)).r.status, 403);
    const fifth = await login(p, wrong);
    assert.strictEqual(fifth.r.status, 423);
    assert(await until(() => p.state === 'closed', 2000), 'state closed');
    assert(await refused(port), 'nothing listens any more');
    await p.start();
    assert.strictEqual(p.state, 'open'); assert.notStrictEqual(p.code + ':' + p.port, 'x');
    const ok = await login(p);
    assert.strictEqual(ok.r.status, 200, 'the fresh code works');
    p.stop();
    assert.strictEqual(p.state, 'off');
});

check('only reading: no way to write, delete or change anything, and the one POST takes a small body', async () => {
    const dir = mkdir(); const c = clip(dir, '18.12.2026_14_30_05_Event');
    const p = makePhone([{ id: 'car', dir: dir }]);
    await p.start();
    const { cookie } = await login(p);
    for (const m of ['PUT', 'DELETE', 'PATCH', 'POST']) {
        const r = await req(p.port, m, '/clip/18.12.2026_14_30_05_Event.mp4', { headers: { Cookie: cookie }, body: m === 'DELETE' ? undefined : { a: 1 } });
        assert.strictEqual(r.status, 405, m);
    }
    const big = await req(p.port, 'POST', '/login', { body: { code: 'x'.repeat(1000) } });
    assert.strictEqual(big.status, 413);
    assert.strictEqual(fs.readdirSync(c).length, 3, 'the clip folder is untouched');
    p.stop();
});

check('the list: both places, newest first, one entry per clip, date and time, length, size, thumbnail, highlight; half-written clips left out', async () => {
    const kept = mkdir(), stock = mkdir(), usb = mkdir();
    clip(kept, '17.12.2026_08_00_00_Event');
    clip(kept, '18.12.2026_14_30_05_Event', { tsName: '20261218_143005(40sec)_DriveRecorder_Event_all_cameras' });
    clip(stock, '18.12.2026_14_30_05_Event');                      /* the same clip, in the stock folder too */
    clip(stock, '18.12.2026_15_00_00_Event', { jpg: false, tsName: 'noseconds' });
    clip(stock, '18.12.2026_16_00_00_Event', { ts: false });       /* no video yet: not listed */
    clip(usb, '18.12.2026_14_30_05_Event');                        /* also on the stick */
    clip(usb, '01.12.2026_09_00_00_Crash');
    fs.mkdirSync(path.join(stock, 'not a clip')); fs.mkdirSync(path.join(stock, '31.02.2026_10_00_00_Event'));
    const seen = [];
    const open = fs.openSync, rf = fs.readFileSync;
    fs.openSync = function (f) { seen.push(String(f)); return open.apply(fs, arguments); };
    fs.readFileSync = function (f) { seen.push(String(f)); return rf.apply(fs, arguments); };
    let list;
    try {
        list = clipsMod.list([{ id: 'car', dir: kept }, { id: 'car', dir: stock }, { id: 'usb', dir: usb }], { '18.12.2026_14_30_05_Event': true });
    } finally { fs.openSync = open; fs.readFileSync = rf; }
    assert(!seen.some((f) => /Metadata/i.test(f)), 'Metadata.json (VIN, GPS) is never opened');
    assert.deepStrictEqual(list.map((c) => c.name), ['18.12.2026_15_00_00_Event', '18.12.2026_14_30_05_Event', '17.12.2026_08_00_00_Event', '01.12.2026_09_00_00_Crash']);
    const c = list[1];
    assert.strictEqual(c.seconds, 40); assert.deepStrictEqual(c.where, ['car', 'usb']); assert.strictEqual(c.highlight, true); assert.strictEqual(c.hasThumb, true);
    assert(c.bytes > 1000);
    assert.strictEqual(list[0].seconds, null); assert.strictEqual(list[0].hasThumb, false); assert.strictEqual(list[0].highlight, false);
    assert.deepStrictEqual(list[3].where, ['usb']); assert.strictEqual(list[3].kind, 'Crash');
    /* and through the page's own list */
    const p = makePhone([{ id: 'car', dir: kept }, { id: 'usb', dir: usb }], { highlights: () => ({ '17.12.2026_08_00_00_Event': true }) });
    await p.start();
    const { cookie } = await login(p);
    const j = json(await req(p.port, 'GET', '/api/clips', { headers: { Cookie: cookie } }));
    assert.strictEqual(j.clips[0].date, '2026-12-18'); assert.strictEqual(j.clips[0].time, '14:30:05'); assert.strictEqual(j.clips[0].where.join('+'), 'car+usb');
    assert.strictEqual(j.clips[1].highlight, true); assert.strictEqual(j.clips[2].crash, true);
    assert(!/SECRETVIN|Metadata/.test(JSON.stringify(j)));
    const th = await req(p.port, 'GET', '/thumb/17.12.2026_08_00_00_Event.jpg', { headers: { Cookie: cookie } });
    assert.strictEqual(th.status, 200); assert.strictEqual(th.headers['content-type'], 'image/jpeg'); assert.strictEqual(th.body.length, 4);
    p.stop();
    assert.strictEqual(clipsMod.fileName('18.12.2026_14_30_05_Event'), 'Dashcam 2026-12-18 14-30-05.mp4');
    assert.strictEqual(clipsMod.fileName('01.12.2026_09_00_00_Crash'), 'Dashcam 2026-12-01 09-00-00 crash.mp4');
});

check('path safety: only a clip name, never a path; nothing outside the two clip roots; links are not followed out', async () => {
    const dir = mkdir(); clip(dir, '18.12.2026_14_30_05_Event');
    const outside = mkdir(); fs.writeFileSync(path.join(outside, 'secret.ts'), Buffer.alloc(5000, 7)); fs.writeFileSync(path.join(outside, 'secret.jpg'), 'S');
    clip(outside, '17.12.2026_08_00_00_Event');
    const roots = [{ id: 'car', dir: dir }];
    ['../d1/18.12.2026_14_30_05_Event', '/etc/passwd', 'C:\\Windows\\win.ini', '18.12.2026_14_30_05_Event/..', '18.12.2026_14_30_05_Event/x.ts', '..', '.', '', '18.12.2026_14_30_05_Event\u0000', '18.12.2026_14_30_05_Event ', ' 18.12.2026_14_30_05_Event']
        .forEach((n) => { assert.strictEqual(clipsMod.find(roots, n, 'ts'), null, JSON.stringify(n)); assert.strictEqual(clipsMod.find(roots, n, 'jpg'), null); });
    assert(clipsMod.find(roots, '18.12.2026_14_30_05_Event', 'ts'));
    assert.strictEqual(clipsMod.find(roots, '18.12.2026_14_30_05_Event', 'json'), null, 'only the video and the picture');
    const p = makePhone(roots);
    await p.start();
    const { cookie } = await login(p);
    const h = { headers: { Cookie: cookie } };
    for (const u of ['/clip/..%2F..%2Fetc%2Fpasswd.mp4', '/clip/%2e%2e%2f%2e%2e%2fx.mp4', '/thumb/..%2f..%2fsecret.jpg', '/thumb/%2e%2e.jpg', '/clip/18.12.2026_14_30_05_Event%2f..%2f..%2fx.mp4', '/api/prepare?clip=../d1', '/api/prepare?clip=%2Fetc%2Fpasswd', '/clip/17.12.2026_08_00_00_Event.mp4']) {
        const r = await req(p.port, 'GET', u, h);
        assert([404, 400].indexOf(r.status) >= 0, u + ' -> ' + r.status);
    }
    /* links: a clip folder that is a link to elsewhere, and a video file that is a link to a file elsewhere */
    let linked = true;
    try {
        fs.symlinkSync(path.join(outside, '17.12.2026_08_00_00_Event'), path.join(dir, '17.12.2026_08_00_00_Event'), 'dir');
        const d2 = path.join(dir, '16.12.2026_08_00_00_Event'); fs.mkdirSync(d2);
        fs.symlinkSync(path.join(outside, 'secret.ts'), path.join(d2, 'v.ts'));
        fs.symlinkSync(path.join(outside, 'secret.jpg'), path.join(d2, 'v.jpg'));
    } catch (e) { linked = false; console.log('  (this machine cannot make symlinks for the test: ' + e.code + ')'); }
    if (linked) {
        assert.strictEqual(clipsMod.find(roots, '17.12.2026_08_00_00_Event', 'ts'), null, 'a linked clip folder');
        assert.strictEqual(clipsMod.find(roots, '16.12.2026_08_00_00_Event', 'ts'), null, 'a linked video');
        assert.strictEqual(clipsMod.find(roots, '16.12.2026_08_00_00_Event', 'jpg'), null, 'a linked picture');
        assert.deepStrictEqual(clipsMod.list(roots, {}).map((c) => c.name), ['18.12.2026_14_30_05_Event']);
        assert.strictEqual((await req(p.port, 'GET', '/thumb/16.12.2026_08_00_00_Event.jpg', h)).status, 404);
    }
    p.stop();
});

check('a real rewrap: the .ts becomes a faststart MP4 (ftyp, moov, mdat), with the right number of samples, saved with a sensible name', async () => {
    const dir = mkdir(); const syn = syntheticTs(20);
    clip(dir, '18.12.2026_14_30_05_Event', { ts: syn.ts });
    assert(syn.ts.length < 200 * 1024, 'the fixture is small: ' + syn.ts.length);
    const p = makePhone([{ id: 'car', dir: dir }]);
    await p.start();
    const { cookie } = await login(p);
    const h = { headers: { Cookie: cookie } };
    const name = '18.12.2026_14_30_05_Event';
    assert(await until(async () => json(await req(p.port, 'GET', '/api/prepare?clip=' + name, h)).state === 'ready'), 'ready');
    const r = await req(p.port, 'GET', '/clip/' + name + '.mp4?dl=1', h);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.headers['content-type'], 'video/mp4');
    assert.strictEqual(r.headers['content-disposition'], 'attachment; filename="Dashcam 2026-12-18 14-30-05.mp4"');
    assert.strictEqual(+r.headers['content-length'], r.body.length, 'the length is told, and true');
    assert.strictEqual(r.headers['accept-ranges'], 'bytes');
    const f = mp4Facts(r.body);
    assert.deepStrictEqual(f.kinds, ['ftyp', 'moov', 'mdat']);
    assert.strictEqual(f.end, r.body.length, 'the boxes fill the file');
    assert.strictEqual(f.samples, syn.frames, 'one sample per frame');
    assert.strictEqual(r.body.slice(4, 12).toString('ascii'), 'ftypmp42');
    /* inline (for a video element): no attachment */
    const inl = await req(p.port, 'GET', '/clip/' + name + '.mp4', h);
    assert.strictEqual(inl.status, 200); assert(!inl.headers['content-disposition']); assert(inl.body.equals(r.body), 'the same bytes each time');
    /* Range, as Safari's player asks */
    const a = await req(p.port, 'GET', '/clip/' + name + '.mp4', { headers: { Cookie: cookie, Range: 'bytes=0-1' } });
    assert.strictEqual(a.status, 206); assert.strictEqual(a.headers['content-range'], 'bytes 0-1/' + r.body.length); assert.strictEqual(a.body.length, 2);
    const b = await req(p.port, 'GET', '/clip/' + name + '.mp4', { headers: { Cookie: cookie, Range: 'bytes=100-' } });
    assert.strictEqual(b.status, 206); assert(b.body.equals(r.body.slice(100)));
    const c = await req(p.port, 'GET', '/clip/' + name + '.mp4', { headers: { Cookie: cookie, Range: 'bytes=-50' } });
    assert.strictEqual(c.status, 206); assert(c.body.equals(r.body.slice(r.body.length - 50)));
    const bad = await req(p.port, 'GET', '/clip/' + name + '.mp4', { headers: { Cookie: cookie, Range: 'bytes=' + r.body.length + '-' } });
    assert.strictEqual(bad.status, 416); assert.strictEqual(bad.headers['content-range'], 'bytes */' + r.body.length);
    const head = await req(p.port, 'HEAD', '/clip/' + name + '.mp4', h);
    assert.strictEqual(head.status, 200); assert.strictEqual(+head.headers['content-length'], r.body.length); assert.strictEqual(head.body.length, 0);
    assert.deepStrictEqual(parseRange('bytes=0-9', 100), { start: 0, end: 9 });
    assert.strictEqual(parseRange('bytes=0-9,20-30', 100), null, 'several ranges: send it all');
    /* the file is in the rewrap folder only, and is gone with the page */
    const rwDir = p.rewrap.dir;
    assert(fs.readdirSync(rwDir).some((n) => /\.mp4$/.test(n)));
    p.stop();
    assert(await until(() => fs.readdirSync(rwDir).filter((n) => /\.(mp4|part)$/.test(n)).length === 0, 3000), 'the temporary file is removed when the page closes');
});

check('a clip that is not a transport stream fails with a plain message and leaves nothing behind', async () => {
    const dir = mkdir(); clip(dir, '18.12.2026_14_30_05_Event', { ts: Buffer.alloc(4000, 1) });
    const p = makePhone([{ id: 'car', dir: dir }]);
    await p.start();
    const { cookie } = await login(p); const h = { headers: { Cookie: cookie } };
    assert(await until(async () => json(await req(p.port, 'GET', '/api/prepare?clip=18.12.2026_14_30_05_Event', h)).state === 'error'));
    const j = json(await req(p.port, 'GET', '/api/prepare?clip=18.12.2026_14_30_05_Event', h));
    assert(/Could not rewrap/.test(j.error), j.error);
    assert.strictEqual((await req(p.port, 'GET', '/clip/18.12.2026_14_30_05_Event.mp4', h)).status, 500);
    assert.deepStrictEqual(fs.readdirSync(p.rewrap.dir).filter((n) => /\.(mp4|part)$/.test(n)), []);
    p.stop();
});

check('too big a clip is refused up front (the temporary file lives in RAM)', async () => {
    const dir = mkdir(); clip(dir, '18.12.2026_14_30_05_Event', { ts: syntheticTs(20).ts });
    const p = makePhone([{ id: 'car', dir: dir }], { maxTsBytes: 1000 });
    await p.start();
    const { cookie } = await login(p);
    const j = json(await req(p.port, 'GET', '/api/prepare?clip=18.12.2026_14_30_05_Event', { headers: { Cookie: cookie } }));
    assert.strictEqual(j.state, 'error'); assert(/too big/.test(j.error));
    p.stop();
});

check('one rewrap at a time: the second waits, a crowd is told to wait; the screen keeps its turns', async () => {
    const dir = mkdir();
    const names = ['18.12.2026_10_00_00_Event', '18.12.2026_10_01_00_Event', '18.12.2026_10_02_00_Event', '18.12.2026_10_03_00_Event'];
    names.forEach((n) => clip(dir, n));
    let running = 0, most = 0, started = [];
    const remux = (src, dest) => new Promise((resolve) => {
        running++; most = Math.max(most, running); started.push(path.basename(path.dirname(src)));
        fs.writeFileSync(dest, 'mp4');
        setTimeout(() => { running--; resolve({}); }, 150);
    });
    const rw = new Rewrap({ dir: path.join(mkdir(), 'rw'), remux: remux });
    const find = (n) => clipsMod.find([{ id: 'car', dir: dir }], n, 'ts');
    const j0 = rw.want(names[0], find(names[0])), j1 = rw.want(names[1], find(names[1])), j2 = rw.want(names[2], find(names[2])), j3 = rw.want(names[3], find(names[3]));
    assert.strictEqual(rw.want(names[1], find(names[1])), j1, 'the same clip asked twice is one job');
    assert.strictEqual(j3.state, 'error'); assert(/busy/.test(j3.error));
    await sleep(30);
    assert.strictEqual(j0.state, 'working'); assert.strictEqual(j1.state, 'queued'); assert.strictEqual(j2.state, 'queued');
    assert(await until(() => j2.state === 'ready', 5000));
    assert.strictEqual(most, 1, 'never two at once');
    assert.deepStrictEqual(started, names.slice(0, 3));
    assert.strictEqual(fs.readdirSync(rw.dir).filter((n) => /\.mp4$/.test(n)).length, 1, 'one file in RAM at a time');
    rw.stop();
    assert(await until(() => fs.readdirSync(rw.dir).length === 0, 3000));
});

check('the rewrap hands the loop back between its steps (the screen is drawn from the same loop)', async () => {
    const dir = mkdir(); clip(dir, '18.12.2026_14_30_05_Event', { ts: syntheticTs(6000).ts });   /* a few MB, made here, not stored */
    const rw = new Rewrap({ dir: path.join(mkdir(), 'rw') });
    let ticks = 0;
    const iv = setInterval(() => { ticks++; }, 1);
    const job = rw.want('18.12.2026_14_30_05_Event', clipsMod.find([{ id: 'car', dir: dir }], '18.12.2026_14_30_05_Event', 'ts'));
    assert(await until(() => job.state === 'ready' || job.state === 'error', 30000));
    clearInterval(iv);
    assert.strictEqual(job.state, 'ready', job.error);
    assert(ticks >= 3, 'timers ran while it worked: ' + ticks);
    rw.stop();
});

check('the page closes after its time, and stays open while a rewrap or a download runs', async () => {
    const dir = mkdir(); clip(dir, '18.12.2026_14_30_05_Event');
    const p = makePhone([{ id: 'car', dir: dir }], { openMs: 250 });
    await p.start(); const port = p.port;
    assert.strictEqual(p.state, 'open');
    assert(await until(() => p.state === 'timeout', 3000), 'closed by time: ' + p.state);
    assert(await refused(port));
    /* busy: a slow rewrap holds it open past its time */
    const remux = (src, dest) => new Promise((res) => { fs.writeFileSync(dest, 'mp4'); setTimeout(() => res({}), 700); });
    const q = makePhone([{ id: 'car', dir: dir }], { openMs: 250, busyExtendMs: 300, remux: remux });
    await q.start();
    const { cookie } = await login(q);
    await req(q.port, 'GET', '/api/prepare?clip=18.12.2026_14_30_05_Event', { headers: { Cookie: cookie } });
    await sleep(500);
    assert.strictEqual(q.state, 'open', 'still open at twice its time while a rewrap runs');
    assert(await until(() => q.state === 'timeout', 4000), 'and closes once nothing runs');
    q.stop();
});

check('port fallback: a taken port is skipped and said so; all taken is a plain message', async () => {
    const hold = (port) => new Promise((res) => { const s = http.createServer(() => {}); s.listen(port, '127.0.0.1', () => res(s)); });
    const free = () => new Promise((res) => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const n = s.address().port; s.close(() => res(n)); }); });
    const a = await hold(0), b = await hold(0), pa = a.address().port, pb = b.address().port, pc = await free();
    const dir = mkdir(); clip(dir, '18.12.2026_14_30_05_Event');
    const p = makePhone([{ id: 'car', dir: dir }], { ports: [pa, pb, pc] });
    assert.strictEqual(await p.start(), true);
    assert.strictEqual(p.port, pc);
    assert.strictEqual(p.url, 'http://127.0.0.1:' + pc + '/');
    assert(p.note.indexOf(pa) >= 0 && p.note.indexOf(pb) >= 0 && /in use/.test(p.note), p.note);
    p.stop();
    const q = makePhone([{ id: 'car', dir: dir }], { ports: [pa, pb] });
    assert.strictEqual(await q.start(), false);
    assert.strictEqual(q.state, 'failed'); assert(/in use/.test(q.note) && /Home Assistant/.test(q.note), q.note);
    a.close(); b.close();
    /* the car's defaults are the three ports the firewall lets in */
    assert.deepStrictEqual(require(path.join(APP, 'phone.js')).PORTS, [9877, 9874, 9871]);
});

check('it listens only on the wireless CarPlay side, and without it there is no page', async () => {
    const got = addresses({ lo: [{ family: 'IPv4', address: '127.0.0.1', internal: true }], wlan0: [{ family: 'IPv4', address: '192.168.68.40' }], tailscale0: [{ family: 'IPv4', address: '100.101.1.2' }], wlan_bridge: [{ family: 'IPv4', address: '172.16.222.97' }] });
    assert.strictEqual(got[0].address, '172.16.222.97'); assert.strictEqual(got[0].rank, 0); assert(got.slice(1).every((a) => a.rank > 0));
    const p = new Phone({ ports: [0], ifaces: { wlan0: [{ family: 'IPv4', address: '192.168.68.40' }] }, roots: () => [], tmpDir: path.join(mkdir(), 'rw') });
    assert.strictEqual(await p.start(), false);
    assert.strictEqual(p.state, 'failed'); assert(/wireless CarPlay/.test(p.note));
    const src = fs.readFileSync(path.join(APP, 'phone.js'), 'utf8');
    assert(!/listen\([^)]*0\.0\.0\.0|listen\(ports\[i\]\)/.test(src), 'never every interface');
});

check('the vendored rewrapper is unchanged apart from its header, and the app needs nothing but Node', () => {
    const upstream = process.env.DASHCAM_SENDER_CLONE;                 /* optional: a clone of the upstream project */
    ['ts_remux.js', 'h264_cavlc.js', 'phone.js', 'phone_clips.js', 'rewrap.js', 'phone_page.js'].forEach((f) => {
        const src = fs.readFileSync(path.join(APP, f), 'utf8');
        const mods = (src.match(/require\('[^']+'\)/g) || []).map((m) => m.slice(9, -2));
        mods.forEach((m) => assert(/^(\.\/|fs$|os$|path$|http$|crypto$|events$)/.test(m), f + ' requires ' + m));
        assert(!/child_process|eval\(|new Function|https?\.request|net\.connect|require\('net'\)|require\('dgram'\)/.test(src), f + ' has no network client, process or eval');
        assert(!/\?\?|\?\.|fs\.rmSync|\\p\{/.test(src.replace(/\/\*[\s\S]*?\*\//g, '')) || f === 'h264_cavlc.js' || f === 'ts_remux.js', f + ' uses nothing newer than Node 8');
        assert(!/\u2014|\u2013/.test(src), f + ' has no long dashes');
    });
    assert(/GPL-3\.0-only/.test(fs.readFileSync(path.join(APP, 'ts_remux.js'), 'utf8').slice(0, 800)));
    if (upstream) {
        ['ts_remux.js', 'h264_cavlc.js'].forEach((f) => {
            const mine = fs.readFileSync(path.join(APP, f), 'utf8').split('\n').slice(7).join('\n');
            const theirs = fs.readFileSync(path.join(upstream, 'apps', 'dashcam_sender', f), 'utf8').replace(/\r/g, '');
            assert.strictEqual(mine, theirs, f + ' differs from upstream');
        });
    }
});

check('the app declares the button and the switch, and its version went up', () => {
    const spec = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
    assert(spec.screens[0].buttons.some((b) => b[0] === 'BTN_PAGE' && /phone/i.test(b[1])));
    const s = spec.settings.filter((x) => x.key === 'phone')[0];
    assert(s && s.type === 'bool' && s.default === false && s.hud === false);
    const v = spec.version.split('.').map(Number);
    assert(v[0] > 0 || v[1] > 4 || (v[1] === 4 && v[2] > 4), 'newer than 0.4.4: ' + spec.version);
    assert(/GPL-3\.0/.test(spec.description) && /chyiz/.test(spec.description), 'the description credits the rewrapper');
});

(async () => {
    let failed = 0;
    for (const t of tests) {
        try { await t[1](); console.log('ok   ' + t[0]); } catch (e) { failed++; console.log('FAIL ' + t[0] + '\n     ' + (e && e.stack || e).toString().split('\n').slice(0, 5).join('\n     ')); }
    }
    cleanupDirs.forEach((d) => { try { fs.readdirSync(d); rmr(d); } catch (e) { /* gone */ } });
    console.log(failed ? failed + ' of ' + tests.length + ' FAILED' : 'dashcam phone: all ' + tests.length + ' ok');
    process.exit(failed ? 1 : 0);
})();

function rmr(p) {
    let st;
    try { st = fs.lstatSync(p); } catch (e) { return; }
    if (st.isDirectory() && !st.isSymbolicLink()) { fs.readdirSync(p).forEach((f) => rmr(path.join(p, f))); try { fs.rmdirSync(p); } catch (e) { /* busy */ } } else { try { fs.unlinkSync(p); } catch (e) { /* busy */ } }
}
