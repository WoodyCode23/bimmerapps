'use strict';
/**
 * testcard.js - test cards for the HUD and the instrument cluster, drawn through the cluster renderer, to compare the
 * Design Center with the car (calibration). Node 8 compatible: the same script runs on this computer against the
 * Design Center's stand-in and, at a calibration session, on the head unit against the real renderer.
 *
 *   node tools/design-center/testcard.js [socket]      (no socket: the renderer's own path on the car)
 *
 * On each target: a 50 px grid with its coordinates, eight colour bars (white, 50 % grey, red, green, blue, yellow,
 * cyan, magenta) and text at 12, 16, 24 and 36 px. Moving bars show the update rate: on the HUD at 10, 20 and 30
 * updates a second, on the cluster at 30. Ctrl+C ends it; its layers go with the connection.
 */
const path = require('path');
const { Canvas } = require(path.join(__dirname, '..', '..', 'kit', 'runtime', 'canvas'));
const { ClusterRender } = require(path.join(__dirname, '..', '..', 'apps', 'woodr_hud', 'cluster_render_client.js'));

const BARS = [['#ffffff', 'white'], ['#808080', 'grey 50'], ['#ff0000', 'red'], ['#00ff00', 'green'], ['#0000ff', 'blue'], ['#ffff00', 'yellow'], ['#00ffff', 'cyan'], ['#ff00ff', 'magenta']];
const HUD = { w: 800, h: 480, win: { x: 120, y: 100, w: 570, h: 278 } };
const PANEL = { w: 1920, h: 720 };

/** a card w x h: grid, coordinates, colour bars in `area`, text sizes */
function card(w, h, area, name) {
    const cv = new Canvas(w, h).clear('#000000');
    for (let x = 0; x <= w; x += 50) cv.fillRect(Math.min(x, w - 1), 0, 1, h, x % 100 ? '#202020' : '#404040');
    for (let y = 0; y <= h; y += 50) cv.fillRect(0, Math.min(y, h - 1), w, 1, y % 100 ? '#202020' : '#404040');
    for (let x = 0; x < w; x += 100) for (let y = 0; y < h; y += 100) cv.text(x + ',' + y, x + 3, y + 13, 11, '#707070');
    const bw = Math.floor(area.w / BARS.length);
    BARS.forEach((b, i) => {
        cv.fillRect(area.x + i * bw, area.y, bw - 2, 40, b[0]);
        cv.text(b[1], area.x + i * bw + 2, area.y + 54, 11, '#c0c0c0');
    });
    let ty = area.y + 80;
    [12, 16, 24, 36].forEach((s) => { cv.text(name + ' ' + s + ' px  0123456789 ABCabc', area.x, ty + s, s, '#ffffff'); ty += s + 10; });
    cv.fillRect(area.x, area.y - 6, area.w, 2, '#ff1f3d');            /* the area's edges: where calibration measures */
    return Buffer.from(cv.d.buffer || cv.d);
}

/** a moving bar layer: a white block crossing a dark strip, one step per update */
function bar(cr, target, x, y, w, fps) {
    const h = 12, ref = cr.image({ target: target, klass: 'overlay', z: 10, x: x, y: y, w: w, h: h, iw: w, ih: h, fps: fps, sampling: 'nearest' });
    let pos = 0;
    const draw = () => {
        const cv = new Canvas(w, h).clear('#101010');
        cv.fillRect(pos, 0, 20, h, '#ffffff');
        cv.text(fps + '/s', 2, 10, 10, '#808080');
        cr.pixels(ref, null, Buffer.from(cv.d.buffer || cv.d));
        pos = (pos + 8) % (w - 20);
    };
    /* paced against the clock, not by setInterval: timers on Windows fire in ~16 ms steps, so a 50 ms interval gives
     * 16 a second. Each update is due at start + k / fps, whatever the last one's delay. */
    const t0 = Date.now(), step = 1000 / fps;
    let k = 0, timer = null;
    const next = () => { draw(); k++; timer.t = setTimeout(next, Math.max(0, t0 + k * step - Date.now())); };
    timer = { t: null };
    next();
    return timer;
}

function main() {
    const cr = new ClusterRender('testcard', process.argv[2] || undefined);
    const timers = [];
    cr.on('ready', () => {
        timers.splice(0).forEach((t) => clearTimeout(t.t));
        const w = HUD.win;
        const hud = cr.image({ target: 'hud', klass: 'content', z: 0, x: 0, y: 0, w: HUD.w, h: HUD.h, iw: HUD.w, ih: HUD.h, sampling: 'nearest' });
        cr.pixels(hud, null, card(HUD.w, HUD.h, { x: w.x + 10, y: w.y + 16, w: w.w - 20 }, 'HUD'));
        const panel = cr.image({ target: 'panel', klass: 'content', z: 0, x: 0, y: 0, w: PANEL.w, h: PANEL.h, iw: PANEL.w, ih: PANEL.h, sampling: 'nearest' });
        cr.pixels(panel, null, card(PANEL.w, PANEL.h, { x: 560, y: 120, w: 800 }, 'Cluster'));
        [10, 20, 30].forEach((fps, i) => timers.push(bar(cr, 'hud', w.x + 10, w.y + w.h - 60 + i * 16, w.w - 20, fps)));
        timers.push(bar(cr, 'panel', 560, 560, 800, 30));
        console.log('testcard: drawing on hud and panel');
    });
    cr.on('refused', (op, ref, reason) => console.log('testcard: refused ' + op + ' ' + ref + ': ' + reason));
    cr.on('disconnected', () => console.log('testcard: renderer gone, waiting'));
    cr.connect();
    process.on('SIGINT', () => { cr.close(); process.exit(0); });
}

main();
