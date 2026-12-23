import * as THREE from 'three';

/**
 * Smooth modelling with signed distance fields: a shape is a function giving
 * the distance to its surface, shapes melt into each other with `blend`, and
 * `surface` turns the result into a mesh whose normals come from the field
 * itself, so curves stay perfectly smooth at any size.
 */
export type Field = (x: number, y: number, z: number) => number;
export type V3 = [number, number, number];

export function ellipsoid(c: V3, r: V3): Field {
  const [cx, cy, cz] = c;
  const [rx, ry, rz] = r;
  return (x, y, z) => {
    const px = x - cx, py = y - cy, pz = z - cz;
    const k0 = Math.hypot(px / rx, py / ry, pz / rz);
    const k1 = Math.hypot(px / (rx * rx), py / (ry * ry), pz / (rz * rz));
    return k1 < 1e-9 ? -Math.min(rx, ry, rz) : (k0 * (k0 - 1)) / k1;
  };
}

/** A limb: a capsule whose radius changes evenly from `ra` at `a` to `rb` at `b`. */
export function limb(a: V3, b: V3, ra: number, rb: number): Field {
  const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2];
  const len2 = bx * bx + by * by + bz * bz;
  return (x, y, z) => {
    const px = x - a[0], py = y - a[1], pz = z - a[2];
    const h = Math.max(0, Math.min(1, (px * bx + py * by + pz * bz) / len2));
    return Math.hypot(px - bx * h, py - by * h, pz - bz * h) - (ra + (rb - ra) * h);
  };
}

/** An upright tube with an oval section that changes with height: [y, half-width, half-depth, z centre] rows, bottom to top. */
export function tower(rows: [number, number, number, number][], round: number): Field {
  const n = rows.length;
  return (x, y, z) => {
    const yc = Math.max(rows[0][0], Math.min(rows[n - 1][0], y));
    let i = 0;
    while (i < n - 2 && yc > rows[i + 1][0]) i++;
    const p0 = rows[Math.max(0, i - 1)], p1 = rows[i], p2 = rows[i + 1], p3 = rows[Math.min(n - 1, i + 2)];
    const t = (yc - p1[0]) / (p2[0] - p1[0]);
    // Catmull-Rom through the rows keeps the silhouette curved.
    const cr = (k: 1 | 2 | 3): number => {
      const a = p0[k], b = p1[k], c = p2[k], d = p3[k];
      return 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);
    };
    const w = cr(1) - round, d = cr(2) - round, zc = cr(3);
    const pz = z - zc;
    const k0 = Math.hypot(x / w, pz / d);
    const k1 = Math.hypot(x / (w * w), pz / (d * d));
    const side = k1 < 1e-9 ? -Math.min(w, d) : (k0 * (k0 - 1)) / k1;
    const lo = rows[0][0] + round, hi = rows[n - 1][0] - round;
    const cap = Math.max(lo - y, y - hi);
    return Math.min(Math.max(side, cap), 0) + Math.hypot(Math.max(side, 0), Math.max(cap, 0)) - round;
  };
}

/** Join two shapes with a soft fillet of about size `k`. */
export function smin(a: number, b: number, k: number): number {
  const h = Math.max(0, k - Math.abs(a - b)) / k;
  return Math.min(a, b) - (h * h * k) / 4;
}

export function blend(k: number, ...fields: Field[]): Field {
  return (x, y, z) => {
    let d = fields[0](x, y, z);
    for (let i = 1; i < fields.length; i++) d = smin(d, fields[i](x, y, z), k);
    return d;
  };
}

/** Remove `b` from `a`, rounding the edge. */
export function carve(k: number, a: Field, b: Field): Field {
  return (x, y, z) => -smin(-a(x, y, z), b(x, y, z), k);
}

/** The same shape on both sides of x = 0. */
export function mirrored(f: Field): Field {
  return (x, y, z) => f(Math.abs(x), y, z);
}

/** Outward direction of the field at a point. */
export function gradient(f: Field, x: number, y: number, z: number, e = 0.0012): V3 {
  const gx = f(x + e, y, z) - f(x - e, y, z);
  const gy = f(x, y + e, z) - f(x, y - e, z);
  const gz = f(x, y, z + e) - f(x, y, z - e);
  const l = Math.hypot(gx, gy, gz) || 1;
  return [gx / l, gy / l, gz / l];
}

/** Mesh the surface of a field inside a box (surface nets, then each point is pulled exactly onto the surface). */
export function surface(f: Field, min: V3, max: V3, cell: number): THREE.BufferGeometry {
  const n = [0, 1, 2].map((i) => Math.ceil((max[i] - min[i]) / cell) + 1);
  const [nx, ny, nz] = n;
  const grid = new Float32Array(nx * ny * nz).fill(1);
  const at = (i: number, j: number, k: number): number => i + nx * (j + ny * k);
  // Skip blocks that are clearly far from the surface: most of the box is.
  const B = 5;
  const reach = cell * B * 0.9;
  for (let k0 = 0; k0 < nz; k0 += B) for (let j0 = 0; j0 < ny; j0 += B) for (let i0 = 0; i0 < nx; i0 += B) {
    const d = f(min[0] + (i0 + B / 2) * cell, min[1] + (j0 + B / 2) * cell, min[2] + (k0 + B / 2) * cell);
    const far = Math.abs(d) > reach * 1.9;
    for (let k = k0; k < Math.min(nz, k0 + B); k++) for (let j = j0; j < Math.min(ny, j0 + B); j++) for (let i = i0; i < Math.min(nx, i0 + B); i++) {
      grid[at(i, j, k)] = far ? d : f(min[0] + i * cell, min[1] + j * cell, min[2] + k * cell);
    }
  }
  const ids = new Int32Array(nx * ny * nz).fill(-1);
  const pos: number[] = [];
  const nor: number[] = [];
  const index: number[] = [];
  const c = new Float32Array(8);
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    let mask = 0;
    for (let v = 0; v < 8; v++) {
      c[v] = grid[at(i + (v & 1), j + ((v >> 1) & 1), k + (v >> 2))];
      if (c[v] < 0) mask |= 1 << v;
    }
    if (mask === 0 || mask === 255) continue;
    let sx = 0, sy = 0, sz = 0, m = 0;
    for (let a = 0; a < 8; a++) for (let ax = 0; ax < 3; ax++) {
      const b = a | (1 << ax);
      if (b === a || (c[a] < 0) === (c[b] < 0)) continue;
      const t = c[a] / (c[a] - c[b]);
      sx += (a & 1) + (ax === 0 ? t : 0);
      sy += ((a >> 1) & 1) + (ax === 1 ? t : 0);
      sz += (a >> 2) + (ax === 2 ? t : 0);
      m++;
    }
    let x = min[0] + (i + sx / m) * cell, y = min[1] + (j + sy / m) * cell, z = min[2] + (k + sz / m) * cell;
    let g = gradient(f, x, y, z);
    for (let it = 0; it < 2; it++) {
      const d = Math.max(-cell, Math.min(cell, f(x, y, z))) * 0.9;
      x -= g[0] * d; y -= g[1] * d; z -= g[2] * d;
      g = gradient(f, x, y, z);
    }
    ids[at(i, j, k)] = pos.length / 3;
    pos.push(x, y, z);
    nor.push(g[0], g[1], g[2]);
  }
  const quad = (a: number, b: number, d: number, e: number, flip: boolean): void => {
    if (a < 0 || b < 0 || d < 0 || e < 0) return;
    if (flip) index.push(a, d, b, a, e, d);
    else index.push(a, b, d, a, d, e);
  };
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const inside = grid[at(i, j, k)] < 0;
    if (inside !== grid[at(i + 1, j, k)] < 0) quad(ids[at(i, j - 1, k - 1)], ids[at(i, j, k - 1)], ids[at(i, j, k)], ids[at(i, j - 1, k)], !inside);
    if (inside !== grid[at(i, j + 1, k)] < 0) quad(ids[at(i - 1, j, k - 1)], ids[at(i - 1, j, k)], ids[at(i, j, k)], ids[at(i, j, k - 1)], !inside);
    if (inside !== grid[at(i, j, k + 1)] < 0) quad(ids[at(i - 1, j - 1, k)], ids[at(i, j - 1, k)], ids[at(i, j, k)], ids[at(i - 1, j, k)], !inside);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setIndex(index);
  return geo;
}

/** Height z of the frontmost surface point above (x, y), or null if the field has none there. */
export function frontOf(f: Field, x: number, y: number, from: number, to: number): number | null {
  let z = from;
  for (let i = 0; i < 90 && z > to; i++) {
    const d = f(x, y, z);
    if (d < 0.0002) return z;
    z -= Math.max(0.0004, d * 0.8);
  }
  return null;
}
