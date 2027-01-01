'use strict';
/**
 * palette.js - the colours HUD takes on while the Cluster app shows a theme (its cluster.theme.json).
 *
 * low / high: the rev bar from its left end to the yellow zone; off: the empty part; edge: its leading end, with a
 * glow behind it; card: the song's and the gear's tile; accent: the song's line and time. The yellow and red zones,
 * the red gear and the blink are the shift warning and stay the same in every theme.
 */
const PALETTES = {
    space: { low: '#2b5cff', high: '#8fe3ff', off: '#16203a', edge: '#ffffff', card: '#0e1628', accent: '#59ccff', gear: '#d6f2ff' },
    volcano: { low: '#8c2a06', high: '#ff8a24', off: '#2c1810', edge: '#fff0c8', card: '#1f120c', accent: '#ff7d1e', gear: '#ffe6b8' },
    deep: { low: '#0b6f8a', high: '#3ff0dc', off: '#0e2630', edge: '#e8fffb', card: '#0a1a20', accent: '#22e0d0', gear: '#c8fff6' },
    storm: { low: '#4a3fb8', high: '#9db8ff', off: '#1c1e34', edge: '#ffffff', card: '#131524', accent: '#8f8cff', gear: '#dbe4ff' },
    aurora: { low: '#1c6e9a', high: '#3cff9e', off: '#10282a', edge: '#eafff2', card: '#0c1c1c', accent: '#2cf08c', gear: '#ccffe0' },
    sound: { low: '#1f7cff', high: '#35f0d0', off: '#122430', edge: '#ffffff', card: '#0d1820', accent: '#26d9ff', gear: '#c8fff0' },
    steam: { low: '#6e4416', high: '#e6b060', off: '#2a2016', edge: '#fff2d0', card: '#1c150e', accent: '#d69a4a', gear: '#ffdfa0' },
};
Object.keys(PALETTES).forEach((k) => { PALETTES[k].id = k; });

const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.substr(i, 2), 16) / 255);

/** Which palette is on. read() returns the cluster's file or null; one missed look does not change the colours. */
const MISSES = 4;
class Follow {
    constructor(read) { this.read = read; this.now = null; this.missed = 0; }
    look() {
        const o = this.read();
        if (o) { this.missed = 0; this.now = o.on === true && o.hud === true && Object.prototype.hasOwnProperty.call(PALETTES, o.theme) ? PALETTES[o.theme] : null; }
        else if (++this.missed >= MISSES) this.now = null;
        return this.now;
    }
}
module.exports = { PALETTES: PALETTES, Follow: Follow, rgb: rgb };
