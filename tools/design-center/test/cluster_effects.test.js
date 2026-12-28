'use strict';
/* node tools/design-center/test/cluster_effects.test.js
 * The stand-in against the shared client (kit/runtime/cluster_render_client.js): effect layers, assets, uniforms,
 * animations, shared values, text, cut-outs, the documented limits, shader errors, and what each app costs. */
const os = require('os');
const { ROOT, check, done, path } = require('./helpers');
const { ClusterService } = require('../cluster-service');
const { ClusterRender } = require(path.join(ROOT, 'kit', 'runtime', 'cluster_render_client.js'));
const { Font, Text } = require(path.join(ROOT, 'kit', 'runtime', 'cluster_render_text.js'));

let n = 0;
const sockPath = () => process.platform === 'win32' ? '\\\\.\\pipe\\dc-fx-' + process.pid + '-' + (++n) : path.join(os.tmpdir(), 'dc-fx-' + process.pid + '-' + (++n) + '.sock');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => { const end = Date.now() + (ms || 3000); while (Date.now() < end) { const v = fn(); if (v) return v; await wait(10); } throw new Error('timed out: ' + (what || 'condition')); };
const FS = 'precision mediump float;\nuniform vec4 u_color; uniform float u_a; uniform vec4 u_text[2]; uniform sampler2D u_tex; uniform vec3 u_v3;\nvarying vec2 v_uv;\nvoid main(){ gl_FragColor = u_color * u_a + texture2D(u_tex, v_uv) * 0.0 + u_text[1] * 0.0; }';
/** a raw JSON message to the service, for ops the client does not send (or sends only after checking them itself) */
function raw(c, obj) {
    const b = Buffer.from(JSON.stringify(obj)), m = Buffer.alloc(5 + b.length);
    m.writeUInt32LE(b.length + 1, 0); m[4] = 0x4a; b.copy(m, 5);
    c.sock.write(m);
}
async function rig() {
    const svc = new ClusterService({ path: sockPath() });
    await svc.listen();
    const ev = {};
    ['layer', 'effect', 'uniform', 'bind', 'link', 'anim', 'stop', 'asset', 'value', 'font', 'cutout', 'drop', 'note'].forEach((k) => { ev[k] = []; svc.on(k, (o) => ev[k].push(o)); });
    ev.pixels = []; svc.on('pixels', (id, rects, px) => ev.pixels.push({ id, rects, px }));
    const client = (name) => { const c = new ClusterRender(name || 'app', svc.path); c.got = []; ['ready', 'layer', 'refused'].forEach((e) => c.on(e, (...a) => c.got.push([e].concat(a)))); c.connect(); return c; };
    const refusal = (c, re) => until(() => c.got.filter((g) => g[0] === 'refused' && re.test(g[3]))[0], 3000, 'refusal ' + re);
    const stateOf = (c, ref) => { const g = c.got.filter((x) => x[0] === 'layer' && x[1] === ref); return g.length ? g[g.length - 1][2] : ''; };
    return { svc, ev, client, refusal, stateOf };
}
const end = async (svc, ...cs) => { cs.forEach((c) => c.close()); await svc.close(); };

(async () => {
    await check('hello announces what a current client uses: render_state, samplers, curves, values, text, cutout', async () => {
        const { svc, client } = await rig();
        const c = client('a'); await until(() => c.ready);
        if (!(c.renderState && c.samplers && c.curves && c.values && c.texts && c.cuts)) throw new Error('flags ' + [c.renderState, c.samplers, c.curves, c.values, c.texts, c.cuts]);
        if (c.canvases || c.cubeMaps || c.nodes) throw new Error('claims canvases, cube maps or nodes');
        await end(svc, c);
    });

    await check('effect layer: shader, fields, blend, time and uniforms reach the page; the layer is shown', async () => {
        const { svc, ev, client, stateOf } = await rig();
        const c = client('fx'); await until(() => c.ready);
        const ref = c.effect({ target: 'panel', klass: 'overlay', z: 3, x: 10, y: 20, w: 300, h: 200, px: 150, py: 200, rotate: 15, fs: FS.replace('uniform sampler2D u_tex;', '').replace('texture2D(u_tex, v_uv) * 0.0 +', ''), time: true, blend: 'add', color_mask: 'rgb' });
        c.uniform(ref, 'u_color', [1, 0.5, 0.25, 1]);
        c.uniform(ref, 'u_a', [0.5]);
        c.uniform(ref, 'u_text', [1, 2, 3, 4, 5, 6, 7, 8], { type: 'vec4' });
        await until(() => stateOf(c, ref) === 'shown', 3000, 'shown');
        const l = ev.layer.filter((x) => x.id === 'fx:' + ref).pop();
        const want = { kind: 'effect', class: 'overlay', z: 3, x: 10, y: 20, w: 300, h: 200, px: 150, py: 200, rotate: 15, time: 1 };
        Object.keys(want).forEach((k) => { if (l[k] !== want[k]) throw new Error(k + ': ' + l[k]); });
        if (l.look.blend !== 'add' || l.look.color_mask !== 'rgb') throw new Error('look ' + JSON.stringify(l.look));
        if (!/gl_FragColor/.test(ev.effect[0].fs) || ev.effect[0].version !== 100 || ev.effect[0].id !== 'fx:' + ref) throw new Error('effect event');
        await until(() => ev.uniform.length === 3, 2000, 'uniforms');
        const byName = {}; ev.uniform.forEach((u) => { byName[u.name] = u; });
        if (byName.u_color.type !== 'vec4' || byName.u_a.type !== 'float' || byName.u_text.type !== 'vec4' || byName.u_text.v.length !== 8) throw new Error(JSON.stringify(byName));
        c.set(ref, { blend: 'premultiplied', visible: false });
        await until(() => ev.layer.filter((x) => x.id === 'fx:' + ref).pop().look.blend === 'premultiplied', 2000, 'set');
        if (ev.layer.filter((x) => x.id === 'fx:' + ref).pop().visible !== 0) throw new Error('visible');
        await end(svc, c);
    });

    await check('a uniform the shader does not have is dropped with a note; reserved names too', async () => {
        const { svc, ev, client } = await rig();
        const c = client('fx'); await until(() => c.ready);
        const ref = c.effect({ target: 'panel', fs: FS });
        c.uniform(ref, 'u_typo', [1]); c.uniform(ref, 'u_mvp', [1], { type: 'float' }); c.uniform(ref, 'u_a', [1]);
        await until(() => ev.uniform.length === 1 && ev.note.length === 2, 2000, 'notes');
        if (ev.uniform[0].name !== 'u_a' || !/u_typo is not in the shader/.test(ev.note[0].text) || !/reserved/.test(ev.note[1].text)) throw new Error(JSON.stringify(ev.note));
        await end(svc, c);
    });

    await check('limits: 33rd uniform, 65537-byte shader, mixed GLSL versions, bad blend, time with time_fps', async () => {
        const { svc, client, refusal } = await rig();
        const c = client('fx'); await until(() => c.ready);
        let decl = ''; for (let i = 0; i < 34; i++) decl += 'uniform float u' + i + ';';
        const ref = c.effect({ target: 'panel', fs: 'precision mediump float;' + decl + 'void main(){gl_FragColor=vec4(u0);}' });
        for (let i = 0; i < 33; i++) c.uniform(ref, 'u' + i, [i]);
        await refusal(c, /^at most 32 uniforms and 4096 values a quad or part/);
        c.effect({ target: 'panel', fs: 'x'.repeat(65537) });
        await refusal(c, /^a shader is at most 65536 bytes/);
        c.effect({ target: 'panel', fs: '#version 300 es\nprecision mediump float; out vec4 o; void main(){o=vec4(1.0);}' });
        await refusal(c, /same version of GLSL ES/);
        c.effect({ target: 'panel', fs: FS, blend: 'screen' });
        await refusal(c, /^blend must be/);
        c.effect({ target: 'panel', fs: 'precision mediump float;void main(){gl_FragColor=vec4(1.0);}', blend: 'none', blend_src: 'one' });
        await refusal(c, /blend none takes no blend_ fields/);
        c.effect({ target: 'panel', fs: 'precision mediump float;void main(){}', time: true, time_fps: 10 });
        await refusal(c, /time excludes time_fps/);
        await end(svc, c);
    });

    await check('limits: an array uniform past 4096 numbers is refused', async () => {
        const { svc, client, refusal } = await rig();
        const c = client('fx'); await until(() => c.ready);
        const ref = c.effect({ target: 'panel', fs: 'precision mediump float;uniform float a[1024];uniform float b[1024];uniform float c[1024];uniform float d[1024];uniform float e[1024];void main(){gl_FragColor=vec4(a[0]);}' });
        ['a', 'b', 'c', 'd', 'e'].forEach((nm) => c.uniform(ref, nm, new Array(1024).fill(1), { type: 'float' }));
        await refusal(c, /^at most 32 uniforms and 4096 values a quad or part/);
        await end(svc, c);
    });

    await check('a #version 300 es shader with its own vertex shader is accepted (the page needs WebGL2 for it)', async () => {
        const { svc, ev, client, stateOf } = await rig();
        const c = client('fx'); await until(() => c.ready);
        const ref = c.effect({ target: 'hud', vs: '#version 300 es\nin vec2 a_position; uniform mat4 u_mvp; out vec2 v_uv; void main(){v_uv=a_position;gl_Position=u_mvp*vec4(a_position,0.0,1.0);}', fs: '#version 300 es\nprecision mediump float; in vec2 v_uv; out vec4 o; void main(){o=vec4(v_uv,0.0,1.0);}' });
        await until(() => stateOf(c, ref) === 'shown', 3000, 'shown');
        if (ev.effect[0].version !== 300 || !ev.effect[0].vs) throw new Error('effect event');
        await end(svc, c);
    });

    await check('assets: rgba8 and r8 pixels reach the page (whole and by rect); a layer sampling one is stalled until it has pixels', async () => {
        const { svc, ev, client, stateOf } = await rig();
        const c = client('fx'); await until(() => c.ready);
        const a = c.asset({ target: 'panel', format: 'r8', w: 8, h: 4, sampling: 'bilinear', wrap: 'repeat' });
        c.asset({ target: 'panel', w: 2, h: 2, sampling: 'trilinear', wrap_u: 'mirror' });
        await until(() => ev.asset.length === 2, 2000, 'asset events');
        if (ev.asset[0].format !== 'r8' || ev.asset[0].bpp !== 1 || ev.asset[0].wrap_u !== 'repeat' || ev.asset[0].sampling !== 'bilinear') throw new Error(JSON.stringify(ev.asset[0]));
        if (ev.asset[1].wrap_u !== 'mirror' || ev.asset[1].wrap_v !== 'clamp' || ev.asset[1].sampling !== 'trilinear') throw new Error(JSON.stringify(ev.asset[1]));
        const fx = c.effect({ target: 'panel', fs: FS });
        c.bind(fx, 'u_tex', a);
        await until(() => stateOf(c, fx) === 'stalled', 2000, 'stalled');
        const px = Buffer.alloc(32); for (let i = 0; i < 32; i++) px[i] = i * 3;
        c.pixels(a, null, px);
        await until(() => stateOf(c, fx) === 'shown', 3000, 'shown once it has pixels');
        const p = ev.pixels.filter((e) => e.id === 'fx:' + a)[0];
        if (!p || p.px.length !== 32 || !p.px.equals(px)) throw new Error('r8 pixels');
        c.pixels(a, [{ x: 2, y: 1, w: 3, h: 2 }], Buffer.from([200, 201, 202, 210, 211, 212]));
        await until(() => ev.pixels.filter((e) => e.id === 'fx:' + a).length === 2, 2000, 'rect');
        const q = ev.pixels.filter((e) => e.id === 'fx:' + a)[1];
        if (q.rects.length !== 1 || q.rects[0].w !== 3 || q.px.length !== 6) throw new Error('rect write');
        if (!ev.bind.some((x) => x.sampler === 'u_tex' && x.asset === 'fx:' + a)) throw new Error('bind event');
        await end(svc, c);
    });

    await check('assets: etc2 is refused with a reason and its frame is not complained about; cube maps are refused', async () => {
        const { svc, client, refusal } = await rig();
        const c = client('fx'); await until(() => c.ready);
        const e = c.asset({ target: 'panel', format: 'etc2rgba', w: 8, h: 8 });
        await refusal(c, /not in the Design Center yet \(etc2rgba assets: the page has no ETC2 decoder/);
        c.pixels(e, null, Buffer.alloc(8 * 8));
        c.asset({ target: 'panel', w: 4, h: 4, cube: true });
        await refusal(c, /not in the Design Center yet \(cube maps\)/);
        await wait(100);
        if (c.got.some((g) => g[0] === 'refused' && g[1] === 'frame')) throw new Error('the etc2 frame was refused too');
        await end(svc, c);
    });

    await check('assets: too many assets (16 a client), sampling and wrap names', async () => {
        const { svc, client, refusal } = await rig();
        const c = client('fx'); await until(() => c.ready);
        for (let i = 0; i < 17; i++) c.asset({ target: 'panel', w: 2, h: 2 });
        await refusal(c, /^too many assets/);
        c.asset({ target: 'panel', w: 2, h: 2, sampling: 'cubic' });
        await refusal(c, /^sampling must be/);
        c.asset({ target: 'panel', w: 2, h: 2, wrap: 'edge' });
        await refusal(c, /^wrap must be/);
        await end(svc, c);
    });

    await check('binds: an unknown sampler or an asset on another target is refused; an asset a layer samples cannot be dropped', async () => {
        const { svc, ev, client, refusal } = await rig();
        const c = client('fx'); await until(() => c.ready);
        const a = c.asset({ target: 'panel', w: 2, h: 2 }), h = c.asset({ target: 'hud', w: 2, h: 2 });
        const fx = c.effect({ target: 'panel', fs: FS });
        c.bind(fx, 'u_nothing', a);
        await refusal(c, /the shader has no sampler u_nothing/);
        c.bind(fx, 'u_tex', h);
        await refusal(c, /the asset is on another target/);
        c.bind(fx, 'u_tex', a); await until(() => ev.bind.length === 1, 2000, 'bind');
        raw(c, { op: 'drop', ref: a });          /* the client itself keeps an asset a layer samples: go around it */
        await refusal(c, /^asset in use/);
        await end(svc, c);
    });

    await check('animations: keys reach the page as given; the eased kinds as sampled linear keys; one replaces another by number; stop ends it', async () => {
        const { svc, ev, client } = await rig();
        const c = client('fx'); await until(() => c.ready);
        const fx = c.effect({ target: 'panel', fs: FS, w: 100, h: 100 });
        const an = c.animate(fx, { property: 'rotate', keys: '0:-135 500:135', loop: true });
        await until(() => ev.anim.length === 1, 2000, 'anim');
        const a = ev.anim[0].anim;
        if (a.property !== 'rotate' || a.width !== 1 || a.t.join() !== '0,500' || a.v.join() !== '-135,135' || a.loop !== 1 || a.step) throw new Error(JSON.stringify(a));
        c.animate(fx, { property: 'rotate', keys: '0:135 250:0', anim: an });
        await until(() => ev.anim.length === 2, 2000, 'replacement');
        if (ev.anim[1].anim.anim !== a.anim || ev.anim[1].anim.n <= a.n || ev.anim[1].anim.loop !== 0) throw new Error('replacement ' + JSON.stringify(ev.anim[1]));
        c.animate(fx, { property: 'uniform', name: 'u_color', keys: '0:0,0,0,1 1000:1,1,1,1', interp: 'ease_in_out' });
        await until(() => ev.anim.length === 3, 2000, 'eased');
        const e = ev.anim[2].anim;
        if (e.width !== 4 || e.t.length !== 17 || e.name !== 'u_color' || e.step) throw new Error('eased ' + e.t.length);
        c.animate(fx, { property: 'uniform', name: 'u_a', keys: '0:0 100:1 200:0', interp: 'step', loop: true });
        await until(() => ev.anim.length === 4, 2000, 'step');
        if (!ev.anim[3].anim.step) throw new Error('step');
        c.stop(fx, an);
        await until(() => ev.stop.length === 1 && ev.stop[0].anim === an, 2000, 'stop');
        await end(svc, c);
    });

    await check('animation limits: the 17th animation, 257 keys, a translate of 1 value, uniform of 2', async () => {
        const { svc, client, refusal } = await rig();
        const c = client('fx'); await until(() => c.ready);
        const fx = c.effect({ target: 'panel', fs: FS });
        for (let i = 0; i < 17; i++) c.animate(fx, { property: 'uniform', name: 'u_a', keys: '0:0 10:1' });
        await refusal(c, /^at most 16 animations a layer/);
        let many = ''; for (let i = 0; i < 257; i++) many += i + ':0 ';
        c.animate(fx, { property: 'rotate', keys: many, anim: 1 });
        await refusal(c, /^keys are t:v/);
        c.animate(fx, { property: 'translate', keys: '0:1 10:2', anim: 1 });
        await refusal(c, /translate and scale take 3 values/);
        c.animate(fx, { property: 'uniform', name: 'u_text', keys: '0:1,2 10:3,4', anim: 1 });
        await refusal(c, /a uniform takes 1, 3 or 4 values/);
        await end(svc, c);
    });

    await check('shared values: a value, a link, one animation for every uniform that follows it; refusals in the renderer\'s words', async () => {
        const { svc, ev, client, refusal } = await rig();
        const c = client('fx'); await until(() => c.ready);
        const v = c.value({ target: 'panel', type: 'vec3', v: [0.1, 0.2, 0.3] });
        const f1 = c.effect({ target: 'panel', fs: FS }), f2 = c.effect({ target: 'panel', fs: FS });
        c.link(f1, 'u_v3', v); c.link(f2, 'u_v3', v);
        await until(() => ev.link.length === 2, 2000, 'links');
        if (ev.link[0].value !== 'fx:' + v || ev.link[0].name !== 'u_v3') throw new Error('link');
        c.setValue(v, [1, 1, 1]);
        await until(() => ev.value.length === 2 && ev.value[1].v.join() === '1,1,1', 2000, 'set value');
        c.animate(v, { property: 'value', keys: '0:0,0,0 100:1,1,1' });
        await until(() => ev.anim.length === 1 && ev.anim[0].id === 'fx:' + v, 2000, 'value anim');
        c.link(f1, 'u_a', v); await refusal(c, /the shader's u_a is a float, the value a vec3/);
        c.link(f1, 'u_text', v); await refusal(c, /u_text is an array: a value is linked to a plain uniform/);
        c.link(f1, 'u_missing', v); await refusal(c, /the shader has no uniform u_missing/);
        c.animate(f1, { property: 'uniform', name: 'u_v3', keys: '0:0,0,0 100:1,1,1' });
        await refusal(c, /the uniform follows a value/);
        const w2 = c.value({ target: 'panel', type: 'vec2' });
        c.animate(w2, { property: 'value', keys: '0:0,0 10:1,1' });
        await refusal(c, /a vec2 value is set, not animated/);
        c.link(f1, 'u_v3', 0);
        await until(() => ev.link.length === 3 && ev.link[2].value === '', 2000, 'unlink');
        await end(svc, c);
    });

    await check('shared values: the 33rd of a client is refused; a value on another target is not linked', async () => {
        const { svc, client, refusal } = await rig();
        const c = client('fx'); await until(() => c.ready);
        for (let i = 0; i < 33; i++) c.value({ target: 'panel' });
        await refusal(c, /^too many values/);
        const fx = c.effect({ target: 'panel', fs: FS });
        raw(c, { op: 'value', ref: 900, target: 'hud', type: 'float', v: '0' });
        raw(c, { op: 'link', ref: fx, name: 'u_a', value: 900 });
        await until(() => c.got.some((g) => g[0] === 'refused' && g[1] === 'link' && /another target|no such value/.test(g[3])), 2000, 'link refused');
        await end(svc, c);
    });

    await check('text: a font from a grid, a text layer, strings sent alone; string limits', async () => {
        const { svc, ev, client, refusal, stateOf } = await rig();
        const c = client('fx'); await until(() => c.ready);
        const px = Buffer.alloc(16 * 4 * 2, 255);
        const font = Font.fromGrid({ pixels: px, w: 16 * 2, h: 4, cols: 2, rows: 1, chars: '0A' });
        const fref = font.asset(c, 'panel');
        await until(() => ev.font.length === 1 && ev.asset.length === 1, 2000, 'font');
        if (ev.font[0].line !== 4 || !ev.font[0].glyphs[48] || !ev.font[0].glyphs[65] || ev.asset[0].format !== 'r8') throw new Error(JSON.stringify(ev.font[0]));
        const t = new Text(c, font, fref, { target: 'panel', x: 10, y: 10, w: 200, h: 40, align: 'right', color: [1, 0.5, 0, 1] });
        t.set('0A0');
        await until(() => stateOf(c, t.ref) === 'shown', 3000, 'shown');
        const l = ev.layer.filter((x) => x.id === 'fx:' + t.ref).pop();
        if (l.kind !== 'text' || l.text !== '0A0' || l.align !== 'right' || l.color.join() !== '1,0.5,0,1' || l.font !== 'fx:' + fref || l.max !== 64) throw new Error(JSON.stringify(l));
        c.textStyle(t.ref, { spacing: 3, size: 20 });
        await until(() => ev.layer.filter((x) => x.id === 'fx:' + t.ref).pop().spacing === 3, 2000, 'style');
        raw(c, { op: 'text', ref: t.ref, text: 'x'.repeat(1025) });
        await refusal(c, /^text is at most 1024 bytes of UTF-8/);
        if (ev.layer.filter((x) => x.id === 'fx:' + t.ref).pop().text !== '0A0') throw new Error('the last string must stay');
        await end(svc, c);
    });

    await check('cut-outs: set, moved by id, cleared, at most 8 a target; gone with their client', async () => {
        const { svc, ev, client, refusal } = await rig();
        const c = client('fx'); await until(() => c.ready);
        c.cutout('panel', { x: 100, y: 200, w: 50, h: 60 }, 1);
        await until(() => ev.cutout.length === 1, 2000, 'cutout');
        if (ev.cutout[0].x !== 100 || ev.cutout[0].w !== 50 || ev.cutout[0].id !== 1) throw new Error(JSON.stringify(ev.cutout[0]));
        c.cutout('panel', { x: 110, y: 200, w: 50, h: 60 }, 1);
        await until(() => ev.cutout.length === 2 && ev.cutout[1].x === 110, 2000, 'moved');
        c.cutout('panel', null, 1);
        await until(() => ev.cutout.length === 3 && ev.cutout[2].w === 0, 2000, 'cleared');
        for (let i = 0; i < 9; i++) c.cutout('panel', { x: i * 10, y: 0, w: 5, h: 5 }, i);
        await refusal(c, /^a target takes at most 8 cut-outs/);
        c.close();
        await until(() => ev.cutout.filter((q) => q.w === 0).length >= 9, 3000, 'cleared with the client');
        await svc.close();
    });

    await check('a shader the page could not compile: the layer goes to error, its client gets the protocol\'s error event', async () => {
        const { svc, ev, client, refusal, stateOf } = await rig();
        const c = client('fx'); await until(() => c.ready);
        const ref = c.effect({ target: 'panel', fs: 'precision mediump float; void main(){ gl_FragColor = vec4(oops); }' });
        await until(() => stateOf(c, ref) === 'shown', 3000, 'shown first');
        svc.shaderResult('fx:' + ref, false, "ERROR: 0:1: 'oops' : undeclared identifier\nERROR: 0:1: 'vec4' : no matching overloaded function found");
        await refusal(c, /^the shader did not compile: ERROR: 0:1: 'oops' : undeclared identifier/);
        await until(() => stateOf(c, ref) === 'error', 2000, 'error state');
        const l = ev.layer.filter((x) => x.id === 'fx:' + ref).pop();
        if (l.state !== 'error' || !/did not compile/.test(l.reason)) throw new Error('layer event ' + JSON.stringify(l));
        if (!ev.note.some((x) => x.level === 'error')) throw new Error('note');
        await end(svc, c);
    });

    await check('what each app costs: messages, bytes and pixel bytes a second per client, and what was uploaded', async () => {
        const { svc, client } = await rig();
        const a = client('quiet'), b = client('loud'); await until(() => a.ready && b.ready);
        const fx = a.effect({ target: 'panel', fs: FS });
        svc.tick();
        const im = b.image({ target: 'hud', w: 40, h: 40, iw: 40, ih: 40 });
        b.pixels(im, null, Buffer.alloc(40 * 40 * 4, 7));
        for (let i = 0; i < 20; i++) a.uniform(fx, 'u_a', [i]);
        await wait(300);
        const s = svc.tick();
        const qa = s.clients.filter((x) => x.name === 'quiet')[0], lb = s.clients.filter((x) => x.name === 'loud')[0];
        if (!qa || !lb) throw new Error('clients ' + JSON.stringify(s.clients.map((x) => x.name)));
        if (qa.total.msgs < 22 || qa.total.pixels !== 0 || qa.total.bytes < 500) throw new Error('quiet ' + JSON.stringify(qa.total));
        if (lb.total.pixels !== 6400 || lb.total.up !== 6400 || lb.uploadBytesPerS <= 0) throw new Error('loud ' + JSON.stringify(lb));
        if (!(qa.msgsPerS > 0) || s.upload < 6400 || s.budgetKBs !== 5000) throw new Error('rates ' + JSON.stringify(s));
        await end(svc, a, b);
    });

    await check('replay: a page that connects late gets assets, values, fonts, then each layer with its shader, uniforms, binds, links and animations', async () => {
        const { svc, client, stateOf } = await rig();
        const c = client('fx'); await until(() => c.ready);
        const a = c.asset({ target: 'panel', w: 2, h: 2 }); c.pixels(a, null, Buffer.alloc(16, 9));
        const v = c.value({ target: 'panel' });
        const fx = c.effect({ target: 'panel', fs: FS, w: 50, h: 50 });
        c.bind(fx, 'u_tex', a); c.uniform(fx, 'u_a', [0.5]); c.link(fx, 'u_a', v);
        c.animate(fx, { property: 'rotate', keys: '0:0 100:90' });
        c.cutout('hud', { x: 1, y: 1, w: 5, h: 5 });
        await until(() => stateOf(c, fx) === 'shown', 3000, 'shown'); await wait(100);
        const seen = [];
        svc.replay((name, o) => seen.push(name + (name === 'pixels' ? ':' + o : '')));
        const want = ['asset', 'pixels:fx:' + a, 'value', 'effect', 'layer', 'uniform', 'bind', 'link', 'anim', 'cutout'];
        if (seen.join() !== want.join()) throw new Error(seen.join());
        await end(svc, c);
    });

    await check('a gone client takes its assets, values and layers with it', async () => {
        const { svc, ev, client } = await rig();
        const c = client('fx'); await until(() => c.ready);
        c.asset({ target: 'panel', w: 2, h: 2 }); c.value({ target: 'panel' }); c.effect({ target: 'panel', fs: FS });
        await until(() => svc.assets.size === 1 && svc.values.size === 1 && svc.layers.size === 1, 2000, 'made');
        c.close();
        await until(() => svc.assets.size === 0 && svc.values.size === 0 && svc.layers.size === 0, 3000, 'gone');
        if (ev.drop.length !== 3) throw new Error('drops ' + ev.drop.length);
        await svc.close();
    });

    await check('refused kinds say so: mesh, scene', async () => {
        const { svc, client, refusal } = await rig();
        const c = client('fx'); await until(() => c.ready);
        c.mesh({ target: 'panel' });
        await refusal(c, /not in the Design Center yet \(mesh layers\)/);
        raw(c, { op: 'scene', ref: 99, target: 'panel' });
        await refusal(c, /not in the Design Center yet \(scene files\)/);
        await end(svc, c);
    });
    done();
})();
