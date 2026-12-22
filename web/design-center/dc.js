/* dc.js - the Design Center page: the cluster and HUD panes drawn from the stand-in's layers, and the panel.
 * The centre screen is the kit's emulator in a frame. Messages: tools/design-center/server.js.
 * Layers are drawn by gl.js (WebGL) in the renderer's stacking order; animations play here from their keys. */
(function () {
    'use strict';
    var S = window.DcStack, GL = window.DcGL, Car = window.DcCar;
    var $ = function (id) { return document.getElementById(id); };
    var layers = {};                    /* id -> entry { l: layer fields, src: shader source, uniforms, binds, links, anims, madeAt } */
    var assets = {}, values = {}, fonts = {}, cutouts = {}, fxsrc = {}, shaderErrors = {}, notes = [];
    var ws = null, hello = null, dirty = true, moving = false, guidesOn = false;
    var bgCluster = document.createElement('canvas'), bgRoad = new Image();
    bgCluster.width = 1920; bgCluster.height = 720;
    bgRoad.src = 'placeholder-road.png';
    bgRoad.onload = function () { dirty = true; };
    /* the car (car.js): its values as the drive or the panel gives them, and what its cluster is doing */
    var car = { rpm: 850, speed: 0, gear: 'P', belt: true, message: '', dist: 0, clock: '' };
    var boxes = false, away = false, mask = true, blank = {}, lastCar = 0;
    var panes = { panel: new GL.Pane('panel', 1920, 720), hud: new GL.Pane('hud', 800, 480) };
    var noGL = !panes.panel.gl || !panes.hud.gl;
    var gl2 = !noGL && panes.panel.gl2;
    var now = function () { return performance.now(); };

    /* ---------------- the connection ---------------- */
    function connect() {
        ws = new WebSocket('ws://' + location.host + '/dc');
        ws.binaryType = 'arraybuffer';
        ws.onmessage = function (e) { if (typeof e.data === 'string') onJson(JSON.parse(e.data)); else onPixels(e.data); };
        ws.onclose = function () { layers = {}; assets = {}; values = {}; fonts = {}; cutouts = {}; fxsrc = {}; shaderErrors = {}; Object.keys(panes).forEach(function (k) { Object.keys(panes[k].tex || {}).forEach(function (id) { panes[k].dropTex(id); }); }); showErrors(); dirty = true; setTimeout(connect, 1000); };
    }
    function send(m) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); }
    function paneOf(target) { return panes[target] && panes[target].gl ? panes[target] : null; }

    function onJson(m) {
        var e, pane, k;
        if (m.t === 'hello') {
            hello = m;
            if ($('centre').src !== m.centre) $('centre').src = m.centre;
        } else if (m.t === 'apps') {
            $('apps').textContent = '';
            var err = '';
            m.apps.forEach(function (a) {
                var s = document.createElement('span');
                var b = document.createElement('b'); b.textContent = a.id; s.appendChild(b);
                var st = document.createElement('span'); st.textContent = ' ' + a.status; st.className = a.status === 'running' ? 'running' : /exited|error/.test(a.status) ? 'bad' : '';
                s.appendChild(st);
                $('apps').appendChild(s);
                if (/exited|error/.test(a.status) && a.text) err += a.id + ': ' + a.text.slice(-600) + '\n';
            });
            $('err').textContent = err;
        } else if (m.t === 'layer') {
            var l = m.layer;
            e = layers[l.id];
            if (!e) e = layers[l.id] = { l: l, src: fxsrc[l.id] || null, uniforms: {}, binds: {}, links: {}, anims: {}, madeAt: now() };
            else e.l = l;
            if (l.kind === 'image' && (pane = paneOf(l.target))) pane.makeTex(l.id, l.iw, l.ih, { bpp: 4, sampling: l.sampling, wrap_u: 'clamp', wrap_v: 'clamp', anisotropy: 1 });
            dirty = true;
        } else if (m.t === 'effect') {
            fxsrc[m.id] = { fs: m.fs, vs: m.vs, version: m.version };
            if (layers[m.id]) layers[m.id].src = fxsrc[m.id];
            dirty = true;
        } else if (m.t === 'uniform') { if (layers[m.id]) layers[m.id].uniforms[m.name] = { type: m.type, v: m.v }; dirty = true; }
        else if (m.t === 'bind') { if (layers[m.id]) layers[m.id].binds[m.sampler] = m.asset; dirty = true; }
        else if (m.t === 'link') { if (layers[m.id]) { if (m.value) layers[m.id].links[m.name] = m.value; else delete layers[m.id].links[m.name]; } dirty = true; }
        else if (m.t === 'anim') {
            e = layers[m.id] || values[m.id];
            if (e) e.anims[m.anim.anim] = { a: m.anim, start: now() };
            dirty = true;
        } else if (m.t === 'stop') { e = layers[m.id] || values[m.id]; if (e) delete e.anims[m.anim]; dirty = true; }
        else if (m.t === 'asset') {
            assets[m.id] = m;
            if ((pane = paneOf(m.target))) pane.makeTex(m.id, m.w, m.h, m);
            dirty = true;
        } else if (m.t === 'value') { k = values[m.id]; values[m.id] = { id: m.id, type: m.type, width: m.width, v: m.v, anims: k ? k.anims : {} }; dirty = true; }
        else if (m.t === 'font') { fonts[m.id] = m; dirty = true; }
        else if (m.t === 'cutout') { k = m.client + '|' + m.target + '|' + m.id; if (m.w > 0 && m.h > 0) cutouts[k] = m; else delete cutouts[k]; dirty = true; }
        else if (m.t === 'drop') {
            delete layers[m.id]; delete assets[m.id]; delete values[m.id]; delete fonts[m.id]; delete fxsrc[m.id]; delete shaderErrors[m.id];
            Object.keys(panes).forEach(function (t) { panes[t].dropTex && panes[t].tex && panes[t].dropTex(m.id); });
            showErrors(); dirty = true;
        } else if (m.t === 'note') { notes.unshift(m); notes = notes.slice(0, 12); showErrors(); }
        else if (m.t === 'stats') showStats(m);
        else if (m.t === 'sim') { onSim(m); }
        else if (m.t === 'cond') showCond(m);
        else if (m.t === 'happened') { events.unshift(m); events = events.slice(0, 12); showEvents(); }
        else if (m.t === 'blank') { blank[m.target] = m.on; dirty = true; }
        else if (m.t === 'cluster') { away = !!m.away; if (away) boxes = false; $('restart').disabled = away; dirty = true; }
        else if (m.t === 'gate') { $('gmenu').className = 'dot' + (m.menu ? ' on' : ''); $('groll').className = 'dot' + (m.roll ? ' on' : ''); }
    }

    /* binary: u32 id length | id | u16 n | n x {u16 x, y, w, h} | pixels (RGBA, or one byte a pixel for an r8 asset; n 0: the whole) */
    function onPixels(buf) {
        var v = new DataView(buf), n = v.getUint32(0, true);
        var id = new TextDecoder().decode(new Uint8Array(buf, 4, n));
        var o = 4 + n, rn = v.getUint16(o, true); o += 2;
        var target = layers[id] ? layers[id].l.target : assets[id] ? assets[id].target : null, pane = target && paneOf(target);
        if (!pane || !pane.tex[id]) return;
        var rects = [];
        for (var i = 0; i < rn; i++, o += 8) rects.push({ x: v.getUint16(o, true), y: v.getUint16(o + 2, true), w: v.getUint16(o + 4, true), h: v.getUint16(o + 6, true) });
        pane.write(id, rects, new Uint8Array(buf, o));
        dirty = true;
    }

    /* ---------------- drawing ---------------- */
    function listOf(target) {
        var all = Object.keys(layers).map(function (k) { return layers[k].l; });
        return S.order(all, target).map(function (l) { return layers[l.id]; }).filter(function (e) { return e.l.kind !== 'effect' || e.src; });
    }
    function cutoutsOf(target) { return Object.keys(cutouts).map(function (k) { return cutouts[k]; }).filter(function (c) { return c.target === target; }); }
    function onShader(id, ok, log) {
        if (ok) delete shaderErrors[id]; else shaderErrors[id] = log;
        send({ t: 'shader', id: id, ok: ok, log: log || '' });
        showErrors();
    }
    function modelFor(target, bg, clip) {
        return { order: listOf(target), values: values, fonts: fonts, assets: assets, cutouts: cutoutsOf(target), bg: bg, clipBottom: clip, now: now(), onShader: onShader };
    }

    function drawGuides(g) {
        (hello && hello.guides || S.GUIDES).forEach(function (z) {
            g.save();
            g.fillStyle = z.id === 'bottom' ? 'rgba(255,40,60,0.30)' : 'rgba(255,190,30,0.30)';
            g.strokeStyle = z.id === 'bottom' ? 'rgba(255,60,80,0.95)' : 'rgba(255,200,40,0.95)';
            g.lineWidth = 2; g.setLineDash([10, 6]);
            g.fillRect(z.x, z.y, z.w, z.h); g.strokeRect(z.x + 1, z.y + 1, z.w - 2, z.h - 2);
            g.setLineDash([]); g.fillStyle = '#fff'; g.font = '16px system-ui, sans-serif'; g.textBaseline = 'top';
            var label = z.label, tx = Math.min(z.x + 8, 1920 - 330), ty = z.id === 'belt' ? z.y - 22 : z.y + 6;
            g.shadowColor = '#000'; g.shadowBlur = 4;
            g.fillText(label, z.id === 'belt' ? 560 : tx, ty);
            g.restore();
        });
    }

    function draw() {
        requestAnimationFrame(draw);
        if (!dirty && !moving) return;
        dirty = false;
        var any = false;
        /* the cluster: the car's own scene, our layers over it (blended as asked), then what the car paints on top */
        var g = $('cluster').getContext('2d'), v = Car.judge(Object.keys(layers).map(function (k) { return layers[k].l; }));
        if (v.gear && !boxes) { boxes = true; }
        carNote(v);
        g.clearRect(0, 0, 1920, 720);
        Car.drawStock(bgCluster.getContext('2d'), car);
        if (away) { g.fillStyle = '#000'; g.fillRect(0, 0, 1920, 720); }
        else if (panes.panel.gl) { var r = panes.panel.draw(modelFor('panel', bgCluster, 0)); any = any || r.moving; g.drawImage(panes.panel.canvas, 0, 0); }
        if (!away) Car.drawOver(g, car, boxes);
        if (mask) Car.drawMask(g);
        if (guidesOn) drawGuides(g);
        /* the HUD: drawn on black, then added to the road as light (black is clear); full strength only in the window */
        var h = $('hud').getContext('2d'), w = S.HUD_WINDOW;
        h.globalCompositeOperation = 'source-over'; h.globalAlpha = 1;
        h.clearRect(0, 0, 800, 480);
        if (bgRoad.complete && bgRoad.naturalWidth) h.drawImage(bgRoad, 0, 0);
        if (panes.hud.gl && !away && !blank.hud) {
            var r2 = panes.hud.draw(modelFor('hud', null, 0)); any = any || r2.moving;
            h.globalCompositeOperation = 'lighter';
            h.globalAlpha = 0.15; h.drawImage(panes.hud.canvas, 0, 0);
            h.save(); h.beginPath(); h.rect(w.x, w.y, w.w, w.h); h.clip(); h.globalAlpha = 0.85; h.drawImage(panes.hud.canvas, 0, 0); h.restore();
        }
        h.globalCompositeOperation = 'source-over'; h.globalAlpha = 1;
        h.setLineDash([6, 6]); h.strokeStyle = 'rgba(255,255,255,0.25)'; h.strokeRect(w.x + 0.5, w.y + 0.5, w.w - 1, w.h - 1); h.setLineDash([]);
        moving = any;
    }

    /* ---------------- how well the car behaves (conditions.js) ---------------- */
    var condName = '', condOld = false, events = [];
    function showCond(m) {
        condName = m.name; condOld = m.old;
        ['perfect', 'real', 'bad'].forEach(function (k) { $('c_' + k).className = k === m.name ? 'on' : ''; });
        $('old').checked = m.old; $('old').disabled = m.name === 'perfect';
        if (document.activeElement !== $('lag')) $('lag').value = m.lagMs;
        $('lagout').textContent = m.lagMs + ' ms';
        var t = $('figures'); t.textContent = '';
        m.figures.forEach(function (f) {
            var tr = document.createElement('tr');
            [f.label, Array.isArray(f.v) ? f.v.join(' to ') : f.v || 'never', f.from].forEach(function (x, i) { var td = document.createElement('td'); td.textContent = x; if (!i) td.className = 'long'; if (i === 2 && x !== 'measured' && x !== 'reported') td.style.color = 'var(--warn)'; tr.appendChild(td); });
            t.appendChild(tr);
        });
        $('figbox').hidden = m.name === 'perfect';
    }
    function showEvents() {
        var box = $('events'); box.textContent = '';
        events.forEach(function (e) { var d = document.createElement('div'); d.className = 'note'; d.textContent = new Date(e.at).toTimeString().slice(0, 8) + '  ' + e.text; box.appendChild(d); });
    }
    function setCond(name, old, lag) { var m = { t: 'cond', name: name, old: old }; if (lag !== undefined) m.lagMs = lag; send(m); }

    /* ---------------- the car's side ---------------- */
    function onSim(m) {
        var v = m.v || {}, t = now();
        if (lastCar) car.dist += car.speed / 3.6 * Math.min(0.5, (t - lastCar) / 1000);
        lastCar = t;
        ['rpm', 'speed', 'gear'].forEach(function (k) { if (v[k] !== undefined) car[k] = v[k]; });
        var d = new Date(), h = d.getHours();
        car.clock = (h % 12 || 12) + ':' + ('0' + d.getMinutes()).slice(-2) + (h < 12 ? ' am' : ' pm');
        if (m.mode === 'drive') SIG.forEach(function (s) { if (v[s[0]] !== undefined) { sig.v[s[0]] = v[s[0]]; $('sig_' + s[0]).value = v[s[0]]; $('out_' + s[0]).textContent = Math.round(v[s[0]] * 100) / 100; } });
        if (m.mode === 'drive' && v.gear) { sig.v.gear = v.gear; gs.value = v.gear; }
        if (m.mode !== sig.mode) { sig.mode = m.mode; modeButtons(); }
        dirty = true;
    }
    function carNote(v) {
        var s = away ? 'The cluster is restarting: dark, every layer waits.'
            : 'BMW\'s dials are under your layers.'
                + (boxes ? (v.gear ? ' BLACK BOXES: a layer covers the gear letter.' : ' The black boxes stay until the cluster redraws: open a door.') : '');
        if ($('carnote').textContent !== s) { $('carnote').textContent = s; $('carnote').className = 'small' + (boxes || away ? ' bad' : ''); }
    }

    /* ---------------- what the apps cost, and what went wrong ---------------- */
    var KB = function (n) { return (n / 1000).toFixed(n >= 100000 ? 0 : 1); };
    function showStats(m) {
        var t = $('costs'), rows = m.clients || [];
        t.textContent = '';
        var head = document.createElement('tr');
        ['app', 'msgs/s', 'KB/s', 'pixel KB/s', 'held', 'longest ms'].forEach(function (x) { var c = document.createElement('th'); c.textContent = x; head.appendChild(c); });
        t.appendChild(head);
        rows.forEach(function (c) {
            var tr = document.createElement('tr'), busy = c.avg10.bytesPerS > 20000 || c.avg10.msgsPerS > 60;
            if (busy) tr.className = 'busy';
            [c.name, c.msgsPerS, KB(c.bytesPerS), KB(c.pixelBytesPerS), c.held || 0, c.heldMaxMs || 0].forEach(function (x, i) {
                var td = document.createElement('td'); td.textContent = x; if (i === 0) td.className = 'name'; tr.appendChild(td);
            });
            t.appendChild(tr);
        });
        var cap = (m.budgetKBs || 5000);
        $('upload').textContent = 'Written to the display: ' + KB(m.upload || 0) + ' KB/s of ' + cap + ' KB/s (the cluster link, shared with the map).';
        $('upload').className = 'small' + ((m.upload || 0) > cap * 800 ? ' bad' : '');
        $('costnote').hidden = !rows.some(function (c) { return c.avg10.bytesPerS > 20000 || c.avg10.msgsPerS > 60; });
    }
    function showErrors() {
        var box = $('fxerr'), lines = [];
        Object.keys(shaderErrors).forEach(function (id) { lines.push({ level: 'error', text: id + ': ' + shaderErrors[id] }); });
        notes.forEach(function (n) { if (n.level !== 'error' || !shaderErrors[n.client + ':' + n.ref]) lines.push(n); });
        box.textContent = '';
        lines.slice(0, 14).forEach(function (n) {
            var d = document.createElement('div'); d.className = 'note ' + n.level;
            d.textContent = (n.client && n.level !== 'error' ? n.client + ': ' : '') + n.text;
            box.appendChild(d);
        });
        $('fxhead').hidden = !lines.length;
        var bad = Object.keys(shaderErrors).length;
        $('fxbanner').hidden = !bad;
        $('fxbanner').textContent = bad ? 'A SHADER DID NOT COMPILE (' + bad + '): on the car that layer would not draw. Details in the panel.' : '';
        if (noGL) { $('err').textContent = 'This browser gave no WebGL: effect layers cannot be drawn here.'; }
    }

    /* ---------------- the panel ---------------- */
    var SIG = [['rpm', 'Revs', 0, 8000, 50, 900], ['speed', 'km/h', 0, 300, 1, 0], ['coolant', 'Coolant', -20, 130, 1, 90], ['oil', 'Oil', -20, 150, 1, 95],
        ['torque', 'Torque', 0, 800, 5, 40], ['gLong', 'g long', -1.5, 1.5, 0.05, 0], ['gLat', 'g lat', -1.5, 1.5, 0.05, 0]];
    var sig = { mode: '', v: { gear: 'P' } };
    SIG.forEach(function (s) {
        sig.v[s[0]] = s[5];
        var lab = document.createElement('label'), name = document.createElement('span'), r = document.createElement('input'), out = document.createElement('output');
        name.textContent = s[1]; r.type = 'range'; r.min = s[2]; r.max = s[3]; r.step = s[4]; r.value = s[5]; out.textContent = s[5]; r.id = 'sig_' + s[0]; out.id = 'out_' + s[0];
        r.oninput = function () { sig.v[s[0]] = Number(r.value); out.textContent = r.value; manual(); };
        lab.appendChild(name); lab.appendChild(r); lab.appendChild(out); $('sig').appendChild(lab);
    });
    var gl = document.createElement('label'), gn = document.createElement('span'), gs = document.createElement('select');
    gn.textContent = 'Gear';
    ['P', 'R', 'N', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8'].forEach(function (x) { var o = document.createElement('option'); o.textContent = x; gs.appendChild(o); });
    gs.onchange = function () { sig.v.gear = gs.value; manual(); };
    gl.appendChild(gn); gl.appendChild(gs); gl.appendChild(document.createElement('span')); $('sig').appendChild(gl);
    function modeButtons() { ['drive', 'demo', 'manual'].forEach(function (k) { $(k).className = sig.mode === k ? 'on' : ''; }); }
    function manual() { sig.mode = 'manual'; modeButtons(); send({ t: 'sig', mode: 'manual', v: sig.v }); }
    $('manual').onclick = manual;
    ['drive', 'demo'].forEach(function (k) { $(k).onclick = function () { sig.mode = k; modeButtons(); send({ t: 'sig', mode: k, v: sig.v }); }; });

    Array.prototype.forEach.call(document.querySelectorAll('[data-w]'), function (b) { b.onclick = function () { send({ t: 'wheel', b: b.getAttribute('data-w') }); }; });
    var KEYS = { m: 'menu', M: 'menu', ArrowUp: 'up', ArrowDown: 'down', Enter: 'press' };
    document.addEventListener('keydown', function (e) {
        if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || !KEYS[e.key]) return;
        e.preventDefault(); send({ t: 'wheel', b: KEYS[e.key] });
    });
    var stockOn = false;
    $('stock').onclick = function () { stockOn = !stockOn; this.textContent = 'Stock pop-up on the HUD: ' + (stockOn ? 'on' : 'off'); this.className = stockOn ? 'on' : ''; send({ t: 'stock', target: 'hud', on: stockOn }); };

    ['perfect', 'real', 'bad'].forEach(function (k) { $('c_' + k).onclick = function () { setCond(k, $('old').checked); }; });
    $('old').onchange = function () { setCond(condName, this.checked, Number($('lag').value)); };
    $('lag').oninput = function () { $('lagout').textContent = this.value + ' ms'; };
    $('lag').onchange = function () { this.blur(); setCond(condName, condOld, Number(this.value)); };
    ['popup', 'blank', 'gap'].forEach(function (k) { $('do_' + k).onclick = function () { send({ t: 'do', what: k }); }; });

    /* the car's own doings */
    $('door').onclick = function () { boxes = false; dirty = true; };
    $('restart').onclick = function () { send({ t: 'restart' }); };
    $('belt').onchange = function () { car.belt = this.checked; dirty = true; };
    $('msg').onchange = function () { car.message = this.checked ? 'Hood open.' : ''; dirty = true; };
    $('mask').onchange = function () { mask = this.checked; dirty = true; };
    $('full').onclick = $('cluster').ondblclick = function () { if (document.fullscreenElement) document.exitFullscreen(); else $('cluster').requestFullscreen(); };

    /* the owner's car: areas a cluster theme must keep clear */
    function setGuides(on) { guidesOn = !!on; $('guides').checked = guidesOn; try { localStorage.setItem('dcGuides', guidesOn ? '1' : '0'); } catch (e) { /* private mode */ } dirty = true; }
    $('guides').onchange = function () { setGuides(this.checked); };
    try { setGuides(localStorage.getItem('dcGuides') === '1'); } catch (e) { setGuides(false); }
    $('webgl').textContent = noGL ? 'no WebGL' : gl2 ? 'WebGL2 (GLSL ES 1.00 and 3.00 shaders)' : 'WebGL1 (GLSL ES 1.00 shaders only: a #version 300 es shader is refused)';

    connect();
    requestAnimationFrame(draw);
    window.DcPage = { layers: function () { return layers; }, send: send, panes: panes, assets: function () { return assets; }, values: function () { return values; },
        shaderErrors: function () { return shaderErrors; }, car: function () { return { boxes: boxes, blank: !!blank.hud, cond: condName, away: away, v: car }; }, setMask: function (on) { mask = !!on; $('mask').checked = mask; dirty = true; }, setGuides: setGuides, gl2: gl2 };
})();
