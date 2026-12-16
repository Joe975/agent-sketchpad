// Pure pin-selection hit test (no THREE / DOM, so it unit-tests in plain Node).
//
// The selectable zone for an annotation is ONLY its anchor dot - a world-space
// sphere sitting on the surface point. NOT the leader line and NOT the floating
// number sprite: those used to be raycast targets too, and because the leader has
// THREE's default 1-unit line threshold and the sprite is a quad offset up the
// leader, the effective pick zone ballooned far past the visible dot and blocked
// placing annotations close together (part-viewer feedback 2026-07-04).
//
// Ray-sphere intersection against each dot; the nearest hit along the ray wins.

// ray:     { origin: {x,y,z}, direction: {x,y,z} }  (direction need not be unit)
// anchors: [ { annId, pos: {x,y,z}, r } ]
// returns the annId of the nearest dot the ray passes through, or null.
export function pickPinByRay(ray, anchors) {
  if (!anchors || !anchors.length) return null;
  const ox = ray.origin.x, oy = ray.origin.y, oz = ray.origin.z;
  let dx = ray.direction.x, dy = ray.direction.y, dz = ray.direction.z;
  const dl = Math.hypot(dx, dy, dz) || 1;
  dx /= dl; dy /= dl; dz /= dl;

  let best = null, bestT = Infinity;
  for (const a of anchors) {
    const cx = a.pos.x - ox, cy = a.pos.y - oy, cz = a.pos.z - oz;
    const tca = cx * dx + cy * dy + cz * dz;      // center projected onto the ray
    const c2 = cx * cx + cy * cy + cz * cz;
    const d2 = c2 - tca * tca;                     // squared distance center->ray
    const r2 = a.r * a.r;
    if (d2 > r2) continue;                         // ray misses this dot
    const thc = Math.sqrt(r2 - d2);
    const tNear = tca - thc;
    const t = tNear >= 0 ? tNear : tca + thc;      // origin inside dot -> far root
    if (t < 0) continue;                           // dot is entirely behind the origin
    if (t < bestT) { bestT = t; best = a.annId; }
  }
  return best;
}
