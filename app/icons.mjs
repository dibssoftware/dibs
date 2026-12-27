// Turns icons/*.svg into what the apps and the page draw:
//   app/Icons.xcassets   a symbol per icon, which grows with the text beside it as Apple's do: Image(.check)
//   web/icons.svg        the page's, only the ones it uses
// Run it after changing icons/ or which ones the page uses: node app/icons.mjs   (test/icons.test.mjs checks it was)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'icons');

// A sign beside words is smaller than a picture: at one size a chevron would shout over its row.
const SMALL = { 'chevron-down': 0.6, 'chevron-up': 0.6, 'chevron-left': 0.66, 'chevron-right': 0.66, check: 0.8, close: 0.76, plus: 0.82, minus: 0.82, more: 0.9 };

// ----- paths: M, L, C and Z, all absolute -----

function contours(d) {
  const out = [];
  let cur = null, at = null;
  for (const [, op, rest] of d.matchAll(/([MLHVCZ])([^MLHVCZ]*)/g)) {
    const n = (rest.match(/-?\d*\.?\d+(?:e-?\d+)?/g) || []).map(Number);
    if (op === 'Z') continue;
    if (op === 'M') { cur = { start: n.slice(0, 2), segs: [] }; out.push(cur); at = cur.start; for (let i = 2; i < n.length; i += 2) cur.segs.push([at = n.slice(i, i + 2)]); }
    else if (op === 'L') for (let i = 0; i < n.length; i += 2) cur.segs.push([at = n.slice(i, i + 2)]);
    else if (op === 'H') for (const x of n) cur.segs.push([at = [x, at[1]]]);
    else if (op === 'V') for (const y of n) cur.segs.push([at = [at[0], y]]);
    else for (let i = 0; i < n.length; i += 6) { cur.segs.push([n.slice(i, i + 2), n.slice(i + 2, i + 4), at = n.slice(i + 4, i + 6)]); }
  }
  if (/[a-z]/.test(d)) throw new Error('a path with relative commands');
  return out;
}
function points(c) {
  const p = [c.start];
  for (const s of c.segs) {
    const a = p.at(-1);
    if (s.length === 1) p.push(s[0]);
    else for (let k = 1; k <= 12; k++) { const t = k / 12, u = 1 - t; p.push([0, 1].map(i => u ** 3 * a[i] + 3 * u * u * t * s[0][i] + 3 * u * t * t * s[1][i] + t ** 3 * s[2][i])); }
  }
  return p;
}
const area = p => p.reduce((a, [x, y], i) => { const [u, v] = p[(i + 1) % p.length]; return a + x * v - u * y; }, 0) / 2;
const inside = ([x, y], p) => { let c = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) if ((p[i][1] > y) !== (p[j][1] > y) && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) c = !c; return c; };
function reversed(c) {
  const ends = [c.start, ...c.segs.map(s => s.at(-1))];
  return { start: ends.at(-1), segs: c.segs.map((s, i) => (s.length === 1 ? [ends[i]] : [s[1], s[0], ends[i]])).reverse() };
}
// The drawings cut holes with the even-odd rule. A symbol is filled by direction, so every hole has to run the
// other way round from the shape it's in.
function wound(cs) {
  const ps = cs.map(points);
  return cs.map((c, i) => { const deep = ps.filter((p, j) => j !== i && inside(ps[i][0], p)).length; return (area(ps[i]) > 0) === (deep % 2 === 0) ? c : reversed(c); });
}
const num = x => String(Math.round(x * 100) / 100);
const write = (cs, f = p => p) => cs.map(c => `M${f(c.start).map(num).join(' ')}${c.segs.map(s => (s.length === 1 ? 'L' : 'C') + s.map(p => f(p).map(num).join(' ')).join(' ')).join('')}Z`).join('');

function load(file) {
  const svg = fs.readFileSync(path.join(SRC, file), 'utf8');
  if (!/viewBox="0 0 1000 1000"/.test(svg) || /<(?!\/?(svg|path|title)\b)[a-z]|stroke=|transform=/i.test(svg.replace(/<\?xml[^>]*>/, ''))) throw new Error(`icons/${file} isn't one filled path on a 1000 by 1000 square`);
  const cs = wound([...svg.matchAll(/\sd="([^"]+)"/g)].flatMap(m => contours(m[1])));
  const all = cs.flatMap(points), xs = all.map(p => p[0]), ys = all.map(p => p[1]);
  return { name: file.slice(0, -4), cs, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
}

// ----- Apple's symbol template: three sizes, one weight (they're drawn heavy) -----

// For type of 100 points: the letters are 70.459 high, and a square symbol is about this wide at each size.
const CAP = 70.459, SIZES = { S: [696, 0.084], M: [1126, 0.106], L: [1556, 0.135] }, SIDE = 8;
function symbol({ name, cs, box }) {
  const lines = [], shapes = [];
  let x0 = 600;
  for (const [size, [base, k0]] of Object.entries(SIZES)) {
    const k = k0 * (SMALL[name] || 1), w = (box[2] - box[0]) * k, mid = base - CAP / 2;
    lines.push(`<line id="Baseline-${size}" style="fill:none;stroke:#27AAE1;opacity:1;stroke-width:0.5;" x1="263" x2="3036" y1="${base}" y2="${base}"/>`,
      `<line id="Capline-${size}" style="fill:none;stroke:#27AAE1;opacity:1;stroke-width:0.5;" x1="263" x2="3036" y1="${num(base - CAP)}" y2="${num(base - CAP)}"/>`,
      ...[['left', x0], ['right', x0 + w + 2 * SIDE]].map(([side, x]) => `<line id="${side}-margin-Regular-${size}" style="fill:none;stroke:#00AEEF;stroke-width:0.5;opacity:1.0;" x1="${num(x)}" x2="${num(x)}" y1="${num(base - CAP - 24.3)}" y2="${num(base + 24.3)}"/>`));
    shapes.push(`<g id="Regular-${size}"><path class="monochrome-0 multicolor-0:tintColor hierarchical-0:primary" d="${write(cs, ([x, y]) => [x0 + SIDE + (x - box[0]) * k, mid + (y - 500) * k])}"/></g>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">
<svg version="1.1" xmlns="http://www.w3.org/2000/svg" width="3300" height="2200">
<g id="Notes"><rect height="2200" id="artboard" style="fill:white;opacity:1" width="3300" x="0" y="0"/><text id="template-version" style="stroke:none;fill:black;font-family:sans-serif;font-size:13;text-anchor:end;" transform="matrix(1 0 0 1 3036 1933)">Template v.3.0</text></g>
<g id="Guides">
${lines.join('\n')}
</g>
<g id="Symbols">
${shapes.join('\n')}
</g>
</svg>
`;
}

// The names web/index.html and web/app.js use: href="/web/icons.svg#x", icon('x') and the lists they're picked from.
function onPage(names) {
  const page = ['index.html', 'app.js', 'threads.js'].map(f => fs.readFileSync(path.join(ROOT, 'web', f), 'utf8')).join('\n');
  const used = new Set([...page.matchAll(/icons\.svg#([a-z-]+)/g)].map(m => m[1]));
  const pick = text => { for (const [, n] of text.matchAll(/(?:[(?:]|\|\|)\s*'([a-z][a-z-]*)'/g)) used.add(n); };
  for (const m of page.matchAll(/\bicon\(/g)) { let d = 0, k = m.index + 4; do d += (page[k] === '(') - (page[k] === ')'); while (d && ++k < page.length); pick(page.slice(m.index, k)); }
  for (const [list] of page.matchAll(/const \w+Icon = [^\n]*/g)) pick(list);
  const missing = [...used].filter(n => !names.includes(n));
  if (missing.length) throw new Error(`the page uses ${missing.join(', ')}, which icons/ doesn't have`);
  return used;
}

// Every file it writes: path from the repo's root -> text.
export function files() {
  const icons = fs.readdirSync(SRC).filter(f => f.endsWith('.svg')).sort().map(load), out = new Map(), json = o => `${JSON.stringify(o, null, 2)}\n`;
  const info = { author: 'xcode', version: 1 };
  out.set('app/Icons.xcassets/Contents.json', json({ info }));
  for (const i of icons) {
    out.set(`app/Icons.xcassets/${i.name}.symbolset/Contents.json`, json({ info, symbols: [{ filename: `${i.name}.svg`, idiom: 'universal' }] }));
    out.set(`app/Icons.xcassets/${i.name}.symbolset/${i.name}.svg`, symbol(i));
  }
  const used = onPage(icons.map(i => i.name));
  out.set('web/icons.svg', `<svg xmlns="http://www.w3.org/2000/svg">\n${icons.filter(i => used.has(i.name)).map(i => `<symbol id="${i.name}" viewBox="0 0 1000 1000"><path d="${write(i.cs)}"/></symbol>`).join('\n')}\n</svg>\n`);
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  fs.rmSync(path.join(ROOT, 'app/Icons.xcassets'), { recursive: true, force: true });
  const all = files();
  for (const [f, text] of all) { fs.mkdirSync(path.dirname(path.join(ROOT, f)), { recursive: true }); fs.writeFileSync(path.join(ROOT, f), text); }
  console.log(`${all.size} files`);
}
