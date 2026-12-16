/*
 * Rigid-body model of a heavy solid-core door swinging on its hinges.
 *
 * Everything is in SI units: metres, kilograms, seconds, radians, newton-metres.
 * The angle is 0 when the door is shut against its stop and grows as the door
 * swings into the house. About PI is fully open, folded back against the wall.
 *
 * The model is integrated with a small fixed time step (0.1 ms) so the stiff
 * contacts (weatherstrip, latch, wall bumper) are stable. That is about 170
 * sub-steps per 60 Hz frame. Each one is a handful of multiplications, so it
 * costs far less than drawing the frame.
 */

export type DoorPhase = "closed" | "opening" | "open" | "closing" | "settling";

export interface DoorPhysicsConfig {
  /** Door mass (kg). A 36 x 80 in, 1-3/4 in solid-core wood door is roughly 30-45 kg. */
  mass: number;
  /** Door width (m), hinge edge to latch edge. */
  width: number;
  /** Door thickness (m). */
  thickness: number;
  /** Extra moment of inertia from the knobs and hinges (kg m^2). */
  hardwareInertia: number;
  /** Dry (Coulomb) friction in the three hinges (N m). */
  hingeFriction: number;
  /** Friction holding a stopped door still (N m). A little higher than when moving. */
  hingeStiction: number;
  /** Viscous hinge damping (N m s / rad). */
  hingeDamping: number;
  /** Air drag on the swinging slab: torque = airDrag * w * |w| (N m s^2). */
  airDrag: number;

  /** Angle where the rubber wall bumper starts to touch (rad). */
  openStopAngle: number;
  /**
   * The hand opening the door tries to follow this speed profile (rad/s):
   * start, peak (reached about a third of the way round) and the speed the
   * door is let go at, just before the wall bumper.
   */
  openSpeed: { start: number; peak: number; end: number };
  /** How hard the hand works to follow the profile (N m per rad/s). Lower = more inertia lag. */
  openHandGain: number;
  /** Strongest push and strongest braking the hand gives (N m). */
  openHandMaxPush: number;
  openHandMaxBrake: number;
  /** How long the door rests fully open before it is swung shut (s). */
  openPause: number;
  /** Peak of the shove that starts the door swinging shut (N m). */
  closeShoveTorque: number;
  /** How long the shove lasts (s). */
  closeShoveTime: number;
  /** Steady push that keeps the door accelerating after the shove (N m). */
  closeTorque: number;
  /** Time for the steady push to build up (s). */
  closeRampTime: number;
  /** The closing push lets go below this angle, and the door carries on under its own momentum (rad). */
  closeReleaseAngle: number;
  /** Random variation of each push, 0.03 = +/-3 %. Every tap then feels a little different. */
  pushVariation: number;

  /** How far the latch bolt lets the door move back out once it has caught (rad). */
  latchClearance: number;
  /** Stiffness of the weatherstrip and stop the door slams into (N m / rad). */
  jambStiffness: number;
  /** Damping of that contact (N m s / rad). Sets how much of the slam bounces back. */
  jambDamping: number;
  /** Stiffness of the latch bolt hitting the strike plate (N m / rad). */
  latchStiffness: number;
  latchDamping: number;
  /** Stiffness of the rubber wall bumper (N m / rad). */
  bumperStiffness: number;
  bumperDamping: number;

  /**
   * Shudder after the slam: [frequency Hz, decay time s, amplitude per rad/s of impact speed].
   * twist and flex are rotations (rad); jolt is a shift of the slab in its frame from hinge play (m).
   * Real amplitudes are well under a millimetre, which no screen shows; jolt is set a little
   * larger so the shudder reads as about a pixel.
   */
  vibration: { twist: [number, number, number]; flex: [number, number, number]; jolt: [number, number, number] };
}

/** Defaults tuned for a 38 kg, 36 x 80 in, 1-3/4 in solid-core door. */
export const DEFAULT_DOOR_PHYSICS: DoorPhysicsConfig = {
  mass: 38,
  width: 0.914,
  thickness: 0.0445,
  hardwareInertia: 0.25,
  hingeFriction: 2.6,
  hingeStiction: 3.6,
  hingeDamping: 0.35,
  airDrag: 0.22,

  openStopAngle: Math.PI - 0.006,
  openSpeed: { start: 0.4, peak: 3.3, end: 1.0 },
  openHandGain: 45,
  openHandMaxPush: 60,
  openHandMaxBrake: 55,
  openPause: 0.22,
  closeShoveTorque: 115,
  closeShoveTime: 0.42,
  closeTorque: 20,
  closeRampTime: 0.3,
  closeReleaseAngle: 0.3,
  pushVariation: 0.03,

  latchClearance: 0.0026,
  jambStiffness: 7.5e6,
  jambDamping: 9000,
  latchStiffness: 2.5e7,
  latchDamping: 12000,
  bumperStiffness: 60000,
  bumperDamping: 1300,

  vibration: {
    twist: [21, 0.075, 0.0004],
    flex: [33, 0.05, 0.00025],
    jolt: [26, 0.055, 0.0007],
  },
};

const SUB_STEP = 1e-4;
/** Longest frame gap that is simulated (s). After a stalled tab, the door does not jump. */
const MAX_FRAME = 1 / 20;

export interface DoorPose {
  /** Hinge angle (rad), including the post-slam shudder. */
  angle: number;
  /** Rotation of the slab about its horizontal axis from the shudder (rad). */
  flex: number;
  /** Shift of the slab in its frame from the shudder (m): x across, y up. */
  joltX: number;
  joltY: number;
}

export class DoorPhysics {
  readonly config: DoorPhysicsConfig;
  readonly inertia: number;

  angle = 0;
  velocity = 0;
  phase: DoorPhase = "closed";

  private phaseTime = 0;
  private latched = true;
  private openScale = 1;
  private closeScale = 1;
  private reachedStop = false;
  private restTime = 0;
  private impactTime = -1;
  private impactSpeed = 0;
  private finalEase: number | null = null;
  private random: () => number;

  /** Called whenever the phase changes. */
  onPhase?: (phase: DoorPhase) => void;
  /** Called once per slam with the impact speed (rad/s). */
  onImpact?: (speed: number) => void;

  constructor(config: Partial<DoorPhysicsConfig> = {}, random: () => number = Math.random) {
    this.config = { ...DEFAULT_DOOR_PHYSICS, ...config };
    const { mass, width, thickness, hardwareInertia } = this.config;
    // Thin slab rotating about one edge: I = m (w^2 + t^2) / 3.
    this.inertia = (mass * (width * width + thickness * thickness)) / 3 + hardwareInertia;
    this.random = random;
  }

  /** True when the door is shut and still, ready to be opened again. */
  get isAtRest() {
    return this.phase === "closed";
  }

  /** Start a full open-pause-slam cycle. Returns false if the door is already moving. */
  open(): boolean {
    if (this.phase !== "closed") return false;
    this.openScale = 1 + (this.random() * 2 - 1) * this.config.pushVariation;
    this.latched = false; // the knob is turned and the latch bolt drawn back
    this.setPhase("opening");
    return true;
  }

  /** Put the door back to shut and still, immediately. */
  reset() {
    this.angle = 0;
    this.velocity = 0;
    this.latched = true;
    this.impactTime = -1;
    this.finalEase = null;
    this.setPhase("closed");
  }

  /** Advance by a real frame time (s). */
  update(frameDt: number) {
    if (this.phase === "closed") return;
    let remaining = Math.min(frameDt, MAX_FRAME);
    while (remaining > 1e-9) {
      const dt = Math.min(SUB_STEP, remaining);
      this.subStep(dt);
      remaining -= dt;
    }
  }

  /** The pose to draw, including the shudder after a slam. */
  pose(): DoorPose {
    let angle = this.angle;
    let flex = 0;
    let joltX = 0;
    let joltY = 0;
    if (this.impactTime >= 0) {
      const t = this.impactTime;
      const { twist, flex: fl, jolt } = this.config.vibration;
      const s = this.impactSpeed;
      angle += s * twist[2] * Math.exp(-t / twist[1]) * Math.sin(2 * Math.PI * twist[0] * t);
      flex = s * fl[2] * Math.exp(-t / fl[1]) * Math.sin(2 * Math.PI * fl[0] * t + 0.6);
      const j = s * jolt[2] * Math.exp(-t / jolt[1]);
      // The slab drops onto its hinge pins and knocks sideways against the stop.
      joltY = -j * Math.sin(2 * Math.PI * jolt[0] * t);
      joltX = 0.5 * j * Math.sin(2 * Math.PI * jolt[0] * 1.37 * t + 1.1);
    }
    return { angle, flex, joltX, joltY };
  }

  private setPhase(p: DoorPhase) {
    this.phase = p;
    this.phaseTime = 0;
    this.restTime = 0;
    if (p === "opening") this.reachedStop = false;
    if (p === "closing") {
      this.closeScale = 1 + (this.random() * 2 - 1) * this.config.pushVariation;
    }
    this.onPhase?.(p);
  }

  /**
   * Speed the opening hand aims for (rad/s). It builds up over time as the
   * push gets going, then tapers off by angle so the door is eased into the
   * wall bumper.
   */
  private openTargetSpeed(): number {
    const { start, peak, end } = this.config.openSpeed;
    const top = peak * this.openScale;
    const r = Math.min(1, this.phaseTime / 0.5);
    const rise = start + (top - start) * r * r * (3 - 2 * r);
    const s = Math.max(0, this.angle / this.config.openStopAngle);
    const k = Math.min(1, Math.max(0, (s - 0.55) / 0.45));
    const fall = end + (top - end) * 0.5 * (1 + Math.cos(Math.PI * k));
    return Math.min(rise, fall);
  }

  /** Torque from the hand (opening) or the swing-shut push (closing). */
  private drive(): number {
    const c = this.config;
    if (this.phase === "opening" && !this.reachedStop && this.angle < c.openStopAngle - 0.03) {
      // A hand on the door: it pushes (or holds back) towards the target speed,
      // with limited strength, so the heavy slab lags behind and builds up speed.
      const want = c.openHandGain * (this.openTargetSpeed() - this.velocity);
      return Math.max(-c.openHandMaxBrake, Math.min(c.openHandMaxPush, want));
    }
    if (this.phase === "closing" && this.angle > c.closeReleaseAngle) {
      const t = this.phaseTime;
      let torque = 0;
      if (t < c.closeShoveTime) {
        const s = Math.sin((Math.PI * t) / c.closeShoveTime);
        torque += c.closeShoveTorque * s * s;
      }
      const ramp = Math.min(1, t / c.closeRampTime);
      torque += c.closeTorque * ramp * ramp * (3 - 2 * ramp);
      return -torque * this.closeScale;
    }
    return 0;
  }

  /** Torques from the weatherstrip/stop, the latch bolt and the wall bumper. */
  private contacts(): number {
    const c = this.config;
    const a = this.angle;
    const w = this.velocity;
    let t = 0;
    if (a < 0) {
      // Pressing into the weatherstrip and stop. One-sided: it can push, never pull.
      t += Math.max(0, -c.jambStiffness * a - c.jambDamping * w);
    }
    if (this.latched && a > c.latchClearance) {
      // The latch bolt catching on the strike plate.
      t += Math.min(0, -c.latchStiffness * (a - c.latchClearance) - c.latchDamping * w);
    }
    if (a > c.openStopAngle) {
      t += Math.min(0, -c.bumperStiffness * (a - c.openStopAngle) - c.bumperDamping * w);
    }
    return t;
  }

  private subStep(dt: number) {
    const c = this.config;
    this.phaseTime += dt;
    if (this.impactTime >= 0) this.impactTime += dt;

    // Last few frames of a slam: ease out the last millimetre or two of latch play,
    // so the door ends in exactly the pose it started in.
    if (this.finalEase !== null) {
      this.finalEase += dt;
      const k = Math.min(1, this.finalEase / 0.18);
      this.angle *= 1 - k * k * (3 - 2 * k) * 0.08;
      this.velocity = 0;
      if (k >= 1 || Math.abs(this.angle) < 1e-6) {
        this.angle = 0;
        this.impactTime = -1;
        this.finalEase = null;
        this.setPhase("closed");
      }
      return;
    }

    const w = this.velocity;
    const applied = this.drive() + this.contacts() - c.hingeDamping * w - c.airDrag * w * Math.abs(w);

    // Dry hinge friction, with stiction once the door is (nearly) still.
    let torque: number;
    if (Math.abs(w) < 1e-3) {
      if (Math.abs(applied) <= c.hingeStiction) {
        this.velocity = 0;
        torque = 0;
      } else {
        torque = applied - Math.sign(applied) * c.hingeFriction;
      }
    } else {
      torque = applied - Math.sign(w) * c.hingeFriction;
    }

    // Semi-implicit Euler.
    const prevW = this.velocity;
    this.velocity += (torque / this.inertia) * dt;
    // Dry friction can stop the door but never reverse it on its own.
    if (prevW !== 0 && Math.sign(this.velocity) !== Math.sign(prevW) && Math.abs(applied) <= c.hingeStiction) {
      this.velocity = 0;
    }
    const prevAngle = this.angle;
    this.angle += this.velocity * dt;

    // Phase logic.
    switch (this.phase) {
      case "opening": {
        if (this.angle > c.openStopAngle) this.reachedStop = true;
        const still = Math.abs(this.velocity) < 0.03;
        this.restTime = still ? this.restTime + dt : 0;
        // Fully open once it has hit the bumper and come back off it (or stopped short).
        const bounced = this.reachedStop && this.velocity <= 0;
        if (this.phaseTime > 0.3 && (bounced || this.restTime > 0.12)) this.setPhase("open");
        break;
      }
      case "open":
        if (this.phaseTime >= c.openPause) this.setPhase("closing");
        break;
      case "closing":
        // The latch bolt springs out once its bevel has passed the strike.
        if (this.angle < 0.0015) this.latched = true;
        if (prevAngle >= 0 && this.angle < 0) {
          this.impactSpeed = Math.abs(prevW);
          this.impactTime = 0;
          this.onImpact?.(this.impactSpeed);
          this.setPhase("settling");
        } else if (this.phaseTime > 6) {
          // Safety net: never leave the door hanging.
          this.reset();
        }
        break;
      case "settling": {
        const still = Math.abs(this.velocity) < 0.004 && this.angle >= -1e-4;
        this.restTime = still ? this.restTime + dt : 0;
        const v = c.vibration;
        const shudderDone = this.impactTime > 5 * Math.max(v.twist[1], v.flex[1], v.jolt[1]);
        if (this.restTime > 0.08 && shudderDone) {
          this.finalEase = 0;
        }
        break;
      }
    }
  }
}
