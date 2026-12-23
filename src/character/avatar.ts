import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { blend, carve, ellipsoid, frontOf, gradient, limb, mirrored, smin, surface, tower, type Field, type V3 } from './sdf';

/**
 * Affan's body, modelled entirely in code from the approved reference sheet:
 * side-swept dark brown hair, black rectangular glasses with blue temples,
 * navy/white/coral zip hoodie over a coral tee, navy joggers, white and coral
 * sneakers. Everything is one smooth surface per garment, skinned to the
 * skeleton the animation clips were made for.
 *
 * All coordinates are in the skeleton's rest pose: feet on y = 0, facing +z,
 * his left hand at +x, about 1.3 tall.
 */

export type Expression = 'happy' | 'neutral' | 'joy' | 'surprised' | 'sad' | 'think';

/** Rest pose of the skeleton: name, parent, translation (cm), rotation. */
const BONES: [string, string, V3, [number, number, number, number]][] = [
  ['Hips', '', [0, 53.42441, 0.6002], [-0.04024, 0, 0, 0.99919]],
  ['Spine02', 'Hips', [0, 7.1794, 0], [0, 0, 0, 1]],
  ['Spine01', 'Spine02', [0, 7.17939, 0], [0, 0, 0, 1]],
  ['Spine', 'Spine01', [0, 7.39696, 0], [0, 0, 0, 1]],
  ['neck', 'Spine', [0, 4.48422, 0], [0, 0, 0, 1]],
  ['Head', 'neck', [0, 5.18486, 0], [0.07428, -0.01853, -0.02008, 0.99686]],
  ['LeftShoulder', 'Spine', [2.58883, 1.20302, 0.01089], [-0.45075, -0.50638, -0.54908, 0.4888]],
  ['LeftArm', 'LeftShoulder', [0, 10.42547, 0.00001], [-0.43065, 0.44226, -0.19115, 0.76315]],
  ['LeftForeArm', 'LeftArm', [0, 14.72443, 0], [0.0621, 0.1341, 0.0775, 0.98598]],
  ['LeftHand', 'LeftForeArm', [0, 13.92462, 0], [0.06299, 0.00811, -0.03079, 0.99751]],
  ['RightShoulder', 'Spine', [-2.6406, 0.94508, -0.01111], [-0.48169, 0.47704, 0.51728, 0.52233]],
  ['RightArm', 'RightShoulder', [0, 10.56292, 0.00001], [-0.35459, -0.47768, 0.2691, 0.75741]],
  ['RightForeArm', 'RightArm', [0, 14.99341, 0], [0.01134, -0.09113, -0.04676, 0.99468]],
  ['RightHand', 'RightForeArm', [-0.00001, 14.12662, 0], [0.06578, -0.03357, 0.00917, 0.99723]],
  ['LeftUpLeg', 'Hips', [6.16158, -5.19189, -0.41888], [0.994, 0.07097, 0.07693, 0.0317]],
  ['LeftLeg', 'LeftUpLeg', [0, 21.28689, 0], [0.08278, -0.03127, 0.03858, 0.99533]],
  ['LeftFoot', 'LeftLeg', [0, 16.6168, 0], [-0.28736, 0.15411, -0.18052, 0.92795]],
  ['LeftToeBase', 'LeftFoot', [0, 10.07306, 0], [0.19011, 0.82261, -0.37548, 0.38235]],
  ['RightUpLeg', 'Hips', [-6.33177, -5.2951, -0.42721], [0.99395, -0.0716, -0.07761, 0.03011]],
  ['RightLeg', 'RightUpLeg', [0, 21.70448, 0], [0.11389, 0.02217, -0.03526, 0.99262]],
  ['RightFoot', 'RightLeg', [0, 16.18332, 0], [-0.34268, -0.12257, 0.16715, 0.9163]],
  ['RightToeBase', 'RightFoot', [0, 10.05721, 0], [0.15094, -0.84815, 0.37977, 0.3371]],
];

const C = {
  skin: 0xe0a070, skinWarm: 0xd98a5c, hair: 0x3a2a22, navy: 0x3a4679, navyDark: 0x2a3462, white: 0xf3efec,
  coral: 0xef7467, tee: 0xf48f7e, grey: 0xb9b9c0, black: 0x1d1d21, blue: 0x2e74dc, sole: 0xfafafa,
};

export interface Avatar {
  /** Add this to the scene; it already contains the skeleton and all meshes. */
  root: THREE.Group;
  bones: Map<string, THREE.Bone>;
  /** Open the eyes (1), close them (0), or widen them (above 1). */
  setLids(open: number): void;
  setBrows(raise: number, tilt: number, cock: number): void;
  setMouth(e: Expression): void;
  /** Point the eyes a little to one side: -1..1. */
  setGaze(x: number, y: number): void;
}

// ---- Garment shapes -----------------------------------------------------------

const SHOULDER: V3 = [0.126, 0.765, -0.006];
const ELBOW: V3 = [0.216, 0.643, -0.004];
const WRIST: V3 = [0.29, 0.566, -0.001];

/** Half-width of the hoodie's open front at a height. */
const opening = (y: number): number => 0.043 + Math.max(0, y - 0.74) * 0.16;

function hoodieField(): Field {
  const torso = tower([
    [0.462, 0.142, 0.1, 0.002], [0.5, 0.152, 0.11, 0.004], [0.57, 0.15, 0.11, 0.004], [0.66, 0.14, 0.104, 0],
    [0.735, 0.131, 0.095, -0.004], [0.79, 0.112, 0.082, -0.01], [0.84, 0.076, 0.066, -0.014],
  ], 0.02);
  const arm = mirrored(blend(0.03,
    limb([0.06, 0.79, -0.01], SHOULDER, 0.048, 0.053),
    limb(SHOULDER, ELBOW, 0.053, 0.05),
    limb(ELBOW, WRIST, 0.05, 0.054)));
  const cuff = mirrored(limb([0.292, 0.564, -0.001], [0.308, 0.548, 0], 0.044, 0.041));
  const hem: Field = (x, y, z) => {
    const r = Math.hypot(x / 0.15, (z - 0.003) / 0.107);
    return Math.hypot((r - 1) * 0.12, (y - 0.484) * 0.72) - 0.017;
  };
  const shell = blend(0.034, torso, arm);
  const body: Field = (x, y, z) => smin(smin(shell(x, y, z), cuff(x, y, z), 0.008), hem(x, y, z), 0.012);
  const slot: Field = (x, y, z) => Math.max(Math.abs(x) - opening(y), 0.012 - z);
  // The hood lies folded round the neck: a thick collar, higher and fuller at the back.
  const tilt = 0.36;
  const ct = Math.cos(tilt), st = Math.sin(tilt);
  const collar: Field = (x, y, z) => {
    const py = y - 0.878, pz = z + 0.016;
    const v = py * ct - pz * -st, w = pz * ct + py * -st;
    const ring = Math.hypot(x / 0.088, w / 0.082);
    return Math.hypot((ring - 1) * 0.085, v * 0.92) - (0.031 + Math.max(0, -w) * 0.08);
  };
  const drop = ellipsoid([0, 0.806, -0.108], [0.094, 0.076, 0.044]);
  const hood = blend(0.05, collar, drop);
  const open = (f: Field): Field => carve(0.014, f, slot);
  const jacket = open(body);
  const hoodOpen = carve(0.022, hood, (x, y, z) => Math.max(Math.abs(x) - opening(y) * 1.05, 0.03 - z));
  return (x, y, z) => smin(jacket(x, y, z), hoodOpen(x, y, z), 0.012);
}

const teeField: Field = tower([
  [0.49, 0.1, 0.088, 0.004], [0.57, 0.1, 0.094, 0.004], [0.66, 0.098, 0.09, 0.002],
  [0.735, 0.094, 0.081, -0.002], [0.79, 0.08, 0.07, -0.008], [0.846, 0.06, 0.056, -0.012],
], 0.02);

function trouserField(): Field {
  const leg = (s: number): Field => {
    const m = (p: V3): V3 => [p[0] * s, p[1], p[2]];
    const l = blend(0.03,
      limb(m([0.074, 0.44, 0]), m([0.086, 0.27, 0.01]), 0.066, 0.056),
      limb(m([0.086, 0.27, 0.01]), m([0.095, 0.172, 0.012]), 0.056, 0.057));
    const cuff = limb(m([0.096, 0.15, 0.012]), m([0.098, 0.112, 0.013]), 0.043, 0.042);
    return (x, y, z) => smin(l(x, y, z), cuff(x, y, z), 0.01);
  };
  return blend(0.024, blend(0.012, leg(1), leg(-1)), ellipsoid([0, 0.475, 0], [0.142, 0.07, 0.1]));
}

const FOOT_TURN = 0.13;
/** Shoe space: the shoe pointing straight along +z, centred on x = 0. */
const toShoe = (x: number, z: number): [number, number] => {
  const px = Math.abs(x) - 0.1, pz = z - 0.02;
  const c = Math.cos(FOOT_TURN), s = Math.sin(FOOT_TURN);
  return [px * c - pz * s, pz * c + px * s];
};
const shoeUpper: Field = (() => {
  const f = blend(0.034,
    ellipsoid([0, 0.034, 0.058], [0.056, 0.05, 0.104]),
    ellipsoid([0, 0.045, 0.0], [0.05, 0.05, 0.062]),
    limb([0, 0.06, -0.006], [0, 0.098, -0.008], 0.045, 0.043));
  return (x, y, z) => { const [a, b] = toShoe(x, z); return Math.max(f(a, y, b), 0.016 - y); };
})();
const shoeSole: Field = (x, y, z) => {
  const [a, b] = toShoe(x, z);
  const k = Math.hypot(a / 0.05, (b - 0.045) / 0.106);
  const side = (k - 1) * 0.055;
  const cap = Math.abs(y - 0.017) - 0.007;
  return Math.min(Math.max(side, cap), 0) + Math.hypot(Math.max(side, 0), Math.max(cap, 0)) - 0.01;
};

function handField(): Field {
  const d: V3 = [0.68, -0.733, 0];
  const at = (a: number, up: number, z: number): V3 => [0.302 + d[0] * a + 0.733 * up, 0.554 + d[1] * a + 0.68 * up, z];
  const palm = blend(0.02, limb(at(0.0, 0, 0), at(0.03, 0.002, 0.004), 0.027, 0.027), limb(at(0.034, 0.002, -0.017), at(0.034, 0.002, 0.021), 0.02, 0.02));
  const fingers: Field[] = [-0.027, -0.0085, 0.0105, 0.029].map((z, i) => {
    const len = [0.04, 0.052, 0.055, 0.047][i];
    return blend(0.008, limb(at(0.044, 0.003, z * 0.92), at(0.044 + len * 0.55, 0.001, z * 1.06), 0.0118, 0.0112),
      limb(at(0.044 + len * 0.55, 0.001, z * 1.06), at(0.044 + len, -0.007, z * 1.08), 0.0112, 0.0096));
  });
  const thumb = blend(0.01, limb(at(0.012, -0.004, 0.022), at(0.034, -0.014, 0.044), 0.0135, 0.0125), limb(at(0.034, -0.014, 0.044), at(0.056, -0.019, 0.05), 0.0125, 0.0105));
  const hand = blend(0.012, palm, thumb, blend(0.004, fingers[0], fingers[1], fingers[2], fingers[3]));
  return mirrored(hand);
}

// ---- Head -----------------------------------------------------------------------

/** How far the finished head sits below the height it is modelled at. */
const HEAD_TUCK = 0.052;

const EYE: V3 = [0.0575, 1.066, 0.113];
const EYE_R = 0.0385;

const headField: Field = (() => {
  const cranium = ellipsoid([0, 1.125, -0.016], [0.143, 0.142, 0.15]);
  const face = ellipsoid([0, 1.034, 0.022], [0.127, 0.105, 0.124]);
  const chin = ellipsoid([0, 0.966, 0.074], [0.052, 0.034, 0.046]);
  const cheek = mirrored(ellipsoid([0.066, 1.008, 0.084], [0.052, 0.044, 0.05]));
  const base = blend(0.055, cranium, face, chin, cheek);
  const lips = ellipsoid([0, 0.99, 0.136], [0.034, 0.015, 0.014]);
  const nose = blend(0.012, ellipsoid([0, 1.022, 0.1545], [0.0175, 0.0145, 0.02]), mirrored(ellipsoid([0.0145, 1.018, 0.1465], [0.0105, 0.0095, 0.012])), limb([0, 1.032, 0.148], [0, 1.062, 0.134], 0.0095, 0.008));
  const ear = mirrored(carve(0.008, ellipsoid([0.142, 1.044, -0.012], [0.02, 0.043, 0.03]), ellipsoid([0.163, 1.045, -0.002], [0.0125, 0.025, 0.0165])));
  return (x, y, z) => smin(smin(smin(base(x, y, z), lips(x, y, z), 0.026), nose(x, y, z), 0.014), ear(x, y, z), 0.014);
})();

const HAIR_C: V3 = [0, 1.137, -0.02];
const HAIR_R: V3 = [0.156, 0.147, 0.163];

/** Point on the scalp in the direction of `p`, lifted off it by `lift`. */
function onScalp(p: V3, lift: number): THREE.Vector3 {
  const d = [p[0] - HAIR_C[0], p[1] - HAIR_C[1], p[2] - HAIR_C[2]];
  const k = 1 / Math.hypot(d[0] / HAIR_R[0], d[1] / HAIR_R[1], d[2] / HAIR_R[2]);
  const v = new THREE.Vector3(d[0] * k, d[1] * k, d[2] * k);
  const n = new THREE.Vector3(v.x / HAIR_R[0] ** 2, v.y / HAIR_R[1] ** 2, v.z / HAIR_R[2] ** 2).normalize();
  return v.add(new THREE.Vector3(...HAIR_C)).addScaledVector(n, lift);
}

function scalpField(): Field {
  const dome = ellipsoid(HAIR_C, HAIR_R);
  // Where the hair stops, seen from the side: behind the ear, over it, then up to the forehead.
  const line: [number, number][] = [[0.9, -0.07], [0.96, -0.05], [1.03, -0.038], [1.08, 0.008], [1.12, 0.036], [1.17, 0.066], [1.215, 0.1], [1.25, 0.2]];
  const edge = (y: number): number => {
    let i = 0;
    while (i < line.length - 2 && y > line[i + 1][0]) i++;
    const t = Math.max(0, Math.min(1, (y - line[i][0]) / (line[i + 1][0] - line[i][0])));
    return line[i][1] + (line[i + 1][1] - line[i][1]) * t;
  };
  const nape = ellipsoid([0, 1.02, -0.066], [0.12, 0.105, 0.09]);
  return (x, y, z) => {
    const h = smin(dome(x, y, z), nape(x, y, z), 0.05);
    return -smin(-h, -(z - edge(y)) * 0.7, 0.014);
  };
}

/** One combed lock of hair: a tapering, slightly flattened strand laid over the scalp. */
function lock(points: V3[], width: number, thick: number, lift: number[], rootWidth = 0.55): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(points.map((p, i) => onScalp(p, lift[Math.min(i, lift.length - 1)])), false, 'centripetal');
  const N = 12, M = 8;
  const pos: number[] = [];
  const index: number[] = [];
  const centre = new THREE.Vector3(...HAIR_C);
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const c = curve.getPoint(t);
    const tan = curve.getTangent(t);
    const out = c.clone().sub(centre).normalize();
    const side = new THREE.Vector3().crossVectors(tan, out).normalize();
    const up = new THREE.Vector3().crossVectors(side, tan).normalize();
    // Narrow root, full middle, soft pointed tip.
    const swell = t < 0.4 ? rootWidth + (1 - rootWidth) * Math.sin((t / 0.4) * Math.PI / 2) : Math.pow(Math.max(0, Math.cos(((t - 0.4) / 0.6) * Math.PI / 2)), 0.72);
    const w = Math.max(0.0004, width * 0.5 * swell);
    const h = Math.max(0.0004, thick * 0.5 * Math.pow(swell, 0.8));
    for (let j = 0; j < M; j++) {
      const a = (j / M) * Math.PI * 2;
      const p = c.clone().addScaledVector(side, Math.cos(a) * w).addScaledVector(up, Math.sin(a) * h);
      pos.push(p.x, p.y, p.z);
      if (i < N) {
        const q = i * M + j, r = i * M + ((j + 1) % M);
        index.push(q, r, q + M, r, r + M, q + M);
      }
    }
  }
  // Close the root so no lock is hollow at the parting.
  const root = curve.getPoint(0);
  pos.push(root.x, root.y, root.z);
  for (let j = 0; j < M; j++) index.push(pos.length / 3 - 1, (j + 1) % M, j);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

function hairGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [surface(scalpField(), [-0.19, 0.88, -0.21], [0.19, 1.31, 0.17], 0.02)];
  // The parting is on his left. From it the fringe is combed across the forehead to his right,
  // each lock lying over the next, tips pointing down and away.
  const sweep: [V3[], number, number][] = [
    [[[0.084, 1.25, 0.075], [0.05, 1.222, 0.13], [0.012, 1.186, 0.16], [-0.012, 1.15, 0.17]], 0.056, 0.016],
    [[[0.082, 1.262, 0.06], [0.03, 1.238, 0.122], [-0.028, 1.194, 0.155], [-0.064, 1.146, 0.155]], 0.066, 0.02],
    [[[0.08, 1.27, 0.045], [0.005, 1.253, 0.105], [-0.066, 1.204, 0.13], [-0.113, 1.134, 0.12]], 0.072, 0.022],
    [[[0.076, 1.276, 0.028], [-0.02, 1.266, 0.08], [-0.098, 1.212, 0.092], [-0.152, 1.112, 0.07]], 0.076, 0.022],
    [[[0.072, 1.28, 0.012], [-0.035, 1.275, 0.045], [-0.12, 1.212, 0.048], [-0.176, 1.09, 0.02]], 0.076, 0.02],
    [[[0.066, 1.284, -0.004], [-0.045, 1.28, 0.008], [-0.13, 1.206, 0.0], [-0.184, 1.066, -0.028]], 0.076, 0.016],
  ];
  for (const [pts, w, l] of sweep) parts.push(lock(pts, w, 0.04, [-0.008, l, l * 0.95, 0.007], 0.6));
  const over: [V3[], number][] = [
    [[[0.078, 1.262, 0.06], [0.02, 1.235, 0.12], [-0.034, 1.183, 0.16]], 0.03],
    [[[0.076, 1.272, 0.04], [-0.01, 1.255, 0.1], [-0.088, 1.172, 0.14]], 0.032],
    [[[0.07, 1.28, 0.02], [-0.03, 1.268, 0.065], [-0.132, 1.16, 0.09]], 0.034],
    [[[0.064, 1.285, 0.0], [-0.045, 1.276, 0.028], [-0.16, 1.14, 0.035]], 0.034],
  ];
  for (const [pts, w] of over) parts.push(lock(pts, w, 0.024, [0.0, 0.037, 0.022]));
  // The shorter side of the parting falls toward his left ear.
  const near: [V3[], number][] = [
    [[[0.086, 1.25, 0.075], [0.108, 1.212, 0.112], [0.116, 1.142, 0.122]], 0.05],
    [[[0.084, 1.258, 0.055], [0.128, 1.2, 0.08], [0.15, 1.108, 0.075]], 0.06],
    [[[0.082, 1.264, 0.032], [0.142, 1.2, 0.035], [0.172, 1.082, 0.024]], 0.064],
    [[[0.078, 1.27, 0.008], [0.145, 1.2, -0.012], [0.184, 1.056, -0.036]], 0.066],
  ];
  for (const [pts, w] of near) parts.push(lock(pts, w, 0.036, [-0.008, 0.016, 0.006], 0.6));
  // The back: two layers fanning down from the crown to the nape.
  const crown: V3 = [0.03, 1.29, -0.05];
  for (let i = 0; i < 11; i++) {
    const a = ((i - 5) / 5) * 2.0;
    const sx = Math.sin(a), cz = -Math.cos(a);
    parts.push(lock([crown, [sx * 0.11 + 0.01, 1.235, -0.03 + cz * 0.12], [sx * 0.15, 1.12, -0.02 + cz * 0.16], [sx * 0.135, 1.03 - Math.cos(a) * 0.055, -0.02 + cz * 0.13]], 0.074, 0.036, [-0.004, 0.012, 0.014, -0.006]));
  }
  for (let i = 0; i < 10; i++) {
    const a = ((i - 4.5) / 4.5) * 1.75;
    const sx = Math.sin(a), cz = -Math.cos(a);
    parts.push(lock([crown, [sx * 0.09 + 0.012, 1.26, -0.03 + cz * 0.09], [sx * 0.15, 1.16, -0.02 + cz * 0.15], [sx * 0.155, 1.085 - Math.cos(a) * 0.03, -0.02 + cz * 0.15]], 0.056, 0.032, [0.0, 0.02, 0.019, 0.008]));
  }
  // A few loose tips at the crown, as in the reference.
  parts.push(lock([[0.0, 1.29, -0.03], [0.045, 1.3, 0.0], [0.085, 1.285, 0.035]], 0.04, 0.026, [0.0, 0.024, 0.034]));
  parts.push(lock([[-0.02, 1.29, -0.02], [-0.07, 1.27, 0.0], [-0.13, 1.215, 0.02]], 0.044, 0.028, [0.0, 0.022, 0.03]));
  parts.push(lock([[0.03, 1.29, -0.06], [0.08, 1.275, -0.05], [0.13, 1.22, -0.05]], 0.044, 0.028, [0.0, 0.02, 0.026]));
  return mergePlain(parts);
}

function mergePlain(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  for (const g of parts) for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
  const out = mergeGeometries(parts, false)!;
  parts.forEach((g) => g.dispose());
  return out;
}

/** Paint a whole part one colour, so parts of different colours can share a mesh. */
function tint(g: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

/** Join painted parts (all indexed or all not). */
function joinTinted(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const keep = ['position', 'normal', 'color', 'skinIndex', 'skinWeight'];
  const flat = parts.map((g) => (g.index ? g.toNonIndexed() : g));
  for (const g of flat) for (const name of Object.keys(g.attributes)) if (!keep.includes(name)) g.deleteAttribute(name);
  return mergeGeometries(flat, false)!;
}

/** A round cord through the given points. */
function cord(points: THREE.Vector3[], radius: number, taper = false, segments = 24): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(points);
  const g = new THREE.TubeGeometry(curve, segments, radius, 8, false);
  if (taper) {
    const p = g.attributes.position;
    const v = new THREE.Vector3();
    for (let i = 0; i <= segments; i++) {
      const c = curve.getPointAt(i / segments);
      const u = i / segments;
      const k = Math.max(0.02, Math.min(1, Math.sqrt(u / 0.14)) * Math.sqrt(Math.max(0, 1 - Math.pow(u, 3))));
      for (let j = 0; j <= 8; j++) {
        const n = i * 9 + j;
        v.fromBufferAttribute(p, n).sub(c).multiplyScalar(k).add(c);
        p.setXYZ(n, v.x, v.y, v.z);
      }
    }
    g.computeVertexNormals();
  }
  return g;
}

// ---- Paint: colours by position, computed per pixel so every stripe edge is crisp -------------------

const PAINT: Record<'hoodie' | 'trousers' | 'shoe', string> = {
  hoodie: `
    float ax = abs(p.x);
    vec3 c = NAVY;
    // Sleeve or body? The seam runs down from the shoulder.
    float seam = ax - 0.136 - max(0.0, 0.70 - p.y) * 0.5 + max(0.0, p.y - 0.70) * 0.12;
    vec2 arm = vec2(ax - 0.126, p.y - 0.765);
    float s = dot(arm, vec2(0.618, -0.786));
    float sleeve = edge(seam);
    vec3 body = NAVY;
    body = mix(body, WHITE, band(p.y, 0.690, 0.90));
    body = mix(body, CORAL, band(p.y, 0.748, 0.802));
    body = mix(body, WHITE, band(p.y, 0.489, 0.497));
    // Hood: everything above the yoke, near the neck, and the fold at the back.
    float hood = edge(p.y - 0.828 + max(0.0, p.z - 0.03) * 0.25);
    float back = edge(-0.088 - p.z) * edge(p.y - 0.735) * edge(0.1 - ax);
    body = mix(body, NAVY, max(hood * edge(0.15 - ax), back));
    vec3 slv = NAVY;
    slv = mix(slv, WHITE, band(s, 0.118, 0.172));
    slv = mix(slv, CORAL, band(s, 0.172, 0.249));
    slv = mix(slv, WHITE, band(s, 0.262, 0.268));
    c = mix(body, slv, sleeve);
    // Ribbed cuffs and hem.
    float rib = (1.0 - edge(p.y - 0.503)) * (1.0 - sleeve) + edge(s - 0.25) * sleeve;
    float a = atan(p.x, p.z);
    c *= 1.0 - rib * 0.07 * (0.5 + 0.5 * sin(sleeve > 0.5 ? atan(p.z, p.x - sign(p.x) * 0.29) * 34.0 : a * 110.0));
    return c;`,
  trousers: `
    vec3 c = NAVY;
    float cuff = 1.0 - edge(p.y - 0.153);
    c = mix(c, NAVY * 0.86, cuff);
    c *= 1.0 - cuff * 0.09 * (0.5 + 0.5 * sin(atan(p.z - 0.013, abs(p.x) - 0.097) * 30.0));
    return c;`,
  shoe: `
    float x = abs(p.x) - 0.1; float z = p.z - 0.02;
    vec2 q = vec2(x * 0.9916 - z * 0.1296, z * 0.9916 + x * 0.1296);
    vec3 c = WHITE;
    // Coral toe cap and eyelet panel, blue heel.
    float toe = edge(q.y - 0.098 + abs(q.x) * 0.35 - (p.y - 0.03) * 0.25);
    float panel = edge(p.y - 0.062 - max(0.0, 0.03 - q.y) * 0.25) * edge(q.y - 0.002) * edge(abs(q.x) - 0.018);
    float heel = edge(-0.018 - q.y - (p.y - 0.05) * 0.3);
    c = mix(c, CORAL, max(toe, panel));
    c = mix(c, BLUE, heel);
    c = mix(c, CORAL, heel * edge(p.y - 0.082));
    return c;`,
};

function painted(kind: keyof typeof PAINT, roughness: number): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ roughness, metalness: 0 });
  const v = (n: number): string => { const c = new THREE.Color(n); return `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`; };
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vRest;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRest = position;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vRest;
      #define NAVY ${v(C.navy)}
      #define WHITE ${v(C.white)}
      #define CORAL ${v(C.coral)}
      #define BLUE ${v(C.blue)}
      float edge(float d) { float w = max(fwidth(d), 0.0006); return smoothstep(-w, w, d); }
      float band(float v, float a, float b) { return edge(v - a) * edge(b - v); }
      vec3 paint(vec3 p) { ${PAINT[kind]} }`)
      .replace('#include <color_fragment>', 'diffuseColor.rgb = paint(vRest);');
  };
  m.customProgramCacheKey = () => `affan-${kind}`;
  return m;
}

// ---- Skinning -----------------------------------------------------------------------

type Segment = [bone: string, from: V3, to: V3];
const mirror = (s: Segment[]): Segment[] => s.flatMap(([b, p, q]) => [
  [`Left${b}`, p, q] as Segment,
  [`Right${b}`, [-p[0], p[1], p[2]], [-q[0], q[1], q[2]]] as Segment,
]);
const SPINE: Segment[] = [
  ['Hips', [0, 0.47, 0], [0, 0.55, 0]], ['Spine02', [0, 0.57, 0], [0, 0.65, 0]], ['Spine01', [0, 0.65, 0], [0, 0.72, 0]],
  ['Spine', [0, 0.72, 0], [0, 0.82, -0.01]],
];
const ARMS = mirror([
  ['Shoulder', [0.03, 0.775, -0.01], [0.1, 0.77, -0.006]], ['Arm', [0.135, 0.752, -0.005], ELBOW],
  ['ForeArm', ELBOW, [0.3, 0.556, 0]],
]);
const LEGS = mirror([
  ['UpLeg', [0.07, 0.42, 0.003], [0.09, 0.275, 0.02]], ['Leg', [0.09, 0.27, 0.015], [0.1, 0.12, 0.015]],
]);

/** Give every vertex its share of the nearest bones, fading smoothly from one to the next. */
function skin(geo: THREE.BufferGeometry, names: string[], segments: Segment[], limitArms = false): THREE.BufferGeometry {
  const p = geo.attributes.position;
  const idx = new Uint16Array(p.count * 4);
  const wgt = new Float32Array(p.count * 4);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    // 0 on the body of the hoodie, 1 on the sleeve, along the same seam the stripes follow.
    const sleeve = Math.max(0, Math.min(1, (Math.abs(x) - 0.104 - Math.max(0, 0.7 - y) * 0.56) / 0.066));
    const w = segments.map(([bone, a, b]) => {
      const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2];
      const h = Math.max(0, Math.min(1, ((x - a[0]) * bx + (y - a[1]) * by + (z - a[2]) * bz) / (bx * bx + by * by + bz * bz)));
      const d = Math.hypot(x - a[0] - bx * h, y - a[1] - by * h, z - a[2] - bz * h);
      let k = 1 / Math.pow(d + 0.012, 4.5);
      if (limitArms && /Arm$/.test(bone)) {
        // The body of the hoodie does not follow the arm, only the sleeve does.
        const t = bone.startsWith('Left') === x > 0 ? sleeve : 0;
        k *= t * t * (3 - 2 * t);
      }
      if (limitArms && /Spine|Hips/.test(bone)) k *= 1 - sleeve * sleeve;
      return { n: names.indexOf(bone), k };
    }).sort((a, b) => b.k - a.k).slice(0, 4);
    const sum = w.reduce((s, v) => s + v.k, 0) || 1;
    w.forEach((v, j) => { idx[i * 4 + j] = v.n; wgt[i * 4 + j] = v.k / sum; });
  }
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(wgt, 4));
  return geo;
}

// ---- Face details ------------------------------------------------------------------

function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d')!);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** The iris: warm brown with a dark rim, a big pupil and two highlights. */
function irisTexture(): THREE.CanvasTexture {
  return canvasTexture(256, 256, (g) => {
    const r = g.createRadialGradient(128, 138, 20, 128, 128, 126);
    r.addColorStop(0, '#8a4a22');
    r.addColorStop(0.55, '#6b3518');
    r.addColorStop(0.86, '#43200f');
    r.addColorStop(1, '#22100a');
    g.fillStyle = r;
    g.fillRect(0, 0, 256, 256);
    g.globalAlpha = 0.3;
    g.strokeStyle = '#c07a40';
    g.lineWidth = 3;
    for (let i = 0; i < 40; i++) {
      const a = (i / 40) * Math.PI * 2;
      g.beginPath();
      g.moveTo(128 + Math.cos(a) * 62, 128 + Math.sin(a) * 62);
      g.lineTo(128 + Math.cos(a) * (92 + (i % 3) * 7), 128 + Math.sin(a) * (92 + (i % 3) * 7));
      g.stroke();
    }
    g.globalAlpha = 1;
    g.fillStyle = '#0d0706';
    g.beginPath();
    g.arc(128, 128, 60, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#ffffff';
    g.beginPath();
    g.arc(160, 88, 24, 0, Math.PI * 2);
    g.fill();
    g.globalAlpha = 0.55;
    g.beginPath();
    g.arc(94, 168, 11, 0, Math.PI * 2);
    g.fill();
    g.globalAlpha = 1;
  });
}

function mouthTexture(kind: Expression): THREE.CanvasTexture {
  return canvasTexture(512, 384, (g) => {
    g.lineCap = 'round';
    g.lineJoin = 'round';
    const line = '#8f4630';
    const open = (path: () => void, tongueY: number): void => {
      g.save();
      g.beginPath();
      path();
      g.closePath();
      g.fillStyle = '#6d231f';
      g.fill();
      g.clip();
      g.fillStyle = '#ee8080';
      g.beginPath();
      g.ellipse(256, tongueY, 86, 58, 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#ffffff';
      g.beginPath();
      g.roundRect(130, 84, 252, 58, 20);
      g.fill();
      g.restore();
      g.strokeStyle = line;
      g.lineWidth = 9;
      g.beginPath();
      path();
      g.closePath();
      g.stroke();
    };
    const stroke = (path: () => void, width = 15): void => {
      g.strokeStyle = line;
      g.lineWidth = width;
      g.beginPath();
      path();
      g.stroke();
    };
    switch (kind) {
      case 'joy':
        open(() => { g.moveTo(118, 128); g.quadraticCurveTo(256, 158, 394, 128); g.bezierCurveTo(384, 318, 128, 318, 118, 128); }, 292);
        break;
      case 'surprised':
        g.fillStyle = '#6d231f';
        g.beginPath();
        g.ellipse(256, 200, 54, 74, 0, 0, Math.PI * 2);
        g.fill();
        g.strokeStyle = line;
        g.lineWidth = 10;
        g.stroke();
        break;
      case 'sad':
        stroke(() => { g.moveTo(150, 236); g.quadraticCurveTo(256, 160, 362, 236); });
        break;
      case 'think':
        stroke(() => { g.moveTo(176, 206); g.quadraticCurveTo(262, 178, 356, 206); });
        break;
      case 'neutral':
        stroke(() => { g.moveTo(154, 186); g.quadraticCurveTo(256, 214, 358, 186); });
        break;
      default:
        // The gentle closed smile of the reference sheet, with a soft shadow under the lip.
        stroke(() => { g.moveTo(112, 164); g.bezierCurveTo(176, 214, 336, 214, 400, 164); }, 10);
        stroke(() => { g.moveTo(104, 152); g.quadraticCurveTo(107, 165, 118, 169); }, 8);
        stroke(() => { g.moveTo(408, 152); g.quadraticCurveTo(405, 165, 394, 169); }, 8);
        g.globalAlpha = 0.22;
        stroke(() => { g.moveTo(206, 254); g.quadraticCurveTo(256, 268, 306, 254); }, 14);
        g.globalAlpha = 1;
        break;
    }
  });
}

/** A patch of the face itself, lifted a hair's breadth off the skin, to paint on. */
function facePatch(cx: number, cy: number, w: number, h: number, lift: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(w, h, 24, 16);
  const p = g.attributes.position;
  const n = g.attributes.normal;
  for (let i = 0; i < p.count; i++) {
    const x = cx + p.getX(i), y = cy + p.getY(i);
    const z = frontOf(headField, x, y, 0.22, 0) ?? 0.1;
    const d = gradient(headField, x, y, z);
    p.setXYZ(i, x + d[0] * lift, y + d[1] * lift, z + d[2] * lift);
    n.setXYZ(i, d[0], d[1], d[2]);
  }
  return g;
}

function roundedRect(s: THREE.Shape | THREE.Path, w: number, h: number, r: number): void {
  s.moveTo(-w / 2 + r, -h / 2);
  s.lineTo(w / 2 - r, -h / 2);
  s.absarc(w / 2 - r, -h / 2 + r, r, -Math.PI / 2, 0, false);
  s.lineTo(w / 2, h / 2 - r);
  s.absarc(w / 2 - r, h / 2 - r, r, 0, Math.PI / 2, false);
  s.lineTo(-w / 2 + r, h / 2);
  s.absarc(-w / 2 + r, h / 2 - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(-w / 2, -h / 2 + r);
  s.absarc(-w / 2 + r, -h / 2 + r, r, Math.PI, Math.PI * 1.5, false);
}

export function buildAvatar(): Avatar {
  const root = new THREE.Group();
  const armature = new THREE.Group();
  armature.name = 'Armature';
  armature.scale.setScalar(0.01);
  root.add(armature);
  const bones = new Map<string, THREE.Bone>();
  for (const [name, parent, t, q] of BONES) {
    const b = new THREE.Bone();
    b.name = name;
    b.position.set(...t);
    b.quaternion.set(...q);
    (parent ? bones.get(parent)! : armature).add(b);
    bones.set(name, b);
  }
  root.updateMatrixWorld(true);
  const names = BONES.map((b) => b[0]);
  const skeleton = new THREE.Skeleton(names.map((n) => bones.get(n)!));

  const skinMat = new THREE.MeshPhysicalMaterial({ color: C.skin, roughness: 0.52, sheen: 0.35, sheenRoughness: 0.6, sheenColor: new THREE.Color(0xffb08a), emissive: 0x6b2a12, emissiveIntensity: 0.16 });
  const wear = (geo: THREE.BufferGeometry, material: THREE.Material, cast = true): THREE.SkinnedMesh => {
    const m = new THREE.SkinnedMesh(geo, material);
    m.bind(skeleton, new THREE.Matrix4());
    m.castShadow = cast;
    m.receiveShadow = false;
    // Skinned bounds are unreliable; Affan is always on screen anyway.
    m.frustumCulled = false;
    root.add(m);
    return m;
  };

  // Clothes and hands.
  const hoodie = hoodieField();
  wear(skin(surface(hoodie, [-0.38, 0.45, -0.17], [0.38, 0.95, 0.15], 0.0165), names, [...SPINE, ...ARMS], true), painted('hoodie', 0.86));
  // Small plainly coloured things (tee, soles, laces, zip, strings) end up in one mesh.
  const trims: THREE.BufferGeometry[] = [];
  trims.push(tint(skin(surface(teeField, [-0.14, 0.48, -0.12], [0.14, 0.86, 0.12], 0.022), names, SPINE), C.tee));
  wear(skin(surface(trouserField(), [-0.17, 0.05, -0.12], [0.17, 0.56, 0.12], 0.0185), names, [['Hips', [-0.04, 0.5, 0], [0.04, 0.5, 0]], ...LEGS]), painted('trousers', 0.88));
  const shoes = surface(shoeUpper, [-0.2, -0.01, -0.09], [0.2, 0.16, 0.22], 0.012);
  const footSkin = (g: THREE.BufferGeometry): THREE.BufferGeometry => skin(g, names, mirror([['Foot', [0.1, 0.09, 0.0], [0.105, 0.04, 0.05]], ['ToeBase', [0.122, 0.03, 0.12], [0.13, 0.03, 0.16]]]));
  wear(footSkin(shoes), painted('shoe', 0.5), false);
  const soleGeo = surface(shoeSole, [-0.2, -0.02, -0.12], [0.2, 0.05, 0.22], 0.015);
  trims.push(tint(footSkin(soleGeo), C.sole));
  const laces: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) for (let i = 0; i < 3; i++) {
    const z = 0.042 + i * 0.021;
    const pts = [-0.022, -0.011, 0, 0.011, 0.022].map((x) => {
      const c = Math.cos(FOOT_TURN), k = Math.sin(FOOT_TURN);
      const wx = s * (0.1 + x * c + z * k), wz = 0.02 + z * c - x * k;
      let y = 0.14;
      for (let n = 0; n < 60 && shoeUpper(wx, y, wz) > 0.0005; n++) y -= Math.max(0.0005, shoeUpper(wx, y, wz) * 0.8);
      return new THREE.Vector3(wx, y + 0.0028, wz);
    });
    laces.push(cord(pts, 0.0052, false, 10));
  }
  trims.push(tint(footSkin(mergePlain(laces)), 0xffffff));
  const hands = surface(handField(), [-0.42, 0.42, -0.06], [0.42, 0.6, 0.08], 0.0094);
  const neck = surface(limb([0, 0.8, -0.012], [0, 0.96, -0.004], 0.048, 0.046), [-0.07, 0.74, -0.08], [0.07, 1.02, 0.07], 0.018);
  wear(mergeGeometries([
    skin(hands, names, mirror([['ForeArm', [0.27, 0.584, 0], [0.3, 0.556, 0]], ['Hand', [0.318, 0.538, 0], [0.39, 0.46, 0]]])),
    skin(neck, names, [['Spine', [0, 0.76, -0.01], [0, 0.81, -0.01]], ['neck', [0, 0.83, -0.01], [0, 0.86, -0.01]], ['Head', [0, 0.9, 0], [0, 1.0, 0]]]),
  ])!, skinMat, false);

  // Zip edges, drawstrings and pocket seams, laid on the surface of the hoodie.
  const onHoodie = (x: number, y: number, lift: number): THREE.Vector3 => new THREE.Vector3(x, y, (frontOf(hoodie, x, y, 0.2, -0.05) ?? 0.09) + lift);
  const zip: THREE.BufferGeometry[] = [];
  const strings: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) {
    zip.push(cord(Array.from({ length: 9 }, (_, i) => { const y = 0.474 + i * 0.041; return onHoodie(s * (opening(y) + 0.0075), y, -0.0005); }), 0.0042));
    strings.push(cord([0.815, 0.79, 0.76, 0.73, 0.705].map((y, i) => onHoodie(s * (0.066 - i * 0.0008), y, 0.0035)), 0.0046));
    strings.push(cord([onHoodie(s * 0.127, 0.522, 0), onHoodie(s * 0.122, 0.56, 0), onHoodie(s * 0.106, 0.595, 0), onHoodie(s * 0.09, 0.622, 0), onHoodie(s * 0.072, 0.628, 0)], 0.0024));
    zip.push(cord([onHoodie(s * 0.0628, 0.706, 0.0035), onHoodie(s * 0.0626, 0.69, 0.0035)], 0.0058, false, 4));
  }
  trims.push(tint(skin(mergePlain(zip), names, SPINE), C.grey), tint(skin(mergePlain(strings), names, SPINE), C.navyDark));
  wear(joinTinted(trims), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 }), false);

  // ---- Head: one rigid group, modelled in rest-pose coordinates, carried by the head bone.
  const head = new THREE.Group();
  const bone = bones.get('Head')!;
  // Set down into the collar: a small child has hardly any neck to see.
  head.position.y = -HEAD_TUCK;
  head.updateMatrix();
  head.applyMatrix4(new THREE.Matrix4().copy(bone.matrixWorld).invert());
  bone.add(head);
  const put = (geo: THREE.BufferGeometry, material: THREE.Material, parent: THREE.Object3D = head, cast = false): THREE.Mesh => {
    const m = new THREE.Mesh(geo, material);
    m.castShadow = cast;
    m.frustumCulled = false;
    parent.add(m);
    return m;
  };
  put(surface(headField, [-0.18, 0.91, -0.18], [0.18, 1.28, 0.19], 0.0125), skinMat, head, true);
  put(hairGeometry(), new THREE.MeshStandardMaterial({ color: C.hair, roughness: 0.42 }), head, true);

  // Rosy cheeks and the soft shade inside the ears, painted on the skin.
  const blush = canvasTexture(128, 128, (g) => {
    const r = g.createRadialGradient(64, 64, 4, 64, 64, 62);
    r.addColorStop(0, 'rgba(236,104,84,0.3)');
    r.addColorStop(1, 'rgba(236,104,84,0)');
    g.fillStyle = r;
    g.fillRect(0, 0, 128, 128);
  });
  const blushMat = new THREE.MeshBasicMaterial({ map: blush, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1 });
  put(mergeGeometries([facePatch(0.083, 1.008, 0.066, 0.05, 0.0012), facePatch(-0.083, 1.008, 0.066, 0.05, 0.0012)])!, blushMat);

  // Eyes: a glossy ball, an iris on its surface, and skin lids that really close over it.
  const eyeWhite = new THREE.MeshPhysicalMaterial({ color: 0xfdfcfa, roughness: 0.18, clearcoat: 0.6, clearcoatRoughness: 0.1, emissive: 0xffffff, emissiveIntensity: 0.12 });
  const irisMat = new THREE.MeshPhysicalMaterial({ map: irisTexture(), roughness: 0.15, clearcoat: 1, clearcoatRoughness: 0.05 });
  irisMat.emissive.setHex(0xffffff);
  irisMat.emissiveMap = irisMat.map;
  irisMat.emissiveIntensity = 0.3;
  const lidMat = skinMat.clone();
  lidMat.vertexColors = true;
  lidMat.color.set(0xffffff);
  const irisAngle = 0.5;
  const irisGeo = new THREE.SphereGeometry(EYE_R * 1.008, 24, 6, 0, Math.PI * 2, 0, irisAngle);
  {
    // Lay the round texture flat over the cap, then turn the cap to look forward.
    const p = irisGeo.attributes.position, uv = irisGeo.attributes.uv;
    const rim = EYE_R * 1.008 * Math.sin(irisAngle);
    for (let i = 0; i < p.count; i++) uv.setXY(i, 0.5 + (p.getX(i) / rim) * 0.5, 0.5 - (p.getZ(i) / rim) * 0.5);
    irisGeo.rotateX(Math.PI / 2);
  }
  const lidGeo = new THREE.SphereGeometry(EYE_R * 1.03, 22, 9, 0, Math.PI * 2, 0, Math.PI / 2);
  const lashGeo = new THREE.TorusGeometry(EYE_R * 1.035, 0.0021, 6, 20, Math.PI);
  lashGeo.rotateX(Math.PI / 2);
  const upperGeo = joinTinted([tint(lidGeo.clone(), C.skin), tint(lashGeo, 0x2a1a14)]);
  const lowerGeo = joinTinted([tint(lidGeo.clone(), C.skin)]);
  const whites: THREE.BufferGeometry[] = [];
  const eyes = [-1, 1].map((s) => {
    const g = new THREE.Group();
    g.position.set(s * EYE[0], EYE[1], EYE[2]);
    g.rotation.y = s * 0.1;
    g.scale.set(1.06, 1, 1);
    g.updateMatrix();
    whites.push(new THREE.SphereGeometry(EYE_R, 20, 14).applyMatrix4(g.matrix));
    const iris = put(irisGeo, irisMat, g);
    const upper = new THREE.Group();
    put(upperGeo, lidMat, upper);
    const lower = new THREE.Group();
    put(lowerGeo, lidMat, lower).rotation.x = Math.PI;
    g.add(upper, lower);
    head.add(g);
    return { iris, upper, lower };
  });

  put(mergePlain(whites), eyeWhite);

  // Eyebrows: soft tapering arcs on the brow.
  const brows = [-1, 1].map((s) => {
    const pts = [0.026, 0.045, 0.066, 0.086, 0.101].map((x, i) => {
      const y = 1.118 + [0, 0.0055, 0.0075, 0.003, -0.0075][i];
      return new THREE.Vector3(x, y, (frontOf(headField, x, y, 0.22, 0) ?? 0.13) + 0.002);
    });
    const c = pts[2].clone();
    const geo = cord(pts.map((p) => p.clone().sub(c)), 0.0072, true, 20);
    if (s < 0) { geo.scale(-1, 1, 1); flip(geo); }
    const m = put(geo, new THREE.MeshStandardMaterial({ color: C.hair, roughness: 0.6 }));
    m.position.set(s * c.x, c.y, c.z);
    return { mesh: m, y: c.y };
  });

  const mouths = new Map<Expression, THREE.CanvasTexture>();
  for (const e of ['happy', 'neutral', 'joy', 'surprised', 'sad', 'think'] as Expression[]) mouths.set(e, mouthTexture(e));
  const mouthMat = new THREE.MeshBasicMaterial({ map: mouths.get('happy')!, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  put(facePatch(0, 0.9835, 0.138, 0.1035, 0.0016), mouthMat);

  // Glasses: rounded black rectangles, blue on the front of each temple arm and at its tip.
  const W = 0.106, H = 0.076, RIM = 0.0048;
  // The rim is one round bar bent into a rounded rectangle, a little deeper than it is wide.
  const bar = RIM * 0.78;
  const [hw, hh, corner] = [(W - RIM) / 2, (H - RIM) / 2, 0.018];
  const loop: THREE.Vector3[] = [];
  [[1, 1], [-1, 1], [-1, -1], [1, -1]].forEach(([sx, sy], q) => {
    for (let k = 0; k <= 4; k++) {
      const a = (q + k / 4) * (Math.PI / 2);
      loop.push(new THREE.Vector3(sx * (hw - corner) + Math.cos(a) * corner, sy * (hh - corner) + Math.sin(a) * corner, 0));
    }
  });
  const rimGeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(loop, true, 'centripetal'), 56, bar, 8, true);
  rimGeo.scale(1, 1, 1.3).translate(0, 0, 0.0025);
  const lensShape = new THREE.Shape();
  roundedRect(lensShape, W - RIM * 2, H - RIM * 2, 0.0165);
  const lensMat = new THREE.MeshPhysicalMaterial({ color: 0xffffff, transparent: true, opacity: 0.07, roughness: 0.05, depthWrite: false });
  const FZ = 0.1665;
  const frames: THREE.BufferGeometry[] = [];
  const blues: THREE.BufferGeometry[] = [];
  const lenses: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) {
    const place = (g: THREE.BufferGeometry): THREE.BufferGeometry => g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(s * 0.066, 1.064, FZ - 0.004), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, s * 0.16, 0)), new THREE.Vector3(1, 1, 1)));
    frames.push(place(rimGeo.clone()));
    lenses.push(place(new THREE.ShapeGeometry(lensShape, 10)));
    const arm = (x0: number, z0: number, x1: number, z1: number, y0: number, y1: number, h: number, t: number): THREE.BufferGeometry => {
      const g = new THREE.CapsuleGeometry(0.5, 1, 6, 12);
      const a = new THREE.Vector3(s * x0, y0, z0), b = new THREE.Vector3(s * x1, y1, z1);
      const d = b.clone().sub(a);
      const len = d.length();
      g.scale(t, len / 2, h);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
      return g.applyMatrix4(new THREE.Matrix4().compose(a.add(b).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1))).toNonIndexed();
    };
    frames.push(arm(0.116, 0.152, 0.132, 0.136, 1.077, 1.078, 0.012, 0.0075));
    blues.push(arm(0.13, 0.14, 0.153, 0.062, 1.078, 1.077, 0.012, 0.007));
    frames.push(arm(0.1525, 0.066, 0.158, -0.012, 1.077, 1.072, 0.011, 0.0068));
    blues.push(arm(0.157, -0.028, 0.15, -0.056, 1.07, 1.046, 0.0115, 0.0085));
  }
  const bridge = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new THREE.Vector3(-0.0155, 1.072, FZ - 0.001), new THREE.Vector3(0, 1.0765, FZ + 0.003), new THREE.Vector3(0.0155, 1.072, FZ - 0.001)]), 12, 0.0042, 10, false);
  frames.push(bridge.toNonIndexed());
  put(joinTinted([...frames.map((g) => tint(g, C.black)), ...blues.map((g) => tint(g, C.blue))]), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.32 }));
  put(mergePlain(lenses), lensMat).renderOrder = 2;

  const api: Avatar = {
    root,
    bones,
    setLids(open) {
      const up = 0.56 * Math.min(1.35, open) - 0.16 * (1 - Math.min(1, open));
      const down = 0.52 * Math.min(1.2, open) + 0.16 * (1 - Math.min(1, open));
      for (const e of eyes) {
        e.upper.rotation.x = -up;
        e.lower.rotation.x = down;
      }
    },
    setBrows(raise, tilt, cock) {
      brows.forEach((b, i) => {
        const s = i ? 1 : -1;
        b.mesh.position.y = b.y + raise + (i ? cock : 0);
        b.mesh.rotation.z = s * -tilt;
      });
    },
    setMouth(e) {
      mouthMat.map = mouths.get(e)!;
    },
    setGaze(x, y) {
      for (const e of eyes) e.iris.rotation.set(-y * 0.22, x * 0.28, 0);
    },
  };
  api.setLids(1);
  return api;
}

/** Reverse the winding after mirroring so the outside stays outside. */
function flip(g: THREE.BufferGeometry): void {
  const i = g.index!;
  for (let n = 0; n < i.count; n += 3) {
    const a = i.getX(n);
    i.setX(n, i.getX(n + 1));
    i.setX(n + 1, a);
  }
  g.computeVertexNormals();
}
