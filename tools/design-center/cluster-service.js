'use strict';
/**
 * cluster-service.js - the Design Center's stand-in for the head unit's cluster renderer (cluster-render), the
 * service our apps draw on the instrument cluster and the HUD with.
 *
 * Written for this repository from the renderer's published protocol (robertnisipeanu/idrive-apps,
 * native/cluster-render/PROTOCOL.md, version 1); no code from it. The apps connect with their own copy of
 * cluster_render_client.js, unchanged, on the socket or named pipe at `path` (shim.js points them here).
 *
 * Built: hello, image layers, effect layers (fragment and vertex shaders, uniforms with arrays and types, binds,
 * blend and colour mask, u_time), assets (rgba8 and r8, the sampling modes), animations (the eased curves sampled into
 * linear keys, as the renderer does), shared values and links, fonts and text layers, cut-outs, the limits and
 * refusals the protocol names, several clients at once. Meshes, canvases, cube maps, video, scene files, hosting and
 * compressed (etc2) assets are refused with "not in the Design Center yet" and a reason, so an app that needs one says
 * so instead of drawing nothing.
 *
 * What the page sees (events, see replay()): 'layer' (a layer made or changed: its fields and state), 'effect'
 * (id, fs, vs: once), 'uniform', 'bind', 'link', 'anim', 'stop', 'asset', 'value', 'font', 'cutout' (each a plain
 * object), 'drop' (id), 'pixels' (id, rects or null, bytes: what goes to the display, one bounding rect of what
 * changed, at the pace the car would write it), 'client' (name, 'on' | 'off'), 'target' (name, state), 'stats' (what
 * each app sends), 'note' (a warning for the designer). Ids are '<client>:<ref>' for layers, assets, values and fonts.
 * The page reports a shader that did not compile with shaderResult(); the layer is then in 'error' and its client
 * gets the protocol's error event.
 */
const net = require('net');
const fs = require('fs');
const EventEmitter = require('events');
const P = require('./cluster-protocol');

const JSON_T = 0x4a, FRAME_T = 0x46;
const MAX_MESSAGE = 5529664;                     /* PROTOCOL.md: a whole 1920x720 RGBA image */
const L = P.LIMITS;
const MAX_CLIENT_LAYERS = L.clientLayers, MAX_LAYERS = L.layers;
const TARGETS = { map: [1088, 480], panel: [1920, 720], hud: [800, 480] };
const CLASSES = ['ambient', 'content', 'overlay', 'alert'];
const NUM = ['z', 'x', 'y', 'w', 'h', 'opacity', 'rotate', 'sx', 'sy', 'px', 'py', 'fps'];
const FLAGS = ['visible', 'exclusive', 'yield'];
const DEFAULTS = { class: 'content', z: 0, visible: 1, opacity: 1, rotate: 0, sx: 1, sy: 1, exclusive: 0, yield: 1, sampling: 'nearest', fps: 0 };
const LINGER_MS = 3000;       /* a target kept on the display this long after its last layer went */
const LOOP_MS = 20;
const BURST = 1.5;           /* a layer's write tokens: fps a second, at most this many saved (absorbs timing jitter, keeps the rate) */
const NOT_YET = 'not in the Design Center yet';
const NOT_YET_OPS = { canvas: 'canvases', scene: 'scene files', edit: 'scene files', host: 'hosting', unhost: 'hosting', repeat: 'video layers', shm: 'video layers', slot: 'video layers', part: 'mesh layers', transform: 'mesh layers' };
const SAMPLING = ['nearest', 'bilinear', 'nearest_mips', 'bilinear_mips', 'trilinear', 'min_linear_mag_nearest', 'min_nearest_mag_linear'];
const WRAP = ['clamp', 'repeat', 'mirror'];
const RESERVED = ['u_mvp', 'u_mv', 'u_m', 'u_v', 'u_p', 'u_normal'];
const own = (o, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);   /* not '__proto__' and the like */
const posInt = (n) => typeof n === 'number' && isFinite(n) && n >= 1 && Math.floor(n) === n && n <= 4294967295;

class ClusterService extends EventEmitter {
    /** o: { path, targets (name -> [w, h]), budgetKBs (KB a second for every client together; 0: no limit) } */
    constructor(o) {
        super();
        o = o || {};
        this.path = o.path;
        this.targets = o.targets || TARGETS;
        this.budgetKBs = this.ownBudgetKBs = o.budgetKBs === undefined ? 5000 : o.budgetKBs;
        this.layers = new Map();                  /* id -> layer (image, effect, text) */
        this.assets = new Map();                  /* id -> asset */
        this.values = new Map();                  /* id -> shared value */
        this.fonts = new Map();                   /* id -> font */
        this.cutouts = new Map();                 /* 'client target id' -> { client, target, id, x, y, w, h } */
        this.clients = new Set();
        this.seq = 0; this.animSeq = 0;
        this.away = false; this.awayTimer = null;  /* the display service gone (restart) */
        this.cond = null; this.map = {}; this.load = null;   /* the car's conditions (setConditions) */
        this.blanked = {};                         /* target -> true: nothing of it reaches the glass, nobody is told */
        this.stock = {};                           /* target -> true while the stock HMI holds it (setStock) */
        this.spent = [];                           /* [time, bytes] written in the last second (the budget) */
        this.lastStats = { at: 0, clients: [], upload: 0, budgetKBs: this.budgetKBs };
        this.server = null; this.timer = null; this.statTimer = null;
    }

    listen() {
        return new Promise((resolve, reject) => {
            if (process.platform !== 'win32') { try { fs.unlinkSync(this.path); } catch (e) { /* none */ } }
            this.server = net.createServer((sock) => this._client(sock));
            this.server.on('error', reject);
            this.server.listen(this.path, () => {
                this.timer = setInterval(() => { try { this._write(); } catch (e) { this.emit('warn', 'write: ' + e.message); } }, LOOP_MS);
                this.statTimer = setInterval(() => { try { this.tick(); } catch (e) { this.emit('warn', 'stats: ' + e.message); } }, 1000);
                resolve();
            });
        });
    }

    close() {
        clearInterval(this.timer); clearInterval(this.statTimer); clearTimeout(this.awayTimer); Object.keys(this.map).forEach((t) => clearTimeout(this.map[t].timer));
        this.clients.forEach((c) => c.sock.destroy());
        return new Promise((r) => (this.server ? this.server.close(() => r()) : r()));
    }

    /** every layer (without its pixels) and the targets, for a page that connects late */
    snapshot() {
        const t = {};
        Object.keys(this.targets).forEach((k) => { t[k] = { w: this.targets[k][0], h: this.targets[k][1], state: this._targetState(k) }; });
        return { layers: order(Array.from(this.layers.values()).map(pub)), targets: t };
    }

    /**
     * Everything a page that connects late needs, as the events it would have had, in an order that works: assets with
     * their pixels, values, fonts, then each layer with its shader, uniforms, binds, links and animations, cut-outs.
     * emit(name, a, b, c) is called as this.emit would be.
     */
    replay(emit) {
        this.assets.forEach((a) => { emit('asset', pubAsset(a)); if (a.shown) emit('pixels', a.id, null, a.shown); });
        this.values.forEach((v) => emit('value', pubValue(v)));
        this.fonts.forEach((f) => emit('font', pubFont(f)));
        Array.from(this.layers.values()).sort((a, b) => a.seq - b.seq).forEach((l) => {
            if (l.kind === 'effect') emit('effect', { id: l.id, fs: l.fs, vs: l.vs, version: l.scan.version });
            emit('layer', pub(l));
            if (l.shown) emit('pixels', l.id, null, l.shown);
            l.uniforms.forEach((u, name) => emit('uniform', { id: l.id, name: name, type: u.type, v: u.v }));
            l.binds.forEach((assetId, sampler) => emit('bind', { id: l.id, sampler: sampler, asset: assetId }));
            l.links.forEach((valueId, name) => emit('link', { id: l.id, name: name, value: valueId }));
            l.anims.forEach((a) => emit('anim', { id: l.id, anim: pubAnim(a) }));
        });
        this.values.forEach((v) => v.anims.forEach((a) => emit('anim', { id: v.id, anim: pubAnim(a) })));
        this.cutouts.forEach((c) => emit('cutout', Object.assign({}, c)));
    }

    /** a layer's whole image as the display has it (what was last written), or null */
    image(id) { const l = this.layers.get(id) || this.assets.get(id); return l && l.shown ? l.shown : null; }

    /** the page compiled a layer's shaders: ok, or the compiler's log. A refused shader puts the layer in 'error'. */
    shaderResult(id, ok, log) {
        const l = this.layers.get(id);
        if (!l || l.kind !== 'effect') return;
        if (ok) { if (l.err) { l.err = ''; this._restate(true, id); } return; }
        l.err = 'the shader did not compile: ' + String(log || '').trim().split('\n').filter((x) => x.trim())[0];
        const c = l.owner;
        if (c && this.clients.has(c)) this._refuse(c, 'layer', l.ref, l.err + (log && String(log).trim().split('\n').length > 1 ? ' (' + String(log).trim().split('\n').length + ' lines in the log)' : ''));
        this._restate(true, id);
        this.emit('note', { level: 'error', client: l.client, ref: l.ref, text: 'layer ' + l.ref + ': ' + l.err });
    }

    /** the stock HMI takes the target (its pop-ups on the HUD) or gives it back: layers that yield wait */
    setStock(target, held) {
        if (!own(this.targets, target)) return;
        this.stock[target] = !!held;
        this._restate();
        this.clients.forEach((c) => this._tell(c, { ev: 'target', target: target, state: held ? 'waiting' : this._targetState(target),
            holder: held ? 'stock' : '', reason: held ? 'the stock HMI shows a pop-up' : '', retry_in_ms: 0, rendering: 'none', guide_disabled: 0, disabled: 0 }));
        this.emit('target', target, held ? 'waiting' : this._targetState(target));
    }

    /**
     * The car's conditions, or null: { appear() -> ms from a target first asked for until it is on the display,
     * dropAfter, dropFor (ms; an old renderer drops a target that long after it appears, for that long; 0: never),
     * load { bytes, every }: the Waze map's writes, which share the budget with everyone's, say(what, text) }
     */
    setConditions(c) {
        Object.keys(this.map).forEach((t) => clearTimeout(this.map[t].timer));
        this.cond = c; this.map = {};
        this.budgetKBs = c && c.budgetKBs ? c.budgetKBs : this.ownBudgetKBs;
        this.load = c && c.load ? { every: c.load.every, bytes: c.load.bytes, next: Date.now(), dirty: false, lastAt: 0 } : null;
        this._restate();
    }
    /** the target's own place on the display: '' when it is up, else why not. Starts what has to happen next. */
    _mapping(t, wanted) {
        const c = this.cond;
        if (!c) return '';
        const m = this.map[t] = this.map[t] || { s: 'idle', timer: null, left: 0 };
        const go = (s, ms, then) => { clearTimeout(m.timer); m.s = s; m.timer = ms ? setTimeout(() => { then(); this._restate(); }, ms) : null; };
        const up = () => go('up', c.dropAfter, () => { c.say('drop', t + ': the old renderer drops every layer for ' + c.dropFor / 1000 + ' s'); go('lost', c.dropFor, up); });
        if (this.away) { go('idle', 0); m.left = 0; return ''; }
        if (!wanted) { if (m.s === 'up') m.left = Date.now(); if (m.s !== 'idle') go('idle', 0); return ''; }
        if (m.s === 'idle') { if (Date.now() - m.left < LINGER_MS) up(); else go('acquiring', Math.max(1, c.appear()), up); }
        return m.s === 'up' ? '' : m.s === 'lost' ? 'the slot table reports the scene unmapped' : 'target acquiring';
    }
    /** nothing of the target reaches the glass, while every app is still told its layers are shown (seen on the car) */
    blank(target, on) { if (!!this.blanked[target] === !!on) return; this.blanked[target] = !!on; this.emit('blank', { target: target, on: !!on }); }

    /** the display goes away for `ms` (the cluster restarting, as under a theme too heavy for it) and comes back with
     *  every layer. The renderer's loss guard (one app back at a time, quarantine) is not played here. */
    restart(ms) {
        if (this.away) return;
        const tell = () => {
            this._restate();
            Object.keys(this.targets).forEach((t) => {
                const s = this._targetState(t);
                this.clients.forEach((c) => this._tell(c, { ev: 'target', target: t, state: s, holder: '', reason: this.away ? 'the display service is away' : '', retry_in_ms: 0, rendering: 'none', guide_disabled: 0, disabled: 0 }));
                this.emit('target', t, s);
            });
            this.emit('cluster', { away: this.away });
        };
        this.away = true; tell();
        this.awayTimer = setTimeout(() => { this.away = false; tell(); }, ms);
    }

    /** base, or base#2, base#3...: a name no other live connection has */
    _unique(base, self) {
        const taken = (nm) => Array.from(this.clients).some((x) => x !== self && x.name === nm);
        if (!taken(base)) return base;
        for (let k = 2; ; k++) if (!taken(base + '#' + k)) return base + '#' + k;
    }

    /* ---------------- what each app costs ---------------- */

    /** called every second: the rates of the last second and the average of the last ten, emitted as 'stats' */
    tick() {
        const now = Date.now();
        const out = [];
        let up = 0;
        this.clients.forEach((c) => {
            const t = Object.assign({}, c.cnt);
            c.hist.push({ at: now, t: t });
            while (c.hist.length > 11) c.hist.shift();
            const prev = c.hist.length > 1 ? c.hist[c.hist.length - 2] : { at: c.since, t: { msgs: 0, bytes: 0, pixels: 0, up: 0 } };
            const first = c.hist[0];
            const dt = Math.max(0.001, (now - prev.at) / 1000), d10 = Math.max(0.001, (now - (c.hist.length > 1 ? first.at : c.since)) / 1000);
            const base10 = c.hist.length > 1 ? first.t : { msgs: 0, bytes: 0, pixels: 0, up: 0 };
            const rate = (k) => Math.round((t[k] - prev.t[k]) / dt);
            const avg = (k) => Math.round((t[k] - base10[k]) / d10);
            up += rate('up');
            out.push({ name: c.name, held: c.held.n, heldMaxMs: c.held.max, msgsPerS: rate('msgs'), bytesPerS: rate('bytes'), pixelBytesPerS: rate('pixels'), uploadBytesPerS: rate('up'),
                avg10: { msgsPerS: avg('msgs'), bytesPerS: avg('bytes'), pixelBytesPerS: avg('pixels'), uploadBytesPerS: avg('up') }, total: t });
        });
        this.lastStats = { at: now, clients: out, upload: up, budgetKBs: this.budgetKBs };
        this.emit('stats', this.lastStats);
        return this.lastStats;
    }
    stats() { return this.lastStats; }

    /* ---------------- one client ---------------- */

    _client(sock) {
        const c = { sock, name: '', buf: Buffer.alloc(0), refs: new Map(), other: new Map(), refused: new Set(), since: Date.now(), hist: [], held: { n: 0, max: 0 }, cnt: { msgs: 0, bytes: 0, pixels: 0, up: 0 } };
        c.name = this._unique('app');               /* until its hello names it */
        this.clients.add(c);
        sock.on('data', (d) => { try { this._data(c, d); } catch (e) { this.emit('warn', 'client ' + c.name + ': ' + e.message); sock.destroy(); } });
        sock.on('error', () => {});
        sock.on('close', () => {
            this.clients.delete(c);
            /* the layers go before the assets and values they use */
            c.refs.forEach((id) => { this.layers.delete(id); this.emit('drop', id); });
            c.refs.clear();
            c.other.forEach((o) => {
                const map = o.type === 'asset' ? this.assets : o.type === 'value' ? this.values : this.fonts;
                map.delete(o.id); this.emit('drop', o.id);
            });
            c.other.clear();
            Array.from(this.cutouts.keys()).forEach((k) => { const q = this.cutouts.get(k); if (q.owner === c) { this.cutouts.delete(k); this.emit('cutout', { client: q.client, target: q.target, id: q.id, x: 0, y: 0, w: 0, h: 0 }); } });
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
            c.cnt.msgs++; c.cnt.bytes += 4 + len;
            if (type === JSON_T) {
                let m = null;
                try { m = JSON.parse(body.toString('utf8')); } catch (e) { /* not JSON: ignored, as a field it does not know */ }
                if (m && typeof m === 'object' && typeof m.op === 'string') this._op(c, m);
            } else if (type === FRAME_T) this._frame(c, body);
            else this._tell(c, { ev: 'error', op: 'mesh', ref: 0, reason: NOT_YET + ' (mesh layers)' });
        }
        c.buf = c.buf.slice(off);
    }

    _tell(c, ev) {
        const b = Buffer.from(JSON.stringify(ev), 'utf8'), m = Buffer.alloc(5 + b.length);
        m.writeUInt32LE(b.length + 1, 0); m[4] = JSON_T; b.copy(m, 5);
        if (!c.sock.destroyed) c.sock.write(m);
    }
    _refuse(c, op, ref, reason) { this._tell(c, { ev: 'error', op: op, ref: ref || 0, reason: reason }); }
    _note(c, level, text) { this.emit('note', { level: level, client: c.name, text: text }); }

    /** a client's ref is a positive number, used once across its layers, assets, values and fonts */
    _newRef(c, op, ref) {
        if (!posInt(ref)) { this._refuse(c, op, 0, 'ref (a positive number) missing'); return false; }
        if (c.refs.has(ref) || c.other.has(ref) || c.refused.has(ref)) { this._refuse(c, op, ref, 'ref ' + ref + ' is used already'); return false; }
        return true;
    }
    _layerOf(c, ref) { const id = c.refs.get(ref); return id ? this.layers.get(id) : null; }
    _assetOf(c, ref) { const o = c.other.get(ref); return o && o.type === 'asset' ? this.assets.get(o.id) : null; }
    _valueOf(c, ref) { const o = c.other.get(ref); return o && o.type === 'value' ? this.values.get(o.id) : null; }
    _fontOf(c, ref) { const o = c.other.get(ref); return o && o.type === 'font' ? this.fonts.get(o.id) : null; }

    _op(c, m) {
        switch (m.op) {
        case 'hello': {
            /* a name another live connection has gets a suffix (an app restarted before its old connection closed,
             * two copies of one app): layer ids are '<name>:<ref>', so two connections never share one */
            if (!c.refs.size && !c.other.size) c.name = this._unique(String(m.app || 'app').slice(0, 64), c);
            this._tell(c, { ev: 'hello', proto: 1, backend: 'id7', targets: Object.keys(this.targets).map((k) => k + ':' + this.targets[k][0] + 'x' + this.targets[k][1]).join(','),
                render_state: 1, samplers: 1, curves: 1, values: 1, text: 1, cutout: 1, canvas: 0, nodes: 0, draw: 0, instances: 0, cube: 0, host_layers: 0, host_hide: 0,
                host_edge: 0, preload: 0, others_fps: 0, fresh_ms: 0, repeat: 0, always_packed: 0, scene_anim: 0, over_order: 0, shm_frames: 0 });
            this._tell(c, { ev: 'budget', cap_kb_per_s: this.budgetKBs || 5000, max_kb_per_s: this.budgetKBs || 5000, floor_kb_per_s: 0, reason: 'design center' });
            this.emit('client', c.name, 'on');
            return;
        }
        case 'layer': return this._layer(c, m);
        case 'set': return this._set(c, m);
        case 'asset': return this._asset(c, m);
        case 'uniform': return this._uniform(c, m);
        case 'bind': return this._bind(c, m);
        case 'animate': return this._animate(c, m);
        case 'stop': return this._stop(c, m);
        case 'value': return this._value(c, m);
        case 'link': return this._link(c, m);
        case 'font': return this._font(c, m);
        case 'text': return this._text(c, m);
        case 'cutout': return this._cutout(c, m);
        case 'drop': return this._drop(c, m);
        case 'status': this._tell(c, { ev: 'status', text: 'design center: ' + this.layers.size + ' layers, ' + this.assets.size + ' assets, ' + this.clients.size + ' clients' }); return;
        default:
            if (own(NOT_YET_OPS, m.op)) { this._refuse(c, m.op, m.ref, NOT_YET + ' (' + NOT_YET_OPS[m.op] + ')'); return; }
            this._refuse(c, m.op, m.ref, 'unknown op');
        }
    }

    /* ---------------- layers ---------------- */

    _layer(c, m) {
        const kind = m.kind;
        if (kind === 'video' || kind === 'mesh') { this._refuse(c, 'layer', m.ref, NOT_YET + ' (' + kind + ' layers)'); return; }
        if (kind !== 'image' && kind !== 'effect' && kind !== 'text') { this._refuse(c, 'layer', m.ref, 'kind must be video, image, effect, mesh or text'); return; }
        if (!own(this.targets, m.target)) { this._refuse(c, 'layer', m.ref, 'no such target'); return; }
        if (m.canvas !== undefined && Number(m.canvas)) { this._refuse(c, 'layer', m.ref, NOT_YET + ' (canvases)'); return; }
        if (c.refs.size >= MAX_CLIENT_LAYERS || this.layers.size >= MAX_LAYERS) { this._refuse(c, 'layer', m.ref, 'too many layers'); return; }
        if (!this._newRef(c, 'layer', m.ref)) return;
        const t = this.targets[m.target], id = (c.name || 'app') + ':' + m.ref;
        const l = Object.assign({}, DEFAULTS, { id: id, client: c.name, owner: c, ref: m.ref, target: m.target, kind: kind, seq: ++this.seq,
            x: 0, y: 0, w: t[0], h: t[1], iw: 0, ih: 0, bpp: 4, image: null, shown: null, dirty: null, have: kind !== 'image', lastAt: 0, tokens: BURST, tokAt: Date.now(),
            state: undefined, err: '', anims: new Map(), uniforms: new Map(), binds: new Map(), links: new Map(), look: Object.assign({}, P.DEFAULT_LOOK), time: 0, time_fps: 0 });   /* (state undefined: announced by _restate) */
        if (kind === 'image') {
            const iw = Math.floor(m.iw), ih = Math.floor(m.ih);
            if (!(iw > 0 && ih > 0 && iw <= 2048 && ih <= 2048 && iw * ih * 4 <= MAX_MESSAGE)) { this._refuse(c, 'layer', m.ref, 'bad image size'); return; }
            l.iw = iw; l.ih = ih; l.image = Buffer.alloc(iw * ih * 4);
        } else if (kind === 'effect') {
            const bad = this._effectFields(c, l, m, true);
            if (bad) { this._refuse(c, 'layer', m.ref, bad); return; }
        } else {
            const f = this._fontOf(c, m.font);
            if (!f) { this._refuse(c, 'layer', m.ref, 'no such font'); return; }
            if (f.target !== m.target) { this._refuse(c, 'layer', m.ref, 'the font\'s asset is on another target'); return; }
            const max = m.max === undefined ? 64 : Number(m.max);
            if (!(Number.isInteger(max) && max >= 1 && max <= L.textGlyphs)) { this._refuse(c, 'layer', m.ref, 'max is 1 to ' + L.textGlyphs + ' glyphs'); return; }
            l.font = f.id; l.max = max; l.text = ''; l.align = 'left'; l.spacing = 0; l.size = 0; l.color = [1, 1, 1, 1];
            const bad = this._textFields(l, m, true);
            if (bad) { this._refuse(c, 'layer', m.ref, bad); return; }
        }
        fields(l, m);
        c.refs.set(m.ref, id);
        this.layers.set(id, l);
        if (kind === 'effect') this.emit('effect', { id: id, fs: l.fs, vs: l.vs, version: l.scan.version });
        this._restate(true);
    }

    /** an effect layer's own fields (shaders, time, render state); an error text or '' */
    _effectFields(c, l, m, making) {
        if (making) {
            if (typeof m.fs !== 'string' || !m.fs.trim()) return 'an effect layer needs a fragment shader (fs)';
            if (m.vs !== undefined && typeof m.vs !== 'string') return 'vs is a vertex shader';
            if (Buffer.byteLength(m.fs, 'utf8') > L.shaderBytes || (m.vs && Buffer.byteLength(m.vs, 'utf8') > L.shaderBytes)) return 'a shader is at most ' + L.shaderBytes + ' bytes';
            const fs = P.scanShader(m.fs), vs = m.vs ? P.scanShader(m.vs) : null;
            if (fs.error) return fs.error;
            if (vs && vs.error) return vs.error;
            if ((vs ? vs.version : 100) !== fs.version) return 'the two shaders of an effect are the same version of GLSL ES' + (vs ? '' : ': a #version 300 es fragment shader needs a #version 300 es vertex shader (vs)');
            l.fs = m.fs; l.vs = m.vs || ''; l.scan = fs; l.vscan = vs;
            if (Number(m.time) && m.time_fps !== undefined && Number(m.time_fps)) return 'time excludes time_fps';
            l.time = Number(m.time) ? 1 : 0;
            if (m.time_fps !== undefined) { const f = Number(m.time_fps); if (!(f >= 0 && f <= 1000)) return 'time_fps is 0 to 1000'; l.time_fps = f; }
        }
        const st = STENCIL_KEYS.filter((k) => m[k] !== undefined);
        if (st.length) return 'the stencil fields are for a canvas with depth: ' + NOT_YET + ' (canvases)';
        const r = P.applyLook(l.look, m);
        if (r.error) return r.error;
        l.look = r.look;
        return '';
    }

    _textFields(l, m, making) {
        const has = (k) => m[k] !== undefined;
        if (has('align')) { if (['left', 'center', 'right'].indexOf(m.align) < 0) return 'align is left, center or right'; l.align = m.align; }
        if (has('spacing')) { const n = Number(m.spacing); if (!(n >= -1024 && n <= 1024)) return 'spacing is -1024 to 1024'; l.spacing = n; }
        if (has('size')) { const n = Number(m.size); if (!(n >= 0 && n <= 2048)) return 'size is 0 to 2048'; l.size = n; }
        if (has('color')) {
            const c4 = P.numbers(m.color, 4);
            if (!c4 || c4.length !== 4 || c4.some((v) => v < 0 || v > 1)) return 'color is 4 numbers from 0 to 1';
            l.color = c4;
        }
        if (has('text')) {
            const s = String(m.text), bad = P.textError(s);
            if (bad) return bad;
            l.text = s;
        }
        return '';
    }

    _set(c, m) {
        const l = this._layerOf(c, m.ref);
        if (!l) { this._refuse(c, 'set', m.ref, 'no such layer'); return; }
        if (l.kind === 'effect') {
            const bad = this._effectFields(c, l, m, false);
            if (bad) { this._refuse(c, 'set', m.ref, bad); return; }
        }
        fields(l, m);
        this._restate(true, l.id);
    }

    _frame(c, body) {
        if (body.length < 14) return;
        const ref = body.readUInt32LE(0), n = body.readUInt16LE(12), head = 14 + n * 8;
        let l = this._layerOf(c, ref);
        if (!l) l = this._assetOf(c, ref);
        if (!l) { if (!c.refused.has(ref)) this._refuse(c, 'frame', ref, 'no such layer'); return; }
        if (l.kind !== 'image' && l.kind !== 'asset') { this._refuse(c, 'frame', ref, 'this layer takes no frames'); return; }
        if (body.length < head) return;
        const px = body.slice(head), bpp = l.bpp;
        c.cnt.pixels += px.length;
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
                need += r.w * r.h * bpp; rects.push(r);
            }
            if (need !== px.length) { this._refuse(c, 'frame', ref, 'wrong size'); return; }
            let o = 0;
            rects.forEach((r) => {
                for (let y = 0; y < r.h; y++) { px.copy(l.image, ((r.y + y) * l.iw + r.x) * bpp, o, o + r.w * bpp); o += r.w * bpp; }
                this._dirty(l, r.x, r.y, r.w, r.h);
            });
        }
        if (!l.have) { l.have = true; this._restate(true, l.id); }
        /* written now when the layer's rate and the budget allow, as the car writes on arrival; else the loop
         * writes it when they do (Windows timers tick in ~16 ms steps, too coarse to pace by the loop alone) */
        this._write();
    }

    _dirty(l, x, y, w, h) {
        const d = l.dirty;
        if (!d) { l.dirty = { x, y, x2: x + w, y2: y + h }; return; }
        d.x = Math.min(d.x, x); d.y = Math.min(d.y, y); d.x2 = Math.max(d.x2, x + w); d.y2 = Math.max(d.y2, y + h);
    }

    /* ---------------- assets ---------------- */

    _asset(c, m) {
        if (!posInt(m.ref)) { this._refuse(c, 'asset', 0, 'ref (a positive number) missing'); return; }
        const format = m.format === undefined ? 'rgba8' : m.format;
        if (format === 'etc2rgba' || format === 'etc2rgb') {
            c.refused.add(m.ref);
            this._refuse(c, 'asset', m.ref, NOT_YET + ' (' + format + ' assets: the page has no ETC2 decoder; send the artwork as rgba8 or r8 to design with, and compress it for the car afterwards)');
            return;
        }
        if (format !== 'rgba8' && format !== 'r8') { this._refuse(c, 'asset', m.ref, 'format must be rgba8, r8, etc2rgba or etc2rgb'); return; }
        if (!own(this.targets, m.target)) { this._refuse(c, 'asset', m.ref, 'no such target'); return; }
        if (Number(m.cube)) { c.refused.add(m.ref); this._refuse(c, 'asset', m.ref, NOT_YET + ' (cube maps)'); return; }
        const w = Math.floor(m.w), h = Math.floor(m.h), bpp = format === 'r8' ? 1 : 4;
        if (!(w >= 1 && h >= 1 && w <= L.assetSide && h <= L.assetSide)) { this._refuse(c, 'asset', m.ref, 'an asset is at most ' + L.assetSide + 'x' + L.assetSide); return; }
        if (w * h * bpp > MAX_MESSAGE) { this._refuse(c, 'asset', m.ref, 'an asset must fit one frame message (' + MAX_MESSAGE + ' bytes)'); return; }
        const sampling = m.sampling === undefined ? 'nearest' : m.sampling;
        if (SAMPLING.indexOf(sampling) < 0) { this._refuse(c, 'asset', m.ref, 'sampling must be ' + SAMPLING.join(', ')); return; }
        const wrapOf = (k) => (m[k] === undefined ? (m.wrap === undefined ? 'clamp' : m.wrap) : m[k]);
        const wu = wrapOf('wrap_u'), wv = wrapOf('wrap_v');
        if (WRAP.indexOf(wu) < 0 || WRAP.indexOf(wv) < 0) { this._refuse(c, 'asset', m.ref, 'wrap must be clamp, repeat or mirror'); return; }
        const an = m.anisotropy === undefined ? 1 : Number(m.anisotropy);
        if (!(an >= 1 && an <= 16)) { this._refuse(c, 'asset', m.ref, 'anisotropy is 1 to 16'); return; }
        let mine = 0;
        c.other.forEach((o) => { if (o.type === 'asset') mine++; });
        if (mine >= L.clientAssets || this.assets.size >= L.assets) { this._refuse(c, 'asset', m.ref, 'too many assets'); return; }
        if (!this._newRef(c, 'asset', m.ref)) return;
        const id = (c.name || 'app') + ':' + m.ref;
        const a = { id: id, client: c.name, owner: c, ref: m.ref, target: m.target, kind: 'asset', format: format, bpp: bpp, iw: w, ih: h, w: w, h: h, sampling: sampling, wrap_u: wu, wrap_v: wv, anisotropy: an,
            image: Buffer.alloc(w * h * bpp), shown: null, dirty: null, have: false, lastAt: 0, fps: 0, tokens: BURST, tokAt: Date.now() };
        c.other.set(m.ref, { type: 'asset', id: id });
        this.assets.set(id, a);
        this.emit('asset', pubAsset(a));
    }

    _bind(c, m) {
        const l = this._layerOf(c, m.ref);
        if (!l) { this._refuse(c, 'bind', m.ref, 'no such layer'); return; }
        if (l.kind !== 'effect') { this._refuse(c, 'bind', m.ref, 'binds are for effect layers and mesh parts'); return; }
        if (Number(m.part)) { this._refuse(c, 'bind', m.ref, 'effect layers have no parts'); return; }
        const a = this._assetOf(c, m.asset);
        if (!a) { this._refuse(c, 'bind', m.ref, c.other.has(m.asset) ? 'a canvas is ' + NOT_YET : 'no such asset'); return; }
        if (a.target !== l.target) { this._refuse(c, 'bind', m.ref, 'the asset is on another target'); return; }
        const sampler = String(m.sampler || '');
        if (!sampler || sampler.length > 64) { this._refuse(c, 'bind', m.ref, 'a bind needs the sampler\'s name'); return; }
        const u = l.scan.uniforms[sampler];
        if (!u || u.type !== 'sampler2D') {
            this._refuse(c, 'bind', m.ref, u ? 'the shader\'s ' + sampler + ' is a ' + u.type + ', not a sampler2D' : 'the shader has no sampler ' + sampler);
            return;
        }
        if (!l.binds.has(sampler) && l.binds.size >= L.binds) { this._refuse(c, 'bind', m.ref, 'at most ' + L.binds + ' binds a layer'); return; }
        l.binds.set(sampler, a.id);
        this.emit('bind', { id: l.id, sampler: sampler, asset: a.id });
        this._restate(true, l.id);
    }

    /* ---------------- uniforms ---------------- */

    _uniform(c, m) {
        const l = this._layerOf(c, m.ref);
        if (!l) { this._refuse(c, 'uniform', m.ref, 'no such layer'); return; }
        if (l.kind !== 'effect') { this._refuse(c, 'uniform', m.ref, l.kind === 'text' ? 'a text layer takes no uniform' : 'uniforms are for effect layers and mesh parts'); return; }
        if (Number(m.part)) { this._refuse(c, 'uniform', m.ref, 'effect layers have no parts'); return; }
        const name = typeof m.name === 'string' ? m.name : '';
        let type, v;
        if (m.type !== undefined) {
            const w = P.GLSL_TYPES[m.type];
            v = P.numbers(m.v, L.uniformArray);
            if (!w || !name || name.length > 64 || !v || !v.length || v.length % w) { this._refuse(c, 'uniform', m.ref, 'a uniform needs a name and 1 to 1024 finite numbers in v, whole elements of its type'); return; }
            type = m.type;
        } else {
            v = P.numbers(m.v, 4);
            if (!name || name.length > 64 || !v || !v.length) { this._refuse(c, 'uniform', m.ref, 'a uniform needs a name and 1 to 4 finite numbers in v'); return; }
            type = ['float', 'vec2', 'vec3', 'vec4'][v.length - 1];
        }
        const u = l.scan.uniforms[name] || (l.vscan && l.vscan.uniforms[name]);
        if (!u || RESERVED.indexOf(name) >= 0) {
            this._note(c, 'warn', 'layer ' + m.ref + ': uniform ' + name + ' is not in the shader' + (RESERVED.indexOf(name) >= 0 ? ' (reserved for the renderer)' : '') + ': the renderer drops it');
            return;
        }
        if (u.type !== 'sampler2D' && P.GLSL_TYPES[u.type] && !(P.GLSL_TYPES[u.type] === P.GLSL_TYPES[type])) {
            this._note(c, 'warn', 'layer ' + m.ref + ': uniform ' + name + ' is a ' + u.type + ' in the shader, sent as a ' + type);
        }
        if (u.array === false && v.length > P.GLSL_TYPES[type]) this._note(c, 'warn', 'layer ' + m.ref + ': uniform ' + name + ' is not an array, ' + (v.length / P.GLSL_TYPES[type]) + ' elements sent');
        /* a quad holds at most 32 uniforms and 4096 numbers */
        let floats = v.length;
        l.uniforms.forEach((q, k) => { if (k !== name) floats += q.v.length; });
        if ((!l.uniforms.has(name) && l.uniforms.size >= L.uniformNames) || floats > L.uniformNumbers) {
            this._refuse(c, 'uniform', m.ref, 'at most ' + L.uniformNames + ' uniforms and ' + L.uniformNumbers + ' values a quad or part');
            return;
        }
        l.uniforms.set(name, { type: type, v: v });
        this.emit('uniform', { id: l.id, name: name, type: type, v: v });
    }

    /* ---------------- animations ---------------- */

    _animate(c, m) {
        const l = this._layerOf(c, m.ref), val = l ? null : this._valueOf(c, m.ref);
        if (!l && !val) { this._refuse(c, 'animate', m.ref, 'no such layer'); return; }
        const fail = (why) => this._refuse(c, 'animate', m.ref, why);
        if (!posInt(m.anim)) { fail('anim (the animation\'s number, 1 or more) missing'); return; }
        const interp = m.interp === undefined ? 'linear' : m.interp;
        if (P.INTERPS.indexOf(interp) < 0) { fail('interp must be ' + P.INTERPS.join(', ')); return; }
        let a;
        try { a = P.sampleCurve(interp, P.parseKeys(m.keys)); } catch (e) { fail(e.message); return; }
        const loop = Number(m.loop) ? 1 : 0;
        const prop = m.property;
        const o = { anim: m.anim, width: a.width, t: a.t, v: a.v, loop: loop, step: interp === 'step', n: ++this.animSeq, name: '' };
        if (val) {
            if (prop !== undefined && prop !== 'value') { fail('a value\'s animation has no property, or value'); return; }
            if (val.type === 'vec2') { fail('a vec2 value is set, not animated'); return; }
            if (a.width !== val.width) { fail('keys have as many values as the value: ' + val.width); return; }
            if (!val.anims.has(m.anim) && val.anims.size >= L.animations) { fail('at most ' + L.animations + ' animations a value'); return; }
            o.property = 'value';
            val.anims.set(m.anim, o);
            this.emit('anim', { id: val.id, anim: pubAnim(o) });
            return;
        }
        if (['rotate', 'translate', 'scale', 'uniform'].indexOf(prop) < 0) { fail('property must be rotate, translate, scale or uniform'); return; }
        if (Number(m.part)) { fail('image and effect layers have no parts'); return; }
        const bad = P.animationError(l.kind, prop, a.width);
        if (bad) { fail(bad); return; }
        if (prop === 'uniform') {
            const name = typeof m.name === 'string' ? m.name : '';
            if (!name || name.length > 64) { fail('a uniform\'s animation needs its name'); return; }
            if (l.kind === 'image') { fail('a uniform\'s animation is for effect and text layers'); return; }
            if (l.kind === 'text' && (name !== 'u_color' || a.width !== 4)) { fail('a text layer\'s animated uniform is u_color, 4 values'); return; }
            if (l.links.has(name)) { fail('the uniform follows a value: animate the value, or unlink it first'); return; }
            if (l.kind === 'effect' && !l.scan.uniforms[name]) this._note(c, 'warn', 'layer ' + m.ref + ': animated uniform ' + name + ' is not in the shader: the renderer drops it');
            o.name = name;
        }
        if (!l.anims.has(m.anim) && l.anims.size >= L.animations) { fail('at most ' + L.animations + ' animations a layer'); return; }
        o.property = prop;
        l.anims.set(m.anim, o);
        this.emit('anim', { id: l.id, anim: pubAnim(o) });
    }

    _stop(c, m) {
        const l = this._layerOf(c, m.ref) || this._valueOf(c, m.ref);
        if (!l) { this._refuse(c, 'stop', m.ref, 'no such layer'); return; }
        if (!l.anims.delete(m.anim)) { this._refuse(c, 'stop', m.ref, 'no such animation'); return; }
        this.emit('stop', { id: l.id, anim: m.anim });
    }

    /* ---------------- shared values ---------------- */

    _value(c, m) {
        const have = c.other.get(m.ref);
        if (have && have.type === 'value') {
            const val = this.values.get(have.id), v = P.numbers(m.v, 4);
            if (!v || v.length !== val.width) { this._refuse(c, 'value', m.ref, 'v is ' + val.width + ' finite numbers'); return; }
            val.v = v;
            this.emit('value', pubValue(val));
            return;
        }
        if (!posInt(m.ref)) { this._refuse(c, 'value', 0, 'ref (a positive number) missing'); return; }
        const type = m.type === undefined ? 'float' : m.type, width = { float: 1, vec2: 2, vec3: 3, vec4: 4 }[type];
        if (!width) { this._refuse(c, 'value', m.ref, 'type must be float, vec2, vec3 or vec4'); return; }
        if (!own(this.targets, m.target)) { this._refuse(c, 'value', m.ref, 'no such target'); return; }
        const v = m.v === undefined ? new Array(width).fill(0) : P.numbers(m.v, 4);
        if (!v || v.length !== width) { this._refuse(c, 'value', m.ref, 'v is ' + width + ' finite numbers'); return; }
        let mine = 0;
        c.other.forEach((o) => { if (o.type === 'value') mine++; });
        if (mine >= L.clientValues || this.values.size >= L.values) { this._refuse(c, 'value', m.ref, 'too many values'); return; }
        if (!this._newRef(c, 'value', m.ref)) return;
        const id = (c.name || 'app') + ':' + m.ref;
        const val = { id: id, client: c.name, owner: c, ref: m.ref, target: m.target, type: type, width: width, v: v, anims: new Map() };
        c.other.set(m.ref, { type: 'value', id: id });
        this.values.set(id, val);
        this.emit('value', pubValue(val));
    }

    _link(c, m) {
        const l = this._layerOf(c, m.ref);
        if (!l) { this._refuse(c, 'link', m.ref, 'no such layer'); return; }
        const fail = (why) => this._refuse(c, 'link', m.ref, why);
        if (l.kind !== 'effect') { fail('links are for effect layers and mesh parts'); return; }
        const name = typeof m.name === 'string' ? m.name : '';
        if (!name) { fail('a link needs a uniform name'); return; }
        if (Number(m.value) === 0) {
            if (l.links.delete(name)) this.emit('link', { id: l.id, name: name, value: '' });
            return;
        }
        if (!posInt(Number(m.value))) { fail('value is a value\'s ref, or 0 to unlink'); return; }
        const val = this._valueOf(c, Number(m.value));
        if (!val) { fail('no such value'); return; }
        if (val.target !== l.target) { fail('the value is on another target'); return; }
        const u = l.scan.uniforms[name];
        if (!u) { fail('the shader has no uniform ' + name); return; }
        if (u.array) { fail(name + ' is an array: a value is linked to a plain uniform'); return; }
        if (u.type !== val.type) { fail('the shader\'s ' + name + ' is a ' + u.type + ', the value a ' + val.type); return; }
        for (const a of l.anims.values()) if (a.property === 'uniform' && a.name === name) { fail('an animation plays the uniform: stop it first'); return; }
        if (!l.links.has(name) && l.links.size >= L.links) { fail('at most ' + L.links + ' links a layer'); return; }
        l.links.set(name, val.id);
        this.emit('link', { id: l.id, name: name, value: val.id });
    }

    /* ---------------- fonts and text ---------------- */

    _font(c, m) {
        const fail = (why) => this._refuse(c, 'font', m.ref, why);
        if (!posInt(m.ref)) { fail('ref (a positive number) missing'); return; }
        const a = this._assetOf(c, m.asset);
        if (!a) { fail('no such asset'); return; }
        if (a.format !== 'r8') { fail('a font\'s atlas is an r8 asset'); return; }
        const line = Number(m.line), sdf = m.sdf === undefined ? 0 : Number(m.sdf);
        if (!(Number.isInteger(line) && line >= 1 && line <= L.fontLine)) { fail('line is 1 to 2048'); return; }
        if (!(Number.isInteger(sdf) && sdf >= 0 && sdf <= 64)) { fail('sdf is 0 to 64'); return; }
        let glyphs, kerning;
        try { glyphs = P.parseGlyphs(m.glyphs, a.w, a.h); kerning = P.parseKerning(m.kerning, glyphs); } catch (e) { fail(e.message); return; }
        let mine = 0;
        c.other.forEach((o) => { if (o.type === 'font') mine++; });
        if (mine >= L.clientFonts) { fail('at most ' + L.clientFonts + ' fonts a client'); return; }
        if (!this._newRef(c, 'font', m.ref)) return;
        const id = (c.name || 'app') + ':' + m.ref;
        const f = { id: id, client: c.name, owner: c, ref: m.ref, target: a.target, asset: a.id, line: line, sdf: sdf, glyphs: glyphs, kerning: kerning };
        c.other.set(m.ref, { type: 'font', id: id });
        this.fonts.set(id, f);
        this.emit('font', pubFont(f));
    }

    _text(c, m) {
        const l = this._layerOf(c, m.ref);
        if (!l) { this._refuse(c, 'text', m.ref, 'no such layer'); return; }
        if (l.kind !== 'text') { this._refuse(c, 'text', m.ref, 'text is for text layers'); return; }
        const copy = { align: l.align, spacing: l.spacing, size: l.size, color: l.color, text: l.text };
        const bad = this._textFields(l, m, false);
        if (bad) { Object.assign(l, copy); this._refuse(c, 'text', m.ref, bad); return; }
        this._restate(true, l.id);
    }

    /* ---------------- cut-outs ---------------- */

    _cutout(c, m) {
        const fail = (why) => this._refuse(c, 'cutout', 0, why);
        if (!own(this.targets, m.target)) { fail('no such target'); return; }
        const id = m.id === undefined ? 0 : Number(m.id);
        if (!(Number.isInteger(id) && id >= 0 && id <= 255)) { fail('id is 0 to 255'); return; }
        const key = c.name + ' ' + m.target + ' ' + id, w = Math.floor(m.w), h = Math.floor(m.h);
        if (!(w > 0 && h > 0)) {
            if (this.cutouts.delete(key)) this.emit('cutout', { client: c.name, target: m.target, id: id, x: 0, y: 0, w: 0, h: 0 });
            return;
        }
        const n = Array.from(this.cutouts.values()).filter((q) => q.target === m.target).length;
        if (!this.cutouts.has(key) && n >= L.cutouts) { fail('a target takes at most ' + L.cutouts + ' cut-outs'); return; }
        const t = this.targets[m.target];
        const x = Math.max(0, Math.floor(Number(m.x) || 0)), y = Math.max(0, Math.floor(Number(m.y) || 0));
        const q = { client: c.name, target: m.target, id: id, x: x, y: y, w: Math.min(w, t[0] - x), h: Math.min(h, t[1] - y) };
        this.cutouts.set(key, Object.assign({ owner: c }, q));
        this.emit('cutout', q);
    }

    _drop(c, m) {
        const l = this._layerOf(c, m.ref);
        if (l) {
            c.refs.delete(m.ref); this.layers.delete(l.id); this.emit('drop', l.id); this._restate();
            return;
        }
        const o = c.other.get(m.ref);
        if (!o) { this._refuse(c, 'drop', m.ref, 'no such layer'); return; }
        if (o.type === 'asset') {
            if (Array.from(this.layers.values()).some((x) => Array.from(x.binds.values()).indexOf(o.id) >= 0)) { this._refuse(c, 'drop', m.ref, 'asset in use'); return; }
            if (Array.from(this.fonts.values()).some((f) => f.asset === o.id)) { this._refuse(c, 'drop', m.ref, 'asset in use: a font draws from it'); return; }
            this.assets.delete(o.id);
        } else if (o.type === 'font') {
            if (Array.from(this.layers.values()).some((x) => x.font === o.id)) { this._refuse(c, 'drop', m.ref, 'font in use'); return; }
            this.fonts.delete(o.id);
        } else {
            this.values.delete(o.id);
            this.layers.forEach((x) => x.links.forEach((vid, name) => { if (vid === o.id) { x.links.delete(name); this.emit('link', { id: x.id, name: name, value: '' }); } }));
        }
        c.other.delete(m.ref);
        this.emit('drop', o.id);
        this._restate(true);
    }

    /* ---------------- the display ---------------- */

    /** writes what changed, oldest change first, within each layer's fps and the budget (Task 3 sets those) */
    _write() {
        const now = Date.now();
        this.spent = this.spent.filter((s) => now - s[0] < 1000);
        let used = this.spent.reduce((a, s) => a + s[1], 0);
        const budget = this.budgetKBs ? this.budgetKBs * 1000 : Infinity;
        const due = Array.from(this.layers.values()).concat(Array.from(this.assets.values())).filter((l) => l.dirty && l.have);
        const map = this.load;
        if (map) { if (now >= map.next) { map.next = Math.max(map.next + map.every, now); map.dirty = true; } if (map.dirty) due.push(map); }
        due.sort((a, b) => a.lastAt - b.lastAt);
        let full = false;
        for (const l of due) {
            if (l === map) {
                if (full || (used + l.bytes > budget && used > 0)) { full = true; continue; }
                l.dirty = false; l.lastAt = now; used += l.bytes; this.spent.push([now, l.bytes]);
                continue;
            }
            if (l.fps > 0) {
                l.tokens = Math.min(BURST, l.tokens + (now - l.tokAt) * l.fps / 1000); l.tokAt = now;
                if (l.tokens < 1) continue;
            }
            const d = l.dirty, r = { x: d.x, y: d.y, w: d.x2 - d.x, h: d.y2 - d.y }, bpp = l.bpp, bytes = r.w * r.h * bpp;
            if (full || (used + bytes > budget && used > 0)) {      /* the rest waits for the budget (one write always goes) */
                full = true;
                if (!l.held) { l.held = now; if (l.owner) l.owner.held.n++; }
                continue;
            }
            if (l.held) { if (l.owner) l.owner.held.max = Math.max(l.owner.held.max, now - l.held); l.held = 0; }
            const whole = r.w === l.iw && r.h === l.ih;
            let px;
            if (whole) px = Buffer.from(l.image);
            else { px = Buffer.alloc(bytes); for (let y = 0; y < r.h; y++) l.image.copy(px, y * r.w * bpp, ((r.y + y) * l.iw + r.x) * bpp, ((r.y + y) * l.iw + r.x + r.w) * bpp); }
            if (!l.shown) l.shown = Buffer.alloc(l.image.length);
            if (whole) px.copy(l.shown); else for (let y = 0; y < r.h; y++) px.copy(l.shown, ((r.y + y) * l.iw + r.x) * bpp, y * r.w * bpp, (y + 1) * r.w * bpp);
            l.dirty = null; l.lastAt = now;
            if (l.fps > 0) l.tokens -= 1;
            used += bytes; this.spent.push([now, bytes]);
            if (l.owner) l.owner.cnt.up += bytes;
            this.emit('pixels', l.id, whole ? null : [r], px);
        }
    }

    _targetState(t) {
        if (this.stock[t] || this.away) return 'waiting';
        return Array.from(this.layers.values()).some((l) => l.target === t && l.visible) ? 'shown' : 'idle';
    }

    /** every layer's state from its fields, the stock HMI and exclusive layers above it; tells clients what changed */
    _restate(announce, changedId) {
        const all = Array.from(this.layers.values()), off = {};
        Object.keys(this.targets).forEach((t) => { off[t] = this._mapping(t, all.some((l) => l.target === t && l.visible && l.have && !l.err)); });
        all.forEach((l) => {
            let s, reason = '';
            /* an effect layer is ready once what it samples has pixels; a text layer once its font's atlas has */
            if (l.kind === 'effect') l.have = Array.from(l.binds.values()).every((aid) => { const a = this.assets.get(aid); return a && a.have; });
            else if (l.kind === 'text') { const f = this.fonts.get(l.font), a = f && this.assets.get(f.asset); l.have = !!(a && a.have); }
            if (l.err) { s = 'error'; reason = l.err; }
            else if (!l.visible) s = 'hidden';
            else if (this.away) { s = 'waiting'; reason = 'the display service is away'; }
            else if (this.stock[l.target] && l.yield) { s = 'waiting'; reason = 'the stock HMI shows a pop-up'; }
            else if (!l.have) s = 'stalled';
            else if (off[l.target]) { s = 'waiting'; reason = off[l.target]; }
            else {
                const above = all.filter((o) => o !== l && o.target === l.target && o.exclusive && o.visible && o.have && !o.err && above_(o, l) && !(this.stock[o.target] && o.yield));
                s = above.length ? 'suspended' : 'shown';
            }
            const was = l.state;
            l.state = s;
            if (s !== was || l.id === changedId || (announce && was === undefined)) {
                const c = Array.from(this.clients).filter((x) => x.refs.get(l.ref) === l.id)[0];
                if (c && s !== was) this._tell(c, { ev: 'layer', ref: l.ref, state: s, reason: reason });
                this.emit('layer', pub(l));
            }
        });
    }
}

const STENCIL_KEYS = P.STENCIL;

function fields(l, m) {
    if (typeof m.class === 'string' && CLASSES.indexOf(m.class) >= 0) l.class = m.class;
    NUM.forEach((k) => { if (m[k] !== undefined && isFinite(Number(m[k]))) l[k] = Number(m[k]); });
    FLAGS.forEach((k) => { if (m[k] !== undefined) l[k] = Number(m[k]) ? 1 : 0; });
    if (l.kind === 'image' && (m.sampling === 'nearest' || m.sampling === 'bilinear')) l.sampling = m.sampling;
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
/** a layer as the page and the tests see it (no buffers, no shader source) */
function pub(l) {
    const o = {};
    ['id', 'client', 'ref', 'target', 'kind', 'class', 'z', 'seq', 'x', 'y', 'w', 'h', 'iw', 'ih', 'visible', 'opacity', 'rotate', 'sx', 'sy', 'px', 'py', 'sampling', 'fps', 'exclusive', 'yield', 'state'].forEach((k) => { o[k] = l[k]; });
    if (l.err) o.reason = l.err;
    if (l.kind === 'effect') { o.look = Object.assign({}, l.look); o.time = l.time; o.time_fps = l.time_fps; }
    if (l.kind === 'text') ['font', 'max', 'text', 'align', 'spacing', 'size', 'color'].forEach((k) => { o[k] = l[k]; });
    return o;
}
function pubAsset(a) { return { id: a.id, client: a.client, ref: a.ref, target: a.target, format: a.format, bpp: a.bpp, w: a.w, h: a.h, sampling: a.sampling, wrap_u: a.wrap_u, wrap_v: a.wrap_v, anisotropy: a.anisotropy, have: a.have }; }
function pubValue(v) { return { id: v.id, client: v.client, target: v.target, type: v.type, width: v.width, v: v.v }; }
function pubFont(f) {
    const glyphs = {}, kerning = {};
    f.glyphs.forEach((g, code) => { glyphs[code] = g; });
    f.kerning.forEach((amount, key) => { kerning[key] = amount; });
    return { id: f.id, client: f.client, target: f.target, asset: f.asset, line: f.line, sdf: f.sdf, glyphs: glyphs, kerning: kerning };
}
function pubAnim(a) { return { anim: a.anim, property: a.property, name: a.name, width: a.width, t: a.t, v: a.v, loop: a.loop, step: a.step, n: a.n }; }

module.exports = { ClusterService, order, TARGETS, CLASSES, own };
