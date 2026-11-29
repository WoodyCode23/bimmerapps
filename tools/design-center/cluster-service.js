'use strict';
/**
 * cluster-service.js - the Design Center's stand-in for the head unit's cluster renderer (cluster-render), the
 * service our apps draw on the instrument cluster and the HUD with.
 *
 * Written for this repository from the renderer's published protocol (robertnisipeanu/idrive-apps,
 * native/cluster-render/PROTOCOL.md, version 1); no code from it. The apps connect with their own copy of
 * cluster_render_client.js, unchanged, on the socket or named pipe at `path` (shim.js points them here).
 *
 * Built so far (phase 1): hello, image layers (layer / set / drop / F frames), status, the limits and refusals the
 * protocol names, several clients at once. Anything else is refused with "not in the Design Center yet", so an app
 * that needs it says so instead of drawing nothing.
 *
 * What the page sees: 'layer' (a layer made or changed: its fields and state), 'drop' (id), 'pixels' (id, rects or
 * null, bytes: what goes to the display, one bounding rect of what changed, at the pace the car would write it),
 * 'client' (name, 'on' | 'off'), 'target' (name, state). Layer ids are '<client>:<ref>'.
 */
const net = require('net');
const fs = require('fs');
const EventEmitter = require('events');

const JSON_T = 0x4a, FRAME_T = 0x46;
const MAX_MESSAGE = 5529664;                     /* PROTOCOL.md: a whole 1920x720 RGBA image */
const MAX_CLIENT_LAYERS = 64, MAX_LAYERS = 96;
const TARGETS = { map: [1088, 480], panel: [1920, 720], hud: [800, 480] };
const CLASSES = ['ambient', 'content', 'overlay', 'alert'];
const NUM = ['z', 'x', 'y', 'w', 'h', 'opacity', 'rotate', 'sx', 'sy', 'px', 'py', 'fps'];
const FLAGS = ['visible', 'exclusive', 'yield'];
const DEFAULTS = { class: 'content', z: 0, visible: 1, opacity: 1, rotate: 0, sx: 1, sy: 1, exclusive: 0, yield: 1, sampling: 'nearest', fps: 0 };
const LOOP_MS = 20;
const BURST = 1.5;           /* a layer's write tokens: fps a second, at most this many saved (absorbs timing jitter, keeps the rate) */
const NOT_YET = 'not in the Design Center yet';
const own = (o, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);   /* not '__proto__' and the like */

class ClusterService extends EventEmitter {
    /** o: { path, targets (name -> [w, h]), budgetKBs (KB a second for every client together; 0: no limit) } */
    constructor(o) {
        super();
        o = o || {};
        this.path = o.path;
        this.targets = o.targets || TARGETS;
        this.budgetKBs = o.budgetKBs === undefined ? 5000 : o.budgetKBs;
        this.layers = new Map();                  /* id -> layer */
        this.clients = new Set();
        this.seq = 0;
        this.stock = {};                           /* target -> true while the stock HMI holds it (setStock) */
        this.spent = [];                           /* [time, bytes] written in the last second (the budget) */
        this.server = null; this.timer = null;
    }

    listen() {
        return new Promise((resolve, reject) => {
            if (process.platform !== 'win32') { try { fs.unlinkSync(this.path); } catch (e) { /* none */ } }
            this.server = net.createServer((sock) => this._client(sock));
            this.server.on('error', reject);
            this.server.listen(this.path, () => {
                this.timer = setInterval(() => { try { this._write(); } catch (e) { this.emit('warn', 'write: ' + e.message); } }, LOOP_MS);
                resolve();
            });
        });
    }

    close() {
        clearInterval(this.timer);
        this.clients.forEach((c) => c.sock.destroy());
        return new Promise((r) => (this.server ? this.server.close(() => r()) : r()));
    }

    /** every layer (without its pixels) and the targets, for a page that connects late */
    snapshot() {
        const t = {};
        Object.keys(this.targets).forEach((k) => { t[k] = { w: this.targets[k][0], h: this.targets[k][1], state: this._targetState(k) }; });
        return { layers: order(Array.from(this.layers.values()).map(pub)), targets: t };
    }

    /** a layer's whole image as the display has it (what was last written), or null */
    image(id) { const l = this.layers.get(id); return l && l.shown ? l.shown : null; }

    /** the stock HMI takes the target (its pop-ups on the HUD) or gives it back: layers that yield wait */
    setStock(target, held) {
        if (!own(this.targets, target)) return;
        this.stock[target] = !!held;
        this._restate();
        this.clients.forEach((c) => this._tell(c, { ev: 'target', target: target, state: held ? 'waiting' : this._targetState(target),
            holder: held ? 'stock' : '', reason: held ? 'the stock HMI shows a pop-up' : '', retry_in_ms: 0, rendering: 'none', guide_disabled: 0, disabled: 0 }));
        this.emit('target', target, held ? 'waiting' : this._targetState(target));
    }

    /** base, or base#2, base#3...: a name no other live connection has */
    _unique(base, self) {
        const taken = (nm) => Array.from(this.clients).some((x) => x !== self && x.name === nm);
        if (!taken(base)) return base;
        for (let k = 2; ; k++) if (!taken(base + '#' + k)) return base + '#' + k;
    }

    /* ---------------- one client ---------------- */

    _client(sock) {
        const c = { sock, name: '', buf: Buffer.alloc(0), refs: new Map() };
        c.name = this._unique('app');               /* until its hello names it */
        this.clients.add(c);
        sock.on('data', (d) => { try { this._data(c, d); } catch (e) { this.emit('warn', 'client ' + c.name + ': ' + e.message); sock.destroy(); } });
        sock.on('error', () => {});
        sock.on('close', () => {
            this.clients.delete(c);
            c.refs.forEach((id) => { this.layers.delete(id); this.emit('drop', id); });
            c.refs.clear();
            this._restate();
            if (c.name) this.emit('client', c.name, 'off');
        });
    }

    _data(c, d) {
        c.buf = c.buf.length ? Buffer.concat([c.buf, d]) : d;
        let off = 0;
        while (c.buf.length - off >= 5) {
            const len = c.buf.readUInt32LE(off);
            if (len < 1 || len > MAX_MESSAGE + 1) { this.emit('warn', 'client ' + (c.name || '?') + ': a message of ' + len + ' bytes: disconnected'); c.sock.destroy(); return; }
            if (c.buf.length - off < 4 + len) break;
            const type = c.buf[off + 4], body = c.buf.slice(off + 5, off + 4 + len);
            off += 4 + len;
            if (type === JSON_T) {
                let m = null;
                try { m = JSON.parse(body.toString('utf8')); } catch (e) { /* not JSON: ignored, as a field it does not know */ }
                if (m && typeof m.op === 'string') this._op(c, m);
            } else if (type === FRAME_T) this._frame(c, body);
            else this._tell(c, { ev: 'error', op: 'mesh', ref: 0, reason: NOT_YET });
        }
        c.buf = c.buf.slice(off);
    }

    _tell(c, ev) {
        const b = Buffer.from(JSON.stringify(ev), 'utf8'), m = Buffer.alloc(5 + b.length);
        m.writeUInt32LE(b.length + 1, 0); m[4] = JSON_T; b.copy(m, 5);
        if (!c.sock.destroyed) c.sock.write(m);
    }
    _refuse(c, op, ref, reason) { this._tell(c, { ev: 'error', op: op, ref: ref || 0, reason: reason }); }

    _op(c, m) {
        switch (m.op) {
        case 'hello': {
            /* a name another live connection has gets a suffix (an app restarted before its old connection closed,
             * two copies of one app): layer ids are '<name>:<ref>', so two connections never share one */
            if (!c.refs.size) c.name = this._unique(String(m.app || 'app').slice(0, 64), c);
            this._tell(c, { ev: 'hello', proto: 1, backend: 'id7', targets: Object.keys(this.targets).map((k) => k + ':' + this.targets[k][0] + 'x' + this.targets[k][1]).join(',') });
            this._tell(c, { ev: 'budget', cap_kb_per_s: this.budgetKBs || 5000, max_kb_per_s: this.budgetKBs || 5000, floor_kb_per_s: 0, reason: 'design center' });
            this.emit('client', c.name, 'on');
            return;
        }
        case 'layer': return this._layer(c, m);
        case 'set': return this._set(c, m);
        case 'drop': {
            const id = c.refs.get(m.ref);
            if (!id) { this._refuse(c, 'drop', m.ref, 'no such layer'); return; }
            c.refs.delete(m.ref); this.layers.delete(id); this.emit('drop', id); this._restate();
            return;
        }
        case 'status': this._tell(c, { ev: 'status', text: 'design center: ' + this.layers.size + ' layers, ' + this.clients.size + ' clients' }); return;
        default: this._refuse(c, m.op, m.ref, NOT_YET);
        }
    }

    _layer(c, m) {
        if (m.kind !== 'image') { this._refuse(c, 'layer', m.ref, NOT_YET + ' (' + m.kind + ' layers)'); return; }
        if (!own(this.targets, m.target)) { this._refuse(c, 'layer', m.ref, 'no such target'); return; }
        if (c.refs.size >= MAX_CLIENT_LAYERS || this.layers.size >= MAX_LAYERS) { this._refuse(c, 'layer', m.ref, 'too many layers'); return; }
        const iw = Math.floor(m.iw), ih = Math.floor(m.ih);
        if (!(iw > 0 && ih > 0 && iw <= 2048 && ih <= 2048 && iw * ih * 4 <= MAX_MESSAGE)) { this._refuse(c, 'layer', m.ref, 'bad image size'); return; }
        const t = this.targets[m.target], id = (c.name || 'app') + ':' + m.ref;
        const l = Object.assign({}, DEFAULTS, { id: id, client: c.name, ref: m.ref, target: m.target, kind: 'image', seq: ++this.seq,
            x: 0, y: 0, w: t[0], h: t[1], iw: iw, ih: ih, image: Buffer.alloc(iw * ih * 4), shown: null, dirty: null, have: false, lastAt: 0, tokens: BURST, tokAt: Date.now(), state: undefined });   /* (undefined: announced by _restate) */
        fields(l, m);
        c.refs.set(m.ref, id);
        this.layers.set(id, l);
        this._restate(true);
    }

    _set(c, m) {
        const id = c.refs.get(m.ref), l = id && this.layers.get(id);
        if (!l) { this._refuse(c, 'set', m.ref, 'no such layer'); return; }
        fields(l, m);
        this._restate(true, id);
    }

    _frame(c, body) {
        if (body.length < 14) return;
        const ref = body.readUInt32LE(0), n = body.readUInt16LE(12), head = 14 + n * 8;
        const id = c.refs.get(ref), l = id && this.layers.get(id);
        if (!l) { this._refuse(c, 'frame', ref, 'no such layer'); return; }
        if (body.length < head) return;
        const px = body.slice(head);
        if (!n) {
            if (px.length !== l.image.length) { this._refuse(c, 'frame', ref, 'wrong size'); return; }
            px.copy(l.image);
            this._dirty(l, 0, 0, l.iw, l.ih);
        } else {
            let need = 0;
            const rects = [];
            for (let i = 0; i < n; i++) {
                const r = { x: body.readUInt16LE(14 + i * 8), y: body.readUInt16LE(16 + i * 8), w: body.readUInt16LE(18 + i * 8), h: body.readUInt16LE(20 + i * 8) };
                if (!(r.w > 0 && r.h > 0 && r.x + r.w <= l.iw && r.y + r.h <= l.ih)) { this._refuse(c, 'frame', ref, 'rect outside the image'); return; }
                need += r.w * r.h * 4; rects.push(r);
            }
            if (need !== px.length) { this._refuse(c, 'frame', ref, 'wrong size'); return; }
            let o = 0;
            rects.forEach((r) => {
                for (let y = 0; y < r.h; y++) { px.copy(l.image, ((r.y + y) * l.iw + r.x) * 4, o, o + r.w * 4); o += r.w * 4; }
                this._dirty(l, r.x, r.y, r.w, r.h);
            });
        }
        if (!l.have) { l.have = true; this._restate(true, id); }
        /* written now when the layer's rate and the budget allow, as the car writes on arrival; else the loop
         * writes it when they do (Windows timers tick in ~16 ms steps, too coarse to pace by the loop alone) */
        this._write();
    }

    _dirty(l, x, y, w, h) {
        const d = l.dirty;
        if (!d) { l.dirty = { x, y, x2: x + w, y2: y + h }; return; }
        d.x = Math.min(d.x, x); d.y = Math.min(d.y, y); d.x2 = Math.max(d.x2, x + w); d.y2 = Math.max(d.y2, y + h);
    }

    /* ---------------- the display ---------------- */

    /** writes what changed, oldest change first, within each layer's fps and the budget (Task 3 sets those) */
    _write() {
        const now = Date.now();
        this.spent = this.spent.filter((s) => now - s[0] < 1000);
        let used = this.spent.reduce((a, s) => a + s[1], 0);
        const budget = this.budgetKBs ? this.budgetKBs * 1000 : Infinity;
        const due = Array.from(this.layers.values()).filter((l) => l.dirty && l.have).sort((a, b) => a.lastAt - b.lastAt);
        for (const l of due) {
            if (l.fps > 0) {
                l.tokens = Math.min(BURST, l.tokens + (now - l.tokAt) * l.fps / 1000); l.tokAt = now;
                if (l.tokens < 1) continue;
            }
            const d = l.dirty, r = { x: d.x, y: d.y, w: d.x2 - d.x, h: d.y2 - d.y }, bytes = r.w * r.h * 4;
            if (used + bytes > budget && used > 0) break;           /* the rest waits for the budget (one write always goes) */
            const whole = r.w === l.iw && r.h === l.ih;
            let px;
            if (whole) px = Buffer.from(l.image);
            else { px = Buffer.alloc(bytes); for (let y = 0; y < r.h; y++) l.image.copy(px, y * r.w * 4, ((r.y + y) * l.iw + r.x) * 4, ((r.y + y) * l.iw + r.x + r.w) * 4); }
            if (!l.shown) l.shown = Buffer.alloc(l.image.length);
            if (whole) px.copy(l.shown); else for (let y = 0; y < r.h; y++) px.copy(l.shown, ((r.y + y) * l.iw + r.x) * 4, y * r.w * 4, (y + 1) * r.w * 4);
            l.dirty = null; l.lastAt = now;
            if (l.fps > 0) l.tokens -= 1;
            used += bytes; this.spent.push([now, bytes]);
            this.emit('pixels', l.id, whole ? null : [r], px);
        }
    }

    _targetState(t) {
        if (this.stock[t]) return 'waiting';
        return Array.from(this.layers.values()).some((l) => l.target === t && l.visible) ? 'shown' : 'idle';
    }

    /** every layer's state from its fields, the stock HMI and exclusive layers above it; tells clients what changed */
    _restate(announce, changedId) {
        const all = Array.from(this.layers.values());
        all.forEach((l) => {
            let s;
            if (!l.visible) s = 'hidden';
            else if (this.stock[l.target] && l.yield) s = 'waiting';
            else if (!l.have) s = 'stalled';
            else {
                const above = all.filter((o) => o !== l && o.target === l.target && o.exclusive && o.visible && o.have && above_(o, l) && !(this.stock[o.target] && o.yield));
                s = above.length ? 'suspended' : 'shown';
            }
            const was = l.state;
            l.state = s;
            if (s !== was || l.id === changedId || (announce && was === undefined)) {
                const c = Array.from(this.clients).filter((x) => x.refs.get(l.ref) === l.id)[0];
                if (c && s !== was) this._tell(c, { ev: 'layer', ref: l.ref, state: s, reason: s === 'waiting' ? 'the stock HMI shows a pop-up' : '' });
                this.emit('layer', pub(l));
            }
        });
    }
}

function fields(l, m) {
    if (typeof m.class === 'string' && CLASSES.indexOf(m.class) >= 0) l.class = m.class;
    NUM.forEach((k) => { if (m[k] !== undefined && isFinite(Number(m[k]))) l[k] = Number(m[k]); });
    FLAGS.forEach((k) => { if (m[k] !== undefined) l[k] = Number(m[k]) ? 1 : 0; });
    if (m.sampling === 'nearest' || m.sampling === 'bilinear') l.sampling = m.sampling;
    l.z = Math.max(-1000, Math.min(1000, l.z));
    l.opacity = Math.max(0, Math.min(1, l.opacity));
}
/** o is drawn above l: a higher class, a higher z, or the newer of two equal ones */
function above_(o, l) {
    const a = CLASSES.indexOf(o.class), b = CLASSES.indexOf(l.class);
    return a !== b ? a > b : o.z !== l.z ? o.z > l.z : o.seq > l.seq;
}
/** bottom to top */
function order(list) { return list.slice().sort((p, q) => (above_(p, q) ? 1 : above_(q, p) ? -1 : 0)); }
/** a layer as the page and the tests see it (no buffers) */
function pub(l) {
    const o = {};
    ['id', 'client', 'ref', 'target', 'kind', 'class', 'z', 'seq', 'x', 'y', 'w', 'h', 'iw', 'ih', 'visible', 'opacity', 'rotate', 'sx', 'sy', 'px', 'py', 'sampling', 'fps', 'exclusive', 'yield', 'state'].forEach((k) => { o[k] = l[k]; });
    return o;
}

module.exports = { ClusterService, order, TARGETS, CLASSES, own };
