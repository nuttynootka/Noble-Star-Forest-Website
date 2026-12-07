/**
 * 3D unroll for the header dropdowns.
 *
 * The plates hang from the tab on chains like a carpet that is unrolled from a
 * bar. The motion comes from the "plate chain unroll" prototype
 * (prototypes/plate-chain-unroll.html on the drop-down-animations branch): a
 * cannon-es rigid-body simulation with tension-only chains, a roll that peels
 * one plate at a time, and a settle phase that eases to rest and then stops the
 * simulation completely.
 *
 * Differences from the prototype:
 *  - the plates are the real, clickable frosted-glass HTML links, positioned
 *    with CSS matrix3d from the physics bodies (no WebGL canvas);
 *  - plates can have different widths (they follow the label length);
 *  - closing rolls the ladder up quickly, bottom plate first, instead of
 *    jumping back to the roll.
 *
 * World units are metres. One plate is 0.75 m tall, and `scale` converts that
 * to the plate's real pixel height, so the motion keeps the prototype's
 * proportions at any size.
 */
import * as CANNON from "cannon-es";

/** The tuned settings (from the prototype's tuning drawer). */
export const LADDER_PARAMS = {
  gravity: -20,
  chainLength: 0.36,
  linearDamping: 0.16,
  angularDamping: 0.01,
  stagger: 135, // ms between plates leaving the roll
  turbulence: 0,
  settle: 4, // seconds of swing before easing to rest
};

/** Internal tunables (no slider in the prototype). */
export const LADDER_TUNE = {
  dt: 1 / 60,
  chainStiffness: 6000000,
  chainRelax: 3,
  chainEngageSlack: 0.002,
  chainMaxForce: 1000000,
  plateMass: 1,
  massJitter: 0.16,
  dampJitter: 0.3,
  releaseTwist: 0.32,
  windForce: 2.2,
  barSwayX: 0.09,
  barSwayZ: 0.07,
  barYaw: 0.06,
  gust: 2.6,
  maxStretch: 0.03,
  dragMaxForce: 90,
  rollDamping: 0.9,
  releaseAngle: 35,
  releaseFallback: 0.6,
  hingeFriction: 0.9,
  settleDamping: 3,
  glideSpeed: 0.18,
  glideTime: 0.5,
  sleepSpeed: 0.035,
  sleepHold: 0.45,
};

/** Roll-up on close: bottom plate first, each folds up into the plate above. */
export const LADDER_REEL = {
  gap: 0.055, // seconds between one plate starting and the next one up
  time: 0.3, // seconds one plate takes to fold up
  kick: 0.45, // small swing given to the plate above when one arrives
};

export const ladderCloseDurationSec = (count: number) => (count - 1) * LADDER_REEL.gap + LADDER_REEL.time + 0.05;

const TUNE = LADDER_TUNE;
const PM = { hy: 0.375, hz: 0.06, ay: 0.35 }; // plate half height / half thickness / chain anchor height
const BAR_ATTACH_Y = -0.055;
const BAR_R = 0.05;
const PERSPECTIVE_PX = 700;
const G = { BAR: 1, ROLL: 2, FREE: 4, NONE: 0 };

type Mode = "free" | "reel" | "held";
type State = "closed" | "rolled" | "unrolling" | "swinging" | "settled" | "closing";

interface Rec {
  body: CANNON.Body;
  m: number;
  ld: number;
  ad: number;
  ph: number[];
  inRoll: boolean;
  mode: Mode;
  modeAt: number;
  reelU: number;
  fromP: CANNON.Vec3;
  fromQ: CANNON.Quaternion;
}

interface RopeInfo {
  c: RopeConstraint;
  from: number; // -1 = the bar
  to: number;
  side: number;
}

/**
 * Tension-only chain between two body-local anchor points. cannon-es's own
 * DistanceConstraint joins body centres and pushes as well as pulls, so this
 * builds the same ContactEquation with anchors and the force clamped to "pull only".
 */
class RopeConstraint extends CANNON.Constraint {
  pivotA: CANNON.Vec3;
  pivotB: CANNON.Vec3;
  length: number;
  distance: number;
  eq: CANNON.ContactEquation;
  private rA = new CANNON.Vec3();
  private rB = new CANNON.Vec3();
  private wA = new CANNON.Vec3();
  private wB = new CANNON.Vec3();
  private tmp = new CANNON.Vec3();

  constructor(bodyA: CANNON.Body, pivotA: CANNON.Vec3, bodyB: CANNON.Body, pivotB: CANNON.Vec3, length: number) {
    super(bodyA, bodyB, { collideConnected: true, wakeUpBodies: true });
    this.pivotA = pivotA.clone();
    this.pivotB = pivotB.clone();
    this.length = length;
    this.distance = length;
    const eq = new CANNON.ContactEquation(bodyA, bodyB, TUNE.chainMaxForce);
    eq.minForce = -TUNE.chainMaxForce; // negative impulse = pull B toward A
    eq.maxForce = 0; // never push
    eq.setSpookParams(TUNE.chainStiffness, TUNE.chainRelax, TUNE.dt);
    this.eq = eq;
    this.equations.push(eq);
  }

  update() {
    const A = this.bodyA;
    const B = this.bodyB;
    const eq = this.eq;
    const n = eq.ni;
    A.quaternion.vmult(this.pivotA, this.rA);
    B.quaternion.vmult(this.pivotB, this.rB);
    A.position.vadd(this.rA, this.wA);
    B.position.vadd(this.rB, this.wB);
    this.wB.vsub(this.wA, n);
    const d = n.length();
    this.distance = d;
    if (d < 1e-6) n.set(0, -1, 0);
    else n.scale(1 / d, n);
    // g = n.(xB + rj - xA - ri) = d - length
    n.scale(this.length * 0.5, this.tmp);
    this.rA.vadd(this.tmp, eq.ri);
    this.rB.vsub(this.tmp, eq.rj);
    eq.enabled = d > this.length - TUNE.chainEngageSlack;
  }
}

const V = (x: number, y: number, z: number) => new CANNON.Vec3(x, y, z);
const sym = () => Math.random() * 2 - 1;
const smooth = (u: number) => u * u * (3 - 2 * u);

/** Rotate (x, y, z) by quaternion q. */
function qrot(q: CANNON.Quaternion, x: number, y: number, z: number): [number, number, number] {
  const ix = q.w * x + q.y * z - q.z * y;
  const iy = q.w * y + q.z * x - q.x * z;
  const iz = q.w * z + q.x * y - q.y * x;
  const iw = -q.x * x - q.y * y - q.z * z;
  return [
    ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y,
    iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z,
    iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x,
  ];
}

// A wave from summed sines: smooth pseudo-random signal with no per-frame jitter.
const wave = (t: number, ph: number, a: number, b: number) => Math.sin(t * a + ph) + 0.55 * Math.sin(t * b + ph * 1.7);

export class LadderPhysics {
  private els: HTMLElement[];
  private chainEls: Array<[HTMLElement | null, HTMLElement | null]>;
  private reduced: boolean;
  private n: number;

  // Layout, in CSS pixels.
  private widths: number[];
  private H = 28;
  private lead = 22;
  private scale = 28 / (2 * PM.hy); // pixels per metre
  private ax = 0.5; // chain anchor half-spacing, metres
  private leadLen = 0.59; // bar to first plate, metres

  // Simulation.
  private params = { ...LADDER_PARAMS };
  private world!: CANNON.World;
  private bar!: CANNON.Body;
  private recs: Rec[] = [];
  private ropes: RopeInfo[] = [];
  private locks: Array<CANNON.LockConstraint | null> = [];
  private state: State = "closed";
  private sleeping = true;
  private simTime = 0;
  private nextRelease = 1;
  private nextReleaseAt = 0;
  private lastReleaseAt = 0;
  private quiet = 0;
  private calm = 0;
  private closeAt = 0;
  private barYaw = 0;
  private glide: null | { t: number; from: Array<{ pos: CANNON.Vec3; q: CANNON.Quaternion }>; to: Array<{ pos: CANNON.Vec3; q: CANNON.Quaternion }> } = null;

  private raf = 0;
  private last = 0;
  private tmpA = V(0, 0, 0);
  private tmpB = V(0, 0, 0);
  private qTmp = new CANNON.Quaternion();

  constructor(opts: {
    plates: HTMLElement[];
    chains: Array<[HTMLElement | null, HTMLElement | null]>;
    reducedMotion: boolean;
  }) {
    this.els = opts.plates;
    this.chainEls = opts.chains;
    this.reduced = opts.reducedMotion;
    this.n = this.els.length;
    this.widths = this.els.map(() => 160);
    for (const el of this.els) {
      el.style.transformOrigin = "0 0";
      el.style.transition = "opacity 90ms linear";
    }
    for (const pair of this.chainEls) for (const c of pair) if (c) c.style.transformOrigin = "0 0";
    this.build();
    this.render();
  }

  setReducedMotion(reduced: boolean) {
    this.reduced = reduced;
  }

  setGeometry(widths: number[], height: number, lead: number) {
    const w = this.els.map((_, i) => widths[i] ?? widths[0] ?? 160);
    const h = height || this.H;
    const l = Math.max(20, lead);
    const same =
      w.every((v, i) => Math.abs(v - this.widths[i]) < 0.5) && Math.abs(h - this.H) < 0.5 && Math.abs(l - this.lead) < 0.5;
    if (same) return;
    const wasShown = this.state !== "closed";
    this.widths = w;
    this.H = h;
    this.lead = l;
    this.build();
    if (wasShown) {
      this.hangStill();
      this.state = "settled";
    }
    this.render();
  }

  open() {
    if (this.n < 2 || this.state === "unrolling" || this.state === "swinging" || this.state === "settled" || this.state === "rolled") {
      return;
    }
    if (this.reduced) {
      this.hangStill();
      this.state = "settled";
      this.render();
      return;
    }
    this.reroll(); // from closed, or from a half-finished close: start again from the roll
    this.state = "unrolling";
    this.nextRelease = 1;
    this.nextReleaseAt = this.simTime;
    this.lastReleaseAt = this.simTime;
    this.applyDamping();
    this.wake();
    this.render();
    this.start();
  }

  close() {
    if (this.state === "closed" || this.state === "closing") return;
    if (this.reduced) {
      this.finishClose();
      this.render();
      return;
    }
    this.clearLocks();
    for (const p of this.recs) {
      if (p.inRoll) this.setGroup(p, false);
      p.mode = "free";
    }
    this.state = "closing";
    this.closeAt = this.simTime;
    this.glide = null;
    this.sleeping = false;
    this.quiet = 0;
    this.start();
  }

  /** A pointer brushing or pressing a plate. x, y are pixels from the ladder's top centre; vx, vy are px/s. */
  poke(idx: number, x: number, y: number, vx: number, vy: number) {
    if (this.reduced || this.state === "closed" || this.state === "closing" || this.state === "rolled") return;
    const r = this.recs[idx];
    if (!r || r.inRoll || r.mode !== "free") return;
    if (this.state === "settled") this.state = "swinging";
    const b = r.body;
    const s = this.scale;
    const k = (0.22 * b.mass) / s;
    const relX = Math.max(-1, Math.min(1, x / s - b.position.x));
    const relY = Math.max(-0.4, Math.min(0.4, -y / s + BAR_ATTACH_Y - b.position.y));
    b.applyImpulse(V(vx * k, -vy * k * 0.5, -Math.abs(vx) * k * 0.25), V(relX, relY, 0));
    this.glide = null;
    this.wake();
    this.start();
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  // ---- world construction -------------------------------------------------

  private build() {
    const n = this.n;
    this.scale = this.H / (2 * PM.hy);
    const s = this.scale;
    const minW = Math.min(...this.widths);
    const ahPx = Math.max(8, Math.min(0.3 * this.widths[0], 0.45 * minW - 4));
    this.ax = ahPx / s;
    this.leadLen = Math.max(0.25, this.lead / s);

    const world = new CANNON.World({ gravity: V(0, this.params.gravity, 0) });
    (world.solver as CANNON.GSSolver).iterations = 20;
    world.broadphase = new CANNON.NaiveBroadphase();
    world.quatNormalizeFast = false;
    world.quatNormalizeSkip = 0;
    world.allowSleep = false;
    this.world = world;

    const plateMat = new CANNON.Material("plate");
    const barMat = new CANNON.Material("bar");
    world.addContactMaterial(
      new CANNON.ContactMaterial(plateMat, plateMat, {
        friction: 0.22,
        restitution: 0.3,
        contactEquationStiffness: 4e6,
        contactEquationRelaxation: 3,
      }),
    );
    world.addContactMaterial(new CANNON.ContactMaterial(plateMat, barMat, { friction: 0.3, restitution: 0.25 }));

    const maxHx = Math.max(...this.widths) / 2 / s;
    this.bar = new CANNON.Body({
      type: CANNON.Body.KINEMATIC,
      mass: 0,
      material: barMat,
      collisionFilterGroup: G.BAR,
      collisionFilterMask: G.FREE | G.ROLL,
    });
    this.bar.addShape(new CANNON.Box(V(maxHx + 0.4, BAR_R, BAR_R)));
    this.bar.position.set(0, 0, 0);
    world.addBody(this.bar);
    this.barYaw = 0;

    this.recs = [];
    for (let k = 0; k < n; k++) {
      const m = TUNE.plateMass * (1 + sym() * TUNE.massJitter * 0.5);
      const body = new CANNON.Body({
        mass: m,
        material: plateMat,
        collisionFilterGroup: G.ROLL,
        collisionFilterMask: G.BAR | G.FREE,
      });
      body.addShape(new CANNON.Box(V(this.widths[k] / 2 / s, PM.hy, PM.hz)));
      world.addBody(body);
      this.recs.push({
        body,
        m,
        ld: 1 + sym() * TUNE.dampJitter * 0.5,
        ad: 1 + sym() * TUNE.dampJitter * 0.5,
        ph: Array.from({ length: 8 }, () => Math.random() * Math.PI * 2),
        inRoll: true,
        mode: "free",
        modeAt: 0,
        reelU: 0,
        fromP: V(0, 0, 0),
        fromQ: new CANNON.Quaternion(),
      });
    }

    this.ropes = [];
    const addRope = (a: CANNON.Body, pa: CANNON.Vec3, b: CANNON.Body, pb: CANNON.Vec3, len: number, info: Omit<RopeInfo, "c">) => {
      const c = new RopeConstraint(a, pa, b, pb, len);
      world.addConstraint(c);
      this.ropes.push({ c, ...info });
    };
    for (const sd of [-1, 1]) {
      addRope(this.bar, V(sd * this.ax, BAR_ATTACH_Y, 0), this.recs[0].body, V(sd * this.ax, PM.ay, 0), this.leadLen, { from: -1, to: 0, side: sd });
    }
    for (let k = 0; k < n - 1; k++) {
      for (const sd of [-1, 1]) {
        addRope(
          this.recs[k].body,
          V(sd * this.ax, -PM.ay, 0),
          this.recs[k + 1].body,
          V(sd * this.ax, PM.ay, 0),
          this.params.chainLength,
          { from: k, to: k + 1, side: sd },
        );
      }
    }

    this.locks = [];
    this.state = "closed";
    this.sleeping = true;
    this.glide = null;
    this.simTime = 0;

    // The perspective that goes with the pixel scale: a plane at z = 0 is unchanged,
    // planes swinging toward the viewer grow slightly. Vanishing point at mid-ladder.
    const host = this.els[0]?.parentElement;
    if (host) {
      const total = this.lead + n * (this.H + this.params.chainLength * s);
      host.style.perspective = `${PERSPECTIVE_PX}px`;
      host.style.perspectiveOrigin = `0px ${Math.round(total / 2)}px`;
    }

    world.addEventListener("preStep", () => this.preStep());
  }

  private applyDamping() {
    for (const p of this.recs) {
      const roll = p.inRoll && this.state === "unrolling" ? TUNE.rollDamping : 0;
      p.body.linearDamping = Math.min(0.99, Math.max(roll, this.params.linearDamping * p.ld));
      p.body.angularDamping = Math.min(0.99, Math.max(roll, this.params.angularDamping * p.ad));
    }
  }

  /**
   * Side view of the carpet roll: plates as a polygon curling toward the viewer
   * (+z), front faces inside. The whole roll is then turned about plate 0's top
   * chain point so its centre of mass hangs straight below.
   */
  private rollPose(): Array<{ pos: CANNON.Vec3; angle: number }> {
    const n = this.n;
    const L = this.params.chainLength;
    const beta = (Math.PI * 2) / Math.max(n, 3); // one full turn, however many plates
    const hinge = L * 0.9;
    const out: Array<{ th: number; cy: number; cz: number }> = [];
    let th = 0;
    let ty = 0;
    let tz = 0;
    for (let k = 0; k < n; k++) {
      const dy = -Math.cos(th);
      const dz = Math.sin(th);
      out.push({ th, cy: ty + PM.ay * dy, cz: tz + PM.ay * dz });
      if (k < n - 1) {
        const by = ty + 2 * PM.ay * dy;
        const bz = tz + 2 * PM.ay * dz;
        const thn = th + beta;
        const tm = (th + thn) / 2;
        ty = by - Math.cos(tm) * hinge;
        tz = bz + Math.sin(tm) * hinge;
        th = thn;
      }
    }
    let my = 0;
    let mz = 0;
    let M = 0;
    out.forEach((o, k) => {
      const m = this.recs[k].m;
      my += o.cy * m;
      mz += o.cz * m;
      M += m;
    });
    const alpha = Math.PI - Math.atan2(mz / M, my / M);
    const ca = Math.cos(alpha);
    const sa = Math.sin(alpha);
    const t0y = BAR_ATTACH_Y - this.leadLen;
    return out.map((o) => ({
      pos: V(0, t0y + o.cy * ca - o.cz * sa, o.cy * sa + o.cz * ca),
      angle: alpha - o.th,
    }));
  }

  private restPose(): Array<{ pos: CANNON.Vec3; angle: number }> {
    const out: Array<{ pos: CANNON.Vec3; angle: number }> = [];
    let ty = BAR_ATTACH_Y - this.leadLen;
    for (let k = 0; k < this.n; k++) {
      out.push({ pos: V(0, ty - PM.ay, 0), angle: 0 });
      ty -= 2 * PM.ay + this.params.chainLength;
    }
    return out;
  }

  private placeBody(b: CANNON.Body, pos: CANNON.Vec3, angle: number) {
    b.position.copy(pos);
    b.quaternion.setFromAxisAngle(V(1, 0, 0), angle);
    b.previousPosition.copy(b.position);
    b.interpolatedPosition.copy(b.position);
    b.previousQuaternion.copy(b.quaternion);
    b.interpolatedQuaternion.copy(b.quaternion);
    b.velocity.setZero();
    b.angularVelocity.setZero();
    b.force.setZero();
    b.torque.setZero();
  }

  private makeDynamic(p: Rec) {
    if (p.body.type !== CANNON.Body.DYNAMIC) {
      p.body.type = CANNON.Body.DYNAMIC;
      p.body.mass = p.m;
      p.body.updateMassProperties();
    }
  }

  private setGroup(p: Rec, roll: boolean) {
    p.inRoll = roll;
    p.body.collisionFilterGroup = roll ? G.ROLL : G.FREE;
    p.body.collisionFilterMask = roll ? G.BAR | G.FREE : G.BAR | G.ROLL | G.FREE;
  }

  private clearLocks() {
    for (const l of this.locks) if (l) this.world.removeConstraint(l);
    this.locks = [];
  }

  private resetBar() {
    this.placeBody(this.bar, V(0, 0, 0), 0);
    this.barYaw = 0;
  }

  private reroll() {
    this.clearLocks();
    this.resetBar();
    const pose = this.rollPose();
    this.recs.forEach((p, k) => {
      this.makeDynamic(p);
      p.mode = "free";
      p.reelU = 0;
      this.placeBody(p.body, pose[k].pos, pose[k].angle);
      this.setGroup(p, true);
    });
    // Star topology: each plate is locked straight to the core plate, so the
    // solver holds the roll rigid in one hop instead of several.
    const core = this.recs[this.n - 1].body;
    this.locks = [null];
    for (let k = 1; k < this.n; k++) {
      const l = new CANNON.LockConstraint(this.recs[k - 1].body, core, { maxForce: 1e6 });
      this.world.addConstraint(l);
      this.locks.push(l);
    }
    this.state = "rolled";
    this.nextRelease = 1;
    this.applyDamping();
    this.wake();
  }

  private hangStill() {
    this.clearLocks();
    this.resetBar();
    const pose = this.restPose();
    this.recs.forEach((p, k) => {
      this.makeDynamic(p);
      p.mode = "free";
      this.placeBody(p.body, pose[k].pos, 0);
      this.setGroup(p, false);
    });
    this.sleeping = true;
    this.glide = null;
  }

  private wake() {
    this.sleeping = false;
    this.quiet = 0;
    this.calm = 0;
    this.glide = null;
  }

  private freePlate(i: number, twist: boolean) {
    const p = this.recs[i];
    if (!p.inRoll) return;
    this.setGroup(p, false);
    if (twist) {
      const b = p.body;
      const gScale = Math.sqrt(Math.abs(this.params.gravity) / 12);
      const k = TUNE.releaseTwist * b.mass * (0.6 + this.params.turbulence) * gScale;
      const corner = V(Math.sign(sym()) * (this.widths[i] / 2 / this.scale), -PM.hy, 0);
      b.quaternion.vmult(corner, this.tmpA);
      // Kick the plate's lower edge away from the viewer so it swings back
      // first; the random corner and sideways part add the twist.
      b.applyImpulse(V(sym() * 0.3 * k, 0, -k * (0.6 + 0.4 * Math.random())), this.tmpA);
    }
  }

  private release(k: number) {
    const l = this.locks[k];
    if (l) this.world.removeConstraint(l);
    this.locks[k] = null;
    this.freePlate(k - 1, true);
    if (k === this.n - 1) this.freePlate(k, true);
    this.calm = 0;
    this.applyDamping();
  }

  // ---- stepping -----------------------------------------------------------

  private start() {
    if (!this.raf) {
      this.last = performance.now();
      this.raf = requestAnimationFrame(this.frame);
    }
  }

  private frame = (now: number) => {
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    this.stepFrame(dt);
    this.render();
    this.raf = this.sleeping ? 0 : requestAnimationFrame(this.frame);
  };

  private stepFrame(frameDt: number) {
    if (this.sleeping) return;
    if (this.glide) {
      this.stepGlide(frameDt);
      return;
    }
    this.world.step(TUNE.dt, frameDt, 10);
    this.afterStep();
  }

  /** Runs every fixed step, before the solver. */
  private preStep() {
    const dt = TUNE.dt;
    const n = this.n;
    const { tmpA, tmpB } = this;
    this.simTime += dt;

    if (this.state === "unrolling" && this.simTime >= this.nextReleaseAt) {
      // Gate: the roll only lets go of its next plate once the plate above has
      // swung down near hanging, so the roll really travels down one plate at a time.
      const prev = this.nextRelease >= 2 ? this.recs[this.nextRelease - 1].body : null;
      let ready = true;
      if (prev) {
        prev.quaternion.vmult(V(0, 1, 0), tmpB);
        const tilt = (Math.acos(Math.max(-1, Math.min(1, tmpB.y))) * 180) / Math.PI;
        ready = tilt < TUNE.releaseAngle || this.simTime - this.lastReleaseAt > TUNE.releaseFallback;
      }
      if (ready) {
        this.release(this.nextRelease);
        this.lastReleaseAt = this.simTime;
        this.nextRelease++;
        this.nextReleaseAt = this.simTime + this.params.stagger / 1000;
        if (this.nextRelease > n - 1) {
          this.state = "swinging";
          this.applyDamping();
        }
      }
    }

    const amp = this.params.turbulence;
    const tb = this.simTime + dt;
    const tx = TUNE.barSwayX * amp * (Math.sin(tb * 0.55) + 0.4 * Math.sin(tb * 1.31 + 1));
    const tz = TUNE.barSwayZ * amp * Math.sin(tb * 0.43 + 2);
    const yaw = TUNE.barYaw * amp * Math.sin(tb * 0.37 + 0.5);
    this.bar.velocity.set((tx - this.bar.position.x) / dt, (0 - this.bar.position.y) / dt, (tz - this.bar.position.z) / dt);
    this.bar.angularVelocity.set(0, (yaw - this.barYaw) / dt, 0);
    this.barYaw = yaw;

    if (amp > 0) {
      for (const p of this.recs) {
        if (p.mode !== "free") continue;
        const b = p.body;
        const ph = p.ph;
        const F = TUNE.windForce * amp * b.mass;
        tmpA.set(F * 0.45 * wave(this.simTime, ph[0], 0.9, 2.3), F * 0.15 * wave(this.simTime, ph[1], 1.1, 2.9), F * wave(this.simTime, ph[2], 0.7, 1.9));
        tmpB.set(0.9 * Math.sin(this.simTime * 1.3 + ph[3]), PM.hy * 0.8 * Math.sin(this.simTime * 1.7 + ph[4]), 0);
        b.quaternion.vmult(tmpB, tmpB);
        b.applyForce(tmpA, tmpB);
      }
    }

    // Link friction: oppose relative spin between neighbours.
    const hf = TUNE.hingeFriction;
    for (let k = 0; k < n; k++) {
      const p = this.recs[k];
      if (p.inRoll || p.mode !== "free") continue;
      const b = p.body;
      const above = k === 0 ? null : this.recs[k - 1];
      const wPrev = above ? above.body.angularVelocity : this.bar.angularVelocity;
      wPrev.vsub(b.angularVelocity, tmpA);
      const I = b.mass * 0.2;
      tmpA.scale(hf * I, tmpA);
      b.torque.vadd(tmpA, b.torque);
      if (above && !above.inRoll && above.mode === "free") above.body.torque.vsub(tmpA, above.body.torque);
    }

    // Settle assist: damping that ramps up over the settle time after the last
    // disturbance, so the swing dies out and the simulation can stop.
    if (this.state !== "unrolling" && this.state !== "closing") this.calm += dt;
    const T = Math.max(0.5, this.params.settle);
    const u = Math.min(1, Math.max(0, (this.calm - 0.3 * T) / (0.7 * T)));
    const extra = TUNE.settleDamping * smooth(u) * (1 - 0.85 * amp);
    if (extra > 0) {
      const fl = Math.exp(-extra * dt);
      const fa = Math.exp(-extra * 1.3 * dt);
      for (const p of this.recs) {
        if (p.mode !== "free") continue;
        p.body.velocity.scale(fl, p.body.velocity);
        p.body.angularVelocity.scale(fa, p.body.angularVelocity);
      }
    }

    if (this.state === "closing") this.reelStep();
  }

  // ---- roll-up ------------------------------------------------------------

  /** Where a folded plate sits: hinged at the bottom edge of the plate above (or at the tab), edge-on, behind it. */
  private foldTarget(i: number, outPos: CANNON.Vec3, outQ: CANNON.Quaternion) {
    let ap: CANNON.Vec3;
    let aq: CANNON.Quaternion;
    let hinge: [number, number, number];
    if (i === 0) {
      ap = this.bar.position;
      aq = this.bar.quaternion;
      hinge = qrot(aq, 0, BAR_ATTACH_Y, 0);
    } else {
      const above = this.recs[i - 1].body;
      ap = above.position;
      aq = above.quaternion;
      hinge = qrot(aq, 0, -PM.hy, 0);
    }
    const back = qrot(aq, 0, 0, -PM.hy);
    outPos.set(ap.x + hinge[0] + back[0], ap.y + hinge[1] + back[1], ap.z + hinge[2] + back[2]);
    const fold = new CANNON.Quaternion();
    fold.setFromAxisAngle(V(1, 0, 0), Math.PI / 2);
    aq.mult(fold, outQ);
  }

  private startReel(i: number) {
    const p = this.recs[i];
    p.mode = "reel";
    p.modeAt = this.simTime;
    p.reelU = 0;
    p.fromP.copy(p.body.position);
    p.fromQ.copy(p.body.quaternion);
    p.body.type = CANNON.Body.KINEMATIC;
    p.body.mass = 0;
    p.body.updateMassProperties();
    p.body.velocity.setZero();
    p.body.angularVelocity.setZero();
    p.body.collisionFilterGroup = G.NONE;
    p.body.collisionFilterMask = G.NONE;
  }

  private reelStep() {
    const t = this.simTime;
    const tp = V(0, 0, 0);
    const tq = new CANNON.Quaternion();
    let allHeld = true;
    for (let i = 0; i < this.n; i++) {
      const p = this.recs[i];
      if (p.mode === "free" && t >= this.closeAt + (this.n - 1 - i) * LADDER_REEL.gap) this.startReel(i);
      if (p.mode === "free") {
        allHeld = false;
        continue;
      }
      this.foldTarget(i, tp, tq);
      if (p.mode === "reel") {
        allHeld = false;
        const u = Math.min(1, (t - p.modeAt) / LADDER_REEL.time);
        const e = smooth(u);
        p.reelU = u;
        p.fromP.lerp(tp, e, p.body.position);
        p.fromQ.slerp(tq, e, p.body.quaternion);
        if (u >= 1) {
          p.mode = "held";
          this.arrivalKick(i);
        }
      } else {
        // Held: stay glued to the plate above as it moves.
        p.body.position.copy(tp);
        p.body.quaternion.copy(tq);
      }
    }
    if (allHeld) this.finishClose();
  }

  /** A small swing in the plate above when a plate folds up into it. */
  private arrivalKick(i: number) {
    if (i === 0) return;
    const above = this.recs[i - 1];
    if (above.mode !== "free") return;
    const b = above.body;
    const k = LADDER_REEL.kick * b.mass;
    const rel = qrot(b.quaternion, 0, -PM.hy, 0);
    b.applyImpulse(V(sym() * 0.25 * k, 0, -k), V(rel[0], rel[1], rel[2]));
  }

  private finishClose() {
    this.state = "closed";
    this.sleeping = true;
    this.glide = null;
    this.clearLocks();
  }

  // ---- after each fixed step ---------------------------------------------

  /** Chains are steel: pull any chain stretched past maxStretch back to length, so a hard snap cannot read as rubber. */
  private clampChains() {
    const pA = this.tmpA;
    const pB = this.tmpB;
    const nR = V(0, 0, 0);
    for (let pass = 0; pass < 3; pass++) {
      for (const r of this.ropes) {
        const to = this.recs[r.to];
        const from = r.from >= 0 ? this.recs[r.from] : null;
        if (to.inRoll || to.mode !== "free" || (from && (from.inRoll || from.mode !== "free"))) continue;
        const c = r.c;
        const A = c.bodyA;
        const B = c.bodyB;
        A.quaternion.vmult(c.pivotA, pA);
        A.position.vadd(pA, pA);
        B.quaternion.vmult(c.pivotB, pB);
        B.position.vadd(pB, pB);
        pB.vsub(pA, nR);
        const d = nR.length();
        const max = c.length * (1 + TUNE.maxStretch);
        if (d <= max) continue;
        nR.scale(1 / d, nR);
        const wA = A.type === CANNON.Body.DYNAMIC ? A.invMass : 0;
        const wB = B.invMass;
        const sum = wA + wB;
        if (sum <= 0) continue;
        const ex = d - max;
        A.position.addScaledVector(ex * (wA / sum), nR, A.position);
        B.position.addScaledVector(-ex * (wB / sum), nR, B.position);
        const sep = B.velocity.dot(nR) - A.velocity.dot(nR);
        if (sep > 0) {
          A.velocity.addScaledVector(sep * (wA / sum), nR, A.velocity);
          B.velocity.addScaledVector(-sep * (wB / sum), nR, B.velocity);
        }
      }
    }
  }

  private afterStep() {
    this.clampChains();
    let maxSp = 0;
    for (const p of this.recs) {
      if (p.mode !== "free") continue;
      maxSp = Math.max(maxSp, p.body.velocity.length() + 0.5 * p.body.angularVelocity.length());
    }
    const canRest = this.state === "swinging" && this.params.turbulence === 0;
    if (canRest && !this.glide && ((this.calm > 0.6 * this.params.settle && maxSp < TUNE.glideSpeed) || this.calm > this.params.settle)) {
      this.startGlide();
    }
    const rolledQuiet = this.state === "rolled" && this.params.turbulence === 0 && maxSp < TUNE.sleepSpeed;
    this.quiet = rolledQuiet ? this.quiet + TUNE.dt : 0;
    if (this.quiet > TUNE.sleepHold) {
      this.sleeping = true;
      for (const p of this.recs) {
        p.body.velocity.setZero();
        p.body.angularVelocity.setZero();
      }
    }
  }

  private startGlide() {
    const rest = this.restPose();
    this.glide = {
      t: 0,
      from: this.recs.map((p) => ({ pos: p.body.position.clone(), q: p.body.quaternion.clone() })),
      to: rest.map((r) => ({ pos: r.pos, q: new CANNON.Quaternion() })),
    };
  }

  private stepGlide(frameDt: number) {
    const g = this.glide;
    if (!g) return;
    g.t += Math.min(frameDt, 0.1);
    const u = Math.min(1, g.t / TUNE.glideTime);
    const e = smooth(u);
    this.recs.forEach((p, k) => {
      const a = g.from[k];
      const b = g.to[k];
      const body = p.body;
      a.pos.lerp(b.pos, e, body.position);
      a.q.slerp(b.q, e, this.qTmp);
      body.quaternion.copy(this.qTmp);
      body.previousPosition.copy(body.position);
      body.interpolatedPosition.copy(body.position);
      body.previousQuaternion.copy(body.quaternion);
      body.interpolatedQuaternion.copy(body.quaternion);
      body.velocity.setZero();
      body.angularVelocity.setZero();
    });
    if (u >= 1) {
      this.glide = null;
      this.sleeping = true;
      this.state = "settled";
    }
  }

  // ---- drawing ------------------------------------------------------------

  private render() {
    const s = this.scale;
    const closed = this.state === "closed";
    const crisp = this.state === "settled" && this.sleeping;
    const bar = this.bar;
    const anchorWorld = (body: CANNON.Body, interp: boolean, lx: number, ly: number): [number, number, number] => {
      const pos = interp ? body.interpolatedPosition : body.position;
      const q = interp ? body.interpolatedQuaternion : body.quaternion;
      const r = qrot(q, lx, ly, 0);
      return [pos.x + r[0], pos.y + r[1], pos.z + r[2]];
    };
    const toDom = (w: [number, number, number]): [number, number, number] => [w[0] * s, -(w[1] - BAR_ATTACH_Y) * s, w[2] * s];

    for (let i = 0; i < this.n; i++) {
      const el = this.els[i];
      const rec = this.recs[i];
      if (!el || !rec) continue;
      const hidden = closed || rec.mode === "held" || (rec.mode === "reel" && rec.reelU > 0.86);
      el.style.opacity = hidden ? "0" : "1";
      if (!hidden) {
        const body = rec.body;
        const P = body.interpolatedPosition;
        const q = body.interpolatedQuaternion;
        const x = q.x;
        const y = q.y;
        const z = q.z;
        const w = q.w;
        const R00 = 1 - 2 * (y * y + z * z);
        const R01 = 2 * (x * y - z * w);
        const R02 = 2 * (x * z + y * w);
        const R10 = 2 * (x * y + z * w);
        const R11 = 1 - 2 * (x * x + z * z);
        const R12 = 2 * (y * z - x * w);
        const R20 = 2 * (x * z - y * w);
        const R21 = 2 * (y * z + x * w);
        const R22 = 1 - 2 * (x * x + y * y);
        const wd = this.widths[i];
        const h = this.H;
        let tx = s * P.x - R00 * (wd / 2) + R01 * (h / 2);
        let ty = -s * (P.y - BAR_ATTACH_Y) + R10 * (wd / 2) - R11 * (h / 2);
        const tz = s * P.z - R20 * (wd / 2) + R21 * (h / 2);
        if (crisp) {
          tx = Math.round(tx);
          ty = Math.round(ty);
        }
        const c1: [number, number, number] = [R00, -R10, R20];
        const c2: [number, number, number] = [-R01, R11, -R21];
        const c3: [number, number, number] = [c1[1] * c2[2] - c1[2] * c2[1], c1[2] * c2[0] - c1[0] * c2[2], c1[0] * c2[1] - c1[1] * c2[0]];
        el.style.transform = `matrix3d(${c1[0].toFixed(5)},${c1[1].toFixed(5)},${c1[2].toFixed(5)},0,${c2[0].toFixed(5)},${c2[1].toFixed(5)},${c2[2].toFixed(5)},0,${c3[0].toFixed(5)},${c3[1].toFixed(5)},${c3[2].toFixed(5)},0,${tx.toFixed(2)},${ty.toFixed(2)},${tz.toFixed(2)},1)`;
        const back = R22 < 0;
        if (back !== (el.dataset.back === "true")) el.dataset.back = back ? "true" : "false";
      }

      for (let side = 0; side < 2; side++) {
        const chain = this.chainEls[i]?.[side];
        if (!chain) continue;
        if (hidden || closed) {
          chain.style.opacity = "0";
          continue;
        }
        const sd = side === 0 ? -1 : 1;
        const A = toDom(i === 0 ? anchorWorld(bar, false, sd * this.ax, BAR_ATTACH_Y) : anchorWorld(this.recs[i - 1].body, true, sd * this.ax, -PM.ay));
        const B = toDom(anchorWorld(rec.body, true, sd * this.ax, PM.ay));
        const dx = B[0] - A[0];
        const dy = B[1] - A[1];
        const dz = B[2] - A[2];
        const len = Math.hypot(dx, dy, dz);
        if (rec.mode !== "free" || len < 1) {
          chain.style.opacity = "0";
          continue;
        }
        const yx = dx / len;
        const yy = dy / len;
        const yz = dz / len;
        let xx = yy;
        let xy = -yx;
        const xl = Math.hypot(xx, xy);
        if (xl < 1e-4) {
          xx = 1;
          xy = 0;
        } else {
          xx /= xl;
          xy /= xl;
        }
        const zx = xy * yz;
        const zy = -xx * yz;
        const zz = xx * yy - xy * yx;
        chain.style.opacity = "1";
        chain.style.height = `${len.toFixed(1)}px`;
        chain.style.transform = `matrix3d(${xx.toFixed(5)},${xy.toFixed(5)},0,0,${yx.toFixed(5)},${yy.toFixed(5)},${yz.toFixed(5)},0,${zx.toFixed(5)},${zy.toFixed(5)},${zz.toFixed(5)},0,${(A[0] - 4 * xx).toFixed(2)},${(A[1] - 4 * xy).toFixed(2)},${A[2].toFixed(2)},1)`;
      }
    }
  }
}
