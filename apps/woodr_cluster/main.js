'use strict';
/**
 * Cluster - a starter custom instrument cluster. Copy this app to design your own (see theme.js and
 * tools/design-center/README.md).
 *
 * OFF BY DEFAULT: it draws nothing until its one setting, "Show my cluster", is on. Then it puts a few shader layers
 * on the cluster's panel (theme.js) and the renderer turns the needles itself: one small message per new value,
 * no pixels uploaded; only a moving background gets one small number about 30 times a second. Switching the setting off takes every layer down.
 *
 * Read-only: it reads the engine speed, the car's speed and the gear, and sends nothing to the car.
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const Car = require('./kit/car');
const { Theme } = require('./theme');
const { SpaceTheme } = require('./theme_space');
const { LOOKS } = require('./looks');
const { Canvas } = require('./kit/canvas');
const { Trace } = require('./trace');
const { Demo } = require('./demo');

let ClusterRender = null;
try { ClusterRender = require('./kit/cluster_render_client').ClusterRender; } catch (e) { /* reported when the setting is turned on */ }

const W = 1600, H = 520;

/** what the app does with or without its screen (autostart): reads the car, draws the cluster while the setting is on */
async function background(bg) {
    const car = new Car({ log: bg.log, spec: bg.spec, settings: bg.settings, signals: bg.signals }, ['rpm', 'speed', 'gear'], {});
    const o = { ClusterRender, Canvas, log: bg.log, name: 'woodr_cluster', unit: () => bg.settings.get('speedUnit'), open: () => bg.settings.get('open') !== false };
    const themes = { space: new SpaceTheme(o), starter: new Theme(o) };
    Object.keys(LOOKS).forEach((k) => { themes[k] = new SpaceTheme(o, LOOKS[k]); });
    const bgm = { car, theme: themes.space };
    /* one theme at a time: the other's layers come down first */
    const apply = () => {
        const want = themes[bg.settings.get('theme')] || themes.space;
        if (want !== bgm.theme) { bgm.theme.show(false); bgm.theme = want; }
        bgm.theme.show(bg.settings.get('show') === true);
    };
    const trace = new Trace(bg.dataDir, bg.log);
    let filming = false;
    const demo = new Demo({ on: () => bg.settings.get('demo') === true && bgm.theme.on, off: () => { bg.settings.set('demo', false); bg.log.info('cluster: demo off'); }, draw: (d) => bgm.theme.sample(d) });
    const demoTimer = setInterval(() => { filming = demo.tick(Date.now()); }, 100);
    if (demoTimer.unref) demoTimer.unref();
    bg.settings.set('demo', false);                       /* never on by itself after a start */
    car.onSample((d) => { demo.real(d, Date.now()); if (!filming || !demo.parked) bgm.theme.sample(d); trace.sample(d); }, () => {});
    bg.settings.onChange((k) => { if (k === 'show' || k === 'theme') apply(); else if ((k === 'speedUnit' || k === 'open') && bgm.theme.on) { bgm.theme.show(false); apply(); } });
    apply();
    process.on('exit', () => bgm.theme.show(false));
    return bgm;
}

mgu.run({
    background,
    async start(ctx) {
        const { ui, settings } = ctx;
        const bgm = ctx.background || await background(ctx);
        async function render() {
            const t = ctx.theme();
            const cv = ctx.canvas(W, H).clear(t.bg);
            G.panel(cv, t, 24, 44, 1552, 468, 'Cluster');
            const on = settings.get('show') === true, i = bgm.theme.info();
            const rows = on
                ? ['Your cluster is on: ' + i.layers + ' layers, ' + i.shaders + ' shaders, no pictures sent while driving.',
                    'The needles are turned by the cluster itself: one small message when a value changes.']
                : ['Your cluster is off. Nothing is drawn on the cluster.',
                    'Turn on "Show my cluster" in Settings to draw it: two dials with needles, the speed and the gear.'];
            rows.forEach((l, k) => cv.text(l, 48, 112 + k * 36, 22, k === 0 ? t.text : t.dim));
            cv.text('It stays above the car\'s bottom strip, which holds the gear letter and the warning lamps.', 48, 220, 20, t.dim);
            cv.text('Copy apps/woodr_cluster and change theme.js to design your own.', 48, 252, 20, t.dim);
            G.frame(cv, t, ['Cluster'], 0, []);
            await ui.image('MAIN_GFX', cv);
        }
        settings.onChange(() => render().catch(() => {}));
        ctx.loop('MAIN', 1, render);
        render().catch((e) => ctx.log.warn('first render: ' + e));
    },
});
