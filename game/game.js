import * as THREE from './lib/three.module.min.js';

/* =====================================================================
   Blacktop Lot Builder
   Take a parking lot from grass to sealed blacktop:
   excavate -> grade base -> pave -> roll -> seal coat -> stripe.
   ===================================================================== */

// ---------------------------------------------------------------- constants
const CS = 0.5;                    // lot cell size (m)
const GX = 48, GZ = 28;            // lot cells (24 m x 14 m)
const LX0 = -12, LZ0 = -7, LX1 = 12, LZ1 = 7;
const NC = GX * GZ;
// Rounded to float32 so they compare equal to what the lot arrays store
const TARGET_CUT = Math.fround(0.127); // 5 in
const BASE_T = Math.fround(0.077);     // 3 in of stone
const ASPH_LOOSE = 0.065;          // 2.5 in loose mat
const ASPH_DONE = 0.05;            // 2 in compacted
const IN = 39.37;
const DONE_AT = 0.97;               // 97% coverage finishes a step (shown as 100%)
const shownPct = (p) => Math.min(100, Math.floor((p / DONE_AT) * 100));
const SHOW_MISSED = 0.8;           // past this, spots still to do flash on the map
const GUN_Z = 1.35;                // striper: spray gun, ahead of the machine's centre
const PASS_N = 1;                  // roller passes needed per spot

// The current job's lot, centred inside the 24 x 14 m work grid
let LV = { x0: -8.5, x1: 8.5, z0: -5, z1: 5 };

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const ease = (t) => t * t * (3 - 2 * t);
function rng(seed) { // mulberry32
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- lot state
const cut = new Float32Array(NC);
const base = new Float32Array(NC);
const asph = new Uint8Array(NC);
const temp = new Float32Array(NC);
const passes = new Uint8Array(NC);
const compQ = new Float32Array(NC);
const seal = new Float32Array(NC);
const aged = new Uint8Array(NC);
const lastPass = new Float32Array(NC);  // step time a working tool was last over the cell
const rnd = new Float32Array(NC);
{
  const r = rng(7);
  for (let c = 0; c < NC; c++) rnd[c] = r();
}
function resetLot() {
  cut.fill(0); base.fill(0); asph.fill(0); temp.fill(0); passes.fill(0);
  compQ.fill(0); seal.fill(0); aged.fill(0); lastPass.fill(-99);
  lotDirty = true;
}
const cellIndex = (ix, iz) => iz * GX + ix;
const cellX = (ix) => LX0 + (ix + 0.5) * CS;
const cellZ = (iz) => LZ0 + (iz + 0.5) * CS;
const active = new Uint8Array(NC);
let NA = NC;
function applyLot(w, d) {
  LV = { x0: -w / 2, x1: w / 2, z0: -d / 2, z1: d / 2 };
  NA = 0;
  for (let iz = 0; iz < GZ; iz++) for (let ix = 0; ix < GX; ix++) {
    const x = cellX(ix), z = cellZ(iz);
    const a = x > LV.x0 && x < LV.x1 && z > LV.z0 && z < LV.z1 ? 1 : 0;
    active[cellIndex(ix, iz)] = a; NA += a;
  }
  buildLevelDecor();
}
function cellAt(x, z) {
  const ix = Math.floor((x - LX0) / CS), iz = Math.floor((z - LZ0) / CS);
  if (ix < 0 || iz < 0 || ix >= GX || iz >= GZ) return -1;
  return cellIndex(ix, iz);
}
function cellH(c) {
  let h = -cut[c] + base[c];
  if (asph[c]) h += ASPH_LOOSE - (ASPH_LOOSE - ASPH_DONE) * Math.min(passes[c], PASS_N) / PASS_N;
  return h + seal[c] * 0.002;
}

// ---------------------------------------------------------------- renderer
const canvas = $('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
const isTouch = matchMedia('(pointer: coarse)').matches;
let resScale = 1; // lowered automatically on slow devices, see tuneResolution()
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0xd3e2ec, 70, 260);
const camera = new THREE.PerspectiveCamera(62, 1, 0.05, 700);

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isTouch ? 1.6 : 2) * resScale);
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.fov = w < h ? 72 : 60;
  camera.updateProjectionMatrix();
  particles.mat.uniforms.uScale.value = h * renderer.getPixelRatio() * 0.5;
}

// ---------------------------------------------------------------- textures
function canvasTex(size, draw, srgb = true) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const g = cv.getContext('2d');
  draw(g, size);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}
const R = rng(42);
const grassTex = canvasTex(256, (g, s) => {
  g.fillStyle = '#5b7d36'; g.fillRect(0, 0, s, s);
  for (let i = 0; i < 900; i++) {
    g.fillStyle = `hsla(${80 + R() * 30},${35 + R() * 25}%,${20 + R() * 22}%,0.55)`;
    const r = 4 + R() * 14; g.beginPath(); g.arc(R() * s, R() * s, r, 0, 7); g.fill();
  }
  for (let i = 0; i < 7000; i++) {
    g.strokeStyle = `hsl(${78 + R() * 34},${35 + R() * 30}%,${22 + R() * 26}%)`;
    g.lineWidth = 1;
    const x = R() * s, y = R() * s, l = 2 + R() * 5, a = -1.6 + (R() - 0.5) * 1.2;
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke();
  }
});
const gravelTex = canvasTex(256, (g, s) => {
  g.fillStyle = '#8a857b'; g.fillRect(0, 0, s, s);
  for (let i = 0; i < 9000; i++) {
    const v = 90 + R() * 110;
    g.fillStyle = `rgb(${v},${v * 0.97},${v * 0.92})`;
    g.fillRect(R() * s, R() * s, 1 + R() * 2.5, 1 + R() * 2.5);
  }
});
const roadTex = canvasTex(256, (g, s) => {
  g.fillStyle = '#3b3b3d'; g.fillRect(0, 0, s, s);
  for (let i = 0; i < 12000; i++) {
    const v = 40 + R() * 70;
    g.fillStyle = `rgb(${v},${v},${v + 3})`;
    g.fillRect(R() * s, R() * s, 1 + R() * 1.5, 1 + R() * 1.5);
  }
});
const detailTex = canvasTex(256, (g, s) => {
  g.fillStyle = '#e8e8e8'; g.fillRect(0, 0, s, s);
  for (let i = 0; i < 400; i++) {
    const v = 200 + R() * 55; g.fillStyle = `rgba(${v},${v},${v},0.5)`;
    g.beginPath(); g.arc(R() * s, R() * s, 3 + R() * 12, 0, 7); g.fill();
  }
  for (let i = 0; i < 12000; i++) {
    const v = 160 + R() * 95; g.fillStyle = `rgb(${v},${v},${v})`;
    g.fillRect(R() * s, R() * s, 1 + R() * 2, 1 + R() * 2);
  }
});
const dotTex = canvasTex(64, (g, s) => {
  const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.5, 'rgba(255,255,255,0.55)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, s, s);
}, false);

// ---------------------------------------------------------------- materials
const M = {
  yellow: new THREE.MeshStandardMaterial({ color: 0xf2b200, roughness: 0.45, metalness: 0.15 }),
  yellowDark: new THREE.MeshStandardMaterial({ color: 0xc98f00, roughness: 0.55, metalness: 0.1 }),
  dark: new THREE.MeshStandardMaterial({ color: 0x26272a, roughness: 0.75, metalness: 0.2 }),
  rubber: new THREE.MeshStandardMaterial({ color: 0x151516, roughness: 0.95 }),
  steel: new THREE.MeshStandardMaterial({ color: 0x9aa0a8, roughness: 0.3, metalness: 0.8 }),
  chrome: new THREE.MeshStandardMaterial({ color: 0xd8dde3, roughness: 0.15, metalness: 1.0 }),
  glass: new THREE.MeshStandardMaterial({ color: 0x1b2a35, roughness: 0.05, metalness: 0.4, transparent: true, opacity: 0.45 }),
  white: new THREE.MeshStandardMaterial({ color: 0xf0efe9, roughness: 0.4, metalness: 0.1 }),
  red: new THREE.MeshStandardMaterial({ color: 0xb3261e, roughness: 0.45, metalness: 0.15 }),
  truckRed: new THREE.MeshStandardMaterial({ color: 0xc21a1f, roughness: 0.32, metalness: 0.25 }),
  black: new THREE.MeshStandardMaterial({ color: 0x0d0d0e, roughness: 0.25, metalness: 0.3 }),
  dirt: new THREE.MeshStandardMaterial({ color: 0x6b4d31, roughness: 1, map: detailTex }),
  stone: new THREE.MeshStandardMaterial({ color: 0x9a968d, roughness: 1, map: gravelTex }),
  asphalt: new THREE.MeshStandardMaterial({ color: 0x252322, roughness: 0.8, map: detailTex }),
  seat: new THREE.MeshStandardMaterial({ color: 0x1f1f1f, roughness: 0.9 }),
  beacon: new THREE.MeshStandardMaterial({ color: 0xff9a00, emissive: 0xff7a00, emissiveIntensity: 1.5, roughness: 0.3 }),
  headlight: new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff3c4, emissiveIntensity: 0.8 }),
  taillight: new THREE.MeshStandardMaterial({ color: 0x8a0c0c, emissive: 0x700000, emissiveIntensity: 0.6 }),
  paint: new THREE.MeshStandardMaterial({ color: 0xf4f4f0, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -4 }),
  paintBlue: new THREE.MeshStandardMaterial({ color: 0x1f5fbf, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -4 }),
  paintYellow: new THREE.MeshStandardMaterial({ color: 0xf2c200, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2 }),
  orange: new THREE.MeshStandardMaterial({ color: 0xff6a13, roughness: 0.6 }),
};

function box(w, h, d, mat, x, y, z, parent, shadow = true) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = shadow; m.receiveShadow = true;
  if (parent) parent.add(m);
  return m;
}
function cyl(r, len, mat, x, y, z, axis, parent, seg = 18, rTop) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rTop ?? r, r, len, seg), mat);
  if (axis === 'x') m.rotation.z = Math.PI / 2;
  if (axis === 'z') m.rotation.x = Math.PI / 2;
  m.position.set(x, y, z);
  m.castShadow = true; m.receiveShadow = true;
  if (parent) parent.add(m);
  return m;
}
function wheel(r, w, x, y, z, parent, list) {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  const tire = cyl(r, w, M.rubber, 0, 0, 0, 'x', g, 20);
  const hub = cyl(r * 0.55, w + 0.02, M.steel, 0, 0, 0, 'x', g, 12);
  // tread blocks so spin is visible
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const b = box(w * 1.02, 0.06, r * 0.35, M.dark, 0, Math.cos(a) * r * 0.98, Math.sin(a) * r * 0.98, g, false);
    b.rotation.x = -a;
  }
  hub.castShadow = false; tire.castShadow = true;
  parent.add(g);
  list.push({ g, r });
  return g;
}
function beacon(x, y, z, parent) {
  const b = cyl(0.09, 0.16, M.beacon, x, y, z, null, parent, 10);
  b.castShadow = false;
  return b;
}

// ---------------------------------------------------------------- batching
// Machines and scenery are built from hundreds of little boxes. bake() merges the ones that
// share a material and never move relative to each other, so each becomes a single draw call.
// `moving` lists the groups that animate (they keep their own batch) and meshes to leave alone.
function mergeMeshes(meshes, toLocalSpace) {
  let nv = 0, ni = 0;
  for (const o of meshes) { const g = o.geometry; nv += g.attributes.position.count; ni += g.index ? g.index.count : g.attributes.position.count; }
  const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), uv = new Float32Array(nv * 2), idx = new Uint32Array(ni);
  let v = 0, k = 0;
  const mat = new THREE.Matrix4();
  for (const o of meshes) {
    const g = o.geometry.clone().applyMatrix4(mat.multiplyMatrices(toLocalSpace, o.matrixWorld));
    const n = g.attributes.position.count;
    pos.set(g.attributes.position.array, v * 3); nor.set(g.attributes.normal.array, v * 3); uv.set(g.attributes.uv.array, v * 2);
    if (g.index) for (let i = 0; i < g.index.count; i++) idx[k++] = g.index.array[i] + v;
    else for (let i = 0; i < n; i++) idx[k++] = i + v;
    v += n;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}
function bake(root, moving = []) {
  const keep = new Set(moving);
  root.updateWorldMatrix(true, true);
  const batches = new Map();
  root.traverse((o) => {
    if (!o.isMesh || o.isInstancedMesh || keep.has(o) || o.children.length) return;
    let owner = o.parent;
    while (owner !== root && !keep.has(owner)) owner = owner.parent;
    const key = `${owner.id}|${o.material.id}|${o.castShadow}|${o.receiveShadow}`;
    if (!batches.has(key)) batches.set(key, { owner, meshes: [] });
    batches.get(key).meshes.push(o);
  });
  for (const { owner, meshes } of batches.values()) {
    if (meshes.length < 2) continue;
    const m = new THREE.Mesh(mergeMeshes(meshes, owner.matrixWorld.clone().invert()), meshes[0].material);
    m.castShadow = meshes[0].castShadow; m.receiveShadow = meshes[0].receiveShadow;
    for (const o of meshes) o.removeFromParent();
    owner.add(m);
  }
}
function bakeMachine(m) {
  const moving = [];
  for (const v of Object.values(m)) if (v?.isObject3D && v !== m.g) moving.push(v);
  for (const w of m.wheels) moving.push(w.g);
  if (m.drums) moving.push(...m.drums);
  bake(m.g, moving);
}
// free GPU buffers of something that's leaving the scene for good
function disposeTree(root) { root.traverse((o) => { o.geometry?.dispose(); }); }

// ---------------------------------------------------------------- sky & lights
{
  const skyGeo = new THREE.SphereGeometry(600, 32, 16);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color(0x4f8fd0) }, mid: { value: new THREE.Color(0xa9cbe8) }, bot: { value: new THREE.Color(0xe7eef2) } },
    vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
    fragmentShader: 'uniform vec3 top; uniform vec3 mid; uniform vec3 bot; varying vec3 vP; void main(){ float h = vP.y; vec3 c = h > 0.0 ? mix(mid, top, pow(clamp(h*1.6,0.0,1.0), 0.8)) : bot; c = mix(bot, c, smoothstep(-0.02, 0.12, h)); gl_FragColor = vec4(c,1.0); }',
  });
  scene.add(new THREE.Mesh(skyGeo, skyMat));
}
const hemi = new THREE.HemisphereLight(0xd7ebff, 0x5b6a3c, 1.1);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff0d8, 2.6);
sun.position.set(-26, 42, 18);
sun.castShadow = true;
sun.shadow.mapSize.set(isTouch ? 1536 : 2048, isTouch ? 1536 : 2048);
const sc = sun.shadow.camera;
sc.left = -34; sc.right = 34; sc.top = 30; sc.bottom = -30; sc.near = 5; sc.far = 120;
sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.03;
scene.add(sun);
scene.add(sun.target);

// ---------------------------------------------------------------- ground
{
  const S = 320;
  const shape = new THREE.Shape([new THREE.Vector2(-S, -S), new THREE.Vector2(S, -S), new THREE.Vector2(S, S), new THREE.Vector2(-S, S)]);
  const hole = new THREE.Path([new THREE.Vector2(LX0, LZ0), new THREE.Vector2(LX0, LZ1), new THREE.Vector2(LX1, LZ1), new THREE.Vector2(LX1, LZ0)]);
  shape.holes.push(hole);
  const geo = new THREE.ShapeGeometry(shape);
  geo.rotateX(-Math.PI / 2);
  // uv from world xz
  const p = geo.attributes.position, uv = geo.attributes.uv;
  for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / 6, p.getZ(i) / 6);
  const ground = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: grassTex, roughness: 1 }));
  ground.receiveShadow = true;
  scene.add(ground);
}
function flatStrip(x0, x1, z0, z1, mat, y, texScale) {
  const w = x1 - x0, d = z1 - z0;
  const geo = new THREE.PlaneGeometry(w, d);
  geo.rotateX(-Math.PI / 2);
  const p = geo.attributes.position, uv = geo.attributes.uv;
  for (let i = 0; i < p.count; i++) uv.setXY(i, (p.getX(i) + (x0 + x1) / 2) / texScale, (p.getZ(i) + (z0 + z1) / 2) / texScale);
  const m = new THREE.Mesh(geo, mat);
  m.position.set((x0 + x1) / 2, y, (z0 + z1) / 2);
  m.receiveShadow = true;
  scene.add(m);
  return m;
}
const gravelMat = new THREE.MeshStandardMaterial({ map: gravelTex, roughness: 1, color: 0xd8d2c6, polygonOffset: true, polygonOffsetFactor: -1 });
const roadMat = new THREE.MeshStandardMaterial({ map: roadTex, roughness: 0.92, polygonOffset: true, polygonOffsetFactor: -1 });
flatStrip(-60, 70, -12.6, -8.0, gravelMat, 0.01, 4);   // haul road
flatStrip(-23, -12.8, -7.5, 9, gravelMat, 0.012, 4);    // west supply pad
flatStrip(12.8, 24.5, -7.5, 9, gravelMat, 0.012, 4);    // east staging pad
flatStrip(-6, 6, 7.4, 11.6, gravelMat, 0.011, 4);       // apron to road
flatStrip(-400, 400, 11.5, 18.5, roadMat, 0.015, 5);    // street
for (let x = -400; x < 400; x += 6) {
  const d = flatStrip(x, x + 3, 14.9, 15.1, M.paintYellow, 0.02, 1); d.castShadow = false;
}
flatStrip(-400, 400, 11.75, 11.88, M.paint, 0.02, 1);
flatStrip(-400, 400, 18.12, 18.25, M.paint, 0.02, 1);
// per-level lot decor: spray-painted outline, corner stakes, cones (cones don't block machines)
const levelDecor = new THREE.Group();
scene.add(levelDecor);
const outlineMat = new THREE.MeshBasicMaterial({ color: 0xff6a13 });
const coneGeo = new THREE.ConeGeometry(0.2, 0.6, 12); coneGeo.translate(0, 0.3, 0);
const bandGeo = new THREE.CylinderGeometry(0.115, 0.14, 0.1, 12);
const stakeMat = new THREE.MeshStandardMaterial({ color: 0xc8a06a });
const flagMat = new THREE.MeshStandardMaterial({ color: 0xff3d7f, side: THREE.DoubleSide });
function buildLevelDecor() {
  disposeTree(levelDecor); levelDecor.clear();
  const { x0, x1, z0, z1 } = LV;
  const segs = [];
  for (let x = x0; x < x1; x += 1.2) segs.push([x, z0 - 0.25, Math.min(0.7, x1 - x), 0.08], [x, z1 + 0.17, Math.min(0.7, x1 - x), 0.08]);
  for (let z = z0; z < z1; z += 1.2) segs.push([x0 - 0.25, z, 0.08, Math.min(0.7, z1 - z)], [x1 + 0.17, z, 0.08, Math.min(0.7, z1 - z)]);
  for (const [x, z, w, d] of segs) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2), outlineMat);
    m.position.set(x + w / 2, 0.025, z + d / 2);
    levelDecor.add(m);
  }
  for (const [x, z] of [[x0, z0], [x1, z0], [x0, z1], [x1, z1]]) {
    box(0.05, 0.9, 0.05, stakeMat, x, 0.45, z, levelDecor, false);
    box(0.02, 0.18, 0.3, flagMat, x, 0.8, z + 0.15, levelDecor, false);
  }
  // cones well clear of the lot, along the street side
  for (let x = -20; x <= 20; x += 4) {
    if (Math.abs(x) < 7) continue;
    const c = new THREE.Mesh(coneGeo, M.orange); c.position.set(x, 0, 10.9); c.castShadow = true; levelDecor.add(c);
    const b = new THREE.Mesh(bandGeo, M.white); b.position.set(x, 0.36, 10.9); levelDecor.add(b);
  }
  bake(levelDecor);
}

// ---------------------------------------------------------------- lot terrain mesh
const NVX = GX + 1, NVZ = GZ + 1;
const vh = new Float32Array(NVX * NVZ);
const lotGeo = new THREE.BufferGeometry();
{
  const pos = new Float32Array(NVX * NVZ * 3), col = new Float32Array(NVX * NVZ * 3), uv = new Float32Array(NVX * NVZ * 2);
  for (let vz = 0; vz < NVZ; vz++) for (let vx = 0; vx < NVX; vx++) {
    const i = vz * NVX + vx;
    const x = LX0 + vx * CS, z = LZ0 + vz * CS;
    pos[i * 3] = x; pos[i * 3 + 2] = z;
    uv[i * 2] = x / 3; uv[i * 2 + 1] = z / 3;
  }
  const idx = [];
  for (let vz = 0; vz < GZ; vz++) for (let vx = 0; vx < GX; vx++) {
    const a = vz * NVX + vx, b = a + 1, c = a + NVX, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  lotGeo.setIndex(idx);
  lotGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  lotGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  lotGeo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}
const lotMat = new THREE.MeshStandardMaterial({ vertexColors: true, map: detailTex, roughness: 0.95 });
const lotMesh = new THREE.Mesh(lotGeo, lotMat);
lotMesh.receiveShadow = true;
lotMesh.frustumCulled = false; // always on screen, and saves refitting its bounds after every edit
scene.add(lotMesh);

const lin = (hex) => new THREE.Color(hex);
const P = {
  grass: lin(0x5a7c35), grassOut: lin(0x587d33), grass2: lin(0x6f8f3f), dirt: lin(0x8a6440), dirtDeep: lin(0x6a4a2e),
  stoneLow: lin(0x7c7568), stone: lin(0xa8a297), asphHot: lin(0x4a3a2e), asph: lin(0x343334),
  asphDone: lin(0x242425), aged: lin(0x6e6b66), sealed: lin(0x0f0f11),
};
const cellCol = new Float32Array(NC * 3);
const cellHt = new Float32Array(NC);
const tmpC = new THREE.Color();
function cellColor(c, out) {
  if (seal[c] > 0) out.copy(P.asphDone).lerp(P.sealed, seal[c]);
  else if (asph[c] && aged[c]) out.copy(P.aged);
  else if (asph[c]) {
    const k = Math.min(passes[c], PASS_N) / PASS_N;
    out.copy(P.asph).lerp(P.asphDone, k).lerp(P.asphHot, temp[c] * 0.55 * (1 - k * 0.7));
  } else if (base[c] > 0.003) out.copy(P.stoneLow).lerp(P.stone, Math.min(1, base[c] / BASE_T));
  else if (cut[c] > 0.003) out.copy(P.dirt).lerp(P.dirtDeep, Math.min(1, cut[c] / TARGET_CUT));
  else if (!active[c]) out.copy(P.grassOut).lerp(P.grass2, rnd[c] * 0.5);
  else out.copy(P.grass).lerp(P.grass2, rnd[c]);
  const v = 0.9 + rnd[c] * 0.2;
  out.r *= v; out.g *= v; out.b *= v;
  return out;
}
let lotDirty = true;
function rebuildLot() {
  for (let c = 0; c < NC; c++) {
    cellHt[c] = cellH(c);
    cellColor(c, tmpC);
    cellCol[c * 3] = tmpC.r; cellCol[c * 3 + 1] = tmpC.g; cellCol[c * 3 + 2] = tmpC.b;
  }
  const pos = lotGeo.attributes.position.array, col = lotGeo.attributes.color.array;
  for (let vz = 0; vz < NVZ; vz++) for (let vx = 0; vx < NVX; vx++) {
    let h = 0, r = 0, g = 0, b = 0;
    let n = 0;
    for (let dz = -1; dz <= 0; dz++) for (let dx = -1; dx <= 0; dx++) {
      const ix = vx + dx, iz = vz + dz;
      if (ix < 0 || iz < 0 || ix >= GX || iz >= GZ) continue;
      const c = iz * GX + ix;
      h += cellHt[c]; r += cellCol[c * 3]; g += cellCol[c * 3 + 1]; b += cellCol[c * 3 + 2]; n++;
    }
    const edge = vx === 0 || vz === 0 || vx === GX || vz === GZ;
    const i = vz * NVX + vx;
    const hh = edge ? 0 : h / 4;
    vh[i] = hh;
    pos[i * 3 + 1] = hh;
    col[i * 3] = r / n; col[i * 3 + 1] = g / n; col[i * 3 + 2] = b / n;
  }
  lotGeo.attributes.position.needsUpdate = true;
  lotGeo.attributes.color.needsUpdate = true;
  lotGeo.computeVertexNormals();
  lotDirty = false;
}
function groundH(x, z) {
  const u = (x - LX0) / CS, w = (z - LZ0) / CS;
  if (u <= 0 || w <= 0 || u >= GX || w >= GZ) return 0;
  const i0 = Math.floor(u), j0 = Math.floor(w), fu = u - i0, fw = w - j0;
  const a = vh[j0 * NVX + i0], b = vh[j0 * NVX + i0 + 1], c = vh[(j0 + 1) * NVX + i0], d = vh[(j0 + 1) * NVX + i0 + 1];
  return lerp(lerp(a, b, fu), lerp(c, d, fu), fw);
}
const inLot = (x, z, pad = 0) => x > LV.x0 - pad && x < LV.x1 + pad && z > LV.z0 - pad && z < LV.z1 + pad;

// ---------------------------------------------------------------- scenery
let signTex = null;
function drawSign(g, s, name) {
  g.fillStyle = '#1d3b5c'; g.fillRect(0, 0, s, s);
  g.fillStyle = '#ffd34d'; g.textAlign = 'center'; g.textBaseline = 'middle';
  const words = name.toUpperCase().split(' ');
  const mid = Math.ceil(words.length / 2);
  const lines = words.length > 1 ? [words.slice(0, mid).join(' '), words.slice(mid).join(' ')] : [words[0]];
  for (let i = 0; i < lines.length; i++) {
    let fs = 150;
    g.font = `bold ${fs}px Arial Narrow, Arial, sans-serif`;
    while (g.measureText(lines[i]).width > s * 0.92 && fs > 40) { fs -= 8; g.font = `bold ${fs}px Arial Narrow, Arial, sans-serif`; }
    g.fillText(lines[i], s / 2, lines.length === 1 ? s / 2 : s * (i === 0 ? 0.32 : 0.7));
  }
}
function setClientSign(name) {
  const cv = signTex.image;
  drawSign(cv.getContext('2d'), cv.width, name);
  signTex.needsUpdate = true;
}
const obstacles = []; // static: {x,z,r} circles or {x0,x1,z0,z1} boxes
{
  const r = rng(99);
  // store building north of the lot
  const bld = new THREE.Group();
  bld.position.set(0, 0, -25);
  const wallMat = new THREE.MeshStandardMaterial({ color: 0xd9cdb4, roughness: 0.9 });
  box(26, 6, 10, wallMat, 0, 3, 0, bld);
  box(26.4, 0.6, 10.4, new THREE.MeshStandardMaterial({ color: 0x7a6a55, roughness: 0.8 }), 0, 6.2, 0, bld);
  for (let i = 0; i < 6; i++) box(2.8, 2.4, 0.1, M.glass, -10 + i * 4, 1.6, 5.02, bld, false);
  box(2.2, 2.6, 0.12, M.dark, 0, 1.3, 5.05, bld, false);
  const awn = box(26, 0.15, 2, M.red, 0, 3.2, 5.9, bld);
  awn.rotation.x = 0.18;
  signTex = canvasTex(512, (g, s) => drawSign(g, s, 'Corner Market'));
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(8, 2.2), new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.6 }));
  sign.position.set(0, 4.7, 5.06); bld.add(sign);
  scene.add(bld);
  obstacles.push({ x0: -13.2, x1: 13.2, z0: -30.2, z1: -19.6 });

  // trees
  const trunkGeo = new THREE.CylinderGeometry(0.18, 0.28, 2.6, 7);
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5a4330, roughness: 1 });
  const leafGeo = new THREE.IcosahedronGeometry(1.8, 0);
  const leafMats = [0x3d6b2f, 0x4a7a35, 0x557f3a, 0x35602a].map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.9, flatShading: true }));
  let placed = 0, tries = 0;
  while (placed < 110 && tries < 3000) {
    tries++;
    const x = (r() - 0.5) * 190, z = (r() - 0.5) * 150;
    if (x > -32 && x < 32 && z > -34 && z < 13) continue;
    if (z > 9 && z < 21) continue;
    if (Math.abs(z + 10.3) < 4) continue;
    const t = new THREE.Group();
    const s = 0.8 + r() * 0.8;
    t.position.set(x, 0, z);
    t.scale.setScalar(s);
    const tr = new THREE.Mesh(trunkGeo, trunkMat); tr.position.y = 1.3; tr.castShadow = true; t.add(tr);
    const n = 2 + Math.floor(r() * 2);
    for (let k = 0; k < n; k++) {
      const lf = new THREE.Mesh(leafGeo, leafMats[Math.floor(r() * leafMats.length)]);
      lf.position.set((r() - 0.5) * 1.6, 3.2 + k * 0.9 + r() * 0.4, (r() - 0.5) * 1.6);
      lf.scale.set(1 + r() * 0.3, 0.8 + r() * 0.3, 1 + r() * 0.3);
      lf.rotation.y = r() * 6;
      lf.castShadow = true;
      t.add(lf);
    }
    scene.add(t);
    obstacles.push({ x, z, r: 0.5 * s });
    placed++;
  }
  // a hedge line along the haul road back edge
  for (let x = -40; x < 40; x += 2.2) {
    if (Math.abs(x) < 14) continue;
    const h = new THREE.Mesh(leafGeo, leafMats[1]);
    h.scale.set(0.7, 0.5, 0.6);
    h.position.set(x + r(), 0.7, -14.6 + r() * 0.4);
    h.castShadow = true;
    scene.add(h);
  }

  // distant hills
  const hillMat = new THREE.MeshStandardMaterial({ color: 0x6f8a68, roughness: 1, flatShading: true });
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2 + r() * 0.3;
    const d = 230 + r() * 60;
    const hill = new THREE.Mesh(new THREE.SphereGeometry(40 + r() * 40, 10, 6), hillMat);
    hill.scale.y = 0.25 + r() * 0.15;
    hill.position.set(Math.cos(a) * d, -4, Math.sin(a) * d);
    scene.add(hill);
  }

  // grass tufts
  const tuftGeo = new THREE.ConeGeometry(0.07, 0.38, 3);
  tuftGeo.translate(0, 0.19, 0);
  const tuftMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1 });
  const N = isTouch ? 2200 : 3600;
  const tufts = new THREE.InstancedMesh(tuftGeo, tuftMat, N);
  const dummy = new THREE.Object3D(), cc = new THREE.Color();
  let k = 0;
  while (k < N) {
    const x = (r() - 0.5) * 120, z = (r() - 0.5) * 90;
    if (x > LX0 - 1 && x < LX1 + 1 && z > LZ0 - 1 && z < LZ1 + 1) continue;
    if (x > -18 && x < -14 && z > 9.5 && z < 11.5) continue;
    if (z > -13 && z < -7.8) continue;           // haul road
    if (z > 11 && z < 19) continue;              // street
    if ((x < -12.5 && x > -23.5 || x > 12.5 && x < 25) && z > -8 && z < 9.5) continue; // pads
    if (x > -6.5 && x < 6.5 && z > 7 && z < 12) continue;
    if (x > -14 && x < 14 && z > -31 && z < -19) continue;
    dummy.position.set(x, 0, z);
    dummy.rotation.set((r() - 0.5) * 0.4, r() * 6, (r() - 0.5) * 0.4);
    dummy.scale.setScalar(0.6 + r() * 1.1);
    dummy.updateMatrix();
    tufts.setMatrixAt(k, dummy.matrix);
    tufts.setColorAt(k, cc.setHSL(0.23 + r() * 0.06, 0.45 + r() * 0.2, 0.22 + r() * 0.12));
    k++;
  }
  scene.add(tufts);

  // power poles + wires along the street
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x5b4a3a, roughness: 1 });
  const tops = [];
  for (let x = -150; x <= 150; x += 30) {
    const g = new THREE.Group(); g.position.set(x, 0, 20.5);
    cyl(0.16, 9, poleMat, 0, 4.5, 0, null, g, 8);
    box(2.4, 0.15, 0.15, poleMat, 0, 8.4, 0, g);
    scene.add(g);
    tops.push(new THREE.Vector3(x - 1, 8.5, 20.5), new THREE.Vector3(x + 1, 8.5, 20.5));
  }
  const wireMat = new THREE.LineBasicMaterial({ color: 0x222222 });
  for (let side = 0; side < 2; side++) {
    const pts = [];
    for (let i = side; i + 2 < tops.length; i += 2) {
      const a = tops[i], b = tops[i + 2];
      for (let s = 0; s <= 10; s++) {
        const t = s / 10;
        pts.push(new THREE.Vector3(lerp(a.x, b.x, t), a.y - Math.sin(t * Math.PI) * 0.8, a.z));
      }
    }
    scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), wireMat));
  }

  const barrelGeo = new THREE.CylinderGeometry(0.33, 0.33, 1, 14);
  for (const [x, z] of [[-7.2, 11.0], [7.2, 11.0], [-24, -8.5], [25, -8.5]]) {
    const b = new THREE.Mesh(barrelGeo, M.orange); b.position.set(x, 0.5, z); b.castShadow = true; scene.add(b);
    for (const y of [0.3, 0.65]) { const w = cyl(0.335, 0.12, M.white, x, y, z, null, scene, 14); w.castShadow = false; }
    obstacles.push({ x, z, r: 0.4 });
  }
  // job sign
  const jobTex = canvasTex(512, (g, s) => {
    g.fillStyle = '#f4b400'; g.fillRect(0, 0, s, s);
    g.fillStyle = '#151515'; g.fillRect(14, 14, s - 28, s - 28);
    g.fillStyle = '#f4b400'; g.font = 'bold 74px Arial Narrow, Arial, sans-serif'; g.textAlign = 'center';
    g.fillText('NEW PARKING', s / 2, 150); g.fillText('LOT UNDER', s / 2, 250); g.fillText('CONSTRUCTION', s / 2, 350);
    g.fillStyle = '#fff'; g.fillRect(40, 392, s - 80, 96);
    g.fillStyle = '#c4161c'; g.font = 'italic bold 40px Arial, sans-serif'; g.fillText('ASPHALT CARE SERVICES, LLC', s / 2, 438);
    g.fillStyle = '#151515'; g.font = 'bold 26px Arial, sans-serif'; g.fillText('asphaltcareservices.com', s / 2, 474);
  });
  const js = new THREE.Group(); js.position.set(-16, 0, 10.6);
  box(0.12, 2.2, 0.12, poleMat, -1.1, 1.1, 0, js); box(0.12, 2.2, 0.12, poleMat, 1.1, 1.1, 0, js);
  const jm = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 2.6), new THREE.MeshStandardMaterial({ map: jobTex, roughness: 0.7 }));
  jm.position.set(0, 2.3, 0.07); jm.rotation.y = Math.PI; js.add(jm);
  const jb = box(2.7, 2.7, 0.05, M.dark, 0, 2.3, 0, js);
  js.rotation.y = Math.PI;
  scene.add(js);
  obstacles.push({ x: -17.1, z: 10.6, r: 0.12 }, { x: -14.9, z: 10.6, r: 0.12 });
  bake(scene, [lotMesh, levelDecor]);
}

// ---------------------------------------------------------------- particles
const particles = (() => {
  const MAX = 700;
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(MAX * 3), col = new Float32Array(MAX * 3), size = new Float32Array(MAX), alpha = new Float32Array(MAX);
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('size', new THREE.BufferAttribute(size, 1));
  geo.setAttribute('alpha', new THREE.BufferAttribute(alpha, 1));
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { map: { value: dotTex }, uScale: { value: 400 } },
    vertexShader: `attribute float size; attribute float alpha; attribute vec3 color; varying vec3 vC; varying float vA;
      uniform float uScale;
      void main(){ vC = color; vA = alpha; vec4 mv = modelViewMatrix*vec4(position,1.0); gl_PointSize = size*uScale/max(0.1,-mv.z); gl_Position = projectionMatrix*mv; }`,
    fragmentShader: `uniform sampler2D map; varying vec3 vC; varying float vA;
      void main(){ vec4 t = texture2D(map, gl_PointCoord); gl_FragColor = vec4(vC, t.a*vA); if(gl_FragColor.a < 0.01) discard; }`,
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  scene.add(pts);
  const P = [];
  for (let i = 0; i < MAX; i++) P.push({ life: 0, max: 1, x: 0, y: -99, z: 0, vx: 0, vy: 0, vz: 0, s: 0.2, g: 0, r: 1, gg: 1, b: 1, grow: 0, a: 1 });
  let next = 0, busy = true;
  const cc = new THREE.Color();
  return {
    mat,
    spawn(x, y, z, vx, vy, vz, life, s, color, g = -9, grow = 0, a = 1) {
      busy = true;
      const p = P[next]; next = (next + 1) % MAX;
      p.x = x; p.y = y; p.z = z; p.vx = vx; p.vy = vy; p.vz = vz; p.life = p.max = life; p.s = s; p.g = g; p.grow = grow; p.a = a;
      cc.set(color); p.r = cc.r; p.gg = cc.g; p.b = cc.b;
    },
    update(dt) {
      if (!busy) return;
      busy = false;
      for (let i = 0; i < MAX; i++) {
        const p = P[i];
        if (p.life <= 0) { alpha[i] = 0; continue; }
        busy = true;
        p.life -= dt;
        p.vy += p.g * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        const gh = groundH(p.x, p.z);
        if (p.y < gh && p.g < 0) { p.y = gh; p.vx *= 0.5; p.vz *= 0.5; p.vy = 0; }
        p.s += p.grow * dt;
        pos[i * 3] = p.x; pos[i * 3 + 1] = p.y; pos[i * 3 + 2] = p.z;
        col[i * 3] = p.r; col[i * 3 + 1] = p.gg; col[i * 3 + 2] = p.b;
        size[i] = p.s;
        const t = p.life / p.max;
        alpha[i] = Math.min(1, t * 2.5) * p.a;
      }
      geo.attributes.position.needsUpdate = true; geo.attributes.color.needsUpdate = true;
      geo.attributes.size.needsUpdate = true; geo.attributes.alpha.needsUpdate = true;
    },
  };
})();

// ---------------------------------------------------------------- sound
const Sound = {
  ctx: null, on: true, lastT: 0,
  init() {
    if (this.ctx) { this.ctx.resume?.(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC();
    this.master = ctx.createGain(); this.master.gain.value = 0.55; this.master.connect(ctx.destination);
    const filt = ctx.createBiquadFilter(); filt.type = 'lowpass'; filt.frequency.value = 380; filt.Q.value = 2;
    this.engGain = ctx.createGain(); this.engGain.gain.value = 0;
    filt.connect(this.engGain); this.engGain.connect(this.master);
    this.osc1 = ctx.createOscillator(); this.osc1.type = 'sawtooth'; this.osc1.frequency.value = 45; this.osc1.connect(filt); this.osc1.start();
    this.osc2 = ctx.createOscillator(); this.osc2.type = 'square'; this.osc2.frequency.value = 22.5;
    const g2 = ctx.createGain(); g2.gain.value = 0.5; this.osc2.connect(g2); g2.connect(filt); this.osc2.start();
    this.filt = filt;
    // noise
    const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = buf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    this.noiseBuf = buf;
    const n = ctx.createBufferSource(); n.buffer = buf; n.loop = true;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 900; bp.Q.value = 0.8;
    this.hyd = ctx.createGain(); this.hyd.gain.value = 0;
    n.connect(bp); bp.connect(this.hyd); this.hyd.connect(this.master); n.start();
    this.hydF = bp;
    // reverse beeper
    this.beep = ctx.createOscillator(); this.beep.type = 'square'; this.beep.frequency.value = 1100;
    this.beepGain = ctx.createGain(); this.beepGain.gain.value = 0;
    this.beep.connect(this.beepGain); this.beepGain.connect(this.master); this.beep.start();
  },
  // level: engine volume, 0 when there's no machine running (menus, office, results)
  update(rpm, work, reversing, t, level = 1) {
    if (!this.ctx || Math.abs(t - this.lastT) < 0.04) return;
    this.lastT = t;
    const now = this.ctx.currentTime, k = this.on ? level : 0;
    this.osc1.frequency.setTargetAtTime(42 + rpm * 38 + work * 12, now, 0.15);
    this.osc2.frequency.setTargetAtTime((42 + rpm * 38 + work * 12) / 2, now, 0.15);
    this.filt.frequency.setTargetAtTime(300 + rpm * 500 + work * 300, now, 0.2);
    this.engGain.gain.setTargetAtTime(k * (0.11 + rpm * 0.07 + work * 0.04), now, 0.2);
    this.hyd.gain.setTargetAtTime(k * work * 0.05, now, 0.1);
    this.hydF.frequency.setTargetAtTime(700 + work * 900, now, 0.1);
    const beepOn = reversing && (t % 1) < 0.5;
    this.beepGain.gain.setTargetAtTime(k * (beepOn ? 0.05 : 0), now, 0.01);
  },
  burst(dur = 0.4, freq = 400, vol = 0.3) {
    if (!this.ctx || !this.on) return;
    const ctx = this.ctx, now = ctx.currentTime;
    const s = ctx.createBufferSource(); s.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = freq;
    const g = ctx.createGain(); g.gain.setValueAtTime(vol, now); g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    s.connect(f); f.connect(g); g.connect(this.master); s.start(now); s.stop(now + dur + 0.05);
  },
  chime(notes = [523, 659, 784, 1047]) {
    if (!this.ctx || !this.on) return;
    const ctx = this.ctx, now = ctx.currentTime;
    notes.forEach((fq, i) => {
      const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = fq;
      const g = ctx.createGain(); const t0 = now + i * 0.11;
      g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.18, t0 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.5);
      o.connect(g); g.connect(this.master); o.start(t0); o.stop(t0 + 0.55);
    });
  },
  click() { this.chime([880]); },
};

// ---------------------------------------------------------------- machines
function finishMachine(g) {
  g.traverse((o) => { if (o.isMesh) { o.receiveShadow = true; } });
  scene.add(g);
}
function decalStripe(parent, w, x, y, z, ry = 0) {
  const s = box(w, 0.08, 0.02, M.dark, x, y, z, parent, false);
  s.rotation.y = ry;
}

function buildExcavator() {
  const g = new THREE.Group();
  const wheels = [];
  for (const s of [-1, 1]) {
    box(0.62, 0.55, 3.3, M.rubber, s * 1.05, 0.36, 0, g);
    cyl(0.33, 0.6, M.rubber, s * 1.05, 0.36, 1.62, 'x', g);
    cyl(0.33, 0.6, M.rubber, s * 1.05, 0.36, -1.62, 'x', g);
    box(0.12, 0.3, 2.8, M.dark, s * 1.38, 0.38, 0, g);
    for (let i = 0; i < 5; i++) cyl(0.12, 0.14, M.steel, s * 1.42, 0.3, -1.1 + i * 0.55, 'x', g, 10);
    // track grousers
    for (let i = 0; i < 14; i++) box(0.64, 0.05, 0.08, M.dark, s * 1.05, 0.66, -1.5 + i * 0.23, g, false);
  }
  box(1.4, 0.4, 2.4, M.dark, 0, 0.72, 0, g);
  cyl(0.6, 0.25, M.dark, 0, 0.92, 0, null, g, 20);
  const house = new THREE.Group(); house.position.y = 0.98; g.add(house);
  box(2.5, 0.22, 3.1, M.dark, 0, 0.11, -0.25, house);
  box(2.5, 0.95, 1.6, M.yellow, 0, 0.7, -0.85, house);                 // engine body
  box(2.5, 0.85, 0.55, M.yellowDark, 0, 0.62, -1.88, house);           // counterweight
  box(1.4, 0.12, 1.3, M.dark, -0.45, 1.22, -0.95, house);              // engine grille
  cyl(0.06, 0.6, M.dark, -0.95, 1.5, -0.5, null, house, 8);            // exhaust
  box(0.8, 0.8, 1.15, M.yellow, -0.85, 0.62, 0.55, house);             // tank box (right front)
  for (let i = 0; i < 3; i++) box(0.05, 0.05, 1.0, M.steel, -0.47, 1.06, 0.5, house, false).position.x = -1.2 + i * 0.35;
  decalStripe(house, 2.52, 0, 0.6, -0.04);
  // cab (left front)
  const cab = new THREE.Group(); cab.position.set(0.72, 0.22, 0.5); house.add(cab);
  box(0.95, 1.5, 1.1, M.glass, 0, 0.8, 0, cab, false);
  box(1.0, 0.08, 1.18, M.yellow, 0, 1.58, -0.02, cab);
  box(0.95, 1.5, 0.12, M.yellow, 0, 0.8, -0.56, cab);
  for (const [x, z] of [[-0.46, 0.53], [0.46, 0.53], [-0.46, -0.1], [0.46, -0.1]]) box(0.06, 1.5, 0.06, M.yellow, x, 0.8, z, cab, false);
  box(0.95, 0.35, 1.1, M.yellow, 0, 0.17, 0, cab);
  const seat = box(0.45, 0.5, 0.45, M.seat, 0, 0.45, -0.25, cab, false);
  for (const s of [-1, 1]) box(0.08, 0.25, 0.08, M.dark, s * 0.32, 0.55, 0.12, cab, false);
  beacon(0.3, 1.7, -0.3, cab);
  box(0.12, 0.1, 0.05, M.headlight, -0.3, 1.45, 0.58, cab, false);
  // boom / stick / bucket
  const boomP = new THREE.Group(); boomP.position.set(-0.05, 0.75, 0.9); house.add(boomP);
  const boom = box(0.42, 0.55, 3.4, M.yellow, 0, 0, 1.7, boomP);
  cyl(0.09, 2.4, M.chrome, 0, -0.42, 1.0, 'z', boomP, 10);
  cyl(0.14, 1.4, M.yellowDark, 0, -0.42, 0.25, 'z', boomP, 10);
  cyl(0.09, 1.6, M.chrome, 0, 0.42, 2.4, 'z', boomP, 10);
  const stickP = new THREE.Group(); stickP.position.set(0, 0, 3.4); boomP.add(stickP);
  box(0.32, 0.42, 2.4, M.yellow, 0, 0, 1.2, stickP);
  cyl(0.12, 0.52, M.dark, 0, 0, 0, 'x', stickP, 12);
  cyl(0.07, 1.4, M.chrome, 0, 0.32, 1.3, 'z', stickP, 10);
  const bucketP = new THREE.Group(); bucketP.position.set(0, 0, 2.4); stickP.add(bucketP);
  cyl(0.1, 0.5, M.dark, 0, 0, 0, 'x', bucketP, 12);
  const bk = new THREE.Group(); bucketP.add(bk);
  box(0.95, 0.08, 0.85, M.yellowDark, 0, 0.35, 0.42, bk);    // back
  box(0.95, 0.65, 0.08, M.dark, 0, 0.06, 0.86, bk);          // bottom/shell end
  for (const s of [-1, 1]) box(0.06, 0.65, 0.9, M.yellowDark, s * 0.47, 0.06, 0.43, bk);
  for (let i = 0; i < 5; i++) { const t = box(0.08, 0.2, 0.1, M.steel, -0.36 + i * 0.18, -0.33, 0.86, bk, false); }
  const bucketDirt = box(0.86, 0.5, 0.75, M.dirt, 0, 0.05, 0.45, bk, false);
  bucketDirt.visible = false;

  finishMachine(g);
  return {
    type: 'excavator', name: 'Excavator', g, wheels, house, boomP, stickP, bucketP, bucketDirt,
    cab: new THREE.Vector3(0.72, 0.98 + 0.22 + 1.28, 0.62), cabPitch: -0.22, chaseDist: 10.5,
    maxV: 2.2, revV: 1.6, accel: 2.4, turn: 0.95, spin: true, radius: 1.9, len: 3.3, wid: 2.4,
    reach: new THREE.Vector3(-0.05, 0, 4.95), dumpReach: new THREE.Vector3(-0.05, 0, 5.4),
    load: 0, cap: 150 * TARGET_CUT, loadLabel: 'BUCKET',
    pose: { a: -0.75, b: 2.0, c: 1.5 }, anim: null,
  };
}

function buildSkid() {
  const g = new THREE.Group();
  const wheels = [];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) wheel(0.38, 0.3, sx * 0.82, 0.38, sz * 0.66, g, wheels);
  box(1.3, 0.65, 2.1, M.yellow, 0, 0.75, -0.1, g);
  box(1.34, 0.75, 0.6, M.yellowDark, 0, 0.92, -1.0, g);
  box(1.1, 0.1, 0.5, M.dark, 0, 1.32, -1.0, g);
  decalStripe(g, 1.32, 0, 0.9, 0.97);
  const cab = new THREE.Group(); cab.position.set(0, 1.07, 0.1); g.add(cab);
  box(0.95, 1.0, 1.15, M.glass, 0, 0.5, 0, cab, false);
  box(1.06, 0.08, 1.3, M.yellow, 0, 1.03, 0, cab);
  for (const [x, z] of [[-0.5, 0.6], [0.5, 0.6], [-0.5, -0.6], [0.5, -0.6]]) box(0.07, 1.0, 0.07, M.dark, x, 0.5, z, cab, false);
  box(0.45, 0.45, 0.45, M.seat, 0, 0.2, -0.2, cab, false);
  beacon(0.38, 1.12, -0.45, cab);
  // lift arms
  const armP = new THREE.Group(); armP.position.set(0, 1.55, -0.9); g.add(armP);
  for (const s of [-1, 1]) {
    const arm = box(0.12, 0.22, 2.4, M.yellow, s * 0.73, 0, 1.15, armP);
    box(0.12, 0.5, 0.14, M.yellow, s * 0.73, -0.25, 2.3, armP);
  }
  const tool = new THREE.Group(); tool.position.set(0, 0.3, 1.45); g.add(tool);
  box(1.95, 0.55, 0.12, M.dark, 0, 0.27, 0.0, tool);         // back plate
  for (const s of [-1, 1]) box(0.08, 0.55, 0.62, M.dark, s * 0.95, 0.27, 0.28, tool);
  box(1.95, 0.06, 0.62, M.dark, 0, 0.02, 0.28, tool);
  box(1.95, 0.05, 0.08, M.steel, 0, 0.0, 0.6, tool, false);
  const fill = box(1.8, 0.4, 0.5, M.stone, 0, 0.22, 0.3, tool, false);
  finishMachine(g);
  return {
    type: 'skid', name: 'Skid steer + box blade', g, wheels, armP, tool, fill,
    cab: new THREE.Vector3(0, 1.07 + 0.82, 0.05), chaseDist: 7.5,
    maxV: 3.6, revV: 2.8, accel: 4.5, turn: 1.6, spin: true, radius: 1.35, len: 2.2, wid: 1.6,
    load: 1, cap: 1, loadCells: 260, loadLabel: 'STONE', toolOn: false, bladeY: 0.75,
  };
}

function buildPaver() {
  const g = new THREE.Group();
  const wheels = [];
  for (const s of [-1, 1]) {
    box(0.5, 0.5, 2.6, M.rubber, s * 1.1, 0.3, 0.1, g);
    cyl(0.28, 0.5, M.rubber, s * 1.1, 0.3, 1.4, 'x', g);
    cyl(0.28, 0.5, M.rubber, s * 1.1, 0.3, -1.2, 'x', g);
  }
  box(2.4, 1.05, 2.4, M.yellow, 0, 1.05, -0.2, g);
  decalStripe(g, 2.42, 0, 1.2, 1.0);
  // hopper
  box(2.6, 0.12, 1.5, M.dark, 0, 0.98, 1.75, g);
  for (const s of [-1, 1]) { const w = box(0.1, 0.65, 1.5, M.yellow, s * 1.33, 1.3, 1.75, g); w.rotation.z = s * -0.35; }
  box(2.6, 0.45, 0.1, M.yellowDark, 0, 1.15, 2.5, g);
  cyl(0.16, 2.4, M.dark, 0, 0.55, 2.55, 'x', g, 12); // push rollers
  const fill = box(2.4, 0.5, 1.35, M.asphalt, 0, 1.25, 1.75, g, false);
  // operator deck + canopy
  box(2.6, 0.12, 1.2, M.dark, 0, 1.62, -1.05, g);
  box(0.6, 0.8, 0.3, M.dark, 0.6, 2.05, -0.65, g);
  box(0.45, 0.5, 0.45, M.seat, 0.6, 1.9, -1.15, g, false);
  for (const [x, z] of [[-1.2, -0.5], [1.2, -0.5], [-1.2, -1.6], [1.2, -1.6]]) box(0.08, 1.6, 0.08, M.dark, x, 2.45, z, g, false);
  box(2.7, 0.1, 1.7, M.yellow, 0, 3.27, -1.05, g);
  beacon(-1.0, 3.4, -1.5, g);
  cyl(0.06, 1.0, M.dark, -0.8, 2.1, 0.3, null, g, 8);
  // auger + screed
  cyl(0.18, 3.0, M.dark, 0, 0.3, -1.5, 'x', g, 10);
  const screed = new THREE.Group(); screed.position.set(0, 0, -1.95); g.add(screed);
  box(3.1, 0.38, 0.65, M.steel, 0, 0.34, 0, screed);
  box(3.1, 0.12, 0.7, M.yellow, 0, 0.6, 0, screed);
  for (const s of [-1, 1]) box(0.06, 0.5, 0.8, M.yellow, s * 1.56, 0.3, 0, screed);
  finishMachine(g);
  return {
    type: 'paver', name: 'Asphalt paver', g, wheels, fill, screed,
    cab: new THREE.Vector3(0.6, 3.0, -1.05), chaseDist: 10,
    maxV: 1.7, revV: 1.2, accel: 1.8, turn: 0.75, spin: true, radius: 1.8, len: 4.4, wid: 2.8,
    load: 1, cap: 1, loadCells: 520, loadLabel: 'HOPPER', toolOn: false,
  };
}

function buildRoller() {
  const g = new THREE.Group();
  const wheels = [], drums = [];
  for (const z of [-1.25, 1.25]) {
    const d = new THREE.Group(); d.position.set(0, 0.6, z); g.add(d);
    cyl(0.6, 1.8, M.steel, 0, 0, 0, 'x', d, 24);
    for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; const b = box(1.82, 0.03, 0.08, M.dark, 0, Math.cos(a) * 0.6, Math.sin(a) * 0.6, d, false); b.rotation.x = -a; }
    drums.push(d);
    for (const s of [-1, 1]) box(0.1, 0.9, 1.3, M.yellow, s * 0.98, 0.85, z, g);
    box(2.05, 0.12, 1.3, M.yellow, 0, 1.3, z, g);
  }
  box(1.3, 0.8, 1.1, M.yellow, 0, 1.15, 0, g);
  box(1.6, 0.55, 0.9, M.yellowDark, 0, 1.6, -0.75, g);
  box(1.3, 0.1, 0.6, M.dark, 0, 1.9, -0.75, g);
  decalStripe(g, 2.06, 0, 1.25, 1.91);
  box(1.4, 0.1, 1.3, M.dark, 0, 1.62, 0.35, g);
  box(0.45, 0.5, 0.45, M.seat, 0, 1.9, 0.25, g, false);
  box(0.6, 0.6, 0.2, M.dark, 0, 1.95, 0.85, g);
  for (const [x, z] of [[-0.75, 0.95], [0.75, 0.95], [-0.75, -0.25], [0.75, -0.25]]) box(0.07, 1.55, 0.07, M.dark, x, 2.4, z, g, false);
  box(1.75, 0.1, 1.5, M.yellow, 0, 3.2, 0.35, g);
  beacon(0, 3.33, -0.1, g);
  // water spray bars
  for (const z of [-1.95, 1.95]) cyl(0.04, 1.7, M.steel, 0, 1.15, z, 'x', g, 8);
  finishMachine(g);
  return {
    type: 'roller', name: 'Double-drum roller', g, wheels, drums,
    cab: new THREE.Vector3(0, 2.6, 0.4), chaseDist: 8,
    maxV: 2.6, revV: 2.6, accel: 3, turn: 0.85, spin: false, radius: 1.45, len: 3.6, wid: 2.0,
    load: 1, cap: 1, loadLabel: 'WATER', toolOn: false,
  };
}

function buildSealer() {
  const g = new THREE.Group();
  const wheels = [];
  for (const sx of [-1, 1]) for (const z of [1.7, -1.3]) wheel(0.42, 0.32, sx * 0.95, 0.42, z, g, wheels);
  box(1.6, 0.25, 4.6, M.dark, 0, 0.62, -0.1, g);
  // cab
  box(1.9, 0.85, 1.4, M.truckRed, 0, 1.1, 1.85, g);
  box(1.9, 0.9, 1.3, M.truckRed, 0, 1.95, 1.2, g);
  box(1.8, 0.62, 0.05, M.glass, 0, 2.0, 1.86, g, false);
  for (const s of [-1, 1]) box(0.05, 0.55, 1.0, M.glass, s * 0.96, 2.0, 1.2, g, false);
  box(1.92, 0.08, 1.42, M.white, 0, 1.52, 1.86, g);
  sideLogos(g, 1.05, 0.955, 1.12, 1.75);
  box(1.4, 0.35, 0.06, M.dark, 0, 0.95, 2.56, g);
  for (const s of [-1, 1]) box(0.3, 0.16, 0.05, M.headlight, s * 0.65, 1.2, 2.57, g, false);
  beacon(0.6, 2.47, 1.2, g);
  beacon(-0.6, 2.47, 1.2, g);
  // bed + tank
  box(2.0, 0.12, 3.0, M.dark, 0, 0.82, -0.85, g);
  const tank = cyl(0.72, 2.5, M.black, 0, 1.6, -0.85, 'z', g, 20);
  sideLogos(g, 1.7, 0.745, 1.6, -0.85);
  for (const z of [-1.8, -0.85, 0.1]) cyl(0.735, 0.08, M.steel, 0, 1.6, z, 'z', g, 20);
  box(0.3, 0.2, 0.3, M.steel, 0, 2.35, -0.85, g);
  box(0.35, 0.6, 0.35, M.dark, 0.75, 1.15, -2.0, g); // pump
  // spray bar
  const bar = box(3.3, 0.07, 0.07, M.steel, 0, 0.42, -2.65, g);
  for (const s of [-1, 1]) { const a = box(0.06, 0.06, 0.6, M.steel, s * 0.7, 0.55, -2.35, g, false); a.rotation.x = 0.3; }
  for (let i = 0; i < 9; i++) cyl(0.03, 0.1, M.dark, -1.6 + i * 0.4, 0.35, -2.65, null, g, 6);
  for (const s of [-1, 1]) box(0.25, 0.12, 0.05, M.taillight, s * 0.8, 0.7, -2.42, g, false);
  finishMachine(g);
  return {
    type: 'sealer', name: 'Sealcoat truck', g, wheels, bar,
    cab: new THREE.Vector3(0.45, 2.25, 1.25), chaseDist: 9.5,
    maxV: 4.2, revV: 2.5, accel: 3.5, turn: 0.95, spin: false, radius: 1.6, len: 5, wid: 2.1,
    load: 1, cap: 1, loadCells: 800, loadLabel: 'SEALER', toolOn: false,
  };
}

function buildStriper() {
  const g = new THREE.Group();
  const wheels = [];
  for (const sx of [-1, 1]) { wheel(0.3, 0.2, sx * 0.5, 0.3, -0.75, g, wheels); wheel(0.24, 0.16, sx * 0.42, 0.24, 0.7, g, wheels); }
  box(0.85, 0.14, 2.0, M.dark, 0, 0.45, -0.05, g);
  box(0.8, 0.5, 0.75, M.truckRed, 0, 0.76, -0.75, g);            // engine
  box(0.6, 0.06, 0.5, M.dark, 0, 1.04, -0.75, g);
  box(0.46, 0.12, 0.46, M.seat, 0, 1.12, -0.6, g, false);
  box(0.46, 0.45, 0.1, M.seat, 0, 1.36, -0.85, g, false);
  for (const s of [-1, 1]) { cyl(0.15, 0.5, M.white, s * 0.36, 0.77, 0.28, null, g, 14); cyl(0.16, 0.05, M.steel, s * 0.36, 1.03, 0.28, null, g, 14); } // paint tanks, apart so the driver sees the gun
  for (const s of [-1, 1]) { box(0.05, 0.75, 0.05, M.dark, s * 0.34, 0.85, 0.6, g); box(0.2, 0.05, 0.05, M.rubber, s * 0.34, 1.23, 0.6, g); } // handles
  beacon(0.3, 1.12, -1.0, g);
  // spray gun out front, where the driver can see it meet the line
  box(0.06, 0.06, 0.5, M.steel, 0, 0.5, 1.15, g);
  box(0.1, 0.3, 0.1, M.steel, 0, 0.34, GUN_Z, g);
  for (const s of [-1, 1]) box(0.02, 0.24, 0.4, M.yellow, s * 0.16, 0.2, GUN_Z, g);
  finishMachine(g);
  return {
    type: 'striper', name: 'Line striper', g, wheels,
    cab: new THREE.Vector3(0, 1.95, -0.35), cabPitch: -0.6, chaseDist: 6,
    maxV: 2.4, revV: 1.8, accel: 4, turn: 1.7, spin: true, radius: 0.95, len: 2.2, wid: 1.1,
    load: 1, cap: 1, loadCells: 60, loadLabel: 'PAINT', toolOn: false, spraying: false,
  };
}

function buildDumpTruck(cargoMat, cabMat) {
  const g = new THREE.Group();
  const wheels = [];
  for (const sx of [-1, 1]) for (const z of [2.3, -0.9, -2.15]) wheel(0.55, 0.42, sx * 1.0, 0.55, z, g, wheels);
  box(1.5, 0.35, 6.2, M.dark, 0, 0.9, 0, g);
  box(2.3, 1.55, 1.7, cabMat, 0, 1.95, 2.55, g);
  box(2.25, 0.7, 0.05, M.glass, 0, 2.35, 3.41, g, false);
  for (const s of [-1, 1]) box(0.05, 0.6, 1.0, M.glass, s * 1.16, 2.35, 2.65, g, false);
  box(2.1, 0.95, 0.65, M.dark, 0, 1.25, 3.6, g);
  for (const s of [-1, 1]) box(0.3, 0.18, 0.05, M.headlight, s * 0.8, 1.35, 3.94, g, false);
  cyl(0.07, 1.6, M.chrome, -1.0, 3.0, 1.75, null, g, 8);
  beacon(0.7, 2.82, 2.4, g);
  sideLogos(g, 1.45, 1.165, 1.6, 2.5);
  const bed = new THREE.Group(); bed.position.set(0, 1.15, -1.0); g.add(bed);
  box(2.45, 0.14, 4.5, M.truckRed, 0, 0, 0, bed);
  for (const s of [-1, 1]) box(0.1, 1.1, 4.5, M.truckRed, s * 1.2, 0.6, 0, bed);
  box(2.45, 1.4, 0.12, M.truckRed, 0, 0.75, 2.2, bed);
  box(2.45, 1.05, 0.1, M.truckRed, 0, 0.58, -2.22, bed);
  sideLogos(bed, 3.0, 1.32, 0.6, -0.3);
  for (const z of [-1.4, -0.3, 0.8]) for (const s of [-1, 1]) box(0.06, 1.12, 0.12, M.dark, s * 1.27, 0.6, z, bed, false);
  for (const s of [-1, 1]) box(0.25, 0.15, 0.05, M.taillight, s * 0.9, -0.2, -2.3, bed, false);
  const cargo = box(2.25, 1.0, 4.3, cargoMat, 0, 0.55, 0, bed, false);
  finishMachine(g);
  const t = { g, wheels, bed, cargo };
  bakeMachine(t);
  return t;
}

// ---------------------------------------------------------------- Asphalt Care Services truck decals
const logoTex = (() => {
  const cv = document.createElement('canvas');
  cv.width = 1024; cv.height = 400;
  const g = cv.getContext('2d');
  const r = 46;
  g.fillStyle = '#ffffff';
  g.beginPath(); g.roundRect ? g.roundRect(8, 8, 1008, 384, r) : g.rect(8, 8, 1008, 384); g.fill();
  // road swoosh mark
  g.save(); g.translate(60, 70);
  g.fillStyle = '#111';
  g.beginPath(); g.moveTo(0, 30); g.quadraticCurveTo(170, -10, 300, 120); g.lineTo(300, 250); g.quadraticCurveTo(170, 90, 0, 120); g.closePath(); g.fill();
  g.strokeStyle = '#fff'; g.lineWidth = 10; g.setLineDash([26, 18]);
  g.beginPath(); g.moveTo(10, 78); g.quadraticCurveTo(170, 45, 300, 190); g.stroke();
  g.restore();
  g.fillStyle = '#c4161c'; g.textBaseline = 'middle'; g.textAlign = 'left';
  const fit = (text, size, weight, maxW) => {
    let fs = size;
    do { g.font = `${weight} ${fs}px Arial, Helvetica, sans-serif`; fs -= 2; } while (g.measureText(text).width > maxW && fs > 20);
  };
  const maxW = 1000 - 390 - 24;
  fit('ASPHALT CARE', 92, 'italic 900', maxW); g.fillText('ASPHALT CARE', 390, 120);
  fit('SERVICES, LLC', 80, 'italic 900', maxW); g.fillText('SERVICES, LLC', 390, 215);
  g.fillStyle = '#151515';
  fit('asphaltcareservices.com', 46, 'bold', maxW); g.fillText('asphaltcareservices.com', 390, 310);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
})();
const logoMat = new THREE.MeshStandardMaterial({ map: logoTex, roughness: 0.5, polygonOffset: true, polygonOffsetFactor: -2 });
// a logo panel on both sides of a vehicle (local x = +/-x), facing outward
function sideLogos(parent, w, x, y, z) {
  const h = w * 0.39;
  for (const s of [-1, 1]) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), logoMat);
    m.position.set(s * x, y, z);
    m.rotation.y = s * Math.PI / 2;
    parent.add(m);
  }
}

// ---------------------------------------------------------------- supplies / props
const haul = (() => {
  const t = buildDumpTruck(M.dirt, M.truckRed);
  return { ...t, x: 2, z: -10.3, h: Math.PI / 2, v: 0, state: 'parked', load: 0, cap: 5 * 150 * TARGET_CUT, wait: 0, count: 0 };
})();
const asphTruck = (() => {
  const t = buildDumpTruck(M.asphalt, M.truckRed);
  t.cargo.scale.y = 0.8; t.cargo.position.y = 0.45;
  t.g.position.set(-19.2, 0, 2.5); t.g.rotation.y = -Math.PI / 2; t.bed.rotation.x = -0.35; t.bed.position.y = 1.5;
  return t;
})();
const stonePile = (() => {
  const g = new THREE.Group();
  const geo = new THREE.ConeGeometry(2.6, 1.7, 14, 3);
  const p = geo.attributes.position; const r = rng(5);
  for (let i = 0; i < p.count; i++) { if (p.getY(i) < 0.84) { p.setX(i, p.getX(i) * (0.9 + r() * 0.2)); p.setZ(i, p.getZ(i) * (0.9 + r() * 0.2)); } }
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, M.stone); m.position.y = 0.8; m.castShadow = true; m.receiveShadow = true; g.add(m);
  g.position.set(-17.5, 0, -2.5);
  scene.add(g);
  return g;
})();
const tote = (() => {
  const g = new THREE.Group();
  box(1.2, 0.15, 1.2, new THREE.MeshStandardMaterial({ color: 0x6b5132 }), 0, 0.08, 0, g);
  box(1.1, 1.0, 1.1, new THREE.MeshStandardMaterial({ color: 0xe8e8e2, roughness: 0.3, transparent: true, opacity: 0.9 }), 0, 0.7, 0, g);
  box(1.06, 0.8, 1.06, M.black, 0, 0.6, 0, g, false);
  for (let i = 0; i < 4; i++) { const b = box(1.16, 0.04, 0.04, M.steel, 0, 0.3 + i * 0.3, 0.57, g, false); const c = b.clone(); c.position.z = -0.57; g.add(c); }
  const g2 = g.clone(); g2.position.set(1.4, 0, 0); g.add(g2);
  g.position.set(17.2, 0, 6.8);
  scene.add(g);
  return g;
})();

const paintPallet = (() => {
  const g = new THREE.Group();
  box(1.4, 0.15, 1.2, new THREE.MeshStandardMaterial({ color: 0x6b5132 }), 0, 0.08, 0, g);
  for (const x of [-0.45, 0, 0.45]) for (const z of [-0.35, 0.05]) { cyl(0.18, 0.4, M.white, x, 0.36, z, null, g, 14); cyl(0.185, 0.05, x < 0 ? M.paintBlue : M.steel, x, 0.5, z, null, g, 14); }
  g.position.set(17.2, 0, 6.8);
  scene.add(g);
  bake(g);
  return g;
})();

// ---------------------------------------------------------------- stages
const STAGES = [
  {
    key: 'dig', name: 'EXCAVATE', title: 'Excavate the lot', build: buildExcavator,
    spawn: [15.5, -3, -Math.PI / 2],
    desc: 'Strip the grass and topsoil out of the staked lot. Grade control takes every bite to exactly 5 inches in one go.',
    tips: [
      'Drive with the joystick. The <b>ring on the ground</b> shows where the bucket will bite.',
      'Tap <b>DIG</b>. Each bite takes that spot straight to 5 in, so one pass does it. The bucket holds about three bites.',
      'When it is full, turn until the ring is over the <b>haul truck bed</b> and tap <b>DUMP</b>.',
      'Full trucks haul off and an empty one pulls in.',
    ],
    objective: 'Dig the whole lot down to 5 in',
    graded: 'fresh ground in every bite, and your time.',
    done: (c) => cut[c] >= 0.11,
    fill: (c) => { cut[c] = TARGET_CUT; },
  },
  {
    key: 'grade', name: 'GRADE BASE', title: 'Spread the stone base', build: buildSkid,
    spawn: [-14.2, 5.5, Math.PI / 2],
    desc: 'Lay 3 inches of crushed stone over the dirt and level it to grade. This is what keeps the blacktop from cracking.',
    tips: [
      'Your box blade starts full. Tap <b>BLADE DOWN</b> and drive over bare dirt. One pass lays the full 3 in.',
      'Drive into the <b>stone pile</b> on the west pad to refill the blade.',
      'Gray means at grade. Brown spots still need stone.',
    ],
    objective: 'Spread 3 in of stone base everywhere',
    graded: 'straight passes, little overlap, blade up off the lot, and your time.',
    done: (c) => base[c] >= 0.065,
    fill: (c) => { base[c] = BASE_T; },
  },
  {
    key: 'pave', name: 'PAVE', title: 'Lay the asphalt', build: buildPaver,
    spawn: [-15.5, -5.2, Math.PI / 2],
    desc: 'Lay a 2½-inch mat of hot asphalt across the base. The paver drops the mat out of the screed behind it.',
    tips: [
      'Tap <b>SCREED ON</b> and drive <b>forward</b> in long, straight passes.',
      'The screed is 3 m wide. Overlap passes a little so there are no gaps, but not too much.',
      'When the hopper runs low, pull its front up to the back of the <b>asphalt truck</b> on the west pad.',
    ],
    objective: 'Pave the whole lot',
    graded: 'straight passes, little overlap, screed off outside the lot, and your time.',
    done: (c) => asph[c] === 1,
    fill: (c) => { asph[c] = 1; temp[c] = Math.max(temp[c], 0.5); },
  },
  {
    key: 'roll', name: 'ROLL', title: 'Compact the mat', build: buildRoller,
    spawn: [15.5, -4.5, -Math.PI / 2],
    desc: 'Compact the fresh asphalt. One pass with vibration on does it, and hot asphalt compacts best.',
    tips: [
      'Tap <b>VIBE ON</b>, then roll over the mat in straight passes.',
      'One pass over each spot darkens and smooths the mat, and that spot is done.',
      'The mat cools over time, so roll the <b>warm brown areas</b> first for the best quality.',
    ],
    objective: 'Roll every spot once',
    graded: 'rolling while hot, straight passes, little overlap, and your time.',
    done: (c) => passes[c] >= PASS_N,
    fill: (c) => { if (passes[c] < PASS_N) { compQ[c] = 0.45; passes[c] = PASS_N; } },
  },
  {
    key: 'seal', name: 'SEAL COAT', title: 'Seal coat the lot', build: buildSealer,
    spawn: [16.5, 2.2, -Math.PI / 2],
    desc: 'Spray a coat of sealer to protect the new blacktop from sun, water and oil. This gives it that deep black finish.',
    tips: [
      'Tap <b>SPRAY ON</b>. The spray bar is at the back of the truck, 3.3 m wide.',
      'Drive in passes over the asphalt until it is all deep black.',
      'Refill at the <b>sealer totes</b> on the east pad.',
    ],
    objective: 'Seal the entire lot',
    graded: 'straight passes, little overlap, spray off outside the lot, and your time.',
    done: (c) => seal[c] >= 0.99,
    fill: (c) => { seal[c] = 1; },
  },
  {
    key: 'stripe', name: 'STRIPE', title: 'Stripe the stalls', build: buildStriper,
    spawn: [15, 0, -Math.PI / 2],
    desc: 'Paint the parking stall lines. The layout is already chalked on the blacktop, and the first two lines get accessible blue.',
    tips: [
      'Tap <b>GUN ON</b>, then drive along a <b>chalk line</b>. The ring in front of the machine is the spray gun.',
      'The gun only sprays on a line, so you can leave it on while you turn around.',
      'Get lined up before you start. Once you are close, let go of the steering and it <b>holds the line</b> for you.',
      'Refill at the <b>paint pallet</b> on the east pad.',
    ],
    objective: 'Paint every stall line',
    graded: 'how close your paint is to the chalk line, and your time.',
    // painted lines aren't lot cells: progress and filling go through these instead
    done: () => true,
    fill: () => {},
    progress: () => stripes.progress(),
    finish: () => stripes.finish(),
  },
];

// ---------------------------------------------------------------- striping
// Stall layout for the current lot: two rows of stalls either side of an aisle.
function stallLayout() {
  const { x0, x1, z0, z1 } = LV;
  const depth = Math.min(5.3, (z1 - z0) * 0.36);
  const nStalls = Math.floor((x1 - x0 - 1) / 2.7);
  const sx0 = (x0 + x1) / 2 - (nStalls * 2.7) / 2;
  const lines = [];
  for (const [a, b, side] of [[z0 + 0.3, z0 + 0.3 + depth, -1], [z1 - 0.3 - depth, z1 - 0.3, 1]]) {
    for (let k = 0; k <= nStalls; k++) lines.push({ x: sx0 + k * 2.7, z0: a, z1: b, blue: k <= 1 && side < 0 });
  }
  return { depth, nStalls, sx0, lines };
}
// Paint goes down exactly where the gun is, so a wobbly drive leaves a wobbly line.
const stripes = (() => {
  const MAX = 2400, HALF = 0.06, STEP = 0.2;
  const pos = new Float32Array(MAX * 12), col = new Float32Array(MAX * 12), nor = new Float32Array(MAX * 12), idx = new Uint16Array(MAX * 6);
  for (let i = 0; i < MAX; i++) {
    for (let k = 0; k < 4; k++) nor[i * 12 + k * 3 + 1] = 1;
    idx.set([0, 1, 2, 2, 1, 3].map((v) => v + i * 4), i * 6);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.setDrawRange(0, 0);
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -4 }));
  mesh.receiveShadow = true; mesh.frustumCulled = false;
  scene.add(mesh);
  const chalk = new THREE.Group(); chalk.visible = false; scene.add(chalk);
  const chalkMat = new THREE.MeshBasicMaterial({ color: 0x8fb4c8, polygonOffset: true, polygonOffsetFactor: -2 });
  const WHITE = new THREE.Color(0xf4f4f0), BLUE = new THREE.Color(0x1f5fbf);
  let quads = 0, points = [], left = 0, stroke = null;
  // one strip of paint from (xa, za) to (xb, zb); lines run along z
  function quad(xa, za, xb, zb, blue) {
    if (quads >= MAX) return;
    if (za < zb) [xa, za, xb, zb] = [xb, zb, xa, za]; // keep the painted side facing up either way
    const c = blue ? BLUE : WHITE;
    pos.set([xa - HALF, 0.012, za, xa + HALF, 0.012, za, xb - HALF, 0.012, zb, xb + HALF, 0.012, zb], quads * 12);
    for (let k = 0; k < 4; k++) c.toArray(col, quads * 12 + k * 3);
    quads++;
    geo.setDrawRange(0, quads * 6);
    geo.attributes.position.needsUpdate = geo.attributes.color.needsUpdate = true;
  }
  const api = {
    lines: [], chalk, get points() { return points; },
    clear() { quads = 0; geo.setDrawRange(0, 0); points = []; api.lines = []; left = 0; stroke = null; chalk.visible = false; disposeTree(chalk); chalk.clear(); },
    layOut() {
      api.clear();
      api.lines = stallLayout().lines;
      for (const l of api.lines) {
        l.points = [];
        const n = Math.ceil((l.z1 - l.z0) / STEP), len = (l.z1 - l.z0) / n;
        for (let i = 0; i < n; i++) { const p = { line: l, z: l.z0 + (i + 0.5) * len, half: len / 2, done: false }; l.points.push(p); points.push(p); }
        const m = new THREE.Mesh(new THREE.PlaneGeometry(0.05, l.z1 - l.z0).rotateX(-Math.PI / 2), chalkMat);
        m.position.set(l.x, 0.008, (l.z0 + l.z1) / 2);
        chalk.add(m);
      }
      bake(chalk);
      left = points.length;
      chalk.visible = true;
    },
    progress: () => (points.length ? 1 - left / points.length : 0),
    // the line the gun could paint or be steered onto from here, if the machine points along it
    nearest(m, x, z, reach, run) {
      if (Math.abs(Math.cos(m.h)) < 0.8) return null;
      let best = null, bd = reach;
      for (const l of api.lines) {
        const d = Math.abs(x - l.x);
        if (d < bd && z > l.z0 - run && z < l.z1 + run) { bd = d; best = l; }
      }
      return best;
    },
    // spray at the gun; returns metres of line painted
    spray(line, x, z) {
      let metres = 0;
      const err = Math.abs(x - line.x);
      let near = false;
      for (const p of line.points) {
        if (p.done || Math.abs(p.z - z) > p.half + 0.05) continue;
        p.done = near = true; left--; metres += p.half * 2;
        G.q.lined++; G.q.err += grade(GRADE.line, err);
      }
      const zc = clamp(z, line.z0, line.z1);
      if (stroke && stroke.line === line && Math.abs(stroke.z - zc) < 0.6) {
        // keep the paint flowing until it reaches the end of the last fresh piece
        if ((near || stroke.wet > 0) && Math.abs(stroke.z - zc) > 0.05) {
          quad(stroke.x, stroke.z, x, zc, line.blue);
          stroke = { line, x, z: zc, wet: near ? STEP : stroke.wet - Math.abs(stroke.z - zc) };
        }
      } else stroke = near ? { line, x, z: zc, wet: STEP } : null;
      return metres;
    },
    lift() { stroke = null; },
    // paint whatever is left, dead on the line
    finish() {
      for (const p of points) if (!p.done) { p.done = true; quad(p.line.x, p.z - p.half, p.line.x, p.z + p.half, p.line.blue); }
      left = 0; chalk.visible = false;
    },
  };
  return api;
})();

// ---------------------------------------------------------------- game state
const G = {
  state: 'loading', job: null, stepIdx: 0, stage: 0, time: 0, progress: 0, reached: false,
  machine: null, parked: [], scores: {}, q: null,
  view: 'chase', lookYaw: 0, lookPitch: -0.12, orbitYaw: 0, orbitPitch: 0, lastLook: 0,
  frame: 0, finale: null, hintText: '',
};

// ---------------------------------------------------------------- input
const input = { x: 0, y: 0, jx: 0, jy: 0, keys: new Set() };
{
  const joy = $('joy'), knob = $('knob');
  let id = null;
  const R = () => joy.clientWidth / 2;
  const move = (e) => {
    const r = joy.getBoundingClientRect();
    let dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
    const max = R() * 0.72, d = Math.hypot(dx, dy);
    if (d > max) { dx *= max / d; dy *= max / d; }
    knob.style.transform = `translate(${dx}px, ${dy}px)`;
    input.jx = dx / max; input.jy = -dy / max;
  };
  joy.addEventListener('pointerdown', (e) => { if (id !== null) return; id = e.pointerId; joy.setPointerCapture(id); move(e); e.preventDefault(); });
  joy.addEventListener('pointermove', (e) => { if (e.pointerId === id) move(e); });
  const end = (e) => { if (e.pointerId !== id) return; id = null; input.jx = input.jy = 0; knob.style.transform = ''; };
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) joy.addEventListener(ev, end);

  // drag-to-look on the canvas
  const looks = new Map();
  canvas.addEventListener('pointerdown', (e) => { skipFinale(); looks.set(e.pointerId, { x: e.clientX, y: e.clientY }); canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => {
    const p = looks.get(e.pointerId); if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
    const k = 0.005;
    if (G.view === 'cab') { G.lookYaw -= dx * k; G.lookPitch = clamp(G.lookPitch - dy * k, -1.0, 0.6); }
    else { G.orbitYaw -= dx * k; G.orbitPitch = clamp(G.orbitPitch + dy * k * 0.6, -0.35, 0.45); }
    G.lastLook = performance.now();
  });
  const lend = (e) => looks.delete(e.pointerId);
  canvas.addEventListener('pointerup', lend); canvas.addEventListener('pointercancel', lend);
  canvas.addEventListener('dblclick', () => { G.lookYaw = 0; G.lookPitch = -0.12; G.orbitYaw = 0; G.orbitPitch = 0; });

  // let go of everything, so nothing keeps driving after a menu or a tab switch
  input.release = () => { id = null; input.jx = input.jy = 0; knob.style.transform = ''; input.keys.clear(); looks.clear(); };

  addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return; // browser shortcuts
    if (e.repeat) { if (G.state === 'play' && ['Space', 'ArrowUp', 'ArrowDown'].includes(e.code)) e.preventDefault(); return; }
    input.keys.add(e.code);
    if (G.state === 'play') {
      if (e.code === 'Space') { e.preventDefault(); doAction(); }
      if (e.code === 'KeyV' || e.code === 'KeyC') toggleView();
      if (e.code === 'Enter' && G.reached) nextStage();
      if (e.code === 'Escape' || e.code === 'KeyP') pause(true);
    } else if (G.state === 'paused' && (e.code === 'Escape' || e.code === 'KeyP')) pause(false);
    else if (G.state === 'card' && (e.code === 'Enter' || e.code === 'Space')) { e.preventDefault(); $('cardGo').click(); }
    else if (G.state === 'finale' && ['Enter', 'Space', 'Escape'].includes(e.code)) { e.preventDefault(); skipFinale(); }
  });
  addEventListener('keyup', (e) => input.keys.delete(e.code));
  addEventListener('blur', input.release);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { input.release(); pause(true); Sound.ctx?.suspend?.(); } else Sound.ctx?.resume?.();
  });
  // don't leave a clicked HUD button focused, or Space / Enter would press it again
  document.addEventListener('click', () => { if (G.state === 'play') document.activeElement?.blur?.(); });
}
function readInput() {
  const k = input.keys;
  let kx = 0, ky = 0;
  if (k.has('KeyW') || k.has('ArrowUp')) ky += 1;
  if (k.has('KeyS') || k.has('ArrowDown')) ky -= 1;
  if (k.has('KeyD') || k.has('ArrowRight')) kx += 1;
  if (k.has('KeyA') || k.has('ArrowLeft')) kx -= 1;
  // radial dead zone, so pushing straight sideways gives a clean full turn
  let jx = input.jx, jy = input.jy;
  const mag = Math.hypot(jx, jy);
  if (mag < 0.12) { jx = 0; jy = 0; } else {
    const k = Math.min(1, (mag - 0.12) / 0.88) / mag;
    jx *= k; jy *= k;
    if (Math.abs(jy) < 0.1 * Math.abs(jx) + 0.04) jy = 0; // ignore small wobble off the horizontal
  }
  // gentle curve on steering for fine control near centre, full lock at the edge
  jx = Math.sign(jx) * Math.pow(Math.abs(jx), 1.3);
  input.x = clamp(jx + kx, -1, 1);
  input.y = clamp(jy + ky, -1, 1);
}

// ---------------------------------------------------------------- helpers
function toWorld(m, lx, lz) {
  const c = Math.cos(m.h), s = Math.sin(m.h);
  return { x: m.x + lx * c + lz * s, z: m.z - lx * s + lz * c };
}
function toLocal(m, x, z) {
  const c = Math.cos(m.h), s = Math.sin(m.h), dx = x - m.x, dz = z - m.z;
  return { x: dx * c - dz * s, z: dx * s + dz * c };
}
function forCellsInRect(m, lx0, lx1, lz0, lz1, fn) {
  let minx = 1e9, maxx = -1e9, minz = 1e9, maxz = -1e9;
  for (const [a, b] of [[lx0, lz0], [lx1, lz0], [lx0, lz1], [lx1, lz1]]) {
    const w = toWorld(m, a, b);
    minx = Math.min(minx, w.x); maxx = Math.max(maxx, w.x); minz = Math.min(minz, w.z); maxz = Math.max(maxz, w.z);
  }
  const ix0 = Math.max(0, Math.floor((minx - LX0) / CS)), ix1 = Math.min(GX - 1, Math.floor((maxx - LX0) / CS));
  const iz0 = Math.max(0, Math.floor((minz - LZ0) / CS)), iz1 = Math.min(GZ - 1, Math.floor((maxz - LZ0) / CS));
  for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
    const l = toLocal(m, cellX(ix), cellZ(iz));
    const c = cellIndex(ix, iz);
    if (active[c] && l.x >= lx0 && l.x <= lx1 && l.z >= lz0 && l.z <= lz1) fn(c);
  }
}
function forCellsInCircle(x, z, r, fn) {
  const ix0 = Math.max(0, Math.floor((x - r - LX0) / CS)), ix1 = Math.min(GX - 1, Math.floor((x + r - LX0) / CS));
  const iz0 = Math.max(0, Math.floor((z - r - LZ0) / CS)), iz1 = Math.min(GZ - 1, Math.floor((z + r - LZ0) / CS));
  for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
    const d = Math.hypot(cellX(ix) - x, cellZ(iz) - z);
    const c = cellIndex(ix, iz);
    if (active[c] && d <= r) fn(c, d);
  }
}

// ---------------------------------------------------------------- UI helpers
let toastTimer = 0;
function toast(msg, kind = '', dur = 2.6) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'show ' + kind;
  toastTimer = dur;
}
function setHint(text) {
  if (text === G.hintText) return;
  G.hintText = text;
  const h = $('hint');
  if (text) { h.textContent = text; h.classList.add('show'); } else h.classList.remove('show');
}
const fmtTime = (t) => `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
function show(id, on) { $(id).classList.toggle('hidden', !on); }

// ---------------------------------------------------------------- machine lifecycle
function spawnMachine(i) {
  const st = STAGES[i];
  const m = st.build();
  bakeMachine(m);
  m.x = st.spawn[0]; m.z = st.spawn[1]; m.h = st.spawn[2];
  if (st.key === 'pave') m.z = LV.z0 + 1.5;
  else m.z = clamp(m.z, LV.z0 + 1.2, LV.z1 - 1.2);
  // start right at the edge of the lot, however small it is
  m.x -= Math.sign(m.x) * (LX1 - LV.x1);
  // equipment tier: faster, bigger loads, wider tools
  const tier = G.job?.tiers?.[m.type] || 1;
  const T = TIERS[tier - 1];
  m.tier = tier; m.rented = !!G.job?.rented?.[m.type];
  m.maxV *= T.spd; m.revV *= T.spd; m.accel *= T.spd; m.turn *= 1 + (T.spd - 1) * 0.5;
  m.wm = T.wid; m.digR = T.dig;
  if (m.loadCells) m.loadCells *= T.cap;
  if (m.type === 'excavator') { m.cap *= T.cap; haul.cap = 5 * m.cap; }
  if (m.type === 'skid') m.tool.scale.x = T.wid;
  if (m.type === 'paver') m.screed.scale.x = T.wid;
  if (m.type === 'roller') for (const d of m.drums) d.scale.x = T.wid;
  if (m.type === 'sealer') m.bar.scale.x = T.wid;
  m.name = `${m.name} ${T.label}${m.rented ? ' (rented)' : ''}`;
  m.v = 0; m.y = 0; m.pitch = 0; m.roll = 0;
  m.g.position.set(m.x, 0, m.z);
  m.g.rotation.y = m.h;
  G.machine = m;
  G.lookYaw = 0; G.lookPitch = m.cabPitch ?? -0.15; G.orbitYaw = 0; G.orbitPitch = 0;
  snapCamera = true;
  return m;
}
const PARK = [[21.5, -5.5], [21.5, -1.2], [21.5, 3.1], [21.5, 7.4], [16.5, -5.8]];
function parkMachine(m) {
  const slot = PARK[G.parked.length] || [21.5, 7.4];
  m.x = slot[0]; m.z = slot[1]; m.h = -Math.PI / 2; m.v = 0;
  m.g.position.set(m.x, 0, m.z); m.g.rotation.set(0, m.h, 0);
  if (m.type === 'excavator') { setArmPose(m, { a: -0.85, b: 2.3, c: 2.4 }); m.bucketDirt.visible = false; }
  if (m.type === 'skid') m.tool.position.y = 0.3;
  G.parked.push(m);
}
function setArmPose(m, p) {
  m.pose = { ...p };
  m.boomP.rotation.x = p.a; m.stickP.rotation.x = p.b; m.bucketP.rotation.x = p.c;
}

function updateSupplies() {
  const s = STAGES[G.stage].key;
  haul.g.visible = s === 'dig';
  asphTruck.g.visible = s === 'pave';
  stonePile.visible = s === 'grade';
  tote.visible = s === 'seal';
  paintPallet.visible = s === 'stripe';
}
function dynamicObstacles() {
  const list = [];
  const s = STAGES[G.stage]?.key;
  if (s === 'dig' && haul.g.visible) {
    for (const lz of [2.6, 0.2, -2.4]) { const w = toWorld(haul, 0, lz); list.push({ x: w.x, z: w.z, r: 1.35 }); }
  }
  if (s === 'pave') for (const lx of [-2.5, -0.5, 1.6]) list.push({ x: -19.2 - lx, z: 2.5, r: 1.35 });
  if (s === 'grade') list.push({ x: stonePile.position.x, z: stonePile.position.z, r: 1.9 });
  if (s === 'seal') list.push({ x: 17.2, z: 6.8, r: 0.8 }, { x: 18.6, z: 6.8, r: 0.8 });
  if (s === 'stripe') list.push({ x: 17.2, z: 6.8, r: 0.8 });
  for (const p of G.parked) list.push({ x: p.x, z: p.z, r: p.radius * 0.95 });
  return list;
}

// ---------------------------------------------------------------- physics
function driveMachine(m, dt, ax, ay, locked) {
  if (locked) { ax = 0; ay = 0; }
  // Wheeled machines can't pivot, so a stick pushed mostly sideways creeps them
  // along (in the direction the stick leans, forward by default) so they still turn.
  let throttle = ay;
  if (!m.spin && Math.abs(ax) > 0.2 && Math.abs(ay) < 0.35) {
    const dir = ay < -0.08 || (Math.abs(ay) <= 0.08 && m.v < -0.3) ? -1 : 1;
    throttle = dir * Math.max(Math.abs(ay), Math.abs(ax) * 0.45);
  }
  const target = throttle >= 0 ? throttle * m.maxV : throttle * m.revV;
  const a = Math.sign(target - m.v) === Math.sign(m.v) || m.v === 0 ? m.accel : m.accel * 1.8;
  m.v += clamp(target - m.v, -a * dt, a * dt);
  if (Math.abs(m.v) < 0.01 && throttle === 0) m.v = 0;
  // target turn rate
  let turnT;
  if (m.spin) {
    // tracked / skid steer: pivots in place at full rate, a bit gentler at speed
    const speedK = 1 - 0.3 * Math.min(1, Math.abs(m.v) / m.maxV);
    turnT = ax * m.turn * 1.15 * speedK * (m.v < -0.2 ? -1 : 1);
  } else {
    // car-style: needs a little rolling speed, reaches full lock quickly
    turnT = ax * m.turn * 1.2 * clamp(m.v / (m.maxV * 0.2), -1, 1);
  }
  // ease into and out of turns instead of snapping
  m.w = m.w ?? 0;
  m.w += (turnT - m.w) * Math.min(1, dt * 8);
  if (Math.abs(m.w) < 0.0005 && ax === 0) m.w = 0;
  m.h -= m.w * dt;
  const fx = Math.sin(m.h), fz = Math.cos(m.h);
  const px = m.x, pz = m.z;
  m.x += fx * m.v * dt; m.z += fz * m.v * dt;
  // collisions
  for (const list of [obstacles, dynamicObstacles()]) for (const o of list) {
    if (o.r !== undefined) {
      const dx = m.x - o.x, dz = m.z - o.z, d = Math.hypot(dx, dz), min = o.r + m.radius * 0.8;
      if (d < min && d > 0.0001) { m.x = o.x + (dx / d) * min; m.z = o.z + (dz / d) * min; }
    } else {
      const cx = clamp(m.x, o.x0, o.x1), cz = clamp(m.z, o.z0, o.z1);
      const dx = m.x - cx, dz = m.z - cz, d = Math.hypot(dx, dz);
      if (d < m.radius * 0.8) {
        if (d < 0.0001) { m.z = o.z1 + m.radius * 0.8; } else { m.x = cx + (dx / d) * m.radius * 0.8; m.z = cz + (dz / d) * m.radius * 0.8; }
      }
    }
  }
  m.x = clamp(m.x, -70, 75); m.z = clamp(m.z, -40, 30);
  // lose speed against obstacles instead of spinning at full throttle (keep a crawl so it can steer off)
  const went = ((m.x - px) * fx + (m.z - pz) * fz) / dt * Math.sign(m.v);
  if (went < Math.abs(m.v) * 0.9) {
    const slow = Math.max(went, m.maxV * 0.25);
    if (slow < Math.abs(m.v)) m.v += (Math.sign(m.v) * slow - m.v) * Math.min(1, dt * 10);
  }
  // terrain follow
  const hl = m.len * 0.4, hw = m.wid * 0.4;
  const f = toWorld(m, 0, hl), b = toWorld(m, 0, -hl), l = toWorld(m, hw, 0), r = toWorld(m, -hw, 0);
  const hf = groundH(f.x, f.z), hb = groundH(b.x, b.z), hL = groundH(l.x, l.z), hR = groundH(r.x, r.z);
  const ty = Math.max((hf + hb) / 2, (hL + hR) / 2);
  m.y = lerp(m.y, ty, Math.min(1, dt * 10));
  m.pitch = lerp(m.pitch, Math.atan2(hb - hf, hl * 2), Math.min(1, dt * 8));
  m.roll = lerp(m.roll, Math.atan2(hL - hR, hw * 2), Math.min(1, dt * 8));
  m.g.position.set(m.x, m.y, m.z);
  m.g.rotation.set(m.pitch, m.h, m.roll, 'YXZ');
  for (const w of m.wheels) w.g.rotation.x += (m.v * dt) / w.r;
  if (m.drums) for (const d of m.drums) d.rotation.x += (m.v * dt) / 0.6;
}

// ---------------------------------------------------------------- excavator
const POSE = {
  rest: { a: -0.62, b: 2.15, c: 1.6 },
  reach: { a: -0.52, b: 1.45, c: 0.35 },
  dig: { a: -0.42, b: 1.57, c: 0.65 },
  curl: { a: -0.5, b: 1.75, c: 2.1 },
  carry: { a: -0.6, b: 2.25, c: 2.3 },
  dumpUp: { a: -0.98, b: 1.35, c: 2.0 },
  dumpOpen: { a: -0.98, b: 1.35, c: 0.25 },
};
const DIG_SEQ = [['reach', 0.35], ['dig', 0.3, 'bite'], ['curl', 0.3], ['carry', 0.35]];
const DUMP_SEQ = [['dumpUp', 0.45], ['dumpOpen', 0.35, 'dump'], ['carry', 0.25], ['rest', 0.35]];
function excavatorAnim(m, dt) {
  const a = m.anim;
  if (!a) {
    const idle = m.load > 0 ? POSE.carry : POSE.rest;
    const k = Math.min(1, dt * 4);
    setArmPose(m, { a: lerp(m.pose.a, idle.a, k), b: lerp(m.pose.b, idle.b, k), c: lerp(m.pose.c, idle.c, k) });
    return;
  }
  a.t += dt;
  const [key, dur, ev] = a.seq[a.i];
  const t = ease(Math.min(1, a.t / dur));
  const to = POSE[key];
  setArmPose(m, { a: lerp(a.from.a, to.a, t), b: lerp(a.from.b, to.b, t), c: lerp(a.from.c, to.c, t) });
  if (a.t >= dur) {
    if (ev === 'bite') doBite(m);
    if (ev === 'dump') doDump(m);
    a.i++; a.t = 0; a.from = { ...m.pose };
    if (a.i >= a.seq.length) m.anim = null;
  }
}
function reachWorld(m, dump = false) {
  const r = dump ? m.dumpReach : m.reach;
  return toWorld(m, r.x, r.z);
}
function overTruckBed(m) {
  if (haul.state !== 'parked') return false;
  const p = reachWorld(m, true);
  const l = toLocal(haul, p.x, p.z);
  return Math.abs(l.x) < 1.7 && l.z > -3.6 && l.z < 1.6;
}
function nearTruckBed(m) {
  const p = reachWorld(m, true);
  const l = toLocal(haul, p.x, p.z);
  return Math.abs(l.x) < 3.5 && l.z > -5 && l.z < 3;
}
function doBite(m) {
  const p = reachWorld(m);
  let removed = 0;
  forCellsInCircle(p.x, p.z, m.digR, (c) => {
    if (cut[c] < TARGET_CUT) { removed += TARGET_CUT - cut[c]; cut[c] = TARGET_CUT; if (!G.reached) G.q.dug++; }
  });
  m.load = Math.min(m.cap, m.load + removed);
  if (!G.reached) G.q.bites++;
  if (removed > 0) {
    lotDirty = true;
    Sound.burst(0.5, 500, 0.35);
    for (let i = 0; i < 26; i++) particles.spawn(p.x + (Math.random() - 0.5) * 2, 0.1, p.z + (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 1.5, 1 + Math.random() * 2, (Math.random() - 0.5) * 1.5, 0.8 + Math.random() * 0.6, 0.12 + Math.random() * 0.1, 0x6b4d31);
    for (let i = 0; i < 10; i++) particles.spawn(p.x + (Math.random() - 0.5) * 2.5, 0.4, p.z + (Math.random() - 0.5) * 2.5, (Math.random() - 0.5) * 0.6, 0.4 + Math.random() * 0.5, (Math.random() - 0.5) * 0.6, 2 + Math.random(), 0.7, 0xb9a07e, 0, 1.2, 0.35);
  }
}
function doDump(m) {
  const amt = m.load;
  m.load = 0;
  haul.load = Math.min(haul.cap, haul.load + amt);
  Sound.burst(0.9, 300, 0.4);
  const p = toWorld(haul, 0, -1.0);
  for (let i = 0; i < 40; i++) particles.spawn(p.x + (Math.random() - 0.5) * 1.5, 3 + Math.random(), p.z + (Math.random() - 0.5) * 1.5, (Math.random() - 0.5), -1 - Math.random(), (Math.random() - 0.5), 0.6 + Math.random() * 0.5, 0.15, 0x6b4d31);
  for (let i = 0; i < 12; i++) particles.spawn(p.x + (Math.random() - 0.5) * 2, 2.6, p.z + (Math.random() - 0.5) * 3, (Math.random() - 0.5) * 0.8, 0.5, (Math.random() - 0.5) * 0.8, 2.2, 0.9, 0xc2ab88, 0, 1.0, 0.3);
  if (haul.load >= haul.cap - 0.01) {
    haul.state = 'leaving'; haul.count++;
    toast(`Truck #${haul.count} loaded. Hauling off, next truck is coming.`, 'good', 3);
    Sound.chime([392, 523]);
  }
}
function updateHaul(dt) {
  if (!haul.g.visible) return;
  if (haul.state === 'leaving') {
    haul.v = Math.min(9, haul.v + dt * 2.5);
    haul.x += haul.v * dt;
    if (haul.x > 60) { haul.state = 'arriving'; haul.x = -60; haul.load = 0; haul.v = 9; }
  } else if (haul.state === 'arriving') {
    const d = 2 - haul.x;
    haul.v = clamp(d * 0.6, 0.6, 9);
    haul.x += haul.v * dt;
    if (haul.x >= 2) { haul.x = 2; haul.v = 0; haul.state = 'parked'; toast('Empty haul truck in position.', '', 2); }
  }
  haul.g.position.set(haul.x, 0, haul.z);
  haul.g.rotation.y = haul.h;
  const f = haul.load / haul.cap;
  haul.cargo.visible = f > 0.01;
  haul.cargo.scale.y = Math.max(0.05, f);
  haul.cargo.position.y = 0.05 + 0.5 * f;
  for (const w of haul.wheels) w.g.rotation.x += (haul.v * dt) / w.r;
  if (haul.state !== 'parked' && Math.random() < 0.4) {
    const p = toWorld(haul, 0, -3.2);
    particles.spawn(p.x, 0.3, p.z, (Math.random() - 0.5) * 0.5, 0.3, (Math.random() - 0.5) * 0.5, 1.6, 0.9, 0xcfc1a5, 0, 1.4, 0.3);
  }
}

// ---------------------------------------------------------------- per-machine work
// ---- grading: how well the current step is being driven
// Limits are [full marks, zero marks]. Targets assume a rented Mk I, so better gear beats the clock.
const GRADE = {
  bites: [0.4, 0.1],       // share of each bite that was fresh ground
  turn: [4, 24],            // degrees of steering per metre while laying material
  waste: [0.25, 1.2],       // ground covered twice or off the lot, as a share of the lot
  line: [0.05, 0.4],        // metres between the paint and the chalk line
  time: [1.2, 3],           // time taken against the target
};
const PAR = [[20, 0.6], [20, 0.4], [30, 0.6], [25, 0.4], [20, 0.3], [30, 0.5]]; // target seconds per step: fixed + per m2
const PART_NAME = { bites: 'Clean bites', heat: 'Rolled hot', line: 'On the line', straight: 'Straight', waste: 'No waste', time: 'Time' };
const newGrade = () => ({ t: 0, bites: 0, dug: 0, dist: 0, turn: 0, over: 0, off: 0, lined: 0, err: 0 });
const grade = ([full, zero], v) => clamp((v - zero) / (full - zero), 0, 1);
const lotArea = () => NA * CS * CS;
function stepScore(stage) {
  const q = G.q;
  const parts = {};
  const weigh = {};
  if (stage === 0) {
    const m = G.machine;
    parts.bites = q.bites ? grade(GRADE.bites, q.dug / (q.bites * Math.PI * m.digR * m.digR / (CS * CS))) : 1;
    weigh.bites = 0.6; weigh.time = 0.4;
  } else if (stage === 5) {
    parts.line = q.lined ? q.err / q.lined : 1;
    weigh.line = 0.65; weigh.time = 0.35;
  } else {
    if (stage === 3) {
      let sum = 0, n = 0;
      for (let c = 0; c < NC; c++) if (active[c] && passes[c] >= PASS_N) { sum += Math.min(1, compQ[c]); n++; }
      parts.heat = n ? sum / n : 1;
      weigh.heat = 0.35;
    }
    parts.straight = q.dist > 1 ? grade(GRADE.turn, (q.turn / q.dist) * 180 / Math.PI) : 1;
    parts.waste = grade(GRADE.waste, (q.over + q.off) / NA);
    if (stage === 3) { weigh.straight = 0.25; weigh.waste = 0.15; weigh.time = 0.25; } else { weigh.straight = 0.35; weigh.waste = 0.35; weigh.time = 0.3; }
  }
  parts.time = grade(GRADE.time, q.t / (PAR[stage][0] + PAR[stage][1] * lotArea()));
  let total = 0;
  for (const k in weigh) total += weigh[k] * parts[k];
  return { total, parts };
}
// Call before the tool changes the ground, while it's working. Returns the material spilled off the lot, in cells.
function trackPass(m, dt, lx0, lx1, lz0, lz1) {
  const q = G.q, done = STAGES[G.stage].done;
  if (G.reached) return 0;
  let fresh = 0;
  forCellsInRect(m, lx0, lx1, lz0, lz1, (c) => {
    if (!done(c)) fresh++;
    else if (q.t - lastPass[c] > 1.5) q.over++; // came back over finished ground
    lastPass[c] = q.t;
  });
  const d = Math.abs(m.v) * dt;
  if (fresh) { q.dist += d; q.turn += Math.abs(m.w) * dt; }
  if (m.type === 'roller') return 0;
  const p = toWorld(m, 0, (lz0 + lz1) / 2);
  if (inLot(p.x, p.z, 1)) return 0;
  const spilled = d * (lx1 - lx0) / (CS * CS);
  q.off += spilled;
  return spilled;
}
// use up material; the last fraction of a cell counts as empty so "out of stone" etc. always fires
function spend(m, cells) {
  const left = m.load * m.loadCells - cells;
  return left < 0.5 ? 0 : left / m.loadCells;
}
function workMachine(m, dt, now) {
  const moving = Math.abs(m.v) > 0.12;
  if (m.type === 'excavator') {
    excavatorAnim(m, dt);
    m.bucketDirt.visible = m.load > 0.01;
    m.bucketDirt.scale.y = Math.max(0.1, m.load / m.cap);
    return m.anim ? 1 : 0;
  }
  if (m.type === 'skid') {
    const ty = m.toolOn ? 0.05 : 0.45;
    m.bladeY = lerp(m.bladeY, ty, Math.min(1, dt * 6));
    m.tool.position.y = m.bladeY;
    m.armP.rotation.x = (0.45 - m.bladeY) * 0.35;
    m.fill.visible = m.load > 0.01;
    m.fill.scale.y = Math.max(0.1, m.load);
    // refill at pile
    const bp = toWorld(m, 0, 1.75);
    const dp = Math.hypot(bp.x - stonePile.position.x, bp.z - stonePile.position.z);
    if (dp < 3.0 && m.load < 1) {
      m.load = Math.min(1, m.load + dt * 0.45);
      if (Math.random() < 0.5) particles.spawn(bp.x, 0.6, bp.z, (Math.random() - 0.5), 0.8, (Math.random() - 0.5), 1.2, 0.5, 0xbab3a6, 0, 0.8, 0.35);
      if (m.load >= 1) { toast('Blade full of stone.', 'good', 1.6); Sound.click(); }
    }
    if (m.toolOn && moving && m.load > 0) {
      m.load = spend(m, trackPass(m, dt, -0.95 * m.wm, 0.95 * m.wm, 1.1, 1.8));
      let used = 0;
      forCellsInRect(m, -0.95 * m.wm, 0.95 * m.wm, 1.1, 1.8, (c) => {
        if (base[c] < BASE_T - 1e-4 && m.load * m.loadCells - used > 0) {
          const need = (BASE_T - base[c]) / BASE_T;
          const u = Math.min(need, m.load * m.loadCells - used);
          base[c] += u * BASE_T; used += u;
        }
      });
      if (used > 0) {
        m.load = spend(m, used);
        lotDirty = true;
        if (Math.random() < 0.6) { const p = toWorld(m, (Math.random() - 0.5) * 1.8, 1.9); particles.spawn(p.x, 0.15, p.z, (Math.random() - 0.5) * 0.4, 0.5, (Math.random() - 0.5) * 0.4, 1.5, 0.7, 0xc8c0b0, 0, 1.0, 0.35); }
        if (m.load <= 0) { toast('Out of stone. Refill at the stone pile.', 'warn'); }
      }
    }
    return (m.toolOn ? 0.6 : 0) + (dp < 3 ? 0.5 : 0);
  }
  if (m.type === 'paver') {
    m.fill.visible = m.load > 0.01;
    m.fill.scale.y = Math.max(0.1, m.load);
    m.fill.position.y = 1.0 + 0.25 * m.load;
    // refill from truck
    const hp = toWorld(m, 0, 2.7);
    const rear = { x: -19.2 + 3.3, z: 2.5 };
    const dTruck = Math.hypot(hp.x - rear.x, hp.z - rear.z);
    if (dTruck < 2.6 && m.load < 1) {
      m.load = Math.min(1, m.load + dt * 0.35);
      if (Math.random() < 0.6) particles.spawn(hp.x + (Math.random() - 0.5) * 2, 1.8, hp.z, 0, 0.6, 0, 1.6, 0.8, 0xe8e8e8, 0, 1.3, 0.25);
      if (m.load >= 1) { toast('Hopper full.', 'good', 1.6); Sound.click(); }
    }
    if (m.toolOn && m.load > 0) {
      if (m.v > 0.1) {
        m.load = spend(m, trackPass(m, dt, -1.55 * m.wm, 1.55 * m.wm, -2.3, -1.65));
        let used = 0;
        forCellsInRect(m, -1.55 * m.wm, 1.55 * m.wm, -2.3, -1.65, (c) => {
          if (!asph[c] && used < m.load * m.loadCells) { asph[c] = 1; temp[c] = 1; passes[c] = 0; used++; }
        });
        if (used) { m.load = spend(m, used); lotDirty = true; if (m.load <= 0) toast('Hopper empty. Load up at the asphalt truck.', 'warn'); }
      }
      if (Math.random() < 0.5) { const p = toWorld(m, (Math.random() - 0.5) * 3, -2.1); particles.spawn(p.x, 0.4, p.z, 0, 0.5, 0, 2, 0.6, 0xeeeeee, 0, 1.0, 0.18); }
    }
    return m.toolOn ? 0.7 : 0;
  }
  if (m.type === 'roller') {
    if (m.toolOn && moving) trackPass(m, dt, -0.9 * m.wm, 0.9 * m.wm, -1.85, 1.85);
    forCellsInRect(m, -0.9 * m.wm, 0.9 * m.wm, -1.85, 1.85, (c) => {
      if (m.toolOn && moving && asph[c] && passes[c] < PASS_N) {
        passes[c] = PASS_N;
        compQ[c] = 0.35 + 0.65 * temp[c];
        lotDirty = true;
      }
    });
    if (m.toolOn) {
      m.g.position.y += Math.sin(now * 90) * 0.008;
      if (Math.random() < 0.3) { const p = toWorld(m, (Math.random() - 0.5) * 1.8, 1.95 * (m.v >= 0 ? 1 : -1)); particles.spawn(p.x, 1.1, p.z, 0, -1, 0, 0.5, 0.08, 0xcfe3ff, -6); }
    }
    return m.toolOn ? 0.8 : 0;
  }
  if (m.type === 'striper') {
    if (Math.hypot(m.x - 17.2, m.z - 6.8) < 3.2 && m.load < 1) {
      m.load = Math.min(1, m.load + dt * 0.5);
      if (m.load >= 1) { toast('Paint tanks full.', 'good', 1.6); Sound.click(); }
    }
    m.spraying = false;
    if (!m.toolOn || !moving || m.load <= 0) { stripes.lift(); return m.toolOn ? 0.2 : 0; }
    let gun = toWorld(m, 0, GUN_Z);
    // hold the line: when the driver isn't steering, ease the gun onto the chalk
    const guide = stripes.nearest(m, gun.x, gun.z, 0.6, 1.2);
    if (guide && Math.abs(input.x) < 0.25) {
      const aim = Math.asin(clamp((guide.x - gun.x) * 2 * Math.sign(m.v), -0.4, 0.4));
      const want = Math.cos(m.h) > 0 ? aim : Math.PI - aim;
      m.h += clamp(wrapPi(want - m.h) * 4, -1.4, 1.4) * dt; // proportional, or the gun would zigzag
      gun = toWorld(m, 0, GUN_Z);
    }
    const line = stripes.nearest(m, gun.x, gun.z, 0.4, 0.25);
    if (!line) { stripes.lift(); return 0.2; }
    const metres = stripes.spray(line, gun.x, gun.z);
    m.spraying = true;
    if (metres) {
      m.load = spend(m, metres);
      if (m.load <= 0) toast('Out of paint. Refill at the paint pallet.', 'warn');
      for (let i = 0; i < 4; i++) particles.spawn(gun.x + (Math.random() - 0.5) * 0.1, 0.18, gun.z, (Math.random() - 0.5) * 0.4, 0.1, (Math.random() - 0.5) * 0.4, 0.3, 0.12, line.blue ? 0x5f8fdf : 0xffffff, 0, 0.4, 0.4);
    }
    return 0.7;
  }
  if (m.type === 'sealer') {
    const dTote = Math.hypot(m.x - 17.9, m.z - 6.8);
    if (dTote < 3.6 && m.load < 1) {
      m.load = Math.min(1, m.load + dt * 0.4);
      if (m.load >= 1) { toast('Tank full of sealer.', 'good', 1.6); Sound.click(); }
    }
    if (m.toolOn && m.load > 0) {
      if (moving) {
        m.load = spend(m, trackPass(m, dt, -1.65 * m.wm, 1.65 * m.wm, -3.1, -2.4));
        let used = 0;
        forCellsInRect(m, -1.65 * m.wm, 1.65 * m.wm, -3.1, -2.4, (c) => {
          if (asph[c] && seal[c] < 1 && used < m.load * m.loadCells) { used += 1 - seal[c]; seal[c] = 1; }
        });
        if (used) { m.load = spend(m, used); lotDirty = true; if (m.load <= 0) toast('Tank empty. Refill at the sealer totes.', 'warn'); }
      }
      for (let i = 0; i < 3; i++) { const p = toWorld(m, (Math.random() - 0.5) * 3.2, -2.65); particles.spawn(p.x, 0.32, p.z, (Math.random() - 0.5) * 0.3, -0.4, (Math.random() - 0.5) * 0.3, 0.35, 0.1, 0x111111, -4); }
    }
    return m.toolOn ? 0.6 : 0;
  }
  return 0;
}

// ---------------------------------------------------------------- actions
function doAction() {
  if (G.state !== 'play') return;
  const m = G.machine;
  Sound.init();
  if (m.type === 'excavator') {
    if (m.anim) return;
    if (m.load > 0.01 && overTruckBed(m)) {
      m.v = 0;
      m.anim = { seq: DUMP_SEQ, i: 0, t: 0, from: { ...m.pose } };
      return;
    }
    if (m.load > 0.01 && nearTruckBed(m) && haul.state !== 'parked') { toast('Wait for the next truck to pull in.', 'warn'); return; }
    if (m.load >= m.cap - 0.01) { toast('Bucket full. Swing it over the truck bed.', 'warn'); return; }
    const p = reachWorld(m);
    if (!inLot(p.x, p.z, 0.4)) { toast('Dig inside the orange lot lines.', 'warn'); return; }
    let fresh = 0;
    forCellsInCircle(p.x, p.z, m.digR, (c) => { if (cut[c] < TARGET_CUT) fresh++; });
    if (!fresh) { toast('Already at grade here. Move to fresh ground.', 'warn'); return; }
    m.v = 0;
    m.anim = { seq: DIG_SEQ, i: 0, t: 0, from: { ...m.pose } };
    return;
  }
  m.toolOn = !m.toolOn;
  Sound.click();
  if (m.type === 'paver' && m.toolOn && m.load <= 0) toast('Hopper is empty.', 'warn');
  if (m.type === 'sealer' && m.toolOn && m.load <= 0) toast('Tank is empty.', 'warn');
  if (m.type === 'striper' && m.toolOn && m.load <= 0) toast('Paint tanks are empty.', 'warn');
  if (m.type === 'skid' && m.toolOn && m.load <= 0) toast('Blade is empty. Load stone at the pile.', 'warn');
}
function actionLabel(m) {
  switch (m.type) {
    case 'excavator':
      if (m.anim) return [m.anim.seq === DUMP_SEQ ? 'DUMP' : 'DIG', 'WORKING', true];
      if (m.load > 0.01 && overTruckBed(m)) return ['DUMP', 'OVER TRUCK', false];
      return ['DIG', m.load >= m.cap - 0.01 ? 'BUCKET FULL' : 'GRADE CTL 5"', m.load >= m.cap - 0.01];
    case 'skid': return [m.toolOn ? 'BLADE UP' : 'BLADE DOWN', m.toolOn ? 'SPREADING' : 'RAISED', false, m.toolOn];
    case 'paver': return [m.toolOn ? 'SCREED OFF' : 'SCREED ON', m.toolOn ? 'PAVING' : 'STOPPED', false, m.toolOn];
    case 'roller': return [m.toolOn ? 'VIBE OFF' : 'VIBE ON', m.toolOn ? 'VIBRATING' : 'STATIC', false, m.toolOn];
    case 'striper': return [m.toolOn ? 'GUN OFF' : 'GUN ON', m.spraying ? 'PAINTING' : m.toolOn ? 'FIND A LINE' : 'OFF', false, m.toolOn];
    case 'sealer': return [m.toolOn ? 'SPRAY OFF' : 'SPRAY ON', m.toolOn ? 'SPRAYING' : 'BAR OFF', false, m.toolOn];
  }
  return ['GO', '', false];
}
function toggleView() {
  G.view = G.view === 'cab' ? 'chase' : 'cab';
  G.lookYaw = 0; G.orbitYaw = 0; G.orbitPitch = 0;
  G.lookPitch = G.machine?.cabPitch ?? -0.15;
  snapCamera = true;
  $('viewTag').textContent = G.view === 'cab' ? 'CAB VIEW' : 'CHASE VIEW';
  Sound.click();
}

// ---------------------------------------------------------------- tool marker
const markerMat = new THREE.LineBasicMaterial({ color: 0xffd34d, transparent: true, opacity: 0.95, depthTest: true });
const MARK_N = 40;
const markerGeo = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(MARK_N * 3), 3));
const marker = new THREE.LineLoop(markerGeo, markerMat);
marker.frustumCulled = false;
scene.add(marker);
function updateMarker(m) {
  const arr = markerGeo.attributes.position.array;
  let pts = [];
  if (m.type === 'excavator') {
    const over = m.load > 0.01 && overTruckBed(m);
    const p = reachWorld(m, over);
    const r = over ? 0.9 : m.digR - 0.05;
    for (let i = 0; i < MARK_N; i++) { const a = (i / MARK_N) * Math.PI * 2; pts.push([p.x + Math.cos(a) * r, p.z + Math.sin(a) * r, over ? 2.85 : null]); }
    markerMat.color.set(over ? 0x5fd38a : m.load >= m.cap - 0.01 ? 0xff8a5c : 0xffd34d);
  } else if (m.type === 'striper') {
    const p = toWorld(m, 0, GUN_Z);
    for (let i = 0; i < MARK_N; i++) { const a = (i / MARK_N) * Math.PI * 2; pts.push([p.x + Math.cos(a) * 0.32, p.z + Math.sin(a) * 0.32, null]); }
    markerMat.color.set(stripes.nearest(m, p.x, p.z, 0.4, 0.25) ? 0x5fd38a : 0xffd34d);
  } else {
    const rect = { skid: [-0.95, 0.95, 1.1, 1.8], paver: [-1.55, 1.55, -2.3, -1.65], roller: [-0.9, 0.9, -1.85, 1.85], sealer: [-1.65, 1.65, -3.1, -2.4] }[m.type];
    const [x0, x1, z0, z1] = [rect[0] * m.wm, rect[1] * m.wm, rect[2], rect[3]];
    const per = MARK_N / 4;
    const corners = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
    for (let s = 0; s < 4; s++) {
      const [ax, az] = corners[s], [bx, bz] = corners[(s + 1) % 4];
      for (let i = 0; i < per; i++) { const t = i / per; const w = toWorld(m, lerp(ax, bx, t), lerp(az, bz, t)); pts.push([w.x, w.z, null]); }
    }
    markerMat.color.set(m.toolOn ? 0x5fd38a : 0xffd34d);
  }
  for (let i = 0; i < MARK_N; i++) {
    const [x, z, y] = pts[i];
    arr[i * 3] = x; arr[i * 3 + 1] = y ?? groundH(x, z) + 0.04; arr[i * 3 + 2] = z;
  }
  markerGeo.attributes.position.needsUpdate = true;
  marker.visible = true;
}

// ---------------------------------------------------------------- camera
let snapCamera = true;
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3(), camTo = new THREE.Vector3(), lookTo = new THREE.Vector3();
const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a));
function updateCamera(dt, now) {
  const m = G.machine;
  if (G.state === 'title' || G.state === 'loading' || G.state === 'office') {
    const t = now * 0.00006;
    camera.position.set(Math.sin(t) * 34, 16, Math.cos(t) * 30);
    camera.lookAt(0, 0, 0);
    return;
  }
  if (G.state === 'finale' || G.state === 'results') {
    const t = (G.finale?.t ?? 0) * 0.12 + 0.6;
    camera.position.lerp(camTo.set(Math.sin(t) * 26, 17, Math.cos(t) * 22), Math.min(1, dt * 1.5));
    camera.lookAt(camLook.lerp(lookTo.set(0, 0, 0), Math.min(1, dt * 2)));
    return;
  }
  if (!m) return;
  // drift the view back to straight ahead while driving
  if (Math.abs(m.v) > 0.3 && now - G.lastLook > 2500) {
    const k = 1 - Math.min(1, dt * 1.5);
    G.lookYaw = wrapPi(G.lookYaw) * k; G.orbitYaw = wrapPi(G.orbitYaw) * k;
  }
  if (G.view === 'cab') {
    m.g.updateMatrixWorld();
    const p = m.cab.clone().applyMatrix4(m.g.matrixWorld);
    const yaw = m.h + G.lookYaw, pitch = G.lookPitch;
    camera.position.copy(p);
    camLook.set(p.x + Math.sin(yaw) * Math.cos(pitch), p.y + Math.sin(pitch), p.z + Math.cos(yaw) * Math.cos(pitch));
    camera.lookAt(camLook);
    snapCamera = false;
    return;
  }
  // chase: behind and above at ~45 degrees
  const yaw = m.h + G.orbitYaw;
  const d = m.chaseDist;
  const el = Math.PI / 4 + G.orbitPitch;
  const tx = m.x - Math.sin(yaw) * Math.cos(el) * d, tz = m.z - Math.cos(yaw) * Math.cos(el) * d, ty = m.y + Math.sin(el) * d + 0.5;
  const look = lookTo.set(m.x + Math.sin(m.h) * 1.2, m.y + 0.8, m.z + Math.cos(m.h) * 1.2);
  if (snapCamera) { camPos.set(tx, ty, tz); camLook.copy(look); snapCamera = false; }
  const k = 1 - Math.exp(-dt * 5);
  camPos.lerp(camTo.set(tx, ty, tz), k);
  camLook.lerp(look, 1 - Math.exp(-dt * 8));
  camera.position.copy(camPos);
  camera.lookAt(camLook);
}

// ---------------------------------------------------------------- minimap
const mm = $('minimap');
const mctx = mm.getContext('2d');
const lotImg = document.createElement('canvas'); lotImg.width = GX; lotImg.height = GZ;
const lctx = lotImg.getContext('2d');
const lotData = lctx.createImageData(GX, GZ);
const MAPX0 = -26, MAPX1 = 26, MAPZ0 = -15, MAPZ1 = 14;
function drawMinimap() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = mm.clientWidth, H = mm.clientHeight;
  const pw = Math.round(W * dpr), ph = Math.round(H * dpr);
  if (mm.width !== pw || mm.height !== ph) { mm.width = pw; mm.height = ph; }
  const ctx = mctx;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const sx = W / (MAPX1 - MAPX0), sz = H / (MAPZ1 - MAPZ0);
  const X = (x) => (x - MAPX0) * sx, Z = (z) => (z - MAPZ0) * sz;
  ctx.fillStyle = '#4c6a2f'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#9b9488';
  ctx.fillRect(X(-60), Z(-12.6), X(70) - X(-60), Z(-8) - Z(-12.6));
  ctx.fillRect(X(-23), Z(-7.5), X(-12.8) - X(-23), Z(9) - Z(-7.5));
  ctx.fillRect(X(12.8), Z(-7.5), X(24.5) - X(12.8), Z(9) - Z(-7.5));
  ctx.fillStyle = '#3a3a3c'; ctx.fillRect(0, Z(11.5), W, Z(18.5) - Z(11.5));
  ctx.fillStyle = '#cdbf9f'; ctx.fillRect(X(-13), Z(-30), X(13) - X(-13), Z(-19.6) - Z(-30));
  // lot cells
  const d = lotData.data;
  const showMissed = G.state === 'play' && G.progress > SHOW_MISSED && !G.reached;
  const blink = Math.sin(performance.now() / 160) > -0.3;
  for (let c = 0; c < NC; c++) {
    tmpC.setRGB(cellCol[c * 3], cellCol[c * 3 + 1], cellCol[c * 3 + 2]);
    tmpC.convertLinearToSRGB();
    d[c * 4] = tmpC.r * 255; d[c * 4 + 1] = tmpC.g * 255; d[c * 4 + 2] = tmpC.b * 255; d[c * 4 + 3] = 255;
    if (!STAGES[G.stage] || G.state !== 'play') continue;
    if (!STAGES[G.stage].done(c)) { if (showMissed && blink && active[c]) { d[c * 4] = 255; d[c * 4 + 1] = 90; d[c * 4 + 2] = 20; } } else if (G.stage < 4) { d[c * 4] = d[c * 4] * 0.8 + 40; d[c * 4 + 1] = d[c * 4 + 1] * 0.8 + 50; d[c * 4 + 2] *= 0.8; }
  }
  lctx.putImageData(lotData, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(lotImg, X(LX0), Z(LZ0), X(LX1) - X(LX0), Z(LZ1) - Z(LZ0));
  for (const p of stripes.points) {
    ctx.fillStyle = p.done ? (p.line.blue ? '#5b95f0' : '#ffffff') : showMissed && blink ? '#ff5a14' : '#6f8794';
    ctx.fillRect(X(p.line.x) - 0.75, Z(p.z - p.half), 1.5, p.half * 2 * sz + 0.3);
  }
  ctx.strokeStyle = '#ff6a13'; ctx.lineWidth = 1; ctx.setLineDash([3, 2]);
  ctx.strokeRect(X(LV.x0), Z(LV.z0), X(LV.x1) - X(LV.x0), Z(LV.z1) - Z(LV.z0));
  ctx.setLineDash([]);
  // supplies
  const s = STAGES[G.stage]?.key;
  const drawRot = (x, z, h, w, l, color) => {
    ctx.save(); ctx.translate(X(x), Z(z)); ctx.rotate(-h); ctx.fillStyle = color; ctx.fillRect(-w * sx / 2, -l * sz / 2, w * sx, l * sz); ctx.restore();
  };
  if (s === 'dig' && haul.g.visible) drawRot(haul.x, haul.z, haul.h, 2.4, 6.6, '#e9e6de');
  if (s === 'pave') drawRot(-19.2, 2.5, -Math.PI / 2, 2.4, 6.6, '#f4b400');
  if (s === 'grade') { ctx.fillStyle = '#c9c3b6'; ctx.beginPath(); ctx.arc(X(stonePile.position.x), Z(stonePile.position.z), 2.6 * sx, 0, 7); ctx.fill(); }
  if (s === 'seal') { ctx.fillStyle = '#111'; ctx.fillRect(X(16.6), Z(6.2), 2.6 * sx, 1.2 * sz); }
  if (s === 'stripe') { ctx.fillStyle = '#f4f4f0'; ctx.fillRect(X(16.5), Z(6.2), 1.4 * sx, 1.2 * sz); }
  for (const p of G.parked) drawRot(p.x, p.z, p.h, p.wid, p.len, '#a88300');
  // player
  const m = G.machine;
  if (m) {
    ctx.save(); ctx.translate(X(m.x), Z(m.z)); ctx.rotate(Math.PI - m.h);
    if (G.view === 'cab') {
      ctx.fillStyle = 'rgba(255,211,77,0.25)';
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, 26, -Math.PI / 2 - 0.55 - G.lookYaw, -Math.PI / 2 + 0.55 - G.lookYaw); ctx.closePath(); ctx.fill();
    }
    ctx.fillStyle = '#ffd34d'; ctx.strokeStyle = '#111'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(0, -7); ctx.lineTo(5, 5); ctx.lineTo(0, 2.5); ctx.lineTo(-5, 5); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.restore();
  }
}

// ---------------------------------------------------------------- HUD
const ui = {
  stageChip: $('stageChip'), stageName: $('stageName'), clock: $('clock'), objective: $('objective'), quality: $('quality'),
  fill: $('progressFill'), pct: $('progressPct'), speed: $('gSpeed'), head: $('gHead'),
  loadLabel: $('gLoadLabel'), loadFill: $('gLoadFill'), readLabel: $('gReadLabel'), read: $('gRead'),
  action: $('actionBtn'), actionLabel: $('actionLabel'), actionSub: $('actionSub'), next: $('nextBtn'),
};
function compass(h) {
  const deg = ((Math.atan2(Math.sin(h), -Math.cos(h)) * 180) / Math.PI + 360) % 360;
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return `${dirs[Math.round(deg / 45) % 8]} ${Math.round(deg) % 360}°`;
}
function cellUnder(m) {
  if (m.type === 'excavator') { const p = reachWorld(m); return cellAt(p.x, p.z); }
  const lz = { skid: 1.45, paver: -2.0, roller: 0, sealer: -2.75, striper: GUN_Z }[m.type];
  const p = toWorld(m, 0, lz);
  return cellAt(p.x, p.z);
}
// only touch the page when a value really changed
function setText(el, v) { if (el.shown !== v) { el.shown = v; el.textContent = v; } }
function setWidth(el, v) { if (el.shownW !== v) { el.shownW = v; el.style.width = v; } }
function updateHUD() {
  const m = G.machine;
  const st = STAGES[G.stage];
  setText(ui.stageChip, `STEP ${G.stepIdx + 1}/${G.job.steps.length}`);
  setText(ui.stageName, st.name);
  setText(ui.clock, fmtTime(G.time));
  const pct = G.reached ? 100 : shownPct(G.progress);
  setWidth(ui.fill, `${pct}%`);
  ui.fill.classList.toggle('done', G.reached);
  setText(ui.pct, G.reached ? '100% · DONE' : `${pct}%`);
  setText(ui.objective, st.objective);
  const qual = Math.round((G.scores[G.stage] ?? stepScore(G.stage)).total * 100);
  setText(ui.quality, `QUALITY ${qual}%`);
  ui.quality.className = qual >= 90 ? 'great' : qual >= STANDARD * 100 ? '' : 'poor';
  setText(ui.speed, `${(Math.abs(m.v) * 2.237).toFixed(1)} mph`);
  setText(ui.head, compass(m.h));
  setText(ui.loadLabel, `${m.loadLabel} ${Math.round((m.load / m.cap) * 100)}%`);
  const lf = m.load / m.cap;
  setWidth(ui.loadFill, `${Math.round(lf * 100)}%`);
  ui.loadFill.classList.toggle('low', m.type !== 'excavator' && lf < 0.2);
  // under-tool reading
  const c = cellUnder(m);
  let read = 'Off the lot';
  if (c >= 0) {
    if (m.type === 'excavator') read = `Cut ${(cut[c] * IN).toFixed(1)} of 5.0 in`;
    else if (m.type === 'skid') read = base[c] >= 0.065 ? 'Base at grade' : `Base ${(base[c] * IN).toFixed(1)} of 3.0 in`;
    else if (m.type === 'paver') read = asph[c] ? 'Mat down · 2.5 in loose' : 'Bare base';
    else if (m.type === 'roller') read = asph[c] ? `${passes[c] >= PASS_N ? 'Rolled' : 'Needs rolling'} · ${Math.round(140 + temp[c] * 160)}°F` : 'No asphalt';
    else if (m.type === 'sealer') read = seal[c] > 0.5 ? 'Sealed' : asph[c] ? 'Needs sealer' : 'No asphalt';
  }
  if (m.type === 'striper') {
    const p = toWorld(m, 0, GUN_Z), l = stripes.nearest(m, p.x, p.z, 1.2, 0.25);
    read = l ? `${Math.round(Math.abs(p.x - l.x) * IN)} in off the line` : 'No line here';
  }
  setText(ui.readLabel, m.type === 'excavator' ? 'UNDER BUCKET' : 'UNDER TOOL');
  setText(ui.read, read);
  const [label, sub, disabled, on] = actionLabel(m);
  setText(ui.actionLabel, label);
  setText(ui.actionSub, sub);
  ui.action.classList.toggle('disabled', !!disabled);
  ui.action.classList.toggle('on', !!on);
  ui.next.classList.add('hidden');
  setText(ui.next, isLastStep() ? 'FINISH JOB ▶' : 'NEXT STAGE ▶');
  // contextual hint
  let hint = '';
  if (m.type === 'excavator') {
    if (m.load >= m.cap - 0.01 && !overTruckBed(m)) hint = haul.state === 'parked' ? 'Bucket full. Turn until the ring is over the haul truck bed, then tap DUMP.' : 'Bucket full. The next haul truck is pulling in.';
    else if (m.load > 0.01 && overTruckBed(m)) hint = 'Over the truck bed. Tap DUMP.';
  } else if (m.type === 'skid' && m.load <= 0.01) hint = 'Blade empty. Drive into the stone pile on the west pad to refill.';
  else if (m.type === 'paver' && m.load <= 0.01) hint = 'Hopper empty. Pull the front of the paver up to the back of the asphalt truck.';
  else if (m.type === 'sealer' && m.load <= 0.01) hint = 'Tank empty. Park next to the sealer totes on the east pad.';
  else if (m.type === 'striper' && m.load <= 0.01) hint = 'Out of paint. Park next to the paint pallet on the east pad.';
  else if (m.type === 'striper' && !m.toolOn) hint = 'Turn the gun on, then drive along a chalk line.';
  else if (m.type === 'roller' && !m.toolOn) hint = 'Turn vibration on. Passes only count with vibration.';
  else if (m.type === 'paver' && m.toolOn && m.v < -0.1) hint = 'Pavers only lay mat while driving forward.';
  setHint(hint);
}

// ---------------------------------------------------------------- progress
function computeProgress() {
  const st = STAGES[G.stage];
  if (st.progress) return st.progress();
  let n = 0;
  for (let c = 0; c < NC; c++) if (active[c] && st.done(c)) n++;
  return n / NA;
}
function coolMat(dt) {
  const k = dt / (420 * Math.max(1, lotArea() / 100)); // a big lot takes longer to pave, so its mat holds heat longer
  for (let c = 0; c < NC; c++) if (asph[c] && temp[c] > 0.08) temp[c] = Math.max(0.08, temp[c] - k);
}

// ---------------------------------------------------------------- stage flow
function showCard(i) {
  const st = STAGES[i];
  $('cardStep').textContent = `${G.job.client.toUpperCase()} · STEP ${G.stepIdx + 1} OF ${G.job.steps.length}`;
  $('cardTitle').textContent = st.title;
  $('cardMachine').textContent = G.machine.name.toUpperCase();
  $('cardDesc').textContent = st.desc;
  $('cardTips').innerHTML = [...st.tips, `<b>Graded on:</b> ${st.graded}`].map((t) => `<li>${t}</li>`).join('');
  updateHUD();
  setHint('');
  G.state = 'card';
  show('card', true);
  show('hud', true);
}
const isLastStep = () => !G.job || G.stepIdx >= G.job.steps.length - 1;
function beginStage(i) {
  G.stage = i;
  if (STAGES[i].key === 'stripe') stripes.layOut();
  G.reached = false;
  G.q = newGrade(); lastPass.fill(-99);
  G.autoNext = 0;
  G.progress = 0;
  spawnMachine(i);
  updateSupplies();
  if (i === 0) { haul.cap = 5 * G.machine.cap; haul.x = 2; haul.state = 'parked'; haul.load = 0; haul.v = 0; haul.count = 0; }
  checkpoint(G.stepIdx);
  showCard(i);
}
// finish off the last few spots of a step
function completeStep(st) {
  for (let c = 0; c < NC; c++) if (active[c] && !st.done(c)) st.fill(c);
  st.finish?.();
}
function nextStage() {
  if (!G.reached) return;
  const st = STAGES[G.stage];
  G.scores[G.stage] ??= stepScore(G.stage);
  completeStep(st);
  lotDirty = true;
  const m = G.machine;
  m.toolOn = false;
  if (m.anim) m.anim = null;
  parkMachine(m);
  G.machine = null;
  Sound.chime();
  if (isLastStep()) startFinale();
  else { G.stepIdx++; beginStage(G.job.steps[G.stepIdx]); }
}

// ---------------------------------------------------------------- finale: stripes + cars
const finaleGroup = new THREE.Group();
scene.add(finaleGroup);
function buildCar(color) {
  const g = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color, roughness: 0.3, metalness: 0.5 });
  box(1.8, 0.6, 4.2, paint, 0, 0.55, 0, g);
  box(1.6, 0.55, 2.2, paint, 0, 1.12, -0.2, g);
  box(1.62, 0.45, 2.0, M.glass, 0, 1.12, -0.2, g, false);
  for (const sx of [-1, 1]) for (const z of [1.35, -1.35]) cyl(0.33, 0.24, M.rubber, sx * 0.85, 0.33, z, 'x', g, 14);
  for (const s of [-1, 1]) box(0.3, 0.12, 0.04, M.headlight, s * 0.6, 0.65, 2.11, g, false);
  bake(g);
  g.userData.paint = paint;
  return g;
}
function clearFinale() {
  disposeTree(finaleGroup);
  for (const car of G.finale?.cars ?? []) car.userData.paint.dispose();
  finaleGroup.clear();
}
function skipFinale() { if (G.state === 'finale' && G.finale.t > 1) showResults(); }
function startFinale() {
  checkpoint(G.job.steps.length); // the work is done: closing the page now must not lose the pay
  G.state = 'finale';
  input.release();
  show('hud', false);
  marker.visible = false;
  setHint('');
  clearFinale();
  const items = [];
  const y = 0.008; // finished blacktop ends up level with the ground around it
  const { x0, x1, z0, z1 } = LV;
  const W = x1 - x0;
  const { depth, nStalls, sx0, lines } = stallLayout();
  // the crew only paints the stalls if striping wasn't part of the job
  const striped = G.job.steps.includes(5);
  if (!striped) for (const ln of lines) {
    const l = new THREE.Mesh(new THREE.PlaneGeometry(0.12, ln.z1 - ln.z0).rotateX(-Math.PI / 2), ln.blue ? M.paintBlue : M.paint);
    l.position.set(ln.x, y, (ln.z0 + ln.z1) / 2);
    items.push(l);
  }
  const hc = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 1.4).rotateX(-Math.PI / 2), M.paintBlue);
  hc.position.set(sx0 + 1.35, y, z0 + 0.3 + depth / 2); items.push(hc);
  for (const [x, dir] of [[(x0 + x1) / 2 - W * 0.22, 1], [(x0 + x1) / 2 + W * 0.22, -1]]) {
    const shape = new THREE.Shape();
    shape.moveTo(-0.15, -1); shape.lineTo(0.15, -1); shape.lineTo(0.15, 0.3); shape.lineTo(0.45, 0.3); shape.lineTo(0, 1); shape.lineTo(-0.45, 0.3); shape.lineTo(-0.15, 0.3); shape.closePath();
    const a = new THREE.Mesh(new THREE.ShapeGeometry(shape).rotateX(-Math.PI / 2), M.paint);
    a.rotation.y = dir > 0 ? -Math.PI / 2 : Math.PI / 2;
    a.position.set(x, y, (z0 + z1) / 2);
    items.push(a);
  }
  for (const it of items) { it.visible = false; finaleGroup.add(it); }
  const cars = [];
  const colors = [0xc62828, 0x1565c0, 0xeeeeee, 0x2e7d32, 0x37474f, 0xf9a825];
  const slots = [];
  for (let k = 2; k < nStalls; k += 2) slots.push([sx0 + (k + 0.5) * 2.7, -1]);
  for (let k = 1; k < nStalls; k += 2) slots.push([sx0 + (k + 0.5) * 2.7, 1]);
  slots.slice(0, 6).forEach(([x, side], i) => {
    const car = buildCar(colors[i % colors.length]);
    const zStall = side < 0 ? z0 + 0.3 + depth / 2 : z1 - 0.3 - depth / 2;
    car.userData = { ...car.userData, x, zStall, side, delay: 3.2 + i * 0.6 };
    car.rotation.y = side < 0 ? Math.PI : 0;
    car.visible = false;
    car.position.set(x, 0.002, (z0 + z1) / 2);
    car.scale.setScalar(depth < 4.5 ? 0.85 : 1);
    finaleGroup.add(car);
    cars.push(car);
  });
  G.finale = { t: 0, items, cars, shown: 0 };
  toast(striped ? 'Lot finished and open for business! Tap to skip.' : 'Lot finished! The striping crew is laying out the stalls. Tap to skip.', 'good', 3.5);
}
function updateFinale(dt) {
  const F = G.finale;
  F.t += dt;
  const n = Math.min(F.items.length, Math.floor(F.t / 0.12));
  for (let i = F.shown; i < n; i++) F.items[i].visible = true;
  F.shown = n;
  for (const car of F.cars) {
    const u = car.userData;
    const t = F.t - u.delay;
    if (t < 0) continue;
    car.visible = true;
    // drive from aisle into stall
    const k = ease(Math.min(1, t / 1.6));
    car.position.z = lerp((LV.z0 + LV.z1) / 2, u.zStall, k);
    car.position.x = u.x + Math.sin(k * Math.PI) * 0.4;
  }
  if (F.t > 8.5 && G.state === 'finale') showResults();
}
// 80% quality earns the contract price; perfect work earns 10% more, terrible work 30% less
const STANDARD = 0.8;
const payFactor = (q) => (q >= STANDARD ? 1 + 0.1 * (q - STANDARD) / (1 - STANDARD) : 0.7 + 0.3 * q / STANDARD);
const STEP_LABEL = ['Excavation', 'Stone base', 'Paving', 'Compaction', 'Seal coat', 'Striping'];
function showResults() {
  G.state = 'results';
  $('toast').classList.remove('show');
  const job = G.job;
  const rows = job.steps.map((st) => [STEP_LABEL[st], G.scores[st] ?? { total: STANDARD, parts: {} }]);
  const quality = rows.reduce((a, [, sc]) => a + sc.total, 0) / rows.length;
  const score = Math.round(quality * 100);
  const stars = score >= 90 ? 3 : score >= 75 ? 2 : 1;
  $('stars').innerHTML = [0, 1, 2].map((i) => `<span class="${i < stars ? '' : 'off'}">★</span>`).join('');
  $('resultGrid').innerHTML = rows.map(([n, sc]) => {
    const pct = Math.round(sc.total * 100);
    const parts = Object.entries(sc.parts).map(([k, v]) => `<span class="${v < 0.7 ? 'bad' : ''}">${PART_NAME[k]} ${Math.round(v * 100)}</span>`).join('');
    return `<div class="res-row"><span>${n}</span><div class="rbar"><div style="width:${pct}%"></div></div><b>${pct}%</b></div><div class="res-parts">${parts}</div>`;
  }).join('') +
    `<div class="res-row"><span><b style="font-family:inherit;text-align:left">Job time</b></span><span></span><b>${fmtTime(G.time)}</b></div>`;
  const payout = Math.round((job.pay * payFactor(quality)) / 10) * 10;
  const qAdj = payout - job.pay;
  const net = payout - G.jobRent;
  $('invoice').innerHTML = `<div class="line"><span>INVOICE · ${job.client}</span><span>#${1000 + job.id}</span></div>
    <div class="line"><span>${job.type} (${job.w} × ${job.d} m)</span><span>${money(job.pay)}</span></div>
    <div class="line"><span>Quality ${qAdj < 0 ? 'deduction' : 'bonus'} (${score}%)</span><span>${money(qAdj)}</span></div>
    <div class="line"><span>Equipment rental</span><span>${G.jobRent ? '−' + money(G.jobRent) : '$0'}</span></div>
    <div class="line total"><span>NET PROFIT</span><span>${money(net)}</span></div>`;
  delete C.active;
  C.cash += payout - G.jobRent;
  C.jobsDone++;
  C.earned += net;
  C.board = C.board.filter((j) => j.id !== job.id);
  refillBoard();
  saveCareer();
  submitScore();
  $('resultsTitle').textContent = `${job.client}: paid`;
  $('againBtn').textContent = 'BACK TO THE OFFICE';
  show('results', true);
  Sound.chime([523, 659, 784, 1047, 1319]);
}

// ---------------------------------------------------------------- career: jobs, equipment, money
const money = (v) => `${Math.round(v) < 0 ? '−' : ''}$${Math.abs(Math.round(v)).toLocaleString()}`;
const STAGE_MACHINE = ['excavator', 'skid', 'paver', 'roller', 'sealer', 'striper'];
const MACHINES = {
  striper: { name: 'Line striper', price: 3500, what: 'Striping' },
  sealer: { name: 'Sealcoat truck', price: 5500, what: 'Seal coating' },
  roller: { name: 'Double-drum roller', price: 18000, what: 'Rolling' },
  skid: { name: 'Skid steer + box blade', price: 22000, what: 'Stone base' },
  paver: { name: 'Asphalt paver', price: 60000, what: 'Paving' },
  excavator: { name: 'Excavator', price: 75000, what: 'Excavation' },
};
const TIERS = [
  { label: 'Mk I', mult: 1, spd: 1, cap: 1, wid: 1, dig: 2.0 },
  { label: 'Mk II', mult: 2.2, spd: 1.2, cap: 1.5, wid: 1.25, dig: 2.4 },
  { label: 'Mk III', mult: 4, spd: 1.4, cap: 2.2, wid: 1.5, dig: 2.8 },
];
const RENT_RATE = 0.144; // 12% + 20%
const START_CASH = 7000;
const tierPrice = (type, t) => Math.round((MACHINES[type].price * TIERS[t - 1].mult) / 100) * 100;
const resale = (type, t) => Math.round((tierPrice(type, t) * 0.5) / 100) * 100;
const upgradeCost = (type, owned) => tierPrice(type, owned + 1) - (owned ? resale(type, owned) : 0);
// rental cost scales with the size of the lot (bigger lot = more days on rent)
const rentCost = (type, job) => Math.round((MACHINES[type].price * RENT_RATE * Math.max(0.4, (job ? job.w * job.d : 168) / 168)) / 50) * 50;
const RATES = [50, 40, 110, 25, 30, 20]; // $ per m2 for each step
const JOB_TYPES = [
  { name: 'Striping', steps: [5], minJobs: 0, w: 2, blurb: 'Fresh sealer, no lines. Paint the parking stalls along the chalk layout.' },
  { name: 'Seal coat', steps: [4], minJobs: 0, w: 3, blurb: 'Faded, worn lot. Spray a fresh coat of sealer.' },
  { name: 'Seal & stripe', steps: [4, 5], minJobs: 0, w: 2.5, blurb: 'Faded, worn lot. Seal it, then paint fresh stall lines.' },
  { name: 'Repave', steps: [2, 3], minJobs: 0, w: 3, blurb: 'Old asphalt is milled off. Lay a new mat on the base and roll it.' },
  { name: 'Repave & seal', steps: [2, 3, 4], minJobs: 0, w: 2.5, blurb: 'New mat on the existing base, rolled and sealed.' },
  { name: 'Base & pave', steps: [1, 2, 3], minJobs: 0, w: 2, blurb: 'Ground is already dug out. Spread stone, pave and roll.' },
  { name: 'New lot', steps: [0, 1, 2, 3], minJobs: 0, w: 1.5, blurb: 'Grass field to finished blacktop.' },
  { name: 'Full build', steps: [0, 1, 2, 3, 4, 5], minJobs: 0, w: 1.5, blurb: 'The whole job: dig, base, pave, roll, seal and stripe.' },
];
const SIZES = [[10, 6], [12, 8], [14, 8], [17, 10], [20, 12], [24, 14]];
const CLIENTS = ['Corner Market', 'Lakeside Church', 'Hometown Pizza', 'Oak St Apartments', 'Riverside Library', 'Sunrise Diner',
  'Main St Hardware', 'Tri County Feed', 'Eastside Storage', 'Patel Dental', 'Pine Ridge School', 'Harbor Bait Shop', 'Valley Vet Clinic', 'Gold Star Gym'];
let C = null;
const CAREER_KEY = 'blacktop-career-v1';
function makeJob(fits = () => true) {
  const done = C.jobsDone;
  const types = JOB_TYPES.filter((t) => t.minJobs <= done && fits(t));
  let tot = types.reduce((a, t) => a + t.w, 0), r = Math.random() * tot, type = types[0];
  for (const t of types) { if ((r -= t.w) <= 0) { type = t; break; } }
  const maxSize = Math.min(SIZES.length - 1, 2 + Math.floor(done / 1.5));
  const [w, d] = SIZES[Math.floor(Math.random() * (maxSize + 1))];
  const rate = type.steps.reduce((a, st) => a + RATES[st], 0);
  const complexity = 1 + 0.12 * (type.steps.length - 1);
  const pay = Math.round((w * d * rate * complexity * (0.92 + Math.random() * 0.16)) / 50) * 50;
  return { id: C.nextId++, client: CLIENTS[Math.floor(Math.random() * CLIENTS.length)], type: type.name, blurb: type.blurb, steps: type.steps, w, d, pay };
}
const isSealOnly = (j) => j.steps.length === 1 && j.steps[0] === 4;
function refillBoard() {
  // always on offer: a plain seal coat, a job with striping, and at least three multi-step jobs
  const multi = (j) => j.steps.length > 1;
  const wants = [[isSealOnly, 1], [(j) => j.steps.includes(5), 1], [multi, 3]];
  const missing = () => wants.find(([fits, n]) => C.board.filter(fits).length < n);
  while (C.board.length < 5) C.board.push(makeJob(missing()?.[0]));
  for (let tries = 0, gap; (gap = missing()) && tries < 10; tries++) {
    // full board but something's lacking: swap out a job no other rule depends on
    const spare = C.board.findIndex((j) => wants.every(([fits, n]) => !fits(j) || C.board.filter(fits).length > n));
    C.board[spare < 0 ? 4 : spare] = makeJob(gap[0]);
  }
  C.board.sort((a, b) => a.pay - b.pay);
}
const newPlayerId = () => (crypto.randomUUID ? crypto.randomUUID() : 'p-' + Math.random().toString(36).slice(2) + Date.now().toString(36));
const defaultCompany = () => `Paving Crew ${1000 + Math.floor(Math.random() * 9000)}`;
function readSave() { try { return JSON.parse(localStorage.getItem(CAREER_KEY) || 'null'); } catch (e) { return null; } }
function newCareer() {
  const company = (C || readSave())?.company || defaultCompany();
  // every new career is a fresh leaderboard entry; the old one stays on the board
  C = { v: 3, cash: START_CASH, owned: {}, jobsDone: 0, earned: 0, day: 1, nextId: 1, board: [], playerId: newPlayerId(), company };
  refillBoard();
  saveCareer();
}
function loadCareer() {
  C = readSave() || C; // keep the one in memory if the browser blocks storage
  if (!C || !Array.isArray(C.board)) newCareer();
  else if (C.v !== 3) { C.v = 3; C.board = []; refillBoard(); saveCareer(); } // older saves: refresh the board with the new job mix
  C.owned ??= {};
  if (!Array.isArray(C.active?.job?.steps)) delete C.active;
  if (!C.playerId) { C.playerId = newPlayerId(); C.company = C.company || defaultCompany(); saveCareer(); }
}
function saveCareer() { try { localStorage.setItem(CAREER_KEY, JSON.stringify(C)); } catch (e) { /* storage unavailable */ } }

// ---------------------------------------------------------------- global leaderboard (Netlify Function at /api/leaderboard)
const LB_URL = '/api/leaderboard';
let lbData = null, lbStatus = 'idle'; // idle | loading | ok | offline
async function lbRequest(opts) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(LB_URL, { ...opts, signal: ctl.signal, headers: { 'content-type': 'application/json', 'x-player-id': C?.playerId || '' } });
    const ct = r.headers.get('content-type') || '';
    if (!r.ok || !ct.includes('json')) throw new Error('unavailable');
    const data = await r.json();
    if (!Array.isArray(data.entries)) throw new Error('bad data');
    lbData = data; lbStatus = 'ok';
  } catch (e) {
    if (lbStatus !== 'ok') lbStatus = 'offline';
  } finally { clearTimeout(t); }
  if (G.state === 'office' && officeTab === 'board' && !detailJob) renderOffice();
}
function loadLeaderboard() { if (lbStatus !== 'ok') lbStatus = 'loading'; return lbRequest({ method: 'GET' }); }
function submitScore() {
  if (!C?.playerId || !C.jobsDone) return Promise.resolve();
  return lbRequest({ method: 'POST', body: JSON.stringify({ id: C.playerId, name: C.company, profit: Math.round(C.earned), jobs: C.jobsDone }) });
}
const esc = (t) => String(t).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
function renderLeaderboard() {
  // a late reply re-renders this tab: don't throw away a name that's being typed
  const old = $('companyName'), typing = old && document.activeElement === old ? old.value : null;
  let list;
  if (lbStatus === 'loading' && !lbData) list = '<p class="muted">Loading the leaderboard…</p>';
  else if (lbStatus === 'offline' && !lbData) list = '<p class="muted">The leaderboard is offline here. It works on the game\'s website (the Netlify version).</p>';
  else if (!lbData.entries.length) list = '<p class="muted">No scores yet. Finish a job to be the first on the board!</p>';
  else {
    const inTop = lbData.entries.some((e) => e.me);
    list = `<ol class="lb-list">${lbData.entries.map((e, i) => `<li class="${e.me ? 'me' : ''}"><span class="rk">${i + 1}</span><span class="nm">${esc(e.name)}${e.me ? ' <i>(you)</i>' : ''}</span><span class="jb">${e.jobs} job${e.jobs === 1 ? '' : 's'}</span><span class="pf">${money(e.profit)}</span></li>`).join('')}</ol>
      <p class="muted">${lbData.total} compan${lbData.total === 1 ? 'y' : 'ies'} on the board${inTop || !C.jobsDone ? '' : ` · you: ${money(C.earned)} profit`}</p>`;
  }
  $('boardTab').innerHTML = `<div class="lb-head">GLOBAL LEADERBOARD · TOTAL PROFIT</div>
    <label class="lb-name">Your company name
      <span><input id="companyName" maxlength="24" value="${esc(C.company || '')}" /><button id="saveName" class="buy-btn">SAVE</button></span></label>
    <p class="muted left">Your total profit is posted after every job you finish.</p>
    ${list}
    <button id="lbRefresh" class="ghost-btn">REFRESH</button>`;
  if (typing !== null) { const n = $('companyName'); n.value = typing; n.focus(); }
  $('saveName').addEventListener('click', () => {
    const v = $('companyName').value.replace(/[<>]/g, '').trim().slice(0, 24);
    if (!v) return;
    C.company = v; saveCareer(); Sound.click();
    toast('Company name saved.', 'good', 1.6);
    if (C.jobsDone) submitScore(); else renderOffice();
  });
  $('companyName').addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') $('saveName').click(); });
  $('lbRefresh').addEventListener('click', () => { Sound.click(); loadLeaderboard(); renderOffice(); });
}

let officeTab = 'jobs', detailJob = null, plan = {};
function openOffice(tab = officeTab) {
  officeTab = tab; detailJob = null;
  G.state = 'office';
  show('title', false); show('results', false); show('hud', false); show('pause', false); show('card', false);
  show('office', true);
  renderOffice();
}
function stepChips(steps) {
  return steps.map((st) => `<span class="chip">${STAGE_LABEL_SHORT[st]}</span>`).join('');
}
const STAGE_LABEL_SHORT = ['Dig', 'Base', 'Pave', 'Roll', 'Seal', 'Stripe'];
function renderOffice() {
  $('cash').textContent = money(C.cash);
  $('officeSub').textContent = `Day ${C.day} · ${C.jobsDone} job${C.jobsDone === 1 ? '' : 's'} done · ${money(C.earned)} profit so far`;
  for (const b of document.querySelectorAll('#officeTabs button')) b.classList.toggle('on', b.dataset.tab === officeTab && !detailJob);
  const ownedAny = Object.keys(C.owned).length > 0;
  let msg = '';
  if (!ownedAny && C.jobsDone === 0 && officeTab === 'jobs') msg = `Welcome to the business! You have <b>${money(C.cash)}</b>. Buy a <b>Mk I sealcoat truck</b> (${money(tierPrice('sealer', 1))}) under Equipment, then take a <b>Seal coat</b> job. <b>Striping</b> is another cheap way to start. Bigger jobs are open too: rent the machines you don't own, and the rental comes out of the pay.`;
  $('officeMsg').innerHTML = msg;
  $('officeMsg').classList.toggle('hidden', !msg);
  show('jobsTab', officeTab === 'jobs' && !detailJob);
  show('garageTab', officeTab === 'garage' && !detailJob);
  show('boardTab', officeTab === 'board' && !detailJob);
  show('jobDetail', !!detailJob);
  if (detailJob) return renderJobDetail();
  if (officeTab === 'jobs') {
    $('jobsTab').innerHTML = C.board.map((j) => {
      const need = [...new Set(j.steps.map((st) => STAGE_MACHINE[st]))];
      const rent = need.filter((t) => !C.owned[t]).reduce((a, t) => a + rentCost(t, j), 0);
      return `<button class="job-card" data-id="${j.id}">
        <div class="jc-top"><b>${j.client}</b><span class="pay">${money(j.pay)}</span></div>
        <div class="jc-type">${j.type} · ${j.w} × ${j.d} m</div>
        <div class="chips">${stepChips(j.steps)}</div>
        <div class="jc-foot">${rent ? `Rentals needed: ${money(rent)} · est. profit ${money(j.pay - rent)}` : 'You own all the equipment for this job'}</div>
      </button>`;
    }).join('');
    for (const b of $('jobsTab').querySelectorAll('.job-card')) b.addEventListener('click', () => { detailJob = C.board.find((j) => j.id === Number(b.dataset.id)); plan = {}; Sound.click(); renderOffice(); });
  } else if (officeTab === 'board') {
    renderLeaderboard();
  } else {
    $('garageTab').innerHTML = Object.entries(MACHINES).map(([type, M0]) => {
      const t = C.owned[type] || 0;
      const next = t < 3 ? TIERS[t] : null;
      const cost = next ? upgradeCost(type, t) : 0;
      const stats = (T) => type === 'excavator' ? `${T.spd}× speed · ${T.cap}× bucket · ${T.dig} m bite` : type === 'striper' ? `${T.spd}× speed · ${T.cap}× paint` : `${T.spd}× speed · ${T.cap}× load · ${T.wid}× tool width`;
      return `<div class="gear-row">
        <div class="gear-info"><b>${M0.name}</b><span>${t ? `Owned: <em>${TIERS[t - 1].label}</em> · ${stats(TIERS[t - 1])}` : `Not owned · rent from ${money(rentCost(type, { w: 10, d: 6 }))} per job (more for big lots)`}</span>
        ${next ? `<span class="next">${next.label}: ${stats(next)}</span>` : '<span class="next">Top of the line</span>'}</div>
        <div class="gear-btns">
          ${next ? `<button class="buy-btn" data-buy="${type}" ${C.cash >= cost ? '' : 'disabled'}>${t ? 'UPGRADE' : 'BUY'} ${money(cost)}</button>` : ''}
          ${t ? `<button class="sell-btn" data-sell="${type}">SELL ${money(resale(type, t))}</button>` : ''}
        </div></div>`;
    }).join('') + '<p class="muted">Upgrades trade in your old machine at half its price. Higher tiers drive faster, carry more and cover more ground per pass.</p>';
    for (const b of $('garageTab').querySelectorAll('[data-buy]')) b.addEventListener('click', () => buyMachine(b.dataset.buy));
    for (const b of $('garageTab').querySelectorAll('[data-sell]')) b.addEventListener('click', () => confirmTap(b, 'TAP TO CONFIRM', () => sellMachine(b.dataset.sell)));
  }
}
function buyMachine(type) {
  const t = C.owned[type] || 0;
  if (t >= 3) return;
  const cost = upgradeCost(type, t);
  if (C.cash < cost) return;
  C.cash -= cost; C.owned[type] = t + 1;
  saveCareer(); Sound.chime([523, 784]);
  renderOffice();
}
function sellMachine(type) {
  C.cash += resale(type, C.owned[type]);
  delete C.owned[type];
  saveCareer(); Sound.click();
  renderOffice();
}
function renderJobDetail() {
  const j = detailJob;
  const need = [...new Set(j.steps.map((st) => STAGE_MACHINE[st]))];
  let rent = 0, ready = true;
  const rows = need.map((type) => {
    const t = C.owned[type];
    if (t) return `<div class="eq-row"><span><b>${MACHINES[type].name}</b><i>${MACHINES[type].what}</i></span><span class="owned">✓ Owned · ${TIERS[t - 1].label}</span></div>`;
    if (plan[type] === 'rent') rent += rentCost(type, j); else ready = false;
    const bc = tierPrice(type, 1);
    return `<div class="eq-row"><span><b>${MACHINES[type].name}</b><i>${MACHINES[type].what}</i></span><span class="eq-btns">
      <button class="${plan[type] === 'rent' ? 'on' : ''}" data-rent="${type}">RENT ${money(rentCost(type, j))}</button>
      <button data-buyj="${type}" ${C.cash >= bc ? '' : 'disabled'}>BUY ${money(bc)}</button></span></div>`;
  }).join('');
  $('jobDetail').innerHTML = `<button class="back-btn" id="jdBack">◀ Job board</button>
    <h3>${j.client}</h3>
    <div class="jc-type">${j.type} · ${j.w} × ${j.d} m lot</div>
    <p class="jd-blurb">${j.blurb}</p>
    <div class="chips">${stepChips(j.steps)}</div>
    <div class="eq-head">EQUIPMENT</div>${rows}
    <div class="jd-sum"><div><span>Contract</span><b>${money(j.pay)}</b></div><div><span>Rentals (taken out of the pay)</span><b>${rent ? '−' + money(rent) : '$0'}</b></div><div class="tot"><span>Profit at 80% quality</span><b>${money(j.pay - rent)}</b></div></div>
    <p class="muted">Great work earns up to 10% extra. A sloppy job loses up to 30%. Rentals are Mk I and get billed on the invoice. Bigger lots mean more rental days.</p>
    <button class="big-btn" id="jdStart" ${ready ? '' : 'disabled'}>${ready ? 'TAKE THE JOB' : 'RENT OR BUY THE EQUIPMENT'}</button>`;
  $('jdBack').addEventListener('click', () => { detailJob = null; renderOffice(); });
  for (const b of $('jobDetail').querySelectorAll('[data-rent]')) b.addEventListener('click', () => { const t = b.dataset.rent; plan[t] = plan[t] === 'rent' ? null : 'rent'; Sound.click(); renderJobDetail(); });
  for (const b of $('jobDetail').querySelectorAll('[data-buyj]')) b.addEventListener('click', () => { buyMachine(b.dataset.buyj); });
  $('jdStart').addEventListener('click', () => { if (ready) takeJob(j, need); });
}
// Remember the job at the start of every step, so a closed tab or a phone call doesn't wipe it.
function checkpoint(stepIdx) {
  let heat = 0;
  for (let c = 0; c < NC; c++) if (active[c]) heat += temp[c];
  C.active = { job: G.job, jobRent: G.jobRent, stepIdx, time: G.time, scores: G.scores, heat: heat / NA };
  saveCareer();
}
function resumeJob() {
  const a = C.active;
  G.job = a.job; G.jobRent = a.jobRent;
  startJob(a);
  toast('Picking up where you left off.', 'good', 2.6);
}
function takeJob(job, need) {
  G.job = { ...job, tiers: {}, rented: {} };
  let rent = 0;
  for (const t of need) {
    if (C.owned[t]) G.job.tiers[t] = C.owned[t];
    else { G.job.tiers[t] = 1; G.job.rented[t] = true; rent += rentCost(t, job); }
  }
  G.jobRent = rent; // billed on the invoice when the job is done
  saveCareer();
  show('office', false);
  Sound.init();
  startJob();
}
function abandonJob() {
  const fee = G.jobRent || 0;
  C.cash -= fee;
  C.earned -= fee; // it's a real loss, so it counts against total profit too
  delete C.active;
  resetJob();
  G.job = null; G.jobRent = 0;
  C.day++;
  saveCareer();
  openOffice('jobs');
  toast(fee ? `Job abandoned. You still owe ${money(fee)} in rentals.` : 'Job abandoned.', 'warn', 3);
}

// ---------------------------------------------------------------- reset / start
function resetJob() {
  stripes.clear();
  resetLot();
  for (const p of G.parked) { scene.remove(p.g); disposeTree(p.g); }
  G.parked = [];
  if (G.machine) { scene.remove(G.machine.g); disposeTree(G.machine.g); }
  G.machine = null;
  clearFinale();
  G.finale = null;
  G.time = 0; G.scores = {}; G.q = newGrade();
  haul.x = 2; haul.state = 'parked'; haul.load = 0; haul.count = 0;
}
function startJob(saved = null) {
  const job = G.job;
  applyLot(job.w, job.d);
  resetJob();
  // the lot arrives in the state left by the steps this job doesn't include
  const first = job.steps[0];
  for (let c = 0; c < NC; c++) {
    if (!active[c]) continue;
    for (let st = 0; st < first; st++) STAGES[st].fill(c);
    if (first > 3) { compQ[c] = 1; temp[c] = 0; aged[c] = 1; }
  }
  lotDirty = true;
  setClientSign(job.client);
  show('title', false); show('results', false); show('pause', false);
  G.stepIdx = 0;
  if (saved) {
    G.time = saved.time; G.scores = saved.scores ?? {}; G.stepIdx = saved.stepIdx;
    for (const st of job.steps.slice(0, saved.stepIdx)) {
      for (let c = 0; c < NC; c++) if (active[c]) { STAGES[st].fill(c); if (st === 2) temp[c] = saved.heat; }
      if (STAGES[st].key === 'stripe') { stripes.layOut(); stripes.finish(); }
      G.stage = st;
      parkMachine(spawnMachine(st));
      G.machine = null;
    }
    updateSupplies();
    if (G.stepIdx >= job.steps.length) { startFinale(); return; }
  }
  beginStage(job.steps[G.stepIdx]);
}
function pause(on) {
  if (on && G.state === 'play') { G.state = 'paused'; input.release(); show('pause', true); }
  else if (!on && G.state === 'paused') { G.state = 'play'; show('pause', false); }
}
function bestLine() {
  const saved = readSave() || C;
  $('bestLine').textContent = saved && (saved.jobsDone || saved.active) ? `Saved career: ${money(saved.cash)} cash · ${saved.jobsDone} job${saved.jobsDone === 1 ? '' : 's'} done${saved.active ? ` · in progress: ${saved.active.job.client}` : ''}` : '';
  $('startBtn').textContent = saved?.active ? 'RESUME JOB' : saved?.jobsDone ? 'CONTINUE CAREER' : 'START CAREER';
}

$('startBtn').addEventListener('click', () => { Sound.init(); loadCareer(); if (C.active) resumeJob(); else openOffice('jobs'); });
// two-tap confirm for anything that can't be undone; backs off by itself after a few seconds
function confirmTap(b, warning, run) {
  if (b.confirmTimer) { clearTimeout(b.confirmTimer); b.confirmTimer = 0; b.textContent = b.label; run(); return; }
  b.label = b.textContent; b.textContent = warning;
  b.confirmTimer = setTimeout(() => { b.confirmTimer = 0; b.textContent = b.label; }, 3500);
}
$('newCareerBtn').addEventListener('click', (e) => {
  const go = () => { Sound.init(); newCareer(); openOffice('jobs'); };
  if (readSave() || C) confirmTap(e.currentTarget, 'TAP AGAIN: THIS ERASES YOUR SAVE', go); else go();
});
for (const b of document.querySelectorAll('#officeTabs button')) b.addEventListener('click', () => { detailJob = null; officeTab = b.dataset.tab; Sound.click(); if (officeTab === 'board') loadLeaderboard(); renderOffice(); });
$('newDayBtn').addEventListener('click', () => { detailJob = null; C.day++; C.board = C.board.slice(0, 2); refillBoard(); saveCareer(); Sound.click(); renderOffice(); });
$('officeMenuBtn').addEventListener('click', () => { show('office', false); G.state = 'title'; bestLine(); show('title', true); });
$('cardGo').addEventListener('click', () => { Sound.init(); show('card', false); G.state = 'play'; snapCamera = true; });
$('menuBtn').addEventListener('click', () => pause(true));
$('resumeBtn').addEventListener('click', () => pause(false));
$('restartBtn').addEventListener('click', (e) => confirmTap(e.currentTarget, G.jobRent ? `TAP AGAIN: YOU OWE ${money(G.jobRent)} RENT` : 'TAP AGAIN TO ABANDON', () => { show('pause', false); abandonJob(); }));
$('againBtn').addEventListener('click', () => { resetJob(); G.job = null; C.day++; saveCareer(); openOffice('jobs'); });
$('titleBtn').addEventListener('click', () => { show('results', false); resetJob(); G.job = null; C.day++; saveCareer(); G.state = 'title'; show('hud', false); show('title', true); bestLine(); });
const SOUND_KEY = 'blacktop-sound';
function setSound(on) {
  Sound.on = on;
  $('soundBtn').textContent = `SOUND: ${on ? 'ON' : 'OFF'}`;
  try { localStorage.setItem(SOUND_KEY, on ? 'on' : 'off'); } catch (e) { /* storage unavailable */ }
}
try { if (localStorage.getItem(SOUND_KEY) === 'off') setSound(false); } catch (e) { /* storage unavailable */ }
$('soundBtn').addEventListener('click', () => setSound(!Sound.on));
$('fsBtn').addEventListener('click', () => {
  const el = document.documentElement;
  if (document.fullscreenElement) document.exitFullscreen?.();
  else { try { const r = (el.requestFullscreen || el.webkitRequestFullscreen)?.call(el); r?.catch?.(() => {}); } catch (e) { /* not allowed here */ } }
});
$('viewBtn').addEventListener('click', toggleView);
$('nextBtn').addEventListener('click', nextStage);
$('actionBtn').addEventListener('pointerdown', (e) => { e.preventDefault(); doAction(); });

// ---------------------------------------------------------------- main loop
let last = performance.now(), hudT = 0, progT = 0, mapT = 0, coolT = 0;

// If the device can't keep up, render fewer pixels. If that doesn't help (say the browser is
// capped at 30 fps to save power), put the resolution back and leave it alone.
const tune = { t: 0, n: 0, slow: 0, before: 0, off: false };
function tuneResolution(raw) {
  if (tune.off || raw > 0.25) return;
  tune.t += raw; tune.n++;
  if (tune.t < 1.5) return;
  const ms = (tune.t / tune.n) * 1000;
  tune.t = tune.n = 0;
  if (tune.before) {
    if (ms > tune.before * 0.92) { resScale = Math.min(1, resScale / 0.8); tune.off = true; resize(); return; }
    tune.before = 0;
  }
  tune.slow = ms > 21 ? tune.slow + 1 : 0;
  if (tune.slow < 2) return;
  if (resScale < 0.55) { tune.off = true; return; }
  tune.slow = 0; tune.before = ms;
  resScale *= 0.8;
  resize();
}

function frame(now) {
  requestAnimationFrame(frame);
  const raw = Math.max(0, (now - last) / 1000);
  const dt = Math.min(0.15, raw);
  last = now;
  G.frame++;
  const secs = now / 1000;
  readInput();

  if (G.state === 'play') {
    G.time += dt;
    if (!G.reached) G.q.t += dt;
    const m = G.machine;
    // small fixed-size steps, so a slow frame doesn't slow the game down or skip over ground
    const steps = Math.max(1, Math.ceil(dt / 0.034)), h = dt / steps;
    let work = 0;
    for (let i = 0; i < steps && dt > 0; i++) {
      driveMachine(m, h, input.x, input.y, m.type === 'excavator' && !!m.anim);
      work = workMachine(m, h, secs);
      updateHaul(h);
    }
    tuneResolution(raw);
    updateMarker(m);
    progT += dt;
    if (progT > 0.25) {
      if (G.stage >= 2) coolMat(progT);
      coolT += progT;
      if (coolT > 1 && (G.stage === 2 || G.stage === 3)) { lotDirty = true; coolT = 0; } // the mat fades slowly
      progT = 0;
      const was = G.progress;
      G.progress = computeProgress();
      if (was <= SHOW_MISSED && G.progress > SHOW_MISSED && G.progress < DONE_AT) toast('Almost done. Spots still to do flash orange on the map.', '', 3);
      if (!G.reached && G.progress >= DONE_AT) {
        // close enough: finish the last few cells and move on automatically
        G.reached = true;
        const st = STAGES[G.stage];
        const sc = G.scores[G.stage] = stepScore(G.stage);
        completeStep(st);
        G.progress = 1;
        lotDirty = true;
        Sound.chime();
        toast(`Step done · quality ${Math.round(sc.total * 100)}%${sc.total >= 0.9 ? ' · great work!' : ''}`, 'good', 2.2);
        G.autoNext = 1.8;
      }
    }
    if (G.autoNext > 0) { G.autoNext -= dt; if (G.autoNext <= 0) { G.autoNext = 0; nextStage(); } }
    hudT += dt;
    if (G.state === 'play' && hudT > 0.1) { updateHUD(); hudT = 0; }
    Sound.update(Math.abs(m.v) / m.maxV, work, m.v < -0.15, secs);
  } else {
    Sound.update(0, 0, false, secs, G.state === 'card' ? 0.6 : 0);
    marker.visible = G.state === 'card' && !!G.machine;
    if (G.state === 'card' && G.machine) updateMarker(G.machine);
    if (G.state === 'card' && G.machine) updateHaul(0);
  }
  if (G.state === 'finale' || G.state === 'results') { if (G.finale) updateFinale(dt); }

  // beacons spin/pulse
  M.beacon.emissiveIntensity = 0.6 + Math.max(0, Math.sin(secs * 9)) * 2.2;

  if (toastTimer > 0) { toastTimer -= dt; if (toastTimer <= 0) $('toast').classList.remove('show'); }
  if (lotDirty) rebuildLot();
  // lot gets a bit glossier as it's sealed
  lotMat.roughness = G.stage >= 4 || (G.job && G.job.steps[0] === 4) || G.state === 'finale' || G.state === 'results' ? 0.7 : 0.95;
  particles.update(dt);
  updateCamera(dt, now);
  mapT += dt;
  if (mapT > 0.15 && (G.state === 'play' || G.state === 'card')) { drawMinimap(); mapT = 0; }
  if (G.state !== 'paused' || G.frame % 10 === 0) renderer.render(scene, camera); // nothing moves while paused
}

// ---------------------------------------------------------------- boot
addEventListener('resize', resize);
resize();
applyLot(17, 10);
resetLot();
rebuildLot();
updateSupplies();
haul.g.position.set(haul.x, 0, haul.z); haul.g.rotation.y = haul.h;
G.state = 'title';
bestLine();
$('loading').classList.add('hidden');
requestAnimationFrame(frame);

// debug hook for automated testing
window.__game = { get C() { return C; }, active, takeJob, openOffice, G, STAGES, cut, base, asph, passes, seal, renderer, scene, Sound, stripes, nextStage, doAction, toggleView, input, haul };
