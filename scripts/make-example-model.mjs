// Writes the neutral example model in examples/phone-stand: three boxes as ASCII STL plus model.json.
// Run: node scripts/make-example-model.mjs
import fs from 'node:fs';
import path from 'node:path';

const out = path.resolve(import.meta.dirname, '..', 'examples', 'phone-stand');

/** Box corners from size [x, y, z], rotated about X by `tilt` degrees around `pivot`, then moved by `at`. */
function box([sx, sy, sz], at = [0, 0, 0], tilt = 0, pivot = [0, 0, 0]) {
  const t = (tilt * Math.PI) / 180;
  const corner = (i) => {
    const p = [(i & 1) * sx, ((i >> 1) & 1) * sy, ((i >> 2) & 1) * sz].map((v, k) => v - pivot[k]);
    const y = p[1] * Math.cos(t) - p[2] * Math.sin(t);
    const z = p[1] * Math.sin(t) + p[2] * Math.cos(t);
    return [p[0] + pivot[0] + at[0], y + pivot[1] + at[1], z + pivot[2] + at[2]];
  };
  const v = Array.from({ length: 8 }, (_, i) => corner(i));
  // Outward-facing quads by corner index (bit 0 = x, bit 1 = y, bit 2 = z).
  const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  return quads.flatMap(([a, b, c, d]) => [[v[a], v[b], v[c]], [v[a], v[c], v[d]]]);
}

function stl(name, triangles) {
  const fmt = (p) => p.map((n) => n.toFixed(4)).join(' ');
  const lines = [`solid ${name}`];
  for (const [a, b, c] of triangles) {
    const u = b.map((n, i) => n - a[i]), w = c.map((n, i) => n - a[i]);
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const len = Math.hypot(...n) || 1;
    lines.push(`  facet normal ${fmt(n.map((x) => x / len))}`, '    outer loop',
      ...[a, b, c].map((p) => `      vertex ${fmt(p)}`), '    endloop', '  endfacet');
  }
  lines.push(`endsolid ${name}`);
  return lines.join('\n') + '\n';
}

const parts = [
  { id: 'base', name: 'Base plate', color: '#658497', triangles: box([80, 70, 4]) },
  { id: 'back', name: 'Back rest', color: '#3b9189', triangles: box([80, 4, 90], [0, 40, 4], -20) },
  { id: 'lip', name: 'Front lip', color: '#df813a', triangles: box([80, 6, 10], [0, 8, 4]) },
];

fs.mkdirSync(out, { recursive: true });
for (const part of parts) fs.writeFileSync(path.join(out, `${part.id}.stl`), stl(part.id, part.triangles));
const manifest = {
  id: 'phone-stand',
  projectId: 'scratch',
  title: 'Phone stand',
  description: 'Three-part example. Tap Add pin, then tap a surface to leave a note for your agent.',
  units: 'mm',
  up: 'Z',
  source: '../../scripts/make-example-model.mjs',
  parts: parts.map(({ id, name, color }) => ({ id, name, color, file: `${id}.stl` })),
};
fs.writeFileSync(path.join(out, 'model.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`Wrote ${parts.length} parts to ${out}`);
