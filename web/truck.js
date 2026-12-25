// The delivery truck: procedural bodywork, livery and printed labels in a photo studio, no downloaded models.
// landing.js loads this lazily, then drives it with setProgress(0..4), one unit per story section.
import * as THREE from '/vendor/three.module.min.js';

const lerp = (a, b, t) => a + (b - a) * t;
const ease = (t) => t * t * (3 - 2 * t);
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const SANS = '"Hanken Grotesk", Hind, "Hind Madurai", sans-serif';

function canvas(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
}
const decal = (text, size, color = '#fff', w = 1024, h = 256, spacing = '-6px') => canvas(w, h, (g) => { g.font = `800 ${size}px ${SANS}`; g.letterSpacing = spacing; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = color; g.fillText(text, w / 2, h / 2 + size * 0.04); });
const INK = '#0b0c0e', BLUE = '#2f6bff';
const line = (g, pts, color, w, glow = 0) => { g.save(); g.shadowColor = '#2f6bff'; g.shadowBlur = glow; g.strokeStyle = color; g.lineWidth = w; g.lineJoin = g.lineCap = 'round'; g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke(); g.restore(); };
const rnd = (n) => { const v = Math.sin(n * 127.1) * 43758.5453; return v - Math.floor(v); };
const text = (g, t, x, y, size, weight = 600, color = INK, align = 'left', max) => { g.font = `${weight} ${size}px ${SANS}`; g.fillStyle = color; g.textAlign = align; g.textBaseline = 'alphabetic'; g.fillText(t, x, y, max); };

// cardboard: fibres and faint corrugation, so it reads as board rather than a plain colour
function board(g, w, h) {
  g.fillStyle = '#c9a274'; g.fillRect(0, 0, w, h);
  for (let y = 0; y < h; y += 9) { g.fillStyle = y % 18 ? 'rgba(95,62,28,.045)' : 'rgba(255,240,214,.06)'; g.fillRect(0, y, w, 4); }
  for (let i = 0; i < 900; i++) { g.fillStyle = rnd(i) > 0.5 ? 'rgba(88,56,24,.10)' : 'rgba(255,238,208,.14)'; g.fillRect(rnd(i + 0.3) * w, rnd(i + 0.7) * h, 5 + rnd(i + 0.1) * 22, 1.5); }
}
function barcode(g, x, y, w, h) { g.fillStyle = INK; let i = 0, at = x; while (at < x + w) { const b = 2 + Math.floor(rnd(i) * 4) * 2; g.fillRect(at, y, Math.min(b, x + w - at), h); at += b + 3 + Math.floor(rnd(i + 0.5) * 3) * 2; i++; } }
function matrix(g, x, y, size) { const n = 21, c = size / n; g.fillStyle = INK; const eye = (a, b) => { g.fillRect(x + a * c, y + b * c, 7 * c, 7 * c); g.fillStyle = '#fff'; g.fillRect(x + (a + 1) * c, y + (b + 1) * c, 5 * c, 5 * c); g.fillStyle = INK; g.fillRect(x + (a + 2) * c, y + (b + 2) * c, 3 * c, 3 * c); }; for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (!((i < 8 && j < 8) || (i > 12 && j < 8) || (i < 8 && j > 12)) && rnd(i * 31 + j) > 0.52) g.fillRect(x + i * c, y + j * c, c + 0.5, c + 0.5); eye(0, 0); eye(14, 0); eye(0, 14); }
// a thermal shipping label, laid out the way a sorting hub needs it
function label(g, x, y) {
  g.save(); g.translate(x, y); g.shadowColor = 'rgba(50,30,8,.35)'; g.shadowBlur = 14; g.shadowOffsetY = 5; g.fillStyle = '#fdfdfb'; g.fillRect(0, 0, 620, 760); g.shadowColor = 'transparent';
  text(g, 'dellivery', 32, 70, 52, 800, INK); text(g, 'Surface', 588, 66, 30, 600, INK, 'right'); g.fillStyle = INK; g.fillRect(0, 96, 620, 4);
  text(g, 'BOM 04', 30, 200, 104, 800); text(g, 'Andheri East', 32, 246, 32, 600); matrix(g, 442, 118, 146); g.fillRect(0, 280, 620, 4);
  text(g, 'Deliver to', 32, 324, 24, 500, '#56617a'); text(g, 'Flat 402, Sai Residency', 32, 364, 34, 700); text(g, 'Mumbai 400069', 32, 406, 34, 600); g.fillStyle = INK; g.fillRect(0, 436, 620, 4);
  g.fillRect(0, 436, 620, 104); text(g, 'Collect cash', 32, 502, 38, 600, '#fff'); text(g, '₹999', 588, 510, 64, 800, '#fff', 'right');
  barcode(g, 32, 566, 556, 124); text(g, 'DLV 8411 0568', 310, 734, 32, 600, INK, 'center'); g.restore();
}
// the slip a courier sticks on after an attempt
function slip(g, x, y, ok) {
  g.save(); g.translate(x, y); g.rotate(ok ? -0.035 : 0.05); g.shadowColor = 'rgba(50,30,8,.4)'; g.shadowBlur = 18; g.shadowOffsetY = 7; g.fillStyle = ok ? '#e2f4ea' : '#ffd766'; g.fillRect(0, 0, 500, 560); g.shadowColor = 'transparent';
  text(g, ok ? 'New delivery slot' : 'We missed you', 30, 74, 52, 800); g.fillStyle = INK; g.fillRect(30, 98, 440, 4);
  (ok ? [['Tomorrow, evening', 1], ['Address checked', 1], ['Cash ready', 1]] : [['Nobody home', 1], ['Address not found', 0], ['Cash not ready', 0]]).forEach(([t, on], i) => { const yy = 142 + i * 82; g.strokeStyle = INK; g.lineWidth = 4; g.strokeRect(32, yy, 44, 44); if (on) line(g, [[38, yy + 20], [52, yy + 38], [86, yy - 10]], ok ? '#0a7a45' : '#c3271b', 9); text(g, t, 100, yy + 38, 42, on ? 700 : 500, on ? INK : '#6d5a1f'); });
  g.fillStyle = INK; g.fillRect(30, 400, 440, 2); text(g, ok ? 'Customer said yes' : 'Attempt 1', 30, 454, 36, 600); line(g, [[300, 516], [330, 474], [346, 520], [372, 480], [388, 512], [420, 490], [466, 500]], '#26408f', 5); text(g, 'Courier', 30, 516, 28, 500, '#56617a'); g.restore();
}
const frontArt = (state) => canvas(1280, 900, (g, w, h) => { board(g, w, h); label(g, 64, 70); if (state) slip(g, 730, 150, state === 'ok'); else { arrows(g, 940, 560); } });
function arrows(g, x, y) { for (const dx of [0, 130]) { g.fillStyle = 'rgba(70,42,14,.72)'; g.beginPath(); g.moveTo(x + dx, y); g.lineTo(x + dx + 46, y + 66); g.lineTo(x + dx + 18, y + 66); g.lineTo(x + dx + 18, y + 170); g.lineTo(x + dx - 18, y + 170); g.lineTo(x + dx - 18, y + 66); g.lineTo(x + dx - 46, y + 66); g.fill(); } g.fillRect(x - 60, y + 190, 250, 8); }
const sideArt = () => canvas(900, 900, (g, w, h) => { board(g, w, h); g.fillStyle = 'rgba(70,42,14,.72)'; g.font = `800 120px ${SANS}`; g.letterSpacing = '-5px'; g.fillText('dellivery', 80, 200); g.letterSpacing = '0px'; arrows(g, 620, 590); });
const topArt = () => canvas(900, 900, (g, w, h) => { board(g, w, h); g.fillStyle = 'rgba(70,42,14,.5)'; g.fillRect(0, h / 2 - 2, w, 4); });
const tapeArt = () => canvas(1024, 128, (g, w, h) => { g.fillStyle = '#131417'; g.fillRect(0, 0, w, h); g.fillStyle = BLUE; g.fillRect(0, 8, w, 6); g.fillRect(0, h - 14, w, 6); for (let x = 20; x < w; x += 256) { g.font = `800 50px ${SANS}`; g.fillStyle = 'rgba(255,255,255,.92)'; g.textBaseline = 'middle'; g.fillText('dellivery', x, h / 2 + 2); } });

// a lit strip: wide blue spill, tighter glow, then a near-white core
const blade = (g, x1, x2, y) => { line(g, [[x1, y], [x2, y]], 'rgba(47,107,255,.22)', 54, 60); line(g, [[x1, y], [x2, y]], 'rgba(47,107,255,.6)', 20, 36); line(g, [[x1, y], [x2, y]], '#3f7bff', 13, 16); line(g, [[x1, y], [x2, y]], '#dbe6ff', 5); };
// plain black sides: soft studio shading, panel seams, the name, one light blade
const livery = () => canvas(2048, 872, (g, w, h) => {
  const shade = g.createLinearGradient(0, 0, 0, h); shade.addColorStop(0, 'rgba(255,255,255,.13)'); shade.addColorStop(0.35, 'rgba(255,255,255,.02)'); shade.addColorStop(0.8, 'rgba(0,0,0,.10)'); shade.addColorStop(1, 'rgba(0,0,0,.45)'); g.fillStyle = shade; g.fillRect(0, 0, w, h);
  g.strokeStyle = 'rgba(255,255,255,.09)'; g.lineWidth = 2; for (let i = 1; i < 6; i++) { g.beginPath(); g.moveTo((w / 6) * i, 0); g.lineTo((w / 6) * i, h); g.stroke(); }
  blade(g, -40, w + 40, 701);
  g.font = `800 300px ${SANS}`; g.letterSpacing = '-14px'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#fff'; g.fillText('dellivery', w / 2, 370); g.letterSpacing = '0px';
});
const cabBlade = () => canvas(1024, 160, (g, w) => blade(g, 60, w - 60, 80));
const underArt = () => canvas(256, 512, (g) => { g.scale(1, 2); const r = g.createRadialGradient(128, 128, 30, 128, 128, 126); r.addColorStop(0, 'rgba(47,107,255,.95)'); r.addColorStop(0.55, 'rgba(47,107,255,.45)'); r.addColorStop(1, 'rgba(47,107,255,0)'); g.fillStyle = r; g.fillRect(0, 0, 256, 256); });
// warehouse concrete, drawn as marks over the page background: slab joints, mottling and tyre scuffs, fading outwards
const floorArt = () => canvas(2048, 2048, (g, w) => {
  const u = w / 20, c = w / 2;
  for (let i = 0; i < 260; i++) { const x = rnd(i) * w, y = rnd(i + 0.4) * w, r = (0.2 + rnd(i + 0.8) * 1.1) * u, m = g.createRadialGradient(x, y, 0, x, y, r); m.addColorStop(0, rnd(i + 0.6) > 0.5 ? 'rgba(0,0,0,.12)' : 'rgba(210,220,245,.055)'); m.addColorStop(1, 'rgba(128,128,128,0)'); g.fillStyle = m; g.fillRect(x - r, y - r, r * 2, r * 2); }
  for (let i = 0; i < 5000; i++) { g.fillStyle = `rgba(215,222,240,${0.03 + rnd(i + 0.2) * 0.09})`; g.fillRect(rnd(i + 0.1) * w, rnd(i + 0.5) * w, 2, 2); }
  for (let k = -3; k <= 3; k++) for (const v of [0, 1]) { const a = c + (k * 3.2 + 1.6) * u; g.fillStyle = 'rgba(215,222,240,.17)'; v ? g.fillRect(a, 0, 3, w) : g.fillRect(0, a, w, 3); g.fillStyle = 'rgba(0,0,0,.4)'; v ? g.fillRect(a + 3, 0, 2, w) : g.fillRect(0, a + 3, w, 2); }
  for (const s of [-1, 1]) for (let n = 0; n < 3; n++) { g.strokeStyle = 'rgba(215,222,240,.035)'; g.lineWidth = 0.2 * u; g.beginPath(); g.moveTo(c + (s + n * 0.05) * u, c + (4 - n) * u); g.bezierCurveTo(c + s * u, c, c + (s + n * 0.1) * u, c - 4 * u, c + (s + n * 0.9) * u, c - 9 * u); g.stroke(); }
  g.globalCompositeOperation = 'destination-in'; const m = g.createRadialGradient(c, c, 3 * u, c, c, 9.6 * u); m.addColorStop(0, '#000'); m.addColorStop(0.5, 'rgba(0,0,0,.7)'); m.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = m; g.fillRect(0, 0, w, w);
});
// floor tape: flat colour, lightly scuffed and worn through at the edges
const wear = (g, w, h) => { g.globalCompositeOperation = 'destination-out'; for (let i = 0; i < 130; i++) { const e = rnd(i + 0.9) > 0.35; g.fillStyle = `rgba(0,0,0,${0.15 + rnd(i) * 0.45})`; g.fillRect(rnd(i + 0.2) * w, e ? (rnd(i + 0.5) > 0.5 ? h - 3 : 0) : rnd(i + 0.7) * h, 4 + rnd(i + 0.4) * 34, e ? 3 : 1.5); } };
const blueTape = () => canvas(1024, 48, (g, w, h) => { g.fillStyle = '#2f6bff'; g.fillRect(0, 0, w, h); wear(g, w, h); });
const hazardTape = () => canvas(2048, 96, (g, w, h) => { g.fillStyle = '#f6f6f4'; g.fillRect(0, 0, w, h); g.fillStyle = '#131417'; for (let x = -h; x < w; x += 128) { g.beginPath(); g.moveTo(x, h); g.lineTo(x + 64, h); g.lineTo(x + 64 + h, 0); g.lineTo(x + h, 0); g.fill(); } wear(g, w, h); });
const chipArt = (t, time) => canvas(768, 256, (g, w, h) => {
  g.font = `600 78px ${SANS}`; const tw = Math.min(w - 30, Math.max(300, g.measureText(t).width + 88)), x = (w - tw) / 2;
  g.shadowColor = 'rgba(0,0,0,.3)'; g.shadowBlur = 16; g.shadowOffsetY = 6; g.fillStyle = '#ffffff'; g.beginPath(); g.roundRect(x, 24, tw, 190, [34, 34, 6, 34]); g.fill(); g.shadowColor = 'transparent'; g.lineWidth = 5; g.strokeStyle = BLUE; g.stroke();
  text(g, t, x + 42, 126, 78, 600, INK, 'left', tw - 80); text(g, time, x + tw - 92, 188, 34, 500, '#666971', 'right'); for (const d of [0, 17]) line(g, [[x + tw - 78 + d, 176], [x + tw - 68 + d, 187], [x + tw - 50 + d, 163]], '#5c8bff', 5);
});

function roundRect(w, h, r) {
  const s = new THREE.Shape(), x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r); s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r); s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y); return s;
}
const slab = (w, h, d, r = 0.05, bevel = 0.02) => { const g = new THREE.ExtrudeGeometry(roundRect(w - bevel * 2, h - bevel * 2, r), { depth: d - bevel * 2, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 4, curveSegments: 10 }); g.translate(0, 0, -(d - bevel * 2) / 2); return g; };

// hundreds of small fixed parts become one mesh per material, so detail costs almost nothing to draw
function bake(group, keep = []) {
  const sets = new Map(); group.updateMatrixWorld(true); const home = group.matrixWorld.clone().invert();
  for (const m of [...group.children]) {
    if (!m.isMesh || m.children.length || Array.isArray(m.material) || m.material.map || keep.includes(m)) continue;
    const id = m.material.uuid + m.castShadow; if (!sets.has(id)) sets.set(id, []); sets.get(id).push(m);
  }
  for (const list of sets.values()) {
    if (list.length < 2) continue;
    const parts = list.map((m) => (m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone()).applyMatrix4(home.clone().multiply(m.matrixWorld))), out = new THREE.BufferGeometry();
    for (const [name, n] of [['position', 3], ['normal', 3], ['uv', 2]]) { const all = new Float32Array(parts.reduce((k, g) => k + g.attributes[name].array.length, 0)); let at = 0; for (const g of parts) { all.set(g.attributes[name].array, at); at += g.attributes[name].array.length; } out.setAttribute(name, new THREE.BufferAttribute(all, n)); }
    const m = new THREE.Mesh(out, list[0].material); m.castShadow = m.receiveShadow = list[0].castShadow; group.remove(...list); group.add(m);
  }
}

// the parcel's hop, 0..1: [start, end, bounce height, forward tilt, sideways sway, distance covered by the end]
const HOPS = [[0, 0.4, 0.95, -0.34, 0.1, 0.7], [0.4, 0.66, 0.42, 0.2, -0.12, 0.89], [0.66, 0.83, 0.16, -0.08, 0.06, 0.97], [0.83, 0.93, 0.05, 0.03, -0.02, 1]];
function hop(s) {
  let go = 0, up = 0, tilt = 0, sway = 0, fall = s >= 0.4 ? 1 : s / 0.4, at = 0;
  for (const [a, b, high, tip, lean, reach] of HOPS) { if (s >= b) { go = at = reach; continue; } if (s > a) { const k = (s - a) / (b - a), arc = 4 * k * (1 - k); go = at + (reach - at) * k; up = high * arc; tilt = tip * Math.sin(k * Math.PI); sway = lean * Math.sin(k * Math.PI); } break; }
  // cardboard gives a little on each landing, less every time
  const squash = [[0.4, 0.15], [0.66, 0.08], [0.83, 0.035]].reduce((m, [at, k]) => m + k * Math.exp(-(((s - at) / 0.024) ** 2)), 0);
  return { go, up, tilt, sway, fall, squash };
}

export async function createTruck(host, { lite = false, still = false } = {}) {
  await Promise.all(['800 40px "Hanken Grotesk"', '600 40px Hind', '600 40px "Hind Madurai"'].map((f) => document.fonts.load(f, 'Aकந').catch(() => null)));
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, lite ? 1.5 : 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.domElement.setAttribute('aria-hidden', 'true'); host.append(renderer.domElement);

  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(28, 1, 0.1, 90);

  // a studio of softboxes, baked once into reflections: this is what makes the paint read as paint
  const studio = new THREE.Scene(), glowBox = (w, h, x, y, z, k, c = '#fff') => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(k), side: THREE.DoubleSide })); m.position.set(x, y, z); m.lookAt(0, 1, 0); studio.add(m); };
  studio.background = new THREE.Color('#3c3e44');
  glowBox(14, 3.2, 0, 11, 0, 9); glowBox(2.2, 9, -11, 4, 5, 7); glowBox(3.2, 8, 12, 4, 3, 5); glowBox(10, 1.1, 0, 5.5, 13, 6); glowBox(12, 2, 0, 4, -13, 4); glowBox(0.5, 12, 9, 3, 9, 9); glowBox(0.5, 12, -9, 3, 10, 9); glowBox(16, 0.5, 0, 2.4, 14, 7, '#4d86ff');
  const pm = new THREE.PMREMGenerator(renderer); scene.environment = pm.fromScene(studio, 0.035).texture; pm.dispose();

  const key = new THREE.DirectionalLight('#fff', 2.2); key.position.set(2.6, 12, 4); key.castShadow = true;
  key.shadow.mapSize.setScalar(lite ? 1024 : 2048); key.shadow.radius = 5; key.shadow.blurSamples = 16; key.shadow.bias = -0.0004; key.shadow.normalBias = 0.02;
  Object.assign(key.shadow.camera, { left: -8, right: 8, top: 8, bottom: -6, near: 1, far: 28 }); scene.add(key);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.ShadowMaterial({ color: '#000', opacity: 0.34 })); floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
  // soft contact shadow, so the truck sits on the floor from every angle
  const blob = new THREE.Mesh(new THREE.PlaneGeometry(4.1, 9.2), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, map: canvas(256, 256, (g) => { const r = g.createRadialGradient(128, 128, 20, 128, 128, 126); r.addColorStop(0, 'rgba(0,0,0,.6)'); r.addColorStop(0.6, 'rgba(0,0,0,.2)'); r.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = r; g.fillRect(0, 0, 256, 256); }) })); blob.rotation.x = -Math.PI / 2; blob.position.set(0, 0.006, -0.9);
  const under = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 9), new THREE.MeshBasicMaterial({ map: underArt(), transparent: true, depthWrite: false, opacity: 0.4 })); under.rotation.x = -Math.PI / 2; under.position.set(0, 0.009, -0.9); under.renderOrder = 1;
  // the bay turns with the truck, so it is always parked square between its lines
  const bayFloor = new THREE.Group(); scene.add(bayFloor);
  const decalMat = (map) => new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false }), blueMat = decalMat(blueTape()), hazardMat = decalMat(hazardTape()), concrete = decalMat(floorArt());
  const lay = (mat, len, wide, x, z, along, y = 0.004) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(len, wide), mat); m.rotation.set(-Math.PI / 2, 0, along ? Math.PI / 2 : 0); m.position.set(x, y, z); bayFloor.add(m); };
  lay(concrete, 20, 20, 0, 0, false, 0.002);
  for (const s of [-1, 1]) lay(blueMat, 8.9, 0.11, s * 1.78, -1.05, true);
  lay(blueMat, 3.72, 0.11, 0, -5.5, false, 0.005); lay(hazardMat, 3.9, 0.2, 0, 3.5, false, 0.005);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) { lay(blueMat, 0.42, 0.08, sx * 0.76 + 0.69, 4.47 + sz * 0.7, false); lay(blueMat, 0.42, 0.08, sx * 0.93 + 0.69, 4.47 + sz * 0.53, true, 0.005); }
  const cool = new THREE.PointLight('#2f62ff', 0, 12, 1.3); cool.position.set(-3.6, 2.6, 5); scene.add(cool);

  const paint = new THREE.MeshPhysicalMaterial({ color: '#1a1c20', roughness: 0.3, metalness: 0.5, clearcoat: 1, clearcoatRoughness: 0.12, envMapIntensity: 1.35 });
  const trim = new THREE.MeshStandardMaterial({ color: '#0d0e10', roughness: 0.5, metalness: 0.35 });
  const rubber = new THREE.MeshStandardMaterial({ color: '#0c0c0d', roughness: 0.92 });
  const alloy = new THREE.MeshStandardMaterial({ color: '#b9bcc4', roughness: 0.28, metalness: 0.95 });
  const glass = new THREE.MeshPhysicalMaterial({ color: '#060a14', roughness: 0.04, metalness: 0.6, clearcoat: 1, envMapIntensity: 1.6 });
  const inside = new THREE.MeshStandardMaterial({ color: '#f2f3f5', roughness: 0.6, emissive: '#fff', emissiveIntensity: 0.22, side: THREE.DoubleSide });
  const tail = new THREE.MeshStandardMaterial({ color: '#ff2a1f', emissive: '#ff1d12', emissiveIntensity: 2 });
  const beam = new THREE.MeshStandardMaterial({ color: '#fff', emissive: '#f4f8ff', emissiveIntensity: 2.4 });
  const line3 = new THREE.MeshStandardMaterial({ color: '#4d80ff', emissive: '#2a62ff', emissiveIntensity: 2.2 });
  const add = (geo, mat, x, y, z, parent, shadow = true) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = m.receiveShadow = shadow; parent.add(m); return m; };
  const flat = (tex, w, h, x, y, z, ry, parent, o = {}) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, ...o })); m.position.set(x, y, z); m.rotation.y = ry; parent.add(m); return m; };

  // ------------------------------------------------------------------ bodywork
  const truck = new THREE.Group(); scene.add(truck); truck.add(blob, under);
  const body = new THREE.Group(); truck.add(body);
  const W = 2.3, H = 2.15, Z = 4.9, Y0 = 0.95, Y = Y0 + H / 2, back = Z / 2;
  const ring = roundRect(W - 0.06, H - 0.06, 0.2); const hole = new THREE.Path(roundRect(W - 0.24, H - 0.26, 0.1).getPoints(8)); ring.holes.push(hole);
  const shell = new THREE.ExtrudeGeometry(ring, { depth: Z - 0.06, bevelSize: 0.03, bevelThickness: 0.03, bevelSegments: 5, curveSegments: 14 }); shell.translate(0, 0, -Z / 2 + 0.03);
  add(shell, paint, 0, Y, 0, body); add(slab(W - 0.1, H - 0.1, 0.06, 0.16), paint, 0, Y, -back + 0.04, body);
  add(new THREE.BoxGeometry(W - 0.25, 0.02, Z - 0.1), inside, 0, Y0 + 0.14, 0, body, true); add(new THREE.PlaneGeometry(W - 0.32, H - 0.34), inside, 0, Y, -back + 0.12, body, false);
  for (const s of [-1, 1]) { const p = add(new THREE.PlaneGeometry(Z - 0.2, H - 0.34), inside, s * (W / 2 - 0.17), Y, 0, body, false); p.rotation.y = -s * Math.PI / 2; }
  add(new THREE.PlaneGeometry(W - 0.34, Z - 0.2), inside, 0, Y0 + H - 0.18, 0, body, false).rotation.x = Math.PI / 2;
  const strip = add(new THREE.BoxGeometry(0.05, 0.02, Z - 0.6), beam, 0, Y0 + H - 0.2, 0, body, false);
  const bay = new THREE.PointLight('#fff', 0, 6, 1.4); bay.position.set(0, Y0 + H - 0.4, 0.9); body.add(bay);
  add(slab(W - 0.16, 0.2, Z + 1.5, 0.06), trim, 0, Y0 - 0.12, -0.75, body);
  const paintOver = [], side = livery();
  for (const s of [-1, 1]) {
    paintOver.push(flat(side, Z - 0.14, H - 0.16, s * (W / 2 + 0.004), Y, 0, s * Math.PI / 2, body, { toneMapped: false }).material);
    for (let i = 0; i < 6; i++) add(slab(0.09, 0.03, 0.02, 0.01, 0.004), beam, s * (W / 2 - 0.05), Y0 + H + 0.004, -back + 0.35 + i * 0.84, body, false); // roof marker lamps
    // battery pack between the axles, finned, with a light line above it
    add(slab(3.0, 0.42, 0.16, 0.05), trim, s * 1.02, 0.6, -0.95, body).rotation.y = Math.PI / 2;
    for (let i = 0; i < 22; i++) add(new THREE.BoxGeometry(0.02, 0.26, 0.035), rubber, s * 1.108, 0.6, -2.28 + i * 0.09, body, false);
    add(slab(0.36, 0.24, 0.02, 0.03, 0.006), alloy, s * 1.105, 0.6, 0.18, body, false).rotation.y = Math.PI / 2;
    add(new THREE.BoxGeometry(0.02, 0.022, Z - 0.3), line3, s * (W / 2 - 0.01), Y0 - 0.02, 0, body, false);
    add(new THREE.BoxGeometry(0.016, 0.016, Z - 0.36), line3, s * (W / 2 - 0.045), Y0 + H - 0.045, 0, body, false);
    add(new THREE.BoxGeometry(0.02, H - 0.42, 0.02), line3, s * (W / 2 - 0.145), Y, back + 0.004, body, false);
    for (let i = 0; i < 3; i++) add(new THREE.BoxGeometry(0.02, 0.05, Z - 0.5), alloy, s * (W / 2 - 0.185), Y0 + 0.55 + i * 0.5, 0, body, false); // load rails
  }
  for (let i = 0; i < 9; i++) add(new THREE.BoxGeometry(0.02, 0.012, Z - 0.3), alloy, -0.88 + i * 0.22, Y0 + 0.155, 0, body, false);

  const hinge = new THREE.Group(); hinge.position.set(0, Y0 + H - 0.04, back + 0.03); body.add(hinge);
  add(slab(W - 0.04, H - 0.06, 0.07, 0.18), paint, 0, -(H - 0.06) / 2, 0, hinge);
  flat(decal('dellivery', 210, '#ffffff'), 1.7, 0.425, 0, -0.62, 0.04, 0, hinge);
  for (const s of [-1, 1]) { add(slab(0.05, 0.62, 0.03, 0.02, 0.006), tail, s * 0.99, -1.23, 0.045, hinge, false); add(new THREE.CylinderGeometry(0.014, 0.014, 1.9, 10), alloy, s * 0.82, -1.03, 0.055, hinge, false); for (const y of [-0.3, -1.0, -1.72]) add(slab(0.1, 0.05, 0.05, 0.01, 0.005), trim, s * 0.82, y, 0.06, hinge, false); }
  add(slab(0.34, 0.07, 0.05, 0.03, 0.01), alloy, 0, -1.3, 0.06, hinge, false); add(slab(0.8, 0.24, 0.03, 0.03, 0.006), trim, 0, -1.8, 0.03, hinge, false);
  for (let i = 0; i < 5; i++) add(slab(W - 0.5, 0.05, 0.03, 0.01, 0.006), trim, 0, -0.35 - i * 0.36, -0.05, hinge, false);
  const struts = [-1, 1].map((s) => { const m = add(new THREE.CylinderGeometry(0.022, 0.022, 1, 10), alloy, 0, 0, 0, body); m.userData.s = s; return m; });
  add(slab(W - 0.3, 0.045, 0.03, 0.015, 0.006), tail, 0, -1.5, 0.045, hinge, false);
  const plateTex = canvas(512, 128, (g, w, h) => { g.fillStyle = '#ffb000'; g.beginPath(); g.roundRect(4, 4, w - 8, h - 8, 18); g.fill(); g.fillStyle = '#0b0b0c'; g.font = `700 74px ${SANS}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('HR 26 NDR 01', w / 2, h / 2 + 4); });
  flat(plateTex, 0.62, 0.155, 0, -1.8, 0.05, 0, hinge);
  const tape = canvas(1024, 64, (g, w, h) => { g.fillStyle = '#f4f6fb'; g.fillRect(0, 0, w, h); g.fillStyle = '#d3261a'; for (let x = -64; x < w; x += 96) { g.beginPath(); g.moveTo(x, h); g.lineTo(x + 48, h); g.lineTo(x + 100, 0); g.lineTo(x + 52, 0); g.fill(); } }); flat(tape, W - 0.24, 0.075, 0, Y0 - 0.12, back + 0.104, 0, body);
  add(slab(W - 0.1, 0.16, 0.16, 0.05), trim, 0, Y0 - 0.12, back + 0.02, body);
  const tailGlow = new THREE.PointLight('#ff2a1a', 1, 4, 1.6); tailGlow.position.set(0, 1.2, back + 1.5); body.add(tailGlow);

  // cab: one continuous side profile, extruded across the width
  const prof = new THREE.Shape(); prof.moveTo(0, 0); prof.lineTo(1.72, 0); prof.quadraticCurveTo(2.0, 0.02, 2.0, 0.34); prof.lineTo(1.98, 0.86); prof.quadraticCurveTo(1.95, 1.02, 1.86, 1.2); prof.lineTo(1.42, 1.98); prof.quadraticCurveTo(1.26, 2.26, 0.92, 2.3); prof.lineTo(0, 2.36); prof.closePath();
  const cg = new THREE.ExtrudeGeometry(prof, { depth: W - 0.26, bevelSize: 0.08, bevelThickness: 0.08, bevelSegments: 7, curveSegments: 18 }); cg.rotateY(Math.PI / 2); cg.translate(-(W - 0.26) / 2, 0, 0);
  const cab = new THREE.Group(); cab.position.set(0, 0.56, -back - 0.1); body.add(cab); add(cg, paint, 0, 0, 0, cab);
  const visor = new THREE.Shape(); visor.moveTo(1.99, 1.1); visor.lineTo(1.5, 1.98); visor.lineTo(1.4, 1.94); visor.lineTo(1.86, 1.08); visor.closePath();
  const vg = new THREE.ExtrudeGeometry(visor, { depth: W - 0.34, bevelSize: 0.03, bevelThickness: 0.03, bevelSegments: 3 }); vg.rotateY(Math.PI / 2); vg.translate(-(W - 0.34) / 2, 0, 0); add(vg, glass, 0, 0.02, -0.035, cab);
  const win = new THREE.Shape(); win.moveTo(0.42, 1.16); win.lineTo(1.66, 1.16); win.lineTo(1.3, 1.86); win.quadraticCurveTo(1.22, 1.98, 1.06, 1.98); win.lineTo(0.54, 1.98); win.quadraticCurveTo(0.42, 1.98, 0.42, 1.86); win.closePath();
  for (const s of [-1, 1]) { const g = new THREE.ShapeGeometry(win, 12); const m = new THREE.Mesh(g, glass.clone()); m.material.side = THREE.DoubleSide; m.rotation.y = Math.PI / 2; m.position.x = s * (W / 2 - 0.044); cab.add(m); add(slab(0.1, 0.36, 0.17, 0.03, 0.02), trim, s * 1.3, 1.42, -1.78, cab); add(slab(0.24, 0.03, 0.05, 0.01, 0.005), trim, s * 1.18, 1.56, -1.74, cab);
    for (const [z, y, h] of [[-0.34, 0.66, 0.96], [-1.74, 0.86, 0.6]]) add(new THREE.BoxGeometry(0.008, h, 0.014), trim, s * 1.103, y, z, cab, false);
    add(new THREE.BoxGeometry(0.008, 0.014, 1.4), trim, s * 1.103, 1.13, -1.04, cab, false); add(slab(0.2, 0.045, 0.03, 0.02, 0.008), alloy, s * 1.112, 0.98, -0.52, cab, false).rotation.y = Math.PI / 2;
    add(slab(0.22, 0.1, 0.03, 0.02, 0.008), trim, s * 1.1, 0.24, -0.24, cab, false).rotation.y = Math.PI / 2; const wiper = add(new THREE.BoxGeometry(0.62, 0.014, 0.014), rubber, s * 0.42, 1.24, -1.92, cab, false); wiper.rotation.z = s * 0.12; add(slab(0.5, 0.055, 0.04, 0.02, 0.008), beam, s * 0.72, 0.62, -2.075, cab, false); }
  const cabLight = cabBlade(); for (const s of [-1, 1]) paintOver.push(flat(cabLight, 1.9, 0.3, s * 1.112, 0.86, -1.0, s * Math.PI / 2, cab, { toneMapped: false }).material);
  add(slab(W - 0.7, 0.018, 0.03, 0.006, 0.004), beam, 0, 0.62, -2.075, cab, false);
  add(slab(W - 0.55, 0.3, 0.04, 0.05), trim, 0, 0.3, -2.07, cab, false); for (let i = 0; i < 4; i++) add(new THREE.BoxGeometry(W - 0.75, 0.012, 0.02), alloy, 0, 0.21 + i * 0.06, -2.095, cab, false); add(slab(1.5, 0.05, 0.3, 0.02, 0.01), trim, 0, 2.38, -0.7, cab); for (let i = 0; i < 5; i++) add(slab(0.09, 0.03, 0.03, 0.01, 0.005), beam, -0.56 + i * 0.28, 2.385, -0.86, cab, false);
  flat(decal('dellivery', 200, '#fff'), 0.9, 0.225, 0, 0.9, -2.085, Math.PI, cab);
  const head = new THREE.SpotLight('#eef4ff', 0, 14, 0.5, 0.9, 1.2); head.position.set(0, 1.1, -back - 2.1); head.target.position.set(0, 0, -back - 9); body.add(head, head.target);

  const wheels = [], seg = lite ? 36 : 64, V2 = (x, y) => new THREE.Vector2(x, y);
  const tyre = new THREE.LatheGeometry([[0.3, -0.13], [0.33, -0.15], [0.43, -0.155], [0.485, -0.135], [0.503, -0.1], [0.505, -0.05], [0.488, -0.045], [0.488, -0.03], [0.505, -0.025], [0.505, 0.025], [0.488, 0.03], [0.488, 0.045], [0.505, 0.05], [0.503, 0.1], [0.485, 0.135], [0.43, 0.155], [0.33, 0.15], [0.3, 0.13]].map(([r, y]) => V2(r, y)), seg).rotateZ(Math.PI / 2);
  // turbine wheel: a disc with ten swept openings
  const rim = new THREE.Shape(); rim.absarc(0, 0, 0.305, 0, Math.PI * 2); for (let i = 0; i < 10; i++) { const a = (i / 10) * Math.PI * 2, P = (r, d) => [Math.cos(a + d) * r, Math.sin(a + d) * r], o = new THREE.Path(); o.moveTo(...P(0.12, 0.08)); o.lineTo(...P(0.262, 0.2)); o.lineTo(...P(0.262, 0.62)); o.lineTo(...P(0.12, 0.42)); o.closePath(); rim.holes.push(o); }
  const rimGeo = new THREE.ExtrudeGeometry(rim, { depth: 0.025, bevelSize: 0.006, bevelThickness: 0.006, bevelSegments: 2, curveSegments: 40 }).rotateY(Math.PI / 2), well = new THREE.CylinderGeometry(0.3, 0.3, 0.2, 40).rotateZ(Math.PI / 2), hub = new THREE.CylinderGeometry(0.06, 0.07, 0.05, 24).rotateZ(Math.PI / 2), nut = new THREE.CylinderGeometry(0.011, 0.011, 0.03, 6).rotateZ(Math.PI / 2), halo = new THREE.TorusGeometry(0.297, 0.006, 6, 60).rotateY(Math.PI / 2);
  const fs = new THREE.Shape(); fs.absarc(0, 0, 0.62, 0.12, Math.PI - 0.12, false); fs.absarc(0, 0, 0.55, Math.PI - 0.12, 0.12, true); const fender = new THREE.ExtrudeGeometry(fs, { depth: 0.2, bevelSize: 0.012, bevelThickness: 0.012, bevelSegments: 2, curveSegments: 28 }).rotateY(Math.PI / 2).translate(-0.1, 0, 0);
  for (const z of [-3.35, 1.45]) for (const s of [-1, 1]) {
    add(fender, trim, s * 1.06, 0.505, z, body);
    const w = new THREE.Group(); w.position.set(s * 1.0, 0.505, z); add(tyre, rubber, 0, 0, 0, w); add(well, trim, 0, 0, 0, w, false); add(rimGeo, alloy, s * 0.125 - 0.0125, 0, 0, w); add(hub, trim, s * 0.15, 0, 0, w, false); add(halo, line3, s * 0.143, 0, 0, w, false);
    for (let i = 0; i < 5; i++) add(nut, trim, s * 0.15, Math.cos(i * 1.257) * 0.088, Math.sin(i * 1.257) * 0.088, w, false);
    truck.add(w); wheels.push(w);
  }

  // cargo and the parcel the story follows
  const card = (map) => new THREE.MeshStandardMaterial({ map, roughness: 0.82 }), sides = card(sideArt()), top = card(topArt()), tapeMat = new THREE.MeshPhysicalMaterial({ map: tapeArt(), roughness: 0.3, clearcoat: 0.6 });
  const looks = { plain: frontArt(), fail: frontArt('fail'), ok: frontArt('ok') }, plainFront = card(looks.plain), pmat = card(looks.plain);
  const carton = (w, h, d, front, x, y, z, parent) => { const m = add(new THREE.BoxGeometry(w, h, d), [sides, sides, top, top, front, sides], x, y, z, parent); const t = 0.004, k = d * 0.085; add(new THREE.BoxGeometry(w + t, t, k * 2), tapeMat, 0, h / 2 + t / 2, 0, m, false); for (const s of [-1, 1]) add(new THREE.BoxGeometry(t, h * 0.24, k * 2), tapeMat, s * (w / 2 + t / 2), h / 2 - h * 0.12, 0, m, false); return m; };
  for (const [x, y, z, w, h, d] of [[-0.55, 0.3, 0.75, 0.86, 0.6, 0.72], [0.5, 0.26, 0.6, 0.78, 0.52, 0.62], [-0.58, 0.83, 0.7, 0.7, 0.46, 0.56], [0.0, 0.3, -0.5, 0.9, 0.6, 0.7], [0.5, 0.72, 0.55, 0.6, 0.4, 0.5], [-0.5, 1.24, 0.66, 0.5, 0.36, 0.42]]) carton(w, h, d, plainFront, x, Y0 + 0.16 + y, z, body);
  const parcel = new THREE.Group(); scene.add(parcel); carton(1.22, 0.86, 0.92, pmat, 0, 0, 0, parcel);
  const chips = [['कल शाम?', '6:42 pm'], ['kal aa jao', '7:05 pm'], ['நாளை மாலை', '6:18 pm'], ['Tomorrow, 6 pm', '7:31 pm']].map(([t, d], i) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 0.4), new THREE.MeshBasicMaterial({ map: chipArt(t, d), transparent: true, opacity: 0, depthWrite: false, toneMapped: false })); m.userData.at = [[-1.2, 0.86], [1.16, 1.06], [-1.28, 0.02], [1.26, 0.2]][i]; m.renderOrder = 5; scene.add(m); return m; });

  bake(cab); bake(hinge); wheels.forEach((w) => bake(w)); bake(body, [strip, ...struts]);
  Object.values(looks).forEach((t) => renderer.initTexture(t)); chips.forEach((m) => renderer.initTexture(m.material.map)); // upload now, not mid-scroll

  // ------------------------------------------------------------------ story keyframes, one per section
  const K = [
    { cam: [5.9, 2.4, 16.6], look: [0.12, 1.6, -0.3], turn: -0.62, gate: 0, par: [0.1, 1.5, 1.4], ins: 1, spin: 0, chip: 0, night: 0.5, go: 0, skin: 'plain' },
    { cam: [1.6, 1.8, 12.4], look: [0, 1.45, 1.6], turn: -0.12, gate: 1, par: [0.15, 0.435, 4.5], ins: 0, spin: 0.3, chip: 0, night: 0.82, go: 0, skin: 'fail' },
    { cam: [0.2, 2.2, 13.6], look: [0, 1.85, 2.4], turn: 0.1, gate: 1, par: [0, 1.75, 4.3], ins: 0, spin: 6.03, chip: 1, night: 0.45, go: 0, skin: 'fail' },
    { cam: [-1.2, 2.2, 18.5], look: [0.75, 1.5, 0.2], turn: -2.5, gate: 0, par: [0.1, 1.5, 1.4], ins: 1, spin: 6.28, chip: 0, night: 0.5, go: 0, skin: 'ok' },
    { cam: [-0.4, 1.9, 13.8], look: [0, 1.5, 0], turn: -1.85, gate: 0, par: [0.1, 1.5, 1.4], ins: 1, spin: 6.28, chip: 0, night: 0.5, go: 15, skin: 'ok' },
  ];
  let target = 0, p = 0, mx = 0, my = 0, px = 0, py = 0, flashAt = -9, visible = true, raf = 0, rolled = 0, lastGo = 0, out = 0, lastT = 0, timed = false, band = false; const look = new THREE.Vector3();

  function size() {
    const w = host.clientWidth, h = host.clientHeight; if (!w || !h) return;
    renderer.setSize(w, h, false); camera.aspect = w / h; band = getComputedStyle(host).position === 'sticky'; frame(w, h);
  }
  // pinned phone window: fit the truck's length, or the open door with the parcel below it, in the space under the nav
  function frame(w = host.clientWidth, h = host.clientHeight) {
    if (band) {
      const open = clamp(1 - Math.abs(p - 1.5) * 2 + 1), need = lerp(0.135, 0.235, open) * (h / (h - 64));
      camera.fov = 2 * Math.atan(Math.max(lerp(0.262, 0.2, open) * (h / w), need)) * 180 / Math.PI; camera.setViewOffset(w, h, 0, -30, w, h);
    } else { camera.fov = w < 900 ? 34 : 28; camera.setViewOffset(w, h, -w * 0.22, 0, w, h); }
    camera.updateProjectionMatrix();
  }
  function draw(now) {
    const t = now / 1000, dt = Math.min(0.05, Math.max(0, t - lastT)); lastT = t; p = still ? target : timed ? p + Math.sign(target - p) * Math.min(Math.abs(target - p), (dt / 1.7) * Math.max(1, Math.abs(target - p))) : lerp(p, target, 0.09); px = lerp(px, mx, 0.05); py = lerp(py, my, 0.05);
    const i = Math.min(K.length - 2, Math.floor(p)), u = clamp(p - i), f = ease(u), a = K[i], b = K[i + 1], L = (k) => lerp(a[k], b[k], f), V = (k) => a[k].map((v, n) => lerp(v, b[k][n], f));
    const flash = Math.max(0, 1 - (t - flashAt) / 0.9), blink = flash > 0 ? (Math.sin(flash * 19) > 0 ? 1 : 0) : 0, night = L('night');
    const c = V('cam'); camera.position.set(c[0] + px * 0.9, c[1] - py * 0.4, c[2]); look.set(...V('look')); camera.lookAt(look); if (band) frame();
    const turn = L('turn') + px * 0.05, go = i === 3 ? 15 * f * f : L('go'); truck.rotation.y = turn; bayFloor.rotation.y = i === 3 ? K[3].turn + px * 0.05 : turn; truck.position.set(-Math.sin(turn) * go, 0, -Math.cos(turn) * go);
    rolled += (go - lastGo) / 0.5; lastGo = go; for (const w of wheels) w.rotation.x = -rolled;
    const gate = L('gate'); hinge.rotation.x = -gate * 1.78; bay.intensity = gate * (3 + night * 9); inside.emissiveIntensity = 0.12 + gate * 0.3; strip.visible = gate > 0.02;
    // lights go down when the delivery fails, and come back when the customer answers
    key.intensity = lerp(3, 0.7, night); scene.environmentIntensity = lerp(1, 0.32, night); floor.material.opacity = lerp(0.34, 0.6, night); renderer.toneMappingExposure = lerp(1.05, 1, night);
    cool.intensity = Math.max(0, night - 0.5) * 24; line3.emissiveIntensity = 1.6 + night * 2.6 + blink * 4; blueMat.color.setScalar(lerp(1, 0.75, night)); hazardMat.color.setScalar(lerp(1, 0.5, night)); concrete.opacity = lerp(1, 0.35, night); for (const m of paintOver) m.color.setScalar(lerp(1, 0.85, night) + blink * 0.6);
    under.material.opacity = lerp(0.38, 0.95, night) + blink * 0.3;
    { const r = hinge.rotation.x, ay = Y0 + H - 0.95, by = hinge.position.y - 0.8 * Math.cos(r), bz = hinge.position.z - 0.8 * Math.sin(r), dy = by - ay, dz = bz - back + 0.06, n = Math.hypot(dy, dz); for (const m of struts) { m.visible = gate > 0.15; m.position.set(m.userData.s * 0.99, ay + dy / 2, back - 0.06 + dz / 2); m.scale.y = n; m.rotation.x = Math.atan2(dz, dy); } }
    tail.emissiveIntensity = 1.6 + night * 2.4 + blink * 5; tailGlow.intensity = (0.35 + blink * 6) * (1 - gate); beam.emissiveIntensity = 2 + blink * 6; head.intensity = (i === 3 ? 18 : 0) + blink * 40;
    // once the door is open the parcel hops out on its own clock: a flight, three shrinking bounces, then rest
    out = still ? +(p > 0.66) : clamp(out + (p > 0.66 ? dt / 1.55 : -dt / 0.5));
    const q = V('par'), ride = (v, th) => [v[0] * Math.cos(th) + v[2] * Math.sin(th) + truck.position.x, v[1], v[2] * Math.cos(th) - v[0] * Math.sin(th) + truck.position.z];
    let pos = ride(q, lerp(a.ins, b.ins, f) * turn), yaw = L('spin') + turn * lerp(a.ins, b.ins, f), tilt = 0, sway = 0, squash = 0;
    if (i === 0 || (i === 1 && out < 1)) {
      const from = ride(K[0].par, turn), to = i === 0 ? K[1].par : pos, h = hop(out);
      pos = [lerp(from[0], to[0], h.go), lerp(from[1], to[1], h.fall) + h.up, lerp(from[2], to[2], h.go)];
      yaw = lerp(turn, i === 0 ? K[1].spin : yaw, h.go); tilt = h.tilt; sway = h.sway; squash = h.squash;
    }
    const drift = L('chip') > 0.4 && !still ? Math.sin(t * 1.3) * 0.05 : 0, rise = i === 2 ? Math.sin(u * Math.PI) * 0.45 : 0;
    parcel.position.set(pos[0], pos[1] + rise + drift - 0.43 * squash, pos[2]); parcel.rotation.set(tilt, yaw, sway); parcel.scale.set(1 + squash * 0.5, 1 - squash, 1 + squash * 0.5);
    parcel.visible = !(i === 2 && u > 0.62) && i < 3 && !(i === 0 && u < 0.12);
    const skin = looks[i === 0 ? (out > 0.36 ? 'fail' : 'plain') : (f < 0.5 ? a : b).skin]; if (pmat.map !== skin) { pmat.map = skin; }
    chips.forEach((m, n) => { const o = clamp(L('chip') * 1.7 - 0.35 - n * 0.12), [ox, oy] = m.userData.at; m.visible = o > 0.01; m.material.opacity = o; m.position.set(parcel.position.x + ox * (0.7 + o * 0.3), parcel.position.y + oy + (still ? 0 : Math.sin(t * 1.2 + n * 1.7) * 0.035), parcel.position.z + 0.6); m.quaternion.copy(camera.quaternion); m.scale.setScalar(0.9 + o * 0.1); });
    renderer.render(scene, camera);
  }
  const loop = (now) => { raf = requestAnimationFrame(loop); if (visible && !document.hidden) draw(now); };
  const ray = new THREE.Raycaster(), pt = new THREE.Vector2();
  new ResizeObserver(() => { size(); if (still) draw(0); }).observe(host);
  chips.forEach((m) => (m.visible = true)); renderer.compile(scene, camera);
  size(); draw(performance.now()); if (!still) raf = requestAnimationFrame(loop);
  return {
    setProgress(v, onClock = false) { target = clamp(v, 0, K.length - 1); timed = onClock; if (still) draw(0); },
    pointer(x, y) { mx = x; my = y; },
    hit(e) { const r = host.getBoundingClientRect(); pt.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1); ray.setFromCamera(pt, camera); return ray.intersectObject(truck, true).some((h) => h.object !== blob && h.object !== under); },
    honk() { flashAt = performance.now() / 1000; if (still) draw(performance.now()); },
    setVisible(v) { visible = v; },
    stats: () => renderer.info.render,
    destroy() { cancelAnimationFrame(raf); renderer.dispose(); renderer.domElement.remove(); },
  };
}
