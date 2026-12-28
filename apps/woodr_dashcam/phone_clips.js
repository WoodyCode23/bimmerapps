'use strict';
/**
 * phone_clips.js - which clips the phone page lists, and the one safe way from a clip's name to its files.
 *
 * Clips live in folders named like BMW's own event clips, "dd.mm.yyyy_HH_MM_ss_Event" (or _Crash), in up to three
 * places: the clip keeper's folder and the stock recorder's folder (both on the car) and DriveRecorder/ on a USB
 * stick. Each folder holds one .ts, a .jpg and a Metadata.json. Metadata.json holds the car's VIN and GPS track:
 * this module never opens it.
 *
 *   list(roots, highlights) -> [clip, ...] newest first, one entry per clip name
 *       clip = { name, at (ms, as the folder's name says), seconds (or null), bytes (the .ts), hasThumb,
 *                highlight, where: ['car', 'usb'] }
 *   find(roots, name, kind) -> { path, bytes, root } | null   kind: 'ts' | 'jpg'
 *
 * roots: [{ id: 'car' | 'usb', dir }], earlier ones preferred when a clip is in several. The browser only ever
 * supplies a clip name, matched against NAME below: never a path. Files are found by listing the clip's own
 * folder and must be plain files (a symlink is skipped) whose real path is still inside the root's real path.
 *
 * No kit imports. Node 8 safe.
 */
const fs = require('fs');
const path = require('path');

const NAME = /^(\d{2})\.(\d{2})\.(\d{4})_(\d{2})_(\d{2})_(\d{2})_(Event|Crash)$/;

function parseName(name) {
    const m = NAME.exec(String(name));
    if (!m) return null;
    const d = new Date(+m[3], +m[2] - 1, +m[1], +m[4], +m[5], +m[6]);
    if (isNaN(d.getTime()) || d.getDate() !== +m[1]) return null;
    return { at: d.getTime(), kind: m[7], y: m[3], mo: m[2], d: m[1], h: m[4], mi: m[5], s: m[6] };
}

function realIn(root, file) {
    try {
        const r = fs.realpathSync(root), f = fs.realpathSync(file);
        return f.indexOf(r + path.sep) === 0;
    } catch (e) { return false; }
}

/** the clip's own file of this kind, or null: a plain file, not a link, inside the root */
function pick(root, name, kind) {
    const dir = path.join(root, name);
    let files;
    try { if (!fs.lstatSync(dir).isDirectory()) return null; files = fs.readdirSync(dir).sort(); } catch (e) { return null; }
    const want = kind === 'ts' ? /\.ts$/i : /\.jpe?g$/i;
    for (let i = 0; i < files.length; i++) {
        if (!want.test(files[i])) continue;
        const f = path.join(dir, files[i]);
        try {
            const st = fs.lstatSync(f);
            if (!st.isFile() || st.size <= 0) continue;
            if (!realIn(root, f)) continue;
            return { path: f, bytes: st.size, file: files[i], mtime: st.mtime.getTime() };
        } catch (e) { /* gone */ }
    }
    return null;
}

function list(roots, highlights) {
    const hl = highlights || {}, by = {};
    (roots || []).forEach((r) => {
        let names;
        try { names = fs.readdirSync(r.dir); } catch (e) { return; }
        names.forEach((name) => {
            const p = parseName(name);
            if (!p) return;
            const ts = pick(r.dir, name, 'ts');
            if (!ts) return;                                    /* half written, or not a clip */
            let c = by[name];
            if (!c) {
                const sec = /\((\d{1,4})sec\)/.exec(ts.file);
                c = by[name] = { name: name, at: p.at, kind: p.kind, seconds: sec ? +sec[1] : null, bytes: ts.bytes,
                    hasThumb: !!pick(r.dir, name, 'jpg'), highlight: !!hl[name], where: [] };
            } else if (!c.hasThumb) c.hasThumb = !!pick(r.dir, name, 'jpg');
            if (c.where.indexOf(r.id) < 0) c.where.push(r.id);
        });
    });
    return Object.keys(by).map((k) => by[k]).sort((a, b) => (b.at - a.at) || (a.name < b.name ? 1 : -1));
}

function find(roots, name, kind) {
    if (!NAME.test(String(name)) || (kind !== 'ts' && kind !== 'jpg')) return null;
    const rs = roots || [];
    for (let i = 0; i < rs.length; i++) {
        const f = pick(rs[i].dir, name, kind);
        if (f) return { path: f.path, bytes: f.bytes, mtime: f.mtime, root: rs[i].id, file: f.file };
    }
    return null;
}

/** "Dashcam 2026-12-18 14-30-05.mp4": a name a phone is happy to save, from the folder's own date and time */
function fileName(name) {
    const p = parseName(name);
    if (!p) return 'Dashcam.mp4';
    return 'Dashcam ' + p.y + '-' + p.mo + '-' + p.d + ' ' + p.h + '-' + p.mi + '-' + p.s + (p.kind === 'Crash' ? ' crash' : '') + '.mp4';
}

module.exports = { list: list, find: find, fileName: fileName, parseName: parseName, NAME: NAME };
