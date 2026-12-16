/*
 * The 3D scene behind <RealisticDoor>: a six-panel solid mahogany front door
 * in a deep painted jamb, a porch light, and a warm entry hall behind it.
 *
 * World units are metres. x runs right, y up, z towards the viewer. The front
 * of the house is the plane z = 0; the inside of the house is at negative z.
 * The scene is modelled with the hinges on the left (seen from outside); for a
 * right-hinged door the whole house is mirrored.
 *
 * Plain three.js, no React, so it can be tested and reused on its own.
 */
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { DoorPhysics, type DoorPhase, type DoorPhysicsConfig } from "./doorPhysics";
import { paintDoorWood, paintFloor, paintNoise, paintPainting, paintRug, type WoodRegion } from "./textures";

/* ------------------------------------------------------------------ */
/* Dimensions                                                          */
/* ------------------------------------------------------------------ */

const DOOR_W = 0.914; // 36 in
const DOOR_H = 2.032; // 80 in
const DOOR_T = 0.0445; // 1-3/4 in
const GAP = 0.003; // clearance between door and jamb
const BOTTOM_GAP = 0.008;
const WALL_T = 0.13; // exterior wall, siding to drywall
const JAMB_T = 0.028;
/** Latch-side and head jambs run past the inside wall to meet the door's inner face. */
const JAMB_EXT = 0.03;
const OPEN_HALF = DOOR_W / 2 + GAP; // half the clear width between jamb faces
/**
 * The hinge axis sits just outside the hinge jamb and just proud of the inside
 * wall (like a wide-throw hinge). That is what lets a door fold right back
 * against the wall to 180 degrees, and it tucks the open door completely out of
 * sight behind the jamb.
 */
const AXIS_X = -OPEN_HALF - 0.026;
const AXIS_Z = -(WALL_T + 0.025);
const DOOR_X0 = -OPEN_HALF + GAP - AXIS_X; // hinge edge of the door, in pivot space
const HEAD_Y = BOTTOM_GAP + DOOR_H + GAP; // underside of the head jamb
const DOOR_FACE_Z = AXIS_Z + DOOR_T; // door's outer face when shut (world z)
const STOP_W = 0.014;
const CASING_W = 0.09;
const CASING_REVEAL = 0.005;
const BACKBAND_W = 0.022;
const FRAME_HALF_W = OPEN_HALF + CASING_REVEAL + CASING_W + 0.0; // outer edge of side casing + backband
const SILL_Y = -0.03;
const HEAD_CASING_TOP = HEAD_Y + 0.005 + 0.125;
const CAP_TOP = HEAD_CASING_TOP + 0.026;

/** What the camera frames: outer casing edges, drip cap to sill. Nothing of the wall shows. */
const VIEW = {
  x0: -(FRAME_HALF_W - 0.004),
  x1: FRAME_HALF_W - 0.004,
  y0: SILL_Y + 0.008,
  y1: CAP_TOP - 0.004,
  z: 0.03,
};
/** Width / height of the framed doorway. Use it as the component's aspect ratio. */
export const DOOR_VIEW_ASPECT = (VIEW.x1 - VIEW.x0) / (VIEW.y1 - VIEW.y0);

/* Door layout (door-local coordinates: x from hinge edge, y from bottom). */
const STILE = 0.12;
const MULLION = 0.11;
const RAILS = { bottom: 0.24, lock: 0.2, cross: 0.12, top: 0.12 };
const PANEL_H = { bottom: 0.48, middle: 0.62 };
const PANEL_TOP_H = DOOR_H - (RAILS.bottom + RAILS.lock + RAILS.cross + RAILS.top + PANEL_H.bottom + PANEL_H.middle);
const PANEL_W = (DOOR_W - 2 * STILE - MULLION) / 2;
const KNOB_Y = 0.914 - BOTTOM_GAP; // 36 in to the floor
const DEADBOLT_Y = KNOB_Y + 0.14;
const BACKSET = 0.0603; // 2-3/8 in

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function panelOpenings(): Rect[] {
  const rows: [number, number][] = [];
  let y = RAILS.bottom;
  rows.push([y, y + PANEL_H.bottom]);
  y += PANEL_H.bottom + RAILS.lock;
  rows.push([y, y + PANEL_H.middle]);
  y += PANEL_H.middle + RAILS.cross;
  rows.push([y, y + PANEL_TOP_H]);
  const cols: [number, number][] = [
    [STILE, STILE + PANEL_W],
    [STILE + PANEL_W + MULLION, DOOR_W - STILE],
  ];
  const out: Rect[] = [];
  for (const [y0, y1] of rows) for (const [x0, x1] of cols) out.push({ x0, y0, x1, y1 });
  return out;
}

function woodRegions(panels: Rect[]): WoodRegion[] {
  const r: WoodRegion[] = [];
  let seed = 1;
  // Stiles: full height, vertical grain.
  r.push({ x0: 0, y0: 0, x1: STILE, y1: DOOR_H, vertical: true, seed: seed++ });
  r.push({ x0: DOOR_W - STILE, y0: 0, x1: DOOR_W, y1: DOOR_H, vertical: true, seed: seed++ });
  // Rails between the stiles, horizontal grain.
  const railYs: [number, number][] = [
    [0, RAILS.bottom],
    [panels[0].y1, panels[2].y0],
    [panels[2].y1, panels[4].y0],
    [DOOR_H - RAILS.top, DOOR_H],
  ];
  for (const [y0, y1] of railYs) r.push({ x0: STILE, y0, x1: DOOR_W - STILE, y1, vertical: false, seed: seed++ });
  // Mullions between the rails.
  for (let i = 0; i < 3; i++) {
    r.push({ x0: panels[i * 2].x1, y0: panels[i * 2].y0, x1: panels[i * 2 + 1].x0, y1: panels[i * 2].y1, vertical: true, seed: seed++ });
  }
  // Panels.
  for (const p of panels) r.push({ ...p, vertical: true, seed: seed++ });
  return r;
}

/* ------------------------------------------------------------------ */
/* Geometry helpers                                                    */
/* ------------------------------------------------------------------ */

/** Rounded box placed by its min and max corners. */
function rbox(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, mat: THREE.Material, radius = 0.003) {
  const w = x1 - x0;
  const h = y1 - y0;
  const d = z1 - z0;
  const r = Math.min(radius, w / 2.01, h / 2.01, d / 2.01);
  const geo = r > 0.0005 ? new RoundedBoxGeometry(w, h, d, 2, r) : new THREE.BoxGeometry(w, h, d);
  const m = new THREE.Mesh(geo, mat);
  m.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

function rectPath(r: Rect, inset: number, target: THREE.Path) {
  target.moveTo(r.x0 + inset, r.y0 + inset);
  target.lineTo(r.x1 - inset, r.y0 + inset);
  target.lineTo(r.x1 - inset, r.y1 - inset);
  target.lineTo(r.x0 + inset, r.y1 - inset);
  target.lineTo(r.x0 + inset, r.y0 + inset);
  return target;
}

/** Planar UVs over the door face, so every part samples the painted door texture where it sits. */
function doorUV(geo: THREE.BufferGeometry) {
  const pos = geo.getAttribute("position");
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    uv[i * 2] = pos.getX(i) / DOOR_W;
    uv[i * 2 + 1] = pos.getY(i) / DOOR_H;
  }
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
}

function lathe(points: [number, number][], mat: THREE.Material, segments = 40) {
  const geo = new THREE.LatheGeometry(
    points.map(([r, y]) => new THREE.Vector2(r, y)),
    segments,
  );
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

const KNOB_PROFILE: [number, number][] = [
  [0.0001, 0],
  [0.034, 0],
  [0.034, 0.004],
  [0.031, 0.008],
  [0.013, 0.011],
  [0.0105, 0.016],
  [0.0105, 0.034],
  [0.015, 0.041],
  [0.025, 0.049],
  [0.0295, 0.059],
  [0.0285, 0.068],
  [0.022, 0.076],
  [0.011, 0.0805],
  [0.0001, 0.0815],
];
const ROSE_PROFILE: [number, number][] = [
  [0.0001, 0],
  [0.032, 0],
  [0.032, 0.004],
  [0.029, 0.008],
  [0.02, 0.011],
  [0.0185, 0.019],
  [0.0165, 0.023],
  [0.0001, 0.0235],
];

/* ------------------------------------------------------------------ */
/* Materials                                                           */
/* ------------------------------------------------------------------ */

interface Materials {
  wood: THREE.Material;
  paint: THREE.Material;
  paintInside: THREE.Material;
  brass: THREE.Material;
  bronze: THREE.Material;
  rubber: THREE.Material;
  keyway: THREE.Material;
  sill: THREE.Material;
  aluminium: THREE.Material;
  siding: THREE.Material;
  porch: THREE.Material;
  floor: THREE.Material;
  wallGreen: THREE.Material;
  ceiling: THREE.Material;
  walnut: THREE.Material;
  ceramic: THREE.Material;
  shade: THREE.Material;
  painting: THREE.Material;
  gilt: THREE.Material;
  rug: THREE.Material;
  glass: THREE.Material;
  bulb: THREE.Material;
}

function canvasTexture(c: HTMLCanvasElement, srgb: boolean, maxAniso: number, repeat?: [number, number]) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = maxAniso;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (repeat) t.repeat.set(repeat[0], repeat[1]);
  t.needsUpdate = true;
  return t;
}

function createMaterials(env: THREE.Texture | null, maxAniso: number): Materials {
  const panels = panelOpenings();
  const wood = paintDoorWood(DOOR_W, DOOR_H, woodRegions(panels));
  const paintN = paintNoise(256, 3, true);
  const plasterN = paintNoise(256, 8, false);
  const floor = paintFloor(1024);

  const woodMat = new THREE.MeshPhysicalMaterial({
    map: canvasTexture(wood.color, true, maxAniso),
    roughnessMap: canvasTexture(wood.roughness, false, maxAniso),
    bumpMap: canvasTexture(wood.bump, false, maxAniso),
    bumpScale: 0.35,
    roughness: 0.62,
    clearcoat: 0.7,
    clearcoatRoughness: 0.2,
    envMap: env,
    envMapIntensity: 1.0,
  });
  const paintTex = canvasTexture(paintN, false, maxAniso, [3, 3]);
  const paint = new THREE.MeshPhysicalMaterial({
    color: 0xe9e3d6,
    roughness: 0.5,
    roughnessMap: paintTex,
    bumpMap: paintTex,
    bumpScale: 0.08,
    clearcoat: 0.15,
    clearcoatRoughness: 0.4,
    envMap: env,
    envMapIntensity: 0.4,
  });
  const paintInside = (paint as THREE.MeshPhysicalMaterial).clone();
  (paintInside as THREE.MeshPhysicalMaterial).color.set(0xf1ece2);

  const metal = (color: number, roughness: number, intensity: number) =>
    new THREE.MeshPhysicalMaterial({ color, metalness: 1, roughness, envMap: env, envMapIntensity: intensity });

  const plasterTex = canvasTexture(plasterN, false, maxAniso, [4, 4]);
  return {
    wood: woodMat,
    paint,
    paintInside,
    brass: metal(0xd2aa62, 0.24, 1.4),
    bronze: metal(0x3a2a20, 0.42, 1.0),
    aluminium: metal(0xb9b6ae, 0.38, 0.9),
    rubber: new THREE.MeshStandardMaterial({ color: 0x141312, roughness: 0.9 }),
    keyway: new THREE.MeshStandardMaterial({ color: 0x060504, roughness: 1 }),
    sill: new THREE.MeshPhysicalMaterial({
      color: 0x8a5a33,
      map: canvasTexture(floor.color, true, maxAniso, [0.6, 0.1]),
      roughness: 0.55,
      clearcoat: 0.3,
      envMap: env,
      envMapIntensity: 0.5,
    }),
    siding: new THREE.MeshStandardMaterial({ color: 0x5f6a63, roughness: 0.85, roughnessMap: plasterTex }),
    porch: new THREE.MeshStandardMaterial({ color: 0x5c5650, roughness: 0.9, roughnessMap: plasterTex }),
    floor: new THREE.MeshPhysicalMaterial({
      // The floor is one 4.4 m x 4.07 m box face; one texture tile is 1.2 m.
      map: canvasTexture(floor.color, true, maxAniso, [4.4 / 1.2, 4.07 / 1.2]),
      roughnessMap: canvasTexture(floor.roughness, false, maxAniso, [4.4 / 1.2, 4.07 / 1.2]),
      roughness: 0.75,
      clearcoat: 0.35,
      clearcoatRoughness: 0.25,
      envMap: env,
      envMapIntensity: 0.5,
    }),
    wallGreen: new THREE.MeshStandardMaterial({ color: 0x34503f, roughness: 0.9, dithering: true }),
    ceiling: new THREE.MeshStandardMaterial({ color: 0xeee7da, roughness: 0.95, dithering: true }),
    walnut: new THREE.MeshPhysicalMaterial({
      color: 0x8a6a52,
      map: canvasTexture(wood.color, true, maxAniso, [0.5, 0.25]),
      roughness: 0.45,
      clearcoat: 0.5,
      clearcoatRoughness: 0.25,
      envMap: env,
      envMapIntensity: 0.6,
    }),
    ceramic: new THREE.MeshPhysicalMaterial({ color: 0x2d4a52, roughness: 0.25, clearcoat: 1, envMap: env, envMapIntensity: 0.8 }),
    shade: new THREE.MeshStandardMaterial({
      color: 0xe8dcc4,
      emissive: 0xffc27a,
      emissiveIntensity: 1.3,
      roughness: 1,
      side: THREE.DoubleSide,
    }),
    painting: new THREE.MeshStandardMaterial({ map: canvasTexture(paintPainting(), true, maxAniso), roughness: 0.7 }),
    gilt: metal(0xa9844a, 0.35, 1.0),
    rug: new THREE.MeshStandardMaterial({ map: canvasTexture(paintRug(), true, maxAniso), roughness: 1 }),
    glass: new THREE.MeshPhysicalMaterial({
      color: 0xfff1d6,
      roughness: 0.15,
      transparent: true,
      opacity: 0.35,
      emissive: 0xffbe72,
      emissiveIntensity: 0.6,
      envMap: env,
    }),
    bulb: new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.78, 0.5).multiplyScalar(4) }),
  };
}

/** Night-time surroundings for reflections: dark sky, warm porch light, warm glow from the house. */
function createEnvironment(renderer: THREE.WebGLRenderer) {
  const envScene = new THREE.Scene();
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(30, 32, 16),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.012, 0.016, 0.03), side: THREE.BackSide }),
  );
  envScene.add(sky);
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(60, 60),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.02, 0.016, 0.012) }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -1;
  envScene.add(ground);
  // The porch sconce, up and to the hinge side.
  const lamp = new THREE.Mesh(
    new THREE.SphereGeometry(0.6, 16, 8),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.7, 0.42).multiplyScalar(14) }),
  );
  lamp.position.set(4, 5, 6);
  envScene.add(lamp);
  // A lit window across the street, for a little life in the reflections.
  const win = new THREE.Mesh(
    new THREE.PlaneGeometry(4, 2.5),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.75, 0.45).multiplyScalar(0.9) }),
  );
  win.position.set(6, 2, 20);
  win.lookAt(0, 1, 0);
  envScene.add(win);
  // Warm light from inside the house (seen by surfaces facing in).
  const inside = new THREE.Mesh(
    new THREE.PlaneGeometry(14, 8),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.9, 0.55, 0.28).multiplyScalar(0.5) }),
  );
  inside.position.set(0, 2, -14);
  envScene.add(inside);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const tex = pmrem.fromScene(envScene, 0.02).texture;
  pmrem.dispose();
  envScene.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) {
      (o as THREE.Mesh).geometry.dispose();
      ((o as THREE.Mesh).material as THREE.Material).dispose();
    }
  });
  return tex;
}

/* ------------------------------------------------------------------ */
/* Building the house                                                  */
/* ------------------------------------------------------------------ */

interface World {
  root: THREE.Group;
  doorPivot: THREE.Group;
  doorBody: THREE.Group;
}

function buildDoor(m: Materials) {
  const pivot = new THREE.Group();
  pivot.name = "door-pivot";
  pivot.position.set(AXIS_X, 0, AXIS_Z);
  const body = new THREE.Group();
  body.name = "door";
  body.position.set(DOOR_X0, BOTTOM_GAP, 0);
  pivot.add(body);

  const panels = panelOpenings();
  const B = 0.0025; // eased edges on the frame

  // Stiles, rails and mullions as one solid with six openings.
  const outline = rectPath({ x0: 0, y0: 0, x1: DOOR_W, y1: DOOR_H }, B, new THREE.Shape()) as THREE.Shape;
  for (const p of panels) outline.holes.push(rectPath(p, -B, new THREE.Path()));
  const frameGeo = new THREE.ExtrudeGeometry(outline, {
    depth: DOOR_T - 2 * B,
    bevelEnabled: true,
    bevelThickness: B,
    bevelSize: B,
    bevelSegments: 2,
    curveSegments: 1,
  });
  frameGeo.translate(0, 0, B);
  doorUV(frameGeo);
  const frame = new THREE.Mesh(frameGeo, m.wood);
  frame.castShadow = frame.receiveShadow = true;
  body.add(frame);

  // Raised panels: a long bevel down to a thin tongue that sits in the frame.
  const PB = 0.038;
  const PT = 0.0075;
  const TONGUE = 0.012;
  for (const p of panels) {
    const shape = rectPath(p, PB - 0.004, new THREE.Shape()) as THREE.Shape;
    const g = new THREE.ExtrudeGeometry(shape, {
      depth: TONGUE,
      bevelEnabled: true,
      bevelThickness: PT,
      bevelSize: PB,
      bevelSegments: 1,
      curveSegments: 1,
    });
    g.translate(0, 0, DOOR_T / 2 - TONGUE / 2);
    doorUV(g);
    const mesh = new THREE.Mesh(g, m.wood);
    mesh.castShadow = mesh.receiveShadow = true;
    body.add(mesh);
  }

  // Hardware, outside face (z = DOOR_T) and inside face (z = 0).
  const hx = DOOR_W - BACKSET;
  const addLathe = (profile: [number, number][], mat: THREE.Material, y: number, outside: boolean) => {
    const l = lathe(profile, mat);
    l.rotation.x = outside ? Math.PI / 2 : -Math.PI / 2;
    l.position.set(hx, y, outside ? DOOR_T : 0);
    body.add(l);
    return l;
  };
  addLathe(KNOB_PROFILE, m.brass, KNOB_Y, true);
  addLathe(KNOB_PROFILE, m.brass, KNOB_Y, false);
  addLathe(ROSE_PROFILE, m.brass, DEADBOLT_Y, true);
  addLathe(ROSE_PROFILE, m.brass, DEADBOLT_Y, false);
  // Keyway on the outside cylinder; thumb turn on the inside.
  const key = rbox(hx - 0.0012, DEADBOLT_Y - 0.007, DOOR_T + 0.0232, hx + 0.0012, DEADBOLT_Y + 0.006, DOOR_T + 0.0238, m.keyway, 0);
  body.add(key);
  const turn = rbox(hx - 0.006, DEADBOLT_Y - 0.022, -0.04, hx + 0.006, DEADBOLT_Y + 0.022, -0.022, m.brass, 0.004);
  body.add(turn);
  // Door viewer.
  const viewer = lathe(
    [
      [0.0001, 0],
      [0.011, 0],
      [0.011, 0.003],
      [0.008, 0.0065],
      [0.0001, 0.0068],
    ],
    m.brass,
    28,
  );
  viewer.rotation.x = Math.PI / 2;
  viewer.position.set(DOOR_W / 2, 1.52 - BOTTOM_GAP, DOOR_T);
  body.add(viewer);
  const lens = new THREE.Mesh(new THREE.CircleGeometry(0.0045, 20), m.keyway);
  lens.position.set(DOOR_W / 2, 1.52 - BOTTOM_GAP, DOOR_T + 0.0069);
  body.add(lens);
  // Rubber door sweep along the bottom, inside face.
  body.add(rbox(0.01, -0.006, -0.004, DOOR_W - 0.01, 0.03, 0.0, m.rubber, 0.002));

  // Hinge leaves on the door's inside face, and the knuckles on the axis.
  // (Door-local x: the hinge axis is at -DOOR_X0.)
  for (const hy of [0.18, 1.0, 1.82]) {
    body.add(rbox(0.006 - DOOR_X0, hy - 0.05, -0.0025, 0.065, hy + 0.05, 0, m.bronze, 0.002));
  }
  return { pivot, body };
}

function buildHouse(m: Materials, root: THREE.Group) {
  const add = (o: THREE.Object3D) => root.add(o);
  const jambBackLatch = -WALL_T - JAMB_EXT;

  /* Outside wall and porch: mostly out of frame, but they hide the inside and bounce light. */
  const RO = OPEN_HALF + JAMB_T + 0.002; // rough opening half width
  add(rbox(-4, -0.3, -WALL_T, -RO, 3.4, 0, m.siding, 0));
  add(rbox(RO, -0.3, -WALL_T, 4, 3.4, 0, m.siding, 0));
  add(rbox(-RO, HEAD_Y + JAMB_T + 0.002, -WALL_T, RO, 3.4, 0, m.siding, 0));
  add(rbox(-RO, -0.3, -WALL_T, RO, SILL_Y, 0, m.siding, 0));
  add(rbox(-4, -0.25, 0, 4, SILL_Y, 3, m.porch, 0));

  /* Jambs. The hinge jamb stops at the inside wall so the door can fold back over it. */
  add(rbox(-OPEN_HALF - JAMB_T, SILL_Y, -WALL_T, -OPEN_HALF, HEAD_Y + JAMB_T, 0, m.paint, 0.0015));
  add(rbox(OPEN_HALF, SILL_Y, jambBackLatch, OPEN_HALF + JAMB_T, HEAD_Y + JAMB_T, 0, m.paint, 0.0015));
  add(rbox(-OPEN_HALF - JAMB_T, HEAD_Y, jambBackLatch, OPEN_HALF + JAMB_T, HEAD_Y + JAMB_T, 0, m.paint, 0.0015));

  /* Integral stop in front of the door, with a dark weatherstrip line along it. */
  const stopZ0 = DOOR_FACE_Z + 0.0008;
  const stopZ1 = DOOR_FACE_Z + 0.04;
  add(rbox(-OPEN_HALF, 0, stopZ0, -OPEN_HALF + STOP_W, HEAD_Y, stopZ1, m.paint, 0.0025));
  add(rbox(OPEN_HALF - STOP_W, 0, stopZ0, OPEN_HALF, HEAD_Y, stopZ1, m.paint, 0.0025));
  add(rbox(-OPEN_HALF, HEAD_Y - STOP_W, stopZ0, OPEN_HALF, HEAD_Y, stopZ1, m.paint, 0.0025));
  add(rbox(-OPEN_HALF + STOP_W, 0.004, stopZ0 - 0.0006, -OPEN_HALF + STOP_W + 0.003, HEAD_Y - STOP_W, stopZ0, m.rubber, 0));
  add(rbox(OPEN_HALF - STOP_W - 0.003, 0.004, stopZ0 - 0.0006, OPEN_HALF - STOP_W, HEAD_Y - STOP_W, stopZ0, m.rubber, 0));
  add(rbox(-OPEN_HALF + STOP_W, HEAD_Y - STOP_W - 0.003, stopZ0 - 0.0006, OPEN_HALF - STOP_W, HEAD_Y - STOP_W, stopZ0, m.rubber, 0));

  /* Strike plates on the latch jamb, centred on the door's thickness. */
  const midZ = AXIS_Z + DOOR_T / 2;
  for (const y of [KNOB_Y + BOTTOM_GAP, DEADBOLT_Y + BOTTOM_GAP]) {
    add(rbox(OPEN_HALF - 0.0012, y - 0.035, midZ - 0.014, OPEN_HALF + 0.0004, y + 0.035, midZ + 0.016, m.brass, 0.002));
    add(rbox(OPEN_HALF - 0.0016, y - 0.012, midZ - 0.006, OPEN_HALF - 0.0011, y + 0.012, midZ + 0.006, m.keyway, 0));
  }

  /* Hinge knuckles on the axis, and the jamb leaves. */
  for (const hy of [0.18, 1.0, 1.82].map((v) => v + BOTTOM_GAP)) {
    const k = new THREE.Mesh(new THREE.CylinderGeometry(0.0068, 0.0068, 0.1, 20), m.bronze);
    k.position.set(AXIS_X, hy, AXIS_Z);
    k.castShadow = k.receiveShadow = true;
    add(k);
    for (const s of [-1, 1]) {
      const tip = new THREE.Mesh(new THREE.SphereGeometry(0.0068, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), m.bronze);
      tip.position.set(AXIS_X, hy + s * 0.05, AXIS_Z);
      if (s < 0) tip.rotation.x = Math.PI;
      add(tip);
    }
    add(rbox(AXIS_X - 0.003, hy - 0.05, AXIS_Z + 0.004, -OPEN_HALF + 0.0012, hy + 0.05, -WALL_T + 0.032, m.bronze, 0.002));
  }

  /* Threshold: oak sill with an aluminium cap under the door. */
  add(rbox(-RO, SILL_Y, jambBackLatch, RO, 0, 0.012, m.sill, 0.004));
  const nose = rbox(-RO - 0.004, SILL_Y, 0.0, RO + 0.004, -0.008, 0.05, m.sill, 0.006);
  add(nose);
  add(rbox(-OPEN_HALF, -0.001, AXIS_Z - 0.006, OPEN_HALF, 0.006, DOOR_FACE_Z + 0.02, m.aluminium, 0.002));
  for (let i = 0; i < 5; i++) {
    const z = DOOR_FACE_Z + 0.015 - i * 0.009;
    add(rbox(-OPEN_HALF, 0.006, z - 0.0015, OPEN_HALF, 0.0072, z, m.aluminium, 0.0005));
  }

  /* Outside casing: flat casing with a backband, a head casing and a drip cap. */
  const cIn = OPEN_HALF + CASING_REVEAL;
  const cOut = cIn + CASING_W;
  for (const s of [-1, 1]) {
    const a = s * cIn;
    const b = s * (cOut - BACKBAND_W);
    const c = s * cOut;
    add(rbox(Math.min(a, b), SILL_Y, 0, Math.max(a, b), HEAD_Y + 0.005, 0.022, m.paint, 0.004));
    add(rbox(Math.min(b, c), SILL_Y, 0, Math.max(b, c), HEAD_Y + 0.005, 0.034, m.paint, 0.005));
  }
  add(rbox(-cOut - 0.012, HEAD_Y + 0.005, 0, cOut + 0.012, HEAD_CASING_TOP, 0.03, m.paint, 0.005));
  add(rbox(-cOut - 0.03, HEAD_CASING_TOP, 0, cOut + 0.03, CAP_TOP - 0.008, 0.05, m.paint, 0.005));
  add(rbox(-cOut - 0.036, CAP_TOP - 0.01, 0, cOut + 0.036, CAP_TOP, 0.058, m.paint, 0.004));

  /* Inside casing. On the hinge side it sits on the wall; elsewhere on the jamb extension. */
  add(rbox(-cOut, SILL_Y, -WALL_T - 0.016, -cIn, HEAD_Y + 0.005, -WALL_T, m.paintInside, 0.004));
  add(rbox(cIn, SILL_Y, jambBackLatch - 0.016, cOut, HEAD_Y + 0.12, jambBackLatch, m.paintInside, 0.004));
  add(rbox(-cIn, HEAD_Y + 0.005, jambBackLatch - 0.016, cOut, HEAD_Y + 0.12, jambBackLatch, m.paintInside, 0.004));

  /* ---------- The entry hall ---------- */
  const FLOOR_Y = -0.012;
  const BACK = -4.2;
  const LEFT = -2.0;
  const RIGHT = 2.4;
  const CEIL = 2.62;
  add(rbox(LEFT, -0.1, BACK, RIGHT, FLOOR_Y, -WALL_T, m.floor, 0));
  add(rbox(LEFT, CEIL, BACK, RIGHT, CEIL + 0.1, -WALL_T, m.ceiling, 0));
  add(rbox(LEFT, -0.1, BACK - 0.12, RIGHT, CEIL + 0.1, BACK, m.wallGreen, 0));
  add(rbox(LEFT - 0.12, -0.1, BACK, LEFT, CEIL + 0.1, -WALL_T, m.wallGreen, 0));
  add(rbox(RIGHT, -0.1, BACK, RIGHT + 0.12, CEIL + 0.1, -WALL_T, m.wallGreen, 0));
  // Paneled wainscot, chair rail and baseboard on the back wall.
  add(rbox(LEFT, FLOOR_Y, BACK, RIGHT, 0.92, BACK + 0.012, m.paintInside, 0.002));
  add(rbox(LEFT, 0.9, BACK, RIGHT, 0.95, BACK + 0.03, m.paintInside, 0.006));
  add(rbox(LEFT, FLOOR_Y, BACK, RIGHT, 0.14, BACK + 0.022, m.paintInside, 0.004));
  for (let x = LEFT + 0.12; x < RIGHT - 0.5; x += 0.62) {
    add(rbox(x, 0.24, BACK + 0.012, x + 0.5, 0.8, BACK + 0.022, m.paintInside, 0.005));
  }
  for (const x of [LEFT, RIGHT]) {
    const inner = x === LEFT ? LEFT : RIGHT - 0.022;
    add(rbox(inner, FLOOR_Y, BACK, inner + 0.022, 0.14, -WALL_T - 0.02, m.paintInside, 0.004));
  }
  // Crown along the back wall.
  add(rbox(LEFT, CEIL - 0.09, BACK, RIGHT, CEIL, BACK + 0.06, m.paintInside, 0.01));

  // Runner rug.
  add(rbox(-0.38, FLOOR_Y, -3.55, 0.42, FLOOR_Y + 0.009, -0.55, m.rug, 0.004));

  // Console table.
  const cx = 0.12;
  const cz = BACK + 0.04 + 0.18;
  add(rbox(cx - 0.55, 0.78, cz - 0.19, cx + 0.55, 0.815, cz + 0.19, m.walnut, 0.006));
  add(rbox(cx - 0.5, 0.17, cz - 0.15, cx + 0.5, 0.195, cz + 0.15, m.walnut, 0.004));
  add(rbox(cx - 0.5, 0.68, cz - 0.16, cx + 0.5, 0.78, cz + 0.16, m.walnut, 0.003));
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    add(rbox(cx + sx * 0.5 - 0.02, FLOOR_Y, cz + sz * 0.15 - 0.02, cx + sx * 0.5 + 0.02, 0.78, cz + sz * 0.15 + 0.02, m.walnut, 0.004));
  }
  // Table lamp.
  const lampX = cx + 0.3;
  const base = lathe(
    [
      [0.0001, 0],
      [0.07, 0],
      [0.075, 0.012],
      [0.06, 0.03],
      [0.085, 0.13],
      [0.09, 0.2],
      [0.065, 0.28],
      [0.025, 0.31],
      [0.012, 0.33],
      [0.008, 0.355],
      [0.0001, 0.36],
    ],
    m.ceramic,
    40,
  );
  base.position.set(lampX, 0.815, cz);
  add(base);
  const shadeMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.165, 0.22, 48, 1, true), m.shade);
  shadeMesh.position.set(lampX, 0.815 + 0.4, cz);
  shadeMesh.castShadow = true;
  add(shadeMesh);
  // A wooden bowl and a few pine cones' worth of shapes on the console.
  const bowl = lathe(
    [
      [0.0001, 0],
      [0.06, 0],
      [0.11, 0.03],
      [0.13, 0.065],
      [0.123, 0.068],
      [0.1, 0.036],
      [0.0001, 0.01],
    ],
    m.walnut,
    40,
  );
  bowl.position.set(cx - 0.28, 0.815, cz);
  add(bowl);
  // Painting over the console.
  const pw = 0.82;
  const ph = 0.59;
  const py = 1.62;
  const art = new THREE.Mesh(new THREE.PlaneGeometry(pw, ph), m.painting);
  art.position.set(cx, py, BACK + 0.031);
  art.receiveShadow = true;
  add(art);
  const fw = 0.05;
  add(rbox(cx - pw / 2 - fw, py + ph / 2, BACK, cx + pw / 2 + fw, py + ph / 2 + fw, BACK + 0.045, m.gilt, 0.008));
  add(rbox(cx - pw / 2 - fw, py - ph / 2 - fw, BACK, cx + pw / 2 + fw, py - ph / 2, BACK + 0.045, m.gilt, 0.008));
  add(rbox(cx - pw / 2 - fw, py - ph / 2, BACK, cx - pw / 2, py + ph / 2, BACK + 0.045, m.gilt, 0.008));
  add(rbox(cx + pw / 2, py - ph / 2, BACK, cx + pw / 2 + fw, py + ph / 2, BACK + 0.045, m.gilt, 0.008));

  // Pendant lantern.
  const lx = 0.08;
  const ly = 2.12;
  const lz = -1.75;
  const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, CEIL - ly - 0.2, 10), m.bronze);
  rod.position.set(lx, (CEIL + ly + 0.2) / 2, lz);
  add(rod);
  const cap = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.1, 4), m.bronze);
  cap.rotation.y = Math.PI / 4;
  cap.position.set(lx, ly + 0.16, lz);
  add(cap);
  // The lantern's frame does not cast shadows from its own bulb (it would only throw hard bands).
  const lanternParts: THREE.Mesh[] = [];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    lanternParts.push(rbox(lx + sx * 0.1 - 0.008, ly - 0.16, lz + sz * 0.1 - 0.008, lx + sx * 0.1 + 0.008, ly + 0.11, lz + sz * 0.1 + 0.008, m.bronze, 0.002));
  }
  lanternParts.push(rbox(lx - 0.11, ly - 0.18, lz - 0.11, lx + 0.11, ly - 0.16, lz + 0.11, m.bronze, 0.004));
  for (const part of lanternParts) {
    part.castShadow = false;
    add(part);
  }
  const glass = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.26, 0.19), m.glass);
  glass.position.set(lx, ly - 0.025, lz);
  add(glass);
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.03, 16, 12), m.bulb);
  bulb.position.set(lx, ly - 0.02, lz);
  add(bulb);

  return {
    pendant: new THREE.Vector3(lx, ly - 0.02, lz),
    lamp: new THREE.Vector3(lampX, 0.815 + 0.38, cz),
  };
}

function buildLights(root: THREE.Group, at: { pendant: THREE.Vector3; lamp: THREE.Vector3 }, quality: number) {
  // Porch sconce, out of frame up and to the latch side: the main light on the door.
  // On the latch side, the door's outer face turns towards it as the door swings in.
  const porch = new THREE.SpotLight(0xffc488, 26, 0, 0.62, 0.95, 2);
  porch.position.set(0.95, 2.45, 0.55);
  porch.target.position.set(-0.12, 0.95, -0.12);
  porch.castShadow = true;
  porch.shadow.mapSize.set(2048 * quality, 2048 * quality);
  porch.shadow.camera.near = 0.2;
  porch.shadow.camera.far = 9;
  porch.shadow.bias = -0.00025;
  porch.shadow.normalBias = 0.012;
  porch.shadow.radius = 5;
  root.add(porch, porch.target);

  // Faint cold night sky and warm ground bounce.
  root.add(new THREE.HemisphereLight(0x5a6c90, 0x4a3222, 0.5));

  // Inside: the lantern (casts shadows, so its light stays in the hall) and the lamp.
  const pendant = new THREE.PointLight(0xffb368, 15, 0, 2);
  pendant.position.copy(at.pendant);
  pendant.castShadow = true;
  pendant.shadow.mapSize.set(1024 * quality, 1024 * quality);
  pendant.shadow.bias = -0.0015;
  pendant.shadow.normalBias = 0.02;
  pendant.shadow.radius = 4;
  pendant.shadow.camera.near = 0.05;
  pendant.shadow.camera.far = 12;
  root.add(pendant);

  const lamp = new THREE.PointLight(0xffbe78, 2.6, 0, 2);
  lamp.position.copy(at.lamp);
  lamp.castShadow = true;
  lamp.shadow.mapSize.set(512 * quality, 512 * quality);
  lamp.shadow.bias = -0.002;
  lamp.shadow.normalBias = 0.02;
  lamp.shadow.radius = 3;
  lamp.shadow.camera.near = 0.02;
  root.add(lamp);
}

/* ------------------------------------------------------------------ */
/* Engine                                                              */
/* ------------------------------------------------------------------ */

export interface RealisticDoorOptions {
  /** Which side the hinges are on, seen from outside. Default "left". */
  hinge?: "left" | "right";
  /** Gentler close with no slam shudder, for people who prefer reduced motion. */
  reducedMotion?: boolean;
  /** Cap on device pixel ratio (rendering cost grows with its square). Default 2. */
  maxPixelRatio?: number;
  /** Physics overrides. */
  physics?: Partial<DoorPhysicsConfig>;
  /** Called whenever the door moves to a new phase. */
  onPhaseChange?: (phase: DoorPhase) => void;
}

export interface RealisticDoorEngine {
  /** Open, pause and slam the door. Returns false if it is already moving. */
  open(): boolean;
  /** Whether a point in client (CSS pixel) coordinates is on the door. */
  hitTest(clientX: number, clientY: number): boolean;
  /** Resize to the canvas's current CSS size. */
  resize(): void;
  readonly phase: DoorPhase;
  /** Pose the door at a fixed angle in radians (for previews and tests). Stops any motion. */
  setAngle(angle: number): void;
  /** The underlying three.js objects, for advanced tweaks (lighting, exposure). */
  readonly three: { scene: THREE.Scene; camera: THREE.PerspectiveCamera; renderer: THREE.WebGLRenderer; door: THREE.Object3D };
  /** Draw one frame now (after changing something through `three`). */
  render(): void;
  dispose(): void;
}

const REDUCED_MOTION_PHYSICS: Partial<DoorPhysicsConfig> = {
  openSpeed: { start: 0.3, peak: 1.9, end: 0.22 },
  closeShoveTorque: 28,
  closeTorque: 9,
  vibration: { twist: [21, 0.075, 0], flex: [33, 0.05, 0], jolt: [26, 0.055, 0] },
};

/** Throws if WebGL is not available; the React wrapper catches it and shows a still fallback. */
export function createRealisticDoor(canvas: HTMLCanvasElement, options: RealisticDoorOptions = {}): RealisticDoorEngine {
  const maxPR = options.maxPixelRatio ?? 2;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  // Smaller shadow maps on small screens.
  const small = Math.min(window.innerWidth, window.innerHeight) < 700;
  const quality = small ? 0.5 : 1;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x08090c);
  const env = createEnvironment(renderer);
  const mats = createMaterials(env, renderer.capabilities.getMaxAnisotropy());

  const root = new THREE.Group();
  if (options.hinge === "right") root.scale.x = -1;
  scene.add(root);
  const { pivot, body } = buildDoor(mats);
  root.add(pivot);
  const at = buildHouse(mats, root);
  buildLights(root, at, quality);

  const camera = new THREE.PerspectiveCamera(36, 1, 0.05, 30);

  const physics = new DoorPhysics({ ...(options.reducedMotion ? REDUCED_MOTION_PHYSICS : {}), ...options.physics });
  physics.onPhase = (p) => options.onPhaseChange?.(p);

  const applyPose = () => {
    const { angle, flex, joltX, joltY } = physics.pose();
    pivot.rotation.y = angle;
    body.rotation.x = flex;
    body.position.set(DOOR_X0 + joltX, BOTTOM_GAP + joltY, 0);
  };

  let width = 1;
  let height = 1;
  const fitCamera = () => {
    const aspect = width / height;
    camera.aspect = aspect;
    const halfV = THREE.MathUtils.degToRad(camera.fov / 2);
    const hw = (VIEW.x1 - VIEW.x0) / 2;
    const hh = (VIEW.y1 - VIEW.y0) / 2;
    // "Cover": fill the frame with the doorway, cropping whichever side is too long.
    const dV = hh / Math.tan(halfV);
    const dH = hw / (Math.tan(halfV) * aspect);
    const d = Math.min(dV, dH);
    camera.position.set((VIEW.x0 + VIEW.x1) / 2, (VIEW.y0 + VIEW.y1) / 2, VIEW.z + d);
    camera.lookAt((VIEW.x0 + VIEW.x1) / 2, (VIEW.y0 + VIEW.y1) / 2, VIEW.z);
    camera.updateProjectionMatrix();
  };

  const render = () => {
    applyPose();
    renderer.render(scene, camera);
  };

  let raf = 0;
  let last = 0;
  let disposed = false;
  const frame = (now: number) => {
    raf = 0;
    if (disposed) return;
    const dt = last ? (now - last) / 1000 : 1 / 60;
    last = now;
    physics.update(dt);
    render();
    if (physics.phase !== "closed") raf = requestAnimationFrame(frame);
    else last = 0;
  };
  const start = () => {
    if (!raf && !disposed) {
      last = 0;
      raf = requestAnimationFrame(frame);
    }
  };

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    width = Math.max(1, Math.round(rect.width));
    height = Math.max(1, Math.round(rect.height));
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxPR));
    renderer.setSize(width, height, false);
    fitCamera();
    if (!raf) render();
  };

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const hitTest = (clientX: number, clientY: number) => {
    const rect = canvas.getBoundingClientRect();
    ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    return raycaster.intersectObject(pivot, true).length > 0;
  };

  resize();

  return {
    open() {
      const ok = physics.open();
      if (ok) start();
      return ok;
    },
    hitTest,
    resize,
    get phase() {
      return physics.phase;
    },
    three: { scene, camera, renderer, door: pivot },
    render,
    setAngle(angle: number) {
      physics.reset();
      physics.angle = angle;
      render();
      physics.angle = 0;
    },
    dispose() {
      disposed = true;
      if (raf) cancelAnimationFrame(raf);
      scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.isMesh) mesh.geometry.dispose();
        const light = o as THREE.SpotLight;
        if (light.isLight && light.shadow?.map) light.shadow.map.dispose();
      });
      for (const mat of Object.values(mats) as THREE.Material[]) {
        for (const v of Object.values(mat)) if (v instanceof THREE.Texture) v.dispose();
        mat.dispose();
      }
      env.dispose();
      renderer.dispose();
    },
  };
}
