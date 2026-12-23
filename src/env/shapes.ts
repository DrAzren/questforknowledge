import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * The game's building blocks. Nothing in the world has a hard edge: boxes and
 * discs have rounded rims, cones have soft tips, leaves are plump, stones are
 * worn smooth. They take the same arguments as the three.js primitives they
 * stand in for, and choose their own detail from their size.
 */

/** Segments round a circle of this radius: enough to look round, no more. */
function rounds(r: number): number {
  return r < 0.05 ? 6 : r < 0.14 ? 8 : r < 0.26 ? 10 : r < 0.5 ? 14 : r < 1.2 ? 22 : 34;
}

export function box(w: number, h: number, d: number, radius?: number): THREE.BufferGeometry {
  const min = Math.min(w, h, d);
  const r = Math.min(min * 0.45, radius ?? Math.min(0.12, min * 0.28));
  return new RoundedBoxGeometry(w, h, d, min > 0.75 ? 3 : min > 0.36 ? 2 : 1, r);
}

/** A slim upright bar with a rounded section: books on a shelf, slats. Cheap enough to use by the hundred. */
export function bar(w: number, h: number, d: number): THREE.BufferGeometry {
  const r = Math.min(w, d) * 0.3;
  const ring: [number, number, number, number][] = [];
  for (const [sx, sz, a] of [[1, 1, 0], [-1, 1, 1], [-1, -1, 2], [1, -1, 3]]) for (const k of [0, 1]) {
    const t = (a + k) * (Math.PI / 2);
    ring.push([sx * (w / 2 - r) + Math.cos(t) * r, sz * (d / 2 - r) + Math.sin(t) * r, Math.cos(t), Math.sin(t)]);
  }
  const pos: number[] = [], nor: number[] = [], index: number[] = [];
  ring.forEach(([x, z, nx, nz]) => { pos.push(x, -h / 2, z, x, h / 2, z); nor.push(nx, 0, nz, nx, 0, nz); });
  for (let i = 0; i < 8; i++) {
    const a = i * 2, b = ((i + 1) % 8) * 2;
    index.push(a, a + 1, b, b, a + 1, b + 1);
  }
  const top = pos.length / 3;
  ring.forEach(([x, z]) => { pos.push(x, h / 2, z); nor.push(0, 1, 0); });
  for (let i = 1; i < 7; i++) index.push(top, top + i + 1, top + i);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  g.setIndex(index);
  return g;
}

/** Turn a side profile (radius, height from bottom to top) into a round solid. */
function turned(profile: [number, number][], segments: number, around?: (angle: number) => number): THREE.BufferGeometry {
  const g = new THREE.LatheGeometry(profile.map(([x, y]) => new THREE.Vector2(Math.max(0, x), y)), segments);
  if (around) {
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const k = around(Math.atan2(p.getX(i), p.getZ(i)));
      p.setX(i, p.getX(i) * k);
      p.setZ(i, p.getZ(i) * k);
    }
    return softNormals(g);
  }
  // three.js leaves the normals at both ends of a lathe unscaled; even them out so the ends shade smoothly.
  g.normalizeNormals();
  return g;
}

/** Shared, averaged normals, so no facet shows. */
function softNormals(g: THREE.BufferGeometry): THREE.BufferGeometry {
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  const m = mergeVertices(g, 1e-4);
  m.computeVertexNormals();
  m.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(m.attributes.position.count * 2), 2));
  g.dispose();
  return m;
}

/** Quarter-circle corner from (x0, y0) to (x1, y1) as a few profile points. */
function corner(cx: number, cy: number, r: number, from: number, to: number, steps: number): [number, number][] {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const a = from + ((to - from) * i) / steps;
    return [cx + Math.cos(a) * r, cy + Math.sin(a) * r] as [number, number];
  });
}

export function cylinder(top: number, bottom: number, h: number, _segments = 8, _rows = 1, open = false, start = 0, length = Math.PI * 2): THREE.BufferGeometry {
  const r = Math.max(top, bottom);
  if (open || length < Math.PI * 2 - 1e-6) return new THREE.CylinderGeometry(top, bottom, h, Math.max(10, Math.round((rounds(r) * length) / (Math.PI * 2))), 1, open, start, length);
  if (Math.min(top, bottom) < 0.02) return top < bottom ? cone(bottom, h) : cone(top, h).rotateX(Math.PI);
  const b = Math.min(0.09, h * 0.42, Math.min(top, bottom) * 0.35);
  const steps = r < 0.2 ? 1 : 2;
  return turned([
    [0, -h / 2],
    ...corner(bottom - b, -h / 2 + b, b, -Math.PI / 2, 0, steps),
    ...corner(top - b, h / 2 - b, b, 0, Math.PI / 2, steps),
    [0, h / 2],
  ], rounds(r));
}

/** A cone with a rounded foot and a soft tip. With 3 or 4 sides it stays a rounded pyramid. */
export function cone(r: number, h: number, sides = 32): THREE.BufferGeometry {
  const b = Math.min(0.1, h * 0.12, r * 0.25);
  const t = Math.min(r * 0.16, h * 0.12);
  // Where the slope leaves the round tip.
  const slope = Math.atan2(h, r);
  const tipY = h / 2 - t * 0.9;
  const profile: [number, number][] = [
    [0, -h / 2],
    ...corner(r - b, -h / 2 + b, b, -Math.PI / 2, Math.PI / 2 - slope, 2),
    [r * 0.62, -h / 2 + h * 0.36],
    ...corner(0, tipY - t * 0.35, t, Math.PI / 2 - slope, Math.PI / 2, 2),
  ];
  if (sides > 4) return turned(profile, rounds(r));
  const n = 7;
  const step = Math.PI / sides;
  // Distance to the wall of a regular polygon, with its corners eased off.
  const wall = (a: number): number => {
    let s = 0;
    for (let i = 0; i < sides; i++) s += Math.pow(Math.max(0, Math.cos(a - step - (i * 2 * Math.PI) / sides)) / Math.cos(step), n);
    return 1 / Math.pow(s, 1 / n);
  };
  return turned(profile, sides * 7, wall);
}

export function sphere(r: number, _w = 16, _h = 12, ...arc: number[]): THREE.BufferGeometry {
  const s = r < 0.05 ? 8 : r < 0.16 ? 11 : r < 0.7 ? 18 : 26;
  return new THREE.SphereGeometry(r, s, Math.round(s * 0.7), ...(arc as [number?, number?, number?, number?]));
}

const cached = new Map<string, THREE.BufferGeometry>();
function shaped(kind: string, variant: number, detail: number, bump: (x: number, y: number, z: number, v: number) => number): THREE.BufferGeometry {
  const key = `${kind}${variant}:${detail}`;
  let g = cached.get(key);
  if (!g) {
    g = new THREE.IcosahedronGeometry(1, detail);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const k = bump(x, y, z, variant * 2.4);
      p.setXYZ(i, x * k, y * k, z * k);
    }
    g = softNormals(g);
    cached.set(key, g);
  }
  return g.clone();
}

let turn = 0;
/** A plump cushion of leaves. */
export function leafy(r: number): THREE.BufferGeometry {
  turn = (turn + 1) % 5;
  return shaped('leaf', turn, r < 0.12 ? 2 : r < 0.6 ? 3 : 4, (x, y, z, v) => 1 + 0.07 * Math.sin(x * 4.6 + v) * Math.sin(y * 4.2 + v * 1.7) + 0.06 * Math.sin(z * 5.1 - v) * Math.cos(x * 3.7 + v)).scale(r, r, r);
}

/** A stone worn smooth by water or wind. */
export function pebble(r: number): THREE.BufferGeometry {
  turn = (turn + 1) % 5;
  return shaped('stone', turn, r < 0.25 ? 2 : r < 0.6 ? 3 : r < 1.6 ? 4 : 6, (x, y, z, v) => 0.98 + 0.1 * Math.sin(x * 2.1 + v) * Math.cos(z * 2.3 - v) + 0.08 * Math.sin(y * 2.9 + v * 1.3) + 0.03 * Math.sin((x + z) * 5.3 + v)).scale(r, r, r);
}

/** A polished gem: an octahedron with every edge rounded over. */
export function gem(r: number): THREE.BufferGeometry {
  return shaped('gem', 0, 4, (x, y, z) => 1 / Math.pow(Math.pow(Math.abs(x), 1.28) + Math.pow(Math.abs(y), 1.28) + Math.pow(Math.abs(z), 1.28), 1 / 1.28)).scale(r, r, r);
}

/** A crystal finger: a slim column swelling a little below a soft pointed tip. */
export function crystal(r: number, h: number): THREE.BufferGeometry {
  return turned([
    [r * 0.78, -h / 2], [r * 0.95, -h * 0.1], [r, h * 0.12], [r * 0.84, h * 0.27], [r * 0.46, h * 0.41], [r * 0.15, h * 0.485], [0, h / 2],
  ], r < 0.12 ? 9 : r < 0.4 ? 12 : 20);
}

/** Half-width of a mountain at height t (0 foot, 1 top), as a share of its foot: a long soft slope into a rounded head. */
export function slope(t: number, head = 0.16): number {
  return head * Math.sqrt(Math.max(0, 1 - Math.pow(t, 6))) + (1 - head) * Math.pow(1 - t, 1.55);
}

/** A mountain, spire or hill turned from that slope, between two heights of it, gently uneven all round. */
export function peak(r: number, h: number, head = 0.16, from = 0, swell = 0, segments = 24): THREE.BufferGeometry {
  const rows = 9;
  const pts = Array.from({ length: rows + 1 }, (_, i) => {
    const t = from + ((1 - from) * i) / rows;
    return [(slope(t, head) + swell) * r * (i === rows ? 0 : 1), t * h] as [number, number];
  });
  if (from > 0) pts.unshift([slope(from, head) * r * 0.9, from * h - 0.012 * h]);
  const g = turned(pts, segments, (a) => 1 + 0.055 * Math.sin(a * 3 + r) + 0.035 * Math.sin(a * 5 + h));
  return g;
}

/** A flat shape cut from thick, soft-edged material. */
export function cushion(shape: THREE.Shape, depth: number, soft = 0.05): THREE.BufferGeometry {
  const g = new THREE.ExtrudeGeometry(shape, { depth: Math.max(0.001, depth - soft * 2), bevelEnabled: true, bevelThickness: soft, bevelSize: soft, bevelOffset: -soft, bevelSegments: 5, curveSegments: 16 });
  g.translate(0, 0, -(depth - soft * 2) / 2);
  return g;
}

/** Light from a world's own sky, for soft reflections on everything in it. */
const lit = new Map<string, THREE.Texture>();
export function skyLight(renderer: THREE.WebGLRenderer, sky: [number, number, number], ground: number): THREE.Texture {
  const key = [...sky, ground].join();
  let t = lit.get(key);
  if (!t) {
    const scene = new THREE.Scene();
    const dome = new THREE.Mesh(new THREE.SphereGeometry(10, 32, 24), new THREE.MeshBasicMaterial({ side: THREE.BackSide, vertexColors: true }));
    const p = dome.geometry.attributes.position;
    const c = new Float32Array(p.count * 3);
    const [up, mid] = [new THREE.Color(sky[0]).lerp(new THREE.Color(0xffffff), 0.45), new THREE.Color(sky[1]).lerp(new THREE.Color(0xffffff), 0.35)];
    const low = new THREE.Color(ground).lerp(new THREE.Color(sky[1]), 0.35);
    const mix = new THREE.Color();
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i) / 10;
      if (y > 0) mix.copy(mid).lerp(up, Math.pow(y, 0.6));
      else mix.copy(mid).lerp(low, Math.min(1, -y * 3));
      c.set([mix.r, mix.g, mix.b], i * 3);
    }
    dome.geometry.setAttribute('color', new THREE.BufferAttribute(c, 3));
    // Two soft windows of light give rounded things a gentle highlight.
    const lamp = (x: number, y: number, z: number, size: number, power: number): THREE.Mesh => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(size, 16, 12), new THREE.MeshBasicMaterial({ color: new THREE.Color(power, power, power) }));
      m.position.set(x, y, z);
      return m;
    };
    scene.add(dome, lamp(-4, 7, 4, 1.7, 7), lamp(6, 5, -2, 1.3, 3));
    const pmrem = new THREE.PMREMGenerator(renderer);
    t = pmrem.fromScene(scene, 0.05).texture;
    pmrem.dispose();
    lit.set(key, t);
  }
  return t;
}
