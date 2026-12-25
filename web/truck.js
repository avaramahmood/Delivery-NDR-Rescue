// The painted truck: procedural geometry and canvas-painted panels, no downloaded models.
// landing.js loads this lazily, then drives it with setProgress(0..4), one unit per story section.
import * as THREE from '/vendor/three.module.min.js';

const C = { teal: '#0b5d5e', teal2: '#0f7b7a', gold: '#f5b700', pink: '#d6246e', green: '#2e9e4f', red: '#e0442b', ink: '#2a1b3d', cream: '#fff6df' };
const lerp = (a, b, t) => a + (b - a) * t;
const ease = (t) => t * t * (3 - 2 * t);
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));

// ------------------------------------------------------------------ painted textures
function canvas(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
function flower(g, x, y, r, petal, core) {
  g.fillStyle = petal;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    g.beginPath(); g.ellipse(x + Math.cos(a) * r * 0.62, y + Math.sin(a) * r * 0.62, r * 0.42, r * 0.24, a, 0, Math.PI * 2); g.fill();
  }
  g.fillStyle = core; g.beginPath(); g.arc(x, y, r * 0.3, 0, Math.PI * 2); g.fill();
}
function frame(g, w, h, bands) {
  let i = 0;
  for (const [color, t] of bands) { g.strokeStyle = color; g.lineWidth = t; g.strokeRect(i + t / 2, i + t / 2, w - 2 * i - t, h - 2 * i - t); i += t; }
  return i;
}
function zigzag(g, x, y, w, step, h, colors) {
  for (let i = 0; i * step < w; i++) { g.fillStyle = colors[i % colors.length]; g.beginPath(); g.moveTo(x + i * step, y); g.lineTo(x + (i + 1) * step, y); g.lineTo(x + (i + 0.5) * step, y + h); g.fill(); }
}
function lettering(g, text, x, y, size, fill, shadow, max) {
  g.font = `400 ${size}px Bungee, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = shadow; g.fillText(text, x + size * 0.07, y + size * 0.07, max);
  g.fillStyle = fill; g.fillText(text, x, y, max);
}
const FESTIVE = [C.pink, C.teal2, C.green, C.red];

const tailgateArt = () => canvas(1280, 640, (g, w, h) => {
  g.fillStyle = C.gold; g.fillRect(0, 0, w, h);
  frame(g, w, h, [[C.ink, 10], [C.pink, 26], [C.cream, 8], [C.teal, 18]]);
  zigzag(g, 62, 62, w - 124, 44, 30, FESTIVE);
  for (const x of [150, w - 150]) { flower(g, x, 320, 74, C.pink, C.cream); flower(g, x, 320, 36, C.teal, C.gold); flower(g, x, 200, 28, C.red, C.cream); flower(g, x, 440, 28, C.green, C.cream); }
  lettering(g, 'HORN OK', w / 2, 210, 142, C.ink, C.pink, 760);
  lettering(g, 'PLEASE', w / 2, 352, 128, C.teal, C.ink, 700);
  g.fillStyle = C.ink; g.beginPath(); g.roundRect(w / 2 - 330, 448, 660, 82, 14); g.fill();
  lettering(g, 'REPLY STOP, WE STOP', w / 2, 491, 46, C.gold, '#0000', 600);
});
const sideArt = () => canvas(2048, 768, (g, w, h) => {
  g.fillStyle = C.teal; g.fillRect(0, 0, w, h);
  frame(g, w, h, [[C.ink, 10], [C.gold, 22], [C.pink, 12]]);
  const n = 5, pw = (w - 120) / n;
  for (let i = 0; i < n; i++) {
    const x = 60 + i * pw, cx = x + pw / 2, col = [C.pink, C.gold, C.red, C.gold, C.pink][i];
    g.fillStyle = [C.gold, C.pink, C.cream, C.pink, C.gold][i]; g.beginPath(); g.roundRect(x + 14, 78, pw - 28, h - 156, 26); g.fill();
    g.fillStyle = C.teal; g.beginPath(); g.moveTo(cx, 120); g.lineTo(x + pw - 46, h / 2); g.lineTo(cx, h - 120); g.lineTo(x + 46, h / 2); g.fill();
    flower(g, cx, h / 2, 96, col, C.cream); flower(g, cx, h / 2, 46, C.ink, C.gold);
    for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) flower(g, cx + dx * (pw / 2 - 58), h / 2 + dy * (h / 2 - 130), 26, C.green, C.gold);
  }
  zigzag(g, 48, 46, w - 96, 40, 26, FESTIVE);
});
const crownArt = () => canvas(1280, 256, (g, w, h) => {
  g.fillStyle = C.pink; g.fillRect(0, 0, w, h); frame(g, w, h, [[C.ink, 8], [C.gold, 18]]);
  lettering(g, 'DELLIVERY', w / 2, h / 2 + 6, 150, C.gold, C.ink, 860);
  flower(g, 130, h / 2, 70, C.gold, C.teal); flower(g, w - 130, h / 2, 70, C.gold, C.teal);
});
const boxArt = (stamp) => canvas(512, 512, (g, w, h) => {
  g.fillStyle = '#c98f55'; g.fillRect(0, 0, w, h);
  g.fillStyle = '#0000000a'; for (let i = 0; i < 60; i++) g.fillRect(0, i * 9, w, 3);
  g.fillStyle = C.gold; g.fillRect(w / 2 - 44, 0, 88, h);
  g.fillStyle = C.cream; g.fillRect(56, 270, 220, 160); g.fillStyle = C.ink; for (let i = 0; i < 24; i++) g.fillRect(74 + i * 7.6, 292, (i * 7) % 5 + 1.5, 62);
  g.font = '600 26px Hind, sans-serif'; g.fillText('COD ₹999', 76, 396);
  if (stamp) { g.save(); g.translate(330, 150); g.rotate(-0.22); g.strokeStyle = g.fillStyle = stamp[1]; g.lineWidth = 10; g.strokeRect(-140, -52, 280, 104); g.font = '400 50px Bungee'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(stamp[0], 0, 4, 256); g.restore(); }
});
const chipArt = (text, bg, fg) => canvas(512, 256, (g, w, h) => {
  g.fillStyle = bg; g.beginPath(); g.roundRect(14, 14, w - 28, h - 74, 54); g.fill(); g.beginPath(); g.moveTo(96, h - 70); g.lineTo(70, h - 14); g.lineTo(176, h - 70); g.fill();
  g.fillStyle = fg; g.font = '700 82px Hind, "Hind Madurai", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, w / 2, 106, w - 90);
});
const stoneArt = () => canvas(256, 384, (g, w, h) => {
  g.fillStyle = '#f7f3ea'; g.fillRect(0, 0, w, h); g.fillStyle = C.gold; g.fillRect(0, 0, w, 130);
  g.fillStyle = C.ink; g.textAlign = 'center'; g.font = '700 54px Hind'; g.fillText('घर', w / 2, 86); g.font = '700 46px Hind'; g.fillText('HOME', w / 2, 212); g.font = '400 66px Bungee'; g.fillText('2 KM', w / 2, 300);
});

// ------------------------------------------------------------------ scene
export async function createTruck(host, { lite = false, still = false } = {}) {
  await Promise.all(['400 40px Bungee', '700 40px Hind', '700 40px "Hind Madurai"'].map((f) => document.fonts.load(f, 'Aஅघ').catch(() => null)));
  const renderer = new THREE.WebGLRenderer({ antialias: !lite, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, lite ? 1.4 : 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.shadowMap.enabled = !lite;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.setAttribute('aria-hidden', 'true');
  host.append(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog('#3a2350', 14, 46);
  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 120);

  scene.add(new THREE.HemisphereLight('#ffd9a0', '#2b2148', 1.5));
  const sun = new THREE.DirectionalLight('#ffe2b0', 3.1);
  sun.position.set(5, 8, 9); sun.castShadow = !lite;
  sun.shadow.mapSize.set(1024, 1024); sun.shadow.radius = 6; sun.shadow.bias = -0.0006;
  Object.assign(sun.shadow.camera, { left: -7, right: 7, top: 7, bottom: -5, near: 1, far: 30 });
  scene.add(sun);
  const rim = new THREE.DirectionalLight('#ff5fa2', 1.7); rim.position.set(-7, 4, -5); scene.add(rim);
  const mood = new THREE.PointLight(C.red, 0, 7, 1.6); scene.add(mood);

  const paint = (o) => new THREE.MeshPhysicalMaterial({ roughness: 0.38, metalness: 0.05, clearcoat: lite ? 0 : 0.7, clearcoatRoughness: 0.25, ...o });
  const chrome = new THREE.MeshStandardMaterial({ color: '#d9dde4', roughness: 0.22, metalness: 0.85 });
  const dark = new THREE.MeshStandardMaterial({ color: '#1d1526', roughness: 0.85 });
  const mesh = (geo, mat, x = 0, y = 0, z = 0, parent) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = m.receiveShadow = true; parent?.add(m); return m; };
  const box = (w, h, d, mat, x, y, z, parent) => mesh(new THREE.BoxGeometry(w, h, d), mat, x, y, z, parent);

  // road, verge and sun
  const ground = mesh(new THREE.PlaneGeometry(160, 160), new THREE.MeshStandardMaterial({ color: '#4b2f55', roughness: 1 })); ground.rotation.x = -Math.PI / 2; ground.position.y = -0.02; scene.add(ground);
  const road = mesh(new THREE.PlaneGeometry(6.4, 160), new THREE.MeshStandardMaterial({ color: '#2b2138', roughness: 0.95 })); road.rotation.x = -Math.PI / 2; scene.add(road);
  const dashes = new THREE.Group(); scene.add(dashes);
  for (let i = -20; i < 12; i++) { const d = mesh(new THREE.PlaneGeometry(0.14, 1.5), new THREE.MeshBasicMaterial({ color: '#f3d98a' }), 2.35, 0.01, i * 3.4, dashes); d.rotation.x = -Math.PI / 2; d.castShadow = false; }
  const disc = new THREE.Mesh(new THREE.CircleGeometry(9, 48), new THREE.MeshBasicMaterial({ color: '#ffb52e', fog: false })); disc.position.set(3, 4.6, -52); scene.add(disc);
  const glow = canvas(256, 256, (g) => { const r = g.createRadialGradient(128, 128, 30, 128, 128, 128); r.addColorStop(0, '#ff9a5ccc'); r.addColorStop(0.55, '#ff5f7a44'); r.addColorStop(1, '#ff5f7a00'); g.fillStyle = r; g.fillRect(0, 0, 256, 256); });
  const halo = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshBasicMaterial({ map: glow, transparent: true, depthWrite: false, fog: false })); halo.position.set(3, 4.6, -53); scene.add(halo);
  const stone = box(0.62, 0.95, 0.24, new THREE.MeshStandardMaterial({ map: stoneArt(), roughness: 0.9 }), 3.9, 0.47, -2.6, scene); stone.rotation.y = -0.3;

  // truck
  const truck = new THREE.Group(); scene.add(truck);
  const body = new THREE.Group(); body.position.y = 1.02; truck.add(body);
  const W = 2.5, H = 1.95, Z = 4.7, side = sideArt();
  box(W + 0.1, 0.18, Z + 0.1, paint({ color: C.pink }), 0, 0, 0, body);
  box(W - 0.1, 0.05, Z - 0.1, new THREE.MeshStandardMaterial({ color: '#8a5a34', roughness: 0.9 }), 0, 0.12, 0, body);
  for (const s of [-1, 1]) {
    box(0.09, H, Z, [paint({ map: side }), paint({ map: side }), paint({ color: C.gold }), dark, paint({ color: C.gold }), paint({ color: C.gold })], s * (W / 2), 0.1 + H / 2, 0, body);
    for (let i = 0; i < 6; i++) box(0.12, H + 0.1, 0.1, paint({ color: C.gold }), s * (W / 2 + 0.03), 0.1 + H / 2, -Z / 2 + 0.05 + (i * (Z - 0.1)) / 5, body);
  }
  box(W, H, 0.09, paint({ color: C.teal2 }), 0, 0.1 + H / 2, -Z / 2, body);
  const crown = box(W + 0.3, 0.52, 0.14, [paint({ color: C.gold }), paint({ color: C.gold }), paint({ color: C.gold }), paint({ color: C.gold }), paint({ map: crownArt() }), paint({ color: C.pink })], 0, H + 0.36, Z / 2, body);
  for (let i = 0; i < 9; i++) mesh(new THREE.ConeGeometry(0.07, 0.2, 6), paint({ color: FESTIVE[i % 4] }), -1.2 + i * 0.3, H + 0.72, Z / 2, body);
  const hinge = new THREE.Group(); hinge.position.set(0, 0.1, Z / 2 + 0.02); body.add(hinge);
  const gate = box(W, 1.34, 0.09, [paint({ color: C.gold }), paint({ color: C.gold }), paint({ color: C.gold }), paint({ color: C.gold }), paint({ map: tailgateArt() }), paint({ color: C.teal })], 0, 0.67, 0, hinge);
  for (const x of [-0.8, 0, 0.8]) mesh(new THREE.TorusGeometry(0.06, 0.018, 8, 16), chrome, x, 1.34, 0.07, hinge);

  // tassels, bumper, lights, mudflaps
  const tassels = [];
  for (let i = 0; i < 7; i++) { const t = new THREE.Group(); t.position.set(-1.14 + i * 0.38, -0.1, Z / 2 + 0.1); mesh(new THREE.ConeGeometry(0.05, 0.34, 6), paint({ color: FESTIVE[i % 4] }), 0, -0.2, 0, t); mesh(new THREE.SphereGeometry(0.045, 8, 8), paint({ color: C.gold }), 0, -0.02, 0, t); body.add(t); tassels.push(t); }
  box(W + 0.2, 0.16, 0.16, chrome, 0, -0.42, Z / 2 + 0.05, body);
  const lampMat = new THREE.MeshStandardMaterial({ color: '#ff3b2f', emissive: '#ff2a1a', emissiveIntensity: 1.3 });
  const lamps = [-1.08, 1.08].map((x) => { mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.05, 20), lampMat, x, -0.24, Z / 2 + 0.1, body).rotation.x = Math.PI / 2; const l = new THREE.PointLight('#ff3b2f', 1.2, 3); l.position.set(x, 0.8, Z / 2 + 0.6); truck.add(l); return l; });

  // cab
  const cab = new THREE.Group(); cab.position.set(0, 0.9, -Z / 2 - 0.95); truck.add(cab);
  box(2.36, 1.1, 1.5, paint({ color: C.red }), 0, 0.42, 0, cab); box(2.26, 0.86, 1.3, paint({ color: C.gold }), 0, 1.38, 0.06, cab);
  const glass = new THREE.MeshPhysicalMaterial({ color: '#16323c', roughness: 0.08, metalness: 0.4, clearcoat: 1 });
  for (const s of [-1, 1]) { box(0.04, 0.54, 0.8, glass, s * 1.14, 1.4, 0.0, cab); box(0.06, 0.3, 1.52, paint({ color: C.gold }), s * 1.18, 0.5, 0, cab); box(0.2, 0.3, 0.05, chrome, s * 1.3, 1.5, -0.52, cab); }
  box(2.0, 0.56, 0.04, glass, 0, 1.4, -0.6, cab); box(2.5, 0.36, 1.1, paint({ color: C.pink }), 0, 1.98, 0.1, cab);

  const wheels = [];
  const tyre = new THREE.CylinderGeometry(0.52, 0.52, 0.36, lite ? 18 : 30), hub = new THREE.CylinderGeometry(0.24, 0.24, 0.38, 14);
  for (const z of [-3.2, 0.85, 1.95]) for (const s of [-1, 1]) { const w = new THREE.Group(); w.position.set(s * 1.08, 0.52, z); const a = mesh(tyre, dark, 0, 0, 0, w), b = mesh(hub, paint({ color: C.gold }), 0, 0, 0, w); a.rotation.z = b.rotation.z = Math.PI / 2; for (let i = 0; i < 4; i++) { const n = mesh(new THREE.SphereGeometry(0.035, 6, 6), chrome, s * 0.2, Math.sin(i * 1.57) * 0.13, Math.cos(i * 1.57) * 0.13, w); n.castShadow = false; } truck.add(w); wheels.push(w); }

  // cargo and the hero parcel
  const plain = new THREE.MeshStandardMaterial({ map: boxArt(), roughness: 0.85 });
  for (const [x, y, z, s] of [[-0.75, 0.5, 1.1, 0.72], [0.72, 0.46, 0.9, 0.64], [-0.1, 0.44, 0.0, 0.6], [-0.72, 1.14, 1.0, 0.56], [0.7, 1.02, 0.8, 0.48]]) { const b = box(s, s, s, plain, x, y, z, body); b.rotation.y = x * 0.3; }
  const looks = { plain: plain.map, fail: boxArt(['NO ONE HOME', C.red]), ok: boxArt(['RESCUED', C.green]) };
  const parcel = new THREE.Group(); scene.add(parcel);
  const parcelMat = new THREE.MeshStandardMaterial({ map: looks.plain, roughness: 0.8 });
  const parcelBox = box(0.86, 0.86, 0.86, parcelMat, 0, 0, 0, parcel);

  const chips = [['कल शाम?', C.gold, C.ink], ['Kal aa jao', C.pink, '#fff'], ['நாளை மாலை', C.teal2, '#fff'], ['Tomorrow, 6 pm', C.cream, C.ink]].map(([t, b, f], i) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.75), new THREE.MeshBasicMaterial({ map: chipArt(t, b, f), transparent: true, opacity: 0, depthWrite: false, fog: false })); m.userData.at = [[-0.92, 0.98], [0.98, 1.06], [-1.0, 0.3], [1.04, 0.22]][i]; scene.add(m); return m;
  });

  // ------------------------------------------------------------------ story keyframes, one per section
  const K = [
    { cam: [2.6, 2.2, 9.6], look: [0, 1.55, 0.6], turn: -0.52, gate: 0, par: [0.25, 1.62, 1.75], spin: 0, chip: 0, mood: 0, tz: 0, look2: 'plain' },
    { cam: [1.6, 1.15, 8.6], look: [0.1, 0.95, 2.6], turn: -0.2, gate: 1, par: [0.35, 0.46, 4.7], spin: 0.55, chip: 0, mood: 9, tz: 0, look2: 'fail' },
    { cam: [0.4, 2.0, 10.2], look: [0, 1.95, 3.4], turn: 0.12, gate: 1, par: [0.1, 1.75, 4.5], spin: 3.6, chip: 1, mood: 3, tz: 0, look2: 'fail' },
    { cam: [-2.6, 2.4, 11.2], look: [-0.35, 1.6, 0.8], turn: 0.3, gate: 0.02, par: [0.1, 1.62, 1.8], spin: 6.28, chip: 0, mood: 5, tz: 0, look2: 'ok' },
    { cam: [0.6, 2.1, 10.5], look: [0.3, 2.3, -4], turn: 0, gate: 0, par: [0.1, 1.62, 1.8], spin: 6.28, chip: 0, mood: 0, tz: -17, look2: 'ok' },
  ];
  let target = 0, p = 0, mx = 0, my = 0, px = 0, py = 0, honkAt = -9, raf = 0, visible = true, spinWheel = 0, lastTz = 0;
  const cam = new THREE.Vector3(), look = new THREE.Vector3();
  const red = new THREE.Color(C.red), green = new THREE.Color(C.green), gold = new THREE.Color(C.gold);

  function size() {
    const w = host.clientWidth, h = host.clientHeight; if (!w || !h) return;
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.fov = w / h < 0.8 ? 60 : w < 900 ? 46 : 34;
    // the story text sits left on wide screens and below on phones: slide the view so the truck stays clear of it
    if (w >= 900) camera.setViewOffset(w, h, -w * 0.21, 0, w, h); else camera.setViewOffset(w, h, 0, h * 0.23, w, h);
    camera.updateProjectionMatrix();
  }
  function draw(now) {
    const t = now / 1000;
    p = still ? target : lerp(p, target, 0.085); px = lerp(px, mx, 0.05); py = lerp(py, my, 0.05);
    const i = Math.min(K.length - 2, Math.floor(p)), f = ease(clamp(p - i)), a = K[i], b = K[i + 1], L = (k) => lerp(a[k], b[k], f), V = (k) => a[k].map((v, n) => lerp(v, b[k][n], f));
    const honk = Math.max(0, 1 - (t - honkAt) / 0.7), idle = still ? 0 : Math.sin(t * 9) * 0.004;
    cam.set(...V('cam')); cam.x += px * 0.7; cam.y += -py * 0.35; look.set(...V('look')); camera.position.copy(cam); camera.lookAt(look);
    truck.rotation.y = L('turn') + px * 0.06; truck.position.z = L('tz'); body.position.y = 1.02 + idle + Math.sin(honk * 22) * honk * 0.035; cab.rotation.x = Math.sin(honk * 20) * honk * 0.012;
    spinWheel += (lastTz - truck.position.z) * 1.9; lastTz = truck.position.z; for (const w of wheels) w.rotation.x = -spinWheel;
    hinge.rotation.x = L('gate') * 1.95; tassels.forEach((s, n) => { s.rotation.x = still ? 0 : Math.sin(t * 2.1 + n) * 0.09 + honk * 0.4; s.rotation.z = Math.sin(t * 1.6 + n * 0.8) * 0.06; });
    // the parcel arcs between truck and door; inside the truck it rides along
    const q = V('par'), inside = lerp(i === 0 || i === 3 ? 1 : 0, i === 2 || i === 3 ? 1 : 0, f) * truck.rotation.y; { const [x, , z] = q; q[0] = x * Math.cos(inside) + z * Math.sin(inside); q[2] = z * Math.cos(inside) - x * Math.sin(inside); } const arc = Math.sin(clamp(p - i) * Math.PI); const lift = i === 0 ? 0.9 : i === 2 ? 1.1 : 0;
    parcel.position.set(q[0], q[1] + arc * lift + (L('chip') > 0.4 && !still ? Math.sin(t * 1.4) * 0.07 : 0), q[2] + truck.position.z); parcel.rotation.y = L('spin') + truck.rotation.y; parcelBox.rotation.x = arc * lift * 0.5;
    const skin = looks[(f < 0.5 ? a : b).look2]; if (parcelMat.map !== skin) { parcelMat.map = skin; parcelMat.needsUpdate = true; }
    mood.intensity = L('mood'); mood.color.copy(p < 1.5 ? red : p < 2.5 ? gold : green); mood.position.set(parcel.position.x + 0.6, parcel.position.y + 0.9, parcel.position.z + 1.1);
    chips.forEach((m, n) => { const o = clamp(L('chip') * 1.6 - n * 0.14), [ox, oy] = m.userData.at; m.material.opacity = o; m.visible = o > 0.01; m.position.set(parcel.position.x + ox * (0.6 + o * 0.4), parcel.position.y + oy + (still ? 0 : Math.sin(t * 1.3 + n * 1.7) * 0.05), parcel.position.z + 0.55); m.quaternion.copy(camera.quaternion); m.scale.setScalar(0.42 + o * 0.14); });
    lampMat.emissiveIntensity = 1.3 + honk * 7; for (const l of lamps) l.intensity = 1.2 + honk * 14;
    renderer.render(scene, camera);
  }
  const loop = (now) => { raf = requestAnimationFrame(loop); if (visible && !document.hidden) draw(now); };

  const ray = new THREE.Raycaster(), pt = new THREE.Vector2();
  const over = (e) => { const r = host.getBoundingClientRect(); pt.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1); ray.setFromCamera(pt, camera); return ray.intersectObject(truck, true).length > 0; };
  new ResizeObserver(() => { size(); if (still) draw(0); }).observe(host);
  size(); draw(performance.now()); if (!still) raf = requestAnimationFrame(loop);

  return {
    setProgress(v) { target = clamp(v, 0, K.length - 1); if (still) draw(0); },
    pointer(x, y) { mx = x; my = y; },
    hit: over,
    honk() { honkAt = performance.now() / 1000; if (still) draw(performance.now()); },
    setVisible(v) { visible = v; },
    destroy() { cancelAnimationFrame(raf); renderer.dispose(); renderer.domElement.remove(); },
  };
}
