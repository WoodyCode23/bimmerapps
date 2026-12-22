'use strict';
/* node tools/design-center/test/page_effects.test.js
 * The page in headless Edge (software WebGL), with the Design Center's stand-in and no apps: an app of this test draws
 * effect layers, an animated needle, blends, a cut-out, an image layer above a shader, text and a bad shader, and the
 * test reads the cluster pane's pixels. Skipped where no Edge is installed. */
const { ROOT, start, stop, check, done, edgePath, browser, path } = require('./helpers');
const { ClusterRender } = require(path.join(ROOT, 'kit', 'runtime', 'cluster_render_client.js'));
const { Font, Text } = require(path.join(ROOT, 'kit', 'runtime', 'cluster_render_text.js'));

const PORT = 8186;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => { const end = Date.now() + (ms || 5000); while (Date.now() < end) { const v = await fn(); if (v) return v; await wait(50); } throw new Error('timed out: ' + (what || 'condition')); };
const solid = (r, g, b, a) => 'precision mediump float;\nvoid main(){ gl_FragColor = vec4(' + [r, g, b, a].map((x) => x.toFixed(2)).join(',') + '); }';

(async () => {
    if (!edgePath()) { console.log('skip: no Edge or Chrome installed'); console.log('all ok'); process.exit(0); }
    const srv = start(['tools/design-center/server.js', '--no-apps', '--port', String(PORT)]);
    let b = null, cr = null;
    try {
        const pipe = await until(() => { const m = /stand-in: (\S+)/.exec(srv.out); return m && m[1]; }, 20000, 'the server\'s pipe');
        b = await browser('http://127.0.0.1:' + PORT + '/', { debugPort: 9347 });
        await until(async () => (await b.ev('typeof DcPage !== "undefined" && DcPage.panes.panel.gl ? 1 : 0')) === 1, 20000, 'the page');
        const px = async (x, y) => JSON.parse(await b.ev('(function(){var d=document.getElementById("cluster").getContext("2d").getImageData(' + x + ',' + y + ',1,1).data;return JSON.stringify([d[0],d[1],d[2]]);})()'));
        const is = (p, want, tol) => p.every((v, i) => Math.abs(v - want[i]) <= (tol || 8));

        cr = new ClusterRender('studio_test', pipe);
        const refused = []; cr.on('refused', (op, ref, reason) => refused.push([op, ref, reason]));
        const layerState = {}; cr.on('layer', (ref, s, why) => { layerState[ref] = [s, why]; });
        cr.connect();
        await until(() => cr.ready, 5000, 'client');

        await check('an effect layer draws its shader on the cluster pane, in place', async () => {
            cr.effect({ target: 'panel', x: 100, y: 100, w: 100, h: 100, fs: solid(1, 0, 0, 1) });
            await until(async () => is(await px(150, 150), [255, 0, 0]), 5000, 'red quad');
            if (is(await px(250, 150), [255, 0, 0])) throw new Error('red outside its rect');
        });

        await check('uv: v_uv is 0,0 at the top-left (a gradient reads left to right and top to bottom)', async () => {
            cr.effect({ target: 'panel', x: 300, y: 100, w: 100, h: 100, fs: 'precision mediump float;\nvarying vec2 v_uv;\nvoid main(){ gl_FragColor = vec4(v_uv.x, v_uv.y, 0.0, 1.0); }' });
            await until(async () => (await px(305, 105))[0] < 40 && (await px(395, 105))[0] > 215, 5000, 'gradient');
            const top = await px(305, 105), bottom = await px(305, 195);
            if (!(top[1] < 40 && bottom[1] > 215)) throw new Error('v_uv.y runs the wrong way: top ' + top + ' bottom ' + bottom);
        });

        await check('blend add: two layers add; blend none writes over; premultiplied and a colour mask are honoured', async () => {
            cr.effect({ target: 'panel', x: 500, y: 100, w: 100, h: 100, fs: solid(0.5, 0, 0, 1) });
            cr.effect({ target: 'panel', x: 500, y: 100, w: 100, h: 100, z: 1, fs: solid(0, 0.5, 0, 1), blend: 'add' });
            await until(async () => is(await px(550, 150), [128, 128, 0], 10), 5000, 'added');
            cr.effect({ target: 'panel', x: 700, y: 100, w: 100, h: 100, fs: solid(0, 0, 1, 1) });
            cr.effect({ target: 'panel', x: 700, y: 100, w: 100, h: 100, z: 1, fs: solid(1, 1, 1, 1), color_mask: 'r' });
            await until(async () => is(await px(750, 150), [255, 0, 255], 10), 5000, 'colour mask r over blue');
            cr.effect({ target: 'panel', x: 900, y: 100, w: 100, h: 100, fs: solid(0, 1, 0, 1) });
            cr.effect({ target: 'panel', x: 900, y: 100, w: 100, h: 100, z: 1, fs: solid(0.2, 0.2, 0.2, 0.0), blend: 'none' });
            await until(async () => is(await px(950, 150), [51, 51, 51], 10), 5000, 'blend none written over');
        });

        await check('uniforms: a float, a vec4 and an array reach the shader; u_time (time 1) moves with nothing sent', async () => {
            const fs = 'precision mediump float;\nuniform vec4 u_c[2];\nuniform float u_k;\nuniform highp float u_time;\nvoid main(){ gl_FragColor = vec4(u_c[1].r * u_k, u_c[0].g, fract(u_time * 0.5), 1.0); }';
            const ref = cr.effect({ target: 'panel', x: 1100, y: 100, w: 100, h: 100, fs: fs, time: true });
            cr.uniform(ref, 'u_c', [0, 1, 0, 0, 1, 0, 0, 0], { type: 'vec4' });
            cr.uniform(ref, 'u_k', [1]);
            await until(async () => { const p = await px(1150, 150); return p[0] > 240 && p[1] > 240; }, 5000, 'uniforms');
            const a = (await px(1150, 150))[2]; await wait(400); const c = (await px(1150, 150))[2];
            if (a === c) throw new Error('u_time did not move: ' + a);
        });

        await check('a needle turned by the renderer: rotate about the pivot, held at the last key; nothing sent per frame', async () => {
            const ref = cr.effect({ target: 'panel', x: 1300, y: 200, w: 20, h: 200, px: 10, py: 200, rotate: 0, fs: solid(1, 1, 1, 1) });
            await until(async () => is(await px(1310, 250), [255, 255, 255]), 5000, 'needle up');
            const sent0 = cr.sock.bytesWritten;
            cr.animate(ref, { property: 'rotate', keys: '0:0 300:90' });
            await until(async () => is(await px(1410, 395), [255, 255, 255]) && !is(await px(1310, 250), [255, 255, 255]), 5000, 'needle turned');
            await wait(300);
            if (cr.sock.bytesWritten - sent0 > 400) throw new Error('more than the one animation was sent: ' + (cr.sock.bytesWritten - sent0));
        });

        await check('an animated uniform plays by itself, looping', async () => {
            const ref = cr.effect({ target: 'panel', x: 1500, y: 100, w: 100, h: 100, fs: 'precision mediump float;\nuniform vec4 u_color;\nvoid main(){ gl_FragColor = u_color; }' });
            cr.animate(ref, { property: 'uniform', name: 'u_color', keys: '0:1,0,0,1 1000:0,0,1,1', loop: true });
            await until(async () => (await px(1550, 150))[0] > 0, 5000, 'drawn');
            const seen = new Set();
            for (let i = 0; i < 6; i++) { seen.add((await px(1550, 150))[0]); await wait(130); }
            if (seen.size < 3) throw new Error('the colour did not move: ' + Array.from(seen));
        });

        await check('stacking: an image layer in class overlay is drawn over a shader layer; an ambient shader goes under', async () => {
            cr.effect({ target: 'panel', klass: 'ambient', x: 100, y: 300, w: 100, h: 100, fs: solid(0, 0, 1, 1) });
            const img = cr.image({ target: 'panel', klass: 'overlay', x: 120, y: 320, w: 60, h: 60, iw: 2, ih: 2 });
            const rgba = Buffer.alloc(16); for (let i = 0; i < 4; i++) { rgba[i * 4] = 255; rgba[i * 4 + 1] = 200; rgba[i * 4 + 3] = 255; }
            cr.pixels(img, null, rgba);
            cr.effect({ target: 'panel', klass: 'content', x: 100, y: 300, w: 30, h: 100, fs: solid(0, 1, 0, 1) });
            await until(async () => is(await px(150, 350), [255, 200, 0]) && is(await px(110, 390), [0, 255, 0]) && is(await px(190, 310), [0, 0, 255]), 5000, 'order');
        });

        await check('a cut-out lets the picture below show: no layer draws inside it', async () => {
            cr.effect({ target: 'panel', x: 300, y: 300, w: 200, h: 100, fs: solid(1, 0, 1, 1) });
            await until(async () => is(await px(400, 350), [255, 0, 255]), 5000, 'magenta');
            cr.cutout('panel', { x: 350, y: 300, w: 50, h: 100 }, 1);
            await until(async () => !is(await px(375, 350), [255, 0, 255]) && is(await px(320, 350), [255, 0, 255]) && is(await px(450, 350), [255, 0, 255]), 5000, 'hole');
            cr.cutout('panel', null, 1);
            await until(async () => is(await px(375, 350), [255, 0, 255]), 5000, 'closed');
        });

        await check('a layer draws in the bottom strip too, as on the car', async () => {
            const ref = cr.effect({ target: 'panel', x: 700, y: 600, w: 100, h: 100, fs: solid(0, 1, 1, 1) });
            await until(async () => is(await px(750, 620), [0, 255, 255]) && is(await px(750, 680), [0, 255, 255]), 5000, 'above and in the strip');
            cr.drop(ref);
        });

        await check('text: a font atlas and a string, drawn where the layer is', async () => {
            const w = 8, h = 8, px1 = Buffer.alloc(w * h * 2, 255);
            const font = Font.fromGrid({ pixels: px1, w: w * 2, h: h, cols: 2, rows: 1, chars: 'AB' });
            const fref = font.asset(cr, 'panel');
            const t = new Text(cr, font, fref, { target: 'panel', x: 900, y: 300, w: 160, h: 32, color: [1, 1, 0, 1] });
            t.set('AB');
            await until(async () => is(await px(905, 316), [255, 255, 0]) && !is(await px(1000, 316), [255, 255, 0]), 5000, 'yellow glyphs');
        });

        await check('a #version 300 es shader draws on WebGL2 (or is refused clearly on WebGL1)', async () => {
            const gl2 = await b.ev('DcPage.gl2');
            const ref = cr.effect({ target: 'hud', vs: '#version 300 es\nin vec2 a_position; uniform mat4 u_mvp; out vec2 v_uv; void main(){v_uv=a_position;gl_Position=u_mvp*vec4(a_position,0.0,1.0);}', fs: '#version 300 es\nprecision mediump float; in vec2 v_uv; out vec4 o; void main(){o=vec4(1.0,0.0,0.0,1.0);}' });
            if (gl2) { await until(() => layerState[ref] && layerState[ref][0] === 'shown', 5000, 'shown'); await wait(500); if (layerState[ref][0] !== 'shown') throw new Error('state ' + layerState[ref]); }
            else await until(() => refused.some((r) => /did not compile/.test(r[2]) && /WebGL2/.test(r[2])), 5000, 'refused');
        });

        await check('a shader that does not compile: the page shows it, and the app is told with the protocol\'s error event', async () => {
            const ref = cr.effect({ target: 'panel', x: 1700, y: 100, w: 100, h: 100, fs: 'precision mediump float;\nvoid main(){ gl_FragColor = vec4(oops, 0.0, 0.0, 1.0); }' });
            await until(() => refused.some((r) => r[0] === 'layer' && r[1] === ref && /did not compile/.test(r[2])), 8000, 'the refusal');
            await until(() => layerState[ref] && layerState[ref][0] === 'error', 5000, 'error state');
            const shown = await b.ev('document.getElementById("fxbanner").hidden ? "" : document.getElementById("fxbanner").textContent + "|" + document.getElementById("fxerr").textContent');
            if (!/did not compile/i.test(shown) || !/oops/.test(shown)) throw new Error('page shows: ' + shown);
            if (is(await px(1750, 150), [255, 0, 0])) throw new Error('a broken shader drew');
        });

        await check('guides: off by default; on, they mark the bottom strip, the gear letter and the belt lamp; the switch turns them off again', async () => {
            const hot = async () => px(1390, 712);          /* in the gear letter's window, beside the letter */
            await b.ev('DcPage.setGuides(false)'); await wait(300);
            const off = await hot();
            await b.ev('DcPage.setGuides(true)'); await wait(300);
            const on = await hot(), strip = await px(1200, 700), belt = await px(606, 690);
            if (JSON.stringify(off) === JSON.stringify(on)) throw new Error('the gear letter guide did not show');
            if (!(strip[0] > strip[1] + 30)) throw new Error('the bottom strip is not marked red: ' + strip);
            if (!(belt[0] > belt[2] + 30)) throw new Error('the belt lamp is not marked: ' + belt);
            await b.ev('DcPage.setGuides(false)'); await wait(300);
            if (JSON.stringify(await hot()) !== JSON.stringify(off)) throw new Error('the switch did not turn them off');
        });

        await check('what the apps cost: the page lists this app with its messages and bytes', async () => {
            await until(async () => /studio_test/.test(await b.ev('document.getElementById("costs").innerText')), 6000, 'cost row');
            const t = await b.ev('document.getElementById("costs").innerText');
            if (!/msgs\/s/.test(t)) throw new Error(t);
        });
        await b.shot(path.join(ROOT, 'preview', 'design-center', 'page-effects.png'));
    } finally {
        if (cr) cr.close();
        if (b) b.close();
        stop(srv);
    }
    done();
})().catch((e) => { console.log('FAIL ' + (e && e.stack || e)); process.exit(1); });
