import * as THREE from 'three';
import { buildAvatar, type Avatar, type Expression } from './avatar';

/**
 * Affan. His body is modelled in code (see avatar.ts); this file moves him.
 * Ten recorded motion clips drive the skeleton. Until they have loaded, or if
 * they cannot be, a simple pose blender moves the same skeleton instead. The
 * face (blinking eyes, brows, mouth, glances) always runs from here.
 */

export type { Expression };

export type Emote =
  | 'none' | 'celebrate' | 'think' | 'surprised' | 'sad' | 'victory' | 'wave';

export interface LocomotionState {
  speed: number;
  grounded: boolean;
  vy: number;
  running: boolean;
}

/** Ground speed (world units per second) at which each clip's feet match the floor at normal playback. */
const WALK_CLIP_SPEED = 1.8;
const RUN_CLIP_SPEED = 4.7;
/** Below this ground speed Affan strolls (walk clip); above it he jogs or runs (run clip). */
const JOG_FROM = 2.6;
/** Fraction of the jump clip to skip (its crouch) and its playback rate, tuned to the game's 0.75 s jump. */
const JUMP_START = 0.3;
const JUMP_RATE = 0.7;
/** The fall clip is a full skydive pose, so it is kept for long drops only. */
const LONG_FALL_SPEED = -9.5;

interface Pose {
  armLx: number; armLz: number;
  armRx: number; armRz: number;
  foreL: number; foreR: number;
  legL: number; legR: number;
  kneeL: number; kneeR: number;
  lean: number; twist: number;
  headX: number; headZ: number; headY: number;
  y: number; squash: number;
}

const REST: Pose = {
  armLx: 0, armLz: 0.16, armRx: 0, armRz: -0.16, foreL: 0.15, foreR: 0.15,
  legL: 0, legR: 0, kneeL: 0, kneeR: 0, lean: 0, twist: 0,
  headX: 0, headZ: 0, headY: 0, y: 0, squash: 1,
};

const X = new THREE.Vector3(1, 0, 0);
const Z = new THREE.Vector3(0, 0, 1);
/** How far his arms stand away from his sides in the skeleton's rest pose. */
const REST_ARM = 0.72;

export class Affan {
  readonly root = new THREE.Group();
  private avatar: Avatar = buildAvatar();
  /** Rest rotation of each bone: its own, and the inverse of its parent's in the world. */
  private rest = new Map<string, { local: THREE.Quaternion; world: THREE.Quaternion; parentInv: THREE.Quaternion }>();

  private pose: Pose = { ...REST };
  private target: Pose = { ...REST };
  private phase = 0;
  private time = 0;
  private emote: Emote = 'none';
  private emoteTime = 0;
  private emoteDuration = 0;
  private landTimer = 0;
  private baseExpression: Expression = 'happy';
  private expression: Expression | null = null;
  /** Current animation name, exposed for the HUD and automated tests. */
  animation = 'idle';
  /** Fires on each footfall so the game can play a step sound. */
  onStep: (() => void) | null = null;
  private lastStepSide = 0;

  // Face, each value easing toward where the expression wants it.
  private blink = 2;
  private face = { lids: 1, raise: 0, tilt: 0, cock: 0, gazeX: 0, gazeY: 0 };

  /** The recorded motion clips; null while loading, or if they could not be loaded. */
  private motion: { mixer: THREE.AnimationMixer; actions: Map<string, THREE.AnimationAction> } | null = null;
  private modelClip = '';
  private modelAction: THREE.AnimationAction | null = null;
  private sadBlend = 0;

  constructor() {
    this.root.add(this.avatar.root);
    this.avatar.root.updateMatrixWorld(true);
    for (const [name, bone] of this.avatar.bones) {
      this.rest.set(name, {
        local: bone.quaternion.clone(),
        world: bone.getWorldQuaternion(new THREE.Quaternion()),
        parentInv: bone.parent!.getWorldQuaternion(new THREE.Quaternion()).invert(),
      });
    }
  }

  // ---- Motion clips -------------------------------------------------------------

  /** True once the recorded clips are driving him. */
  get usingModel(): boolean {
    return this.motion !== null;
  }

  /** Load the motion clips. Resolves false (keeping the pose blender) if the file is missing or cannot be read. */
  async loadModel(url: string): Promise<boolean> {
    try {
      const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
        import('three/examples/jsm/loaders/GLTFLoader.js'),
        import('three/examples/jsm/libs/meshopt_decoder.module.js'),
      ]);
      const loader = new GLTFLoader();
      loader.setMeshoptDecoder(MeshoptDecoder);
      let gltf;
      if (url.endsWith('.txt')) {
        // Some static hosts only serve text and media types, so the clips may ship as base64 text.
        const res = await fetch(url);
        if (!res.ok) throw new Error(`motion fetch failed: ${res.status}`);
        const bytes = Uint8Array.from(atob((await res.text()).trim()), (c) => c.charCodeAt(0));
        gltf = await loader.parseAsync(bytes.buffer, '');
      } else {
        gltf = await loader.loadAsync(url);
      }
      const mixer = new THREE.AnimationMixer(this.avatar.root);
      const actions = new Map<string, THREE.AnimationAction>();
      for (const clip of gltf.animations) actions.set(clip.name, mixer.clipAction(clip));
      if (!actions.has('idle')) return false;
      this.motion = { mixer, actions };
      this.modelClip = '';
      return true;
    } catch (err) {
      console.warn('Affan: motion clips not loaded, using the built-in poses.', err);
      return false;
    }
  }

  /** Clips that play once and hold their last frame. */
  private static readonly ONE_SHOT = new Set(['jump']);

  private driveModel(name: string, dt: number, loco: LocomotionState): void {
    const m = this.motion!;
    const wanted: Record<string, string> = {
      idle: 'idle', land: 'idle', sad: 'idle', walk: 'walk', run: 'run', jump: 'jump', fall: 'fall',
      celebrate: 'celebrate', victory: 'victory', think: 'think', surprised: 'surprised', wave: 'wave',
    };
    let clip = wanted[name] ?? 'idle';
    if (clip === 'walk' || clip === 'run') clip = loco.speed > JOG_FROM ? 'run' : 'walk';
    // Short drops keep the open-armed jump pose.
    if (clip === 'fall' && loco.vy > LONG_FALL_SPEED) clip = 'jump';
    if (!m.actions.has(clip)) clip = clip === 'run' && m.actions.has('walk') ? 'walk' : 'idle';
    if (clip !== this.modelClip) {
      const next = m.actions.get(clip)!;
      next.reset();
      next.enabled = true;
      if (Affan.ONE_SHOT.has(clip)) {
        next.setLoop(THREE.LoopOnce, 1);
        next.clampWhenFinished = true;
        // Skip the wind-up so the pose matches a jump that has already left the ground.
        next.time = Math.min(next.getClip().duration * JUMP_START, next.getClip().duration);
      } else {
        next.setLoop(THREE.LoopRepeat, Infinity);
      }
      const fade = clip === 'jump' || this.modelClip === 'jump' || this.modelClip === 'fall' ? 0.1 : 0.2;
      // Landing from a jump goes straight back to the same jump pose if he takes off again.
      if (clip === 'jump' && this.modelAction === next) next.time = next.getClip().duration * JUMP_START;
      if (this.modelAction) next.crossFadeFrom(this.modelAction, fade, false);
      next.play();
      this.modelAction = next;
      this.modelClip = clip;
    }
    // Feet keep pace with the ground speed.
    const action = this.modelAction!;
    if (clip === 'walk') action.timeScale = Math.max(0.6, loco.speed / WALK_CLIP_SPEED);
    else if (clip === 'run') action.timeScale = Math.max(0.7, loco.speed / RUN_CLIP_SPEED);
    else if (clip === 'jump') action.timeScale = JUMP_RATE;
    else action.timeScale = 1;
    m.mixer.update(dt);

    // Layered on top of the clip: the "sad" slump.
    this.sadBlend += ((name === 'sad' ? 1 : 0) - this.sadBlend) * (1 - Math.exp(-dt * 8));
    if (this.sadBlend > 0.01) {
      this.avatar.bones.get('Head')!.rotation.x += 0.36 * this.sadBlend;
      this.avatar.bones.get('Spine01')!.rotation.x += 0.18 * this.sadBlend;
    }
  }

  /** Turn a bone from its rest pose by a rotation given in Affan's own frame. */
  private turn(name: string, q: THREE.Quaternion): void {
    const r = this.rest.get(name)!;
    this.avatar.bones.get(name)!.quaternion.copy(r.parentInv).multiply(q).multiply(r.world);
  }

  /** Without clips, the blended pose moves the skeleton directly. */
  private drivePose(): void {
    const p = this.pose;
    const q = new THREE.Quaternion();
    const r = new THREE.Quaternion();
    const about = (x: number, z: number): THREE.Quaternion => q.setFromAxisAngle(X, x).multiply(r.setFromAxisAngle(Z, z));
    // The pose names sides as seen on screen: its "L" is his right.
    this.turn('RightArm', about(p.armLx, REST_ARM - p.armLz));
    this.turn('LeftArm', about(p.armRx, -p.armRz - REST_ARM));
    this.turn('RightForeArm', about(-p.foreL, 0));
    this.turn('LeftForeArm', about(-p.foreR, 0));
    this.turn('RightUpLeg', about(-p.legL, 0));
    this.turn('LeftUpLeg', about(-p.legR, 0));
    this.turn('RightLeg', about(-p.kneeL, 0));
    this.turn('LeftLeg', about(-p.kneeR, 0));
    this.turn('Spine02', about(p.lean, 0));
    this.turn('Head', q.setFromEuler(new THREE.Euler(p.headX, p.headY, p.headZ)));
  }

  // ---- Animation --------------------------------------------------------------

  /** Trigger a timed emote animation (celebrate, think, surprised, sad, victory, wave). */
  play(emote: Emote, duration = 1.6): void {
    this.emote = emote;
    this.emoteTime = 0;
    this.emoteDuration = duration;
  }

  get currentEmote(): Emote {
    return this.emote;
  }

  setExpression(e: Expression): void {
    this.baseExpression = e;
  }

  /** Call when the body lands so the squash-and-stretch plays. */
  notifyLanded(): void {
    this.landTimer = 0.22;
  }

  update(dt: number, loco: LocomotionState): void {
    this.time += dt;
    const t = this.target;
    Object.assign(t, REST);
    let expr: Expression = this.baseExpression;
    let name = 'idle';
    const s = Math.sin;
    const T = this.time;

    if (this.emote !== 'none') {
      this.emoteTime += dt;
      if (this.emoteTime >= this.emoteDuration) this.emote = 'none';
    }
    if (this.landTimer > 0) this.landTimer -= dt;

    if (!loco.grounded && this.emote !== 'victory') {
      if (loco.vy > 0.5) {
        name = 'jump';
        t.armLx = -0.5; t.armLz = 2.2;
        t.armRx = -0.5; t.armRz = -2.2;
        t.legL = 0.75; t.kneeL = -1.25;
        t.legR = -0.25; t.kneeR = -0.7;
        t.lean = -0.08;
        t.squash = 1.07;
        expr = 'joy';
      } else {
        name = 'fall';
        const flail = s(T * 18) * 0.35;
        t.armLx = flail; t.armLz = 2.05 + flail * 0.3;
        t.armRx = -flail; t.armRz = -2.05 + flail * 0.3;
        t.legL = 0.3 + flail * 0.5; t.kneeL = -0.5;
        t.legR = 0.3 - flail * 0.5; t.kneeR = -0.5;
        t.lean = 0.1;
        expr = loco.vy < -9 ? 'surprised' : 'happy';
      }
    } else if (this.emote === 'celebrate') {
      name = 'celebrate';
      const b = Math.abs(s(T * 9));
      t.y = b * 0.16;
      t.armLz = 2.55 + s(T * 14) * 0.25;
      t.armRz = -2.55 - s(T * 14 + 1) * 0.25;
      t.legL = b * 0.25; t.kneeL = -b * 0.5;
      t.legR = b * 0.25; t.kneeR = -b * 0.5;
      t.headX = -0.15;
      expr = 'joy';
    } else if (this.emote === 'victory') {
      name = 'victory';
      const sway = s(T * 6);
      t.y = Math.abs(s(T * 6)) * 0.1;
      t.twist = sway * 0.5;
      t.lean = 0;
      t.armLz = 1.4 + sway * 1.0; t.armLx = -0.3;
      t.armRz = -1.4 + sway * 1.0; t.armRx = -0.3;
      t.foreL = 0.9; t.foreR = 0.9;
      t.legL = Math.max(0, sway) * 0.5; t.kneeL = -Math.max(0, sway) * 0.8;
      t.legR = Math.max(0, -sway) * 0.5; t.kneeR = -Math.max(0, -sway) * 0.8;
      t.headZ = sway * 0.18;
      expr = 'joy';
    } else if (this.emote === 'think') {
      name = 'think';
      t.armRx = -1.25; t.armRz = 0.25; t.foreR = 2.05;
      t.armLx = -0.5; t.armLz = -0.55; t.foreL = 1.3;
      t.headZ = -0.14; t.headX = -0.08; t.headY = 0.2;
      expr = 'think';
    } else if (this.emote === 'surprised') {
      name = 'surprised';
      const k = Math.min(1, this.emoteTime * 8);
      t.armLz = 1.25 * k; t.armRz = -1.25 * k;
      t.armLx = -0.4; t.armRx = -0.4;
      t.lean = -0.16; t.headX = -0.12;
      t.y = Math.max(0, s(Math.min(this.emoteTime, 0.3) * 10.4)) * 0.12;
      expr = 'surprised';
    } else if (this.emote === 'sad') {
      name = 'sad';
      t.headX = 0.42; t.lean = 0.16;
      t.armLz = 0.05; t.armRz = -0.05;
      t.armLx = 0.12; t.armRx = 0.12;
      t.squash = 0.97;
      expr = 'sad';
    } else if (this.emote === 'wave') {
      name = 'wave';
      t.armRz = -2.5 + s(T * 10) * 0.35; t.foreR = 0.5;
      t.headZ = 0.08;
      expr = 'joy';
    } else if (loco.speed > 0.35) {
      const run = loco.running && loco.speed > 4;
      name = run ? 'run' : 'walk';
      const rate = run ? 2.6 : 2.9;
      this.phase += dt * loco.speed * rate;
      const sw = s(this.phase);
      const amp = run ? 1.0 : 0.62;
      t.legL = sw * amp; t.legR = -sw * amp;
      t.kneeL = -Math.max(0, -Math.cos(this.phase)) * (run ? 1.35 : 0.75);
      t.kneeR = -Math.max(0, Math.cos(this.phase)) * (run ? 1.35 : 0.75);
      t.armLx = -sw * amp * 0.95; t.armRx = sw * amp * 0.95;
      t.foreL = run ? 1.25 : 0.4; t.foreR = run ? 1.25 : 0.4;
      t.lean = run ? 0.24 : 0.07;
      t.y = Math.abs(Math.cos(this.phase)) * (run ? 0.07 : 0.035);
      t.twist = sw * 0.1;
      const side = sw > 0 ? 1 : -1;
      if (side !== this.lastStepSide) {
        this.lastStepSide = side;
        this.onStep?.();
      }
    } else {
      // Idle: breathing, a little sway, an occasional glance.
      t.squash = 1 + s(T * 2.2) * 0.012;
      t.headZ = s(T * 0.7) * 0.035;
      t.headY = s(T * 0.45) * 0.14;
      t.armLz = 0.16 + s(T * 2.2) * 0.02;
      t.armRz = -0.16 - s(T * 2.2) * 0.02;
    }

    if (this.landTimer > 0 && loco.grounded) {
      const k = this.landTimer / 0.22;
      t.squash = 1 - 0.2 * k;
      t.kneeL -= 0.5 * k; t.kneeR -= 0.5 * k;
      t.legL += 0.25 * k; t.legR += 0.25 * k;
      if (name === 'idle' || name === 'walk' || name === 'run') name = 'land';
    }
    this.animation = name;

    // Blend toward the target pose; fast enough to feel snappy, slow enough to hide pops.
    const k = 1 - Math.exp(-dt * 16);
    const p = this.pose;
    (Object.keys(p) as (keyof Pose)[]).forEach((key) => {
      p[key] += (t[key] - p[key]) * k;
    });

    // Landing squash, stretch and the startled hop apply to the whole figure.
    const body = this.avatar.root;
    body.scale.set(1 + (1 - p.squash) * 0.6, p.squash, 1 + (1 - p.squash) * 0.6);
    body.position.y = !this.motion || name === 'surprised' ? p.y : 0;
    if (this.motion) this.driveModel(name, dt, loco);
    else this.drivePose();
    this.updateFace(dt, expr);
  }

  private updateFace(dt: number, expr: Expression): void {
    if (expr !== this.expression) {
      this.expression = expr;
      this.avatar.setMouth(expr);
    }
    this.blink -= dt;
    let shut = 1;
    if (this.blink < 0.14) shut = Math.min(1, Math.abs(this.blink - 0.07) / 0.07);
    if (this.blink < 0) this.blink = 2 + Math.random() * 3;
    const want = { lids: 1, raise: 0, tilt: 0, cock: 0, gazeX: Math.sin(this.time * 0.45) * 0.35, gazeY: 0 };
    switch (expr) {
      case 'surprised': want.lids = 1.3; want.raise = 0.011; shut = 1; break;
      case 'sad': want.lids = 0.82; want.tilt = 0.3; want.raise = 0.003; want.gazeY = -0.6; break;
      case 'joy': want.lids = 0.9; want.raise = 0.007; want.gazeX = 0; break;
      case 'think': want.raise = 0.002; want.tilt = -0.08; want.cock = 0.009; want.gazeX = -0.7; want.gazeY = 0.8; break;
      default: break;
    }
    const k = 1 - Math.exp(-dt * 14);
    const f = this.face;
    (Object.keys(f) as (keyof typeof f)[]).forEach((key) => { f[key] += (want[key] - f[key]) * k; });
    this.avatar.setLids(f.lids * shut);
    this.avatar.setBrows(f.raise, f.tilt, f.cock);
    this.avatar.setGaze(f.gazeX, f.gazeY);
  }
}
