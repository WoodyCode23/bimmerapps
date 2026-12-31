'use strict';
/* pack_component.js: every file of a tool arrives in the package byte for byte (text with LF), and its sha256 is the packed file's. */
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto'), assert = require('assert');
const { execFileSync } = require('child_process');
const root = path.join(__dirname, '..'), out = fs.mkdtempSync(path.join(os.tmpdir(), 'packtest-'));
try {
    fs.readdirSync(path.join(root, 'components')).filter((id) => fs.existsSync(path.join(root, 'components', id, 'component.json'))).forEach((id) => {
        const src = path.join(root, 'components', id), c = JSON.parse(fs.readFileSync(path.join(src, 'component.json'), 'utf8'));
        execFileSync('node', [path.join(__dirname, 'pack_component.js'), src, out]);
        const dir = path.join(out, id); fs.mkdirSync(dir);
        execFileSync('tar', ['xzf', '../' + id + '@' + c.version + '.tgz'], { cwd: dir });
        const packed = JSON.parse(fs.readFileSync(path.join(dir, 'component.json'), 'utf8'));
        (packed.files || []).forEach((f) => {
            const a = fs.readFileSync(path.join(src, f.path)), b = fs.readFileSync(path.join(dir, 'files', f.path));
            assert(a.includes(0) ? a.equals(b) : a.toString().replace(/\r\n/g, '\n') === b.toString(), id + '/' + f.path + ' changed in the package');
            assert.strictEqual(f.sha256, crypto.createHash('sha256').update(b).digest('hex'), f.path);
        });
        console.log('ok ' + id + ': ' + (packed.files || []).length + ' files');
    });
    console.log('all ok');
} finally { fs.rmSync(out, { recursive: true, force: true }); }
