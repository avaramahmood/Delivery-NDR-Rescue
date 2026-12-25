// The delivery truck: smooth procedural bodywork in a photo studio, no downloaded models.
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
const boxArt = (label, color) => canvas(512, 512, (g, w, h) => {
  g.fillStyle = '#f3f2ef'; g.fillRect(0, 0, w, h); g.fillStyle = '#0b0b0c'; g.fillRect(0, h * 0.43, w, 62);
  g.font = `800 34px ${SANS}`; g.fillStyle = '#fff'; g.textBaseline = 'middle'; g.fillText('dellivery', 40, h * 0.43 + 32);
  g.fillStyle = '#0b0b0c'; for (let i = 0; i < 22; i++) g.fillRect(300 + i * 7.6, 360, (i * 7) % 5 + 1.4, 74); g.font = `600 26px ${SANS}`; g.fillText('COD ₹999', 40, 398);
  if (label) { g.fillStyle = color; g.beginPath(); g.roundRect(36, 56, 440, 104, 52); g.fill(); g.fillStyle = '#fff'; g.textAlign = 'center'; g.font = `700 50px ${SANS}`; g.fillText(label, 256, 111); }
});
const chipArt = (text, dark) => canvas(640, 220, (g, w, h) => {
  g.font = `600 74px ${SANS}`; const tw = Math.min(w - 40, g.measureText(text).width + 120), x = (w - tw) / 2;
  g.fillStyle = dark ? '#0b0b0c' : '#ffffff'; g.beginPath(); g.roundRect(x, 34, tw, 148, [64, 64, dark ? 14 : 64, dark ? 64 : 14]); g.fill();
  g.fillStyle = dark ? '#fff' : '#0b0b0c'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, w / 2, 112);
});

function roundRect(w, h, r) {
  const s = new THREE.Shape(), x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r); s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r); s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y); return s;
}
const slab = (w, h, d, r = 0.05, bevel = 0.02) => { const g = new THREE.ExtrudeGeometry(roundRect(w - bevel * 2, h - bevel * 2, r), { depth: d - bevel * 2, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 4, curveSegments: 10 }); g.translate(0, 0, -(d - bevel * 2) / 2); return g; };

export async function createTruck(host, { lite = false, still = false } = {}) {
  await Promise.all(['800 40px "Hanken Grotesk"', '600 40px Hind', '600 40px "Hind Madurai"'].map((f) => document.fonts.load(f, 'Aकந').catch(() => null)));
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, lite ? 1.5 : 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.setAttribute('aria-hidden', 'true'); host.append(renderer.domElement);

  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(28, 1, 0.1, 90);

  // a studio of softboxes, baked once into reflections: this is what makes the paint read as paint
  const studio = new THREE.Scene(), glowBox = (w, h, x, y, z, k, c = '#fff') => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(k), side: THREE.DoubleSide })); m.position.set(x, y, z); m.lookAt(0, 1, 0); studio.add(m); };
  studio.background = new THREE.Color('#33353b');
  glowBox(14, 3.2, 0, 11, 0, 9); glowBox(2.2, 9, -11, 4, 5, 7); glowBox(3.2, 8, 12, 4, 3, 5); glowBox(10, 1.1, 0, 5.5, 13, 6); glowBox(12, 2, 0, 4, -13, 4);
  const pm = new THREE.PMREMGenerator(renderer); scene.environment = pm.fromScene(studio, 0.035).texture; pm.dispose();

  const key = new THREE.DirectionalLight('#fff', 2.2); key.position.set(4.5, 10, 6); key.castShadow = true;
  key.shadow.mapSize.setScalar(lite ? 1024 : 2048); key.shadow.radius = 9; key.shadow.blurSamples = 16; key.shadow.bias = -0.0004; key.shadow.normalBias = 0.02;
  Object.assign(key.shadow.camera, { left: -8, right: 8, top: 8, bottom: -6, near: 1, far: 28 }); scene.add(key);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.ShadowMaterial({ opacity: 0.34 })); floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
  // soft contact shadow, so the truck sits on the floor from every angle
  const blob = new THREE.Mesh(new THREE.PlaneGeometry(5.6, 10.6), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, map: canvas(256, 256, (g) => { const r = g.createRadialGradient(128, 128, 20, 128, 128, 126); r.addColorStop(0, 'rgba(0,0,0,.62)'); r.addColorStop(0.6, 'rgba(0,0,0,.26)'); r.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = r; g.fillRect(0, 0, 256, 256); }) })); blob.rotation.x = -Math.PI / 2; blob.position.set(0, 0.006, -0.9);

  const paint = new THREE.MeshPhysicalMaterial({ color: '#1b1d21', roughness: 0.36, metalness: 0.45, clearcoat: 1, clearcoatRoughness: 0.12, envMapIntensity: 1.35 });
  const trim = new THREE.MeshStandardMaterial({ color: '#17181b', roughness: 0.75, metalness: 0.2 });
  const rubber = new THREE.MeshStandardMaterial({ color: '#0c0c0d', roughness: 0.92 });
  const alloy = new THREE.MeshStandardMaterial({ color: '#b9bcc4', roughness: 0.28, metalness: 0.95 });
  const glass = new THREE.MeshPhysicalMaterial({ color: '#050608', roughness: 0.04, metalness: 0.6, clearcoat: 1, envMapIntensity: 1.6 });
  const inside = new THREE.MeshStandardMaterial({ color: '#f2f3f5', roughness: 0.6, emissive: '#fff', emissiveIntensity: 0.22, side: THREE.DoubleSide });
  const tail = new THREE.MeshStandardMaterial({ color: '#ff2a1f', emissive: '#ff1d12', emissiveIntensity: 2 });
  const beam = new THREE.MeshStandardMaterial({ color: '#fff', emissive: '#f4f8ff', emissiveIntensity: 2.4 });
  const add = (geo, mat, x, y, z, parent, shadow = true) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = m.receiveShadow = shadow; parent.add(m); return m; };
  const flat = (tex, w, h, x, y, z, ry, parent, o = {}) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, ...o })); m.position.set(x, y, z); m.rotation.y = ry; parent.add(m); return m; };

  // ------------------------------------------------------------------ bodywork
  const truck = new THREE.Group(); scene.add(truck); truck.add(blob);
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
  for (const s of [-1, 1]) flat(decal('dellivery', 236, '#ffffff'), 3.1, 0.775, s * (W / 2 + 0.004), Y + 0.12, 0.15, s * Math.PI / 2, body);

  const hinge = new THREE.Group(); hinge.position.set(0, Y0 + H - 0.04, back + 0.03); body.add(hinge);
  add(slab(W - 0.04, H - 0.06, 0.07, 0.18), paint, 0, -(H - 0.06) / 2, 0, hinge);
  flat(decal('dellivery', 210, '#ffffff'), 1.7, 0.425, 0, -0.72, 0.04, 0, hinge);
  add(slab(W - 0.3, 0.045, 0.03, 0.015, 0.006), tail, 0, -1.5, 0.045, hinge, false);
  const plateTex = canvas(512, 128, (g, w, h) => { g.fillStyle = '#ffb000'; g.beginPath(); g.roundRect(4, 4, w - 8, h - 8, 18); g.fill(); g.fillStyle = '#0b0b0c'; g.font = `700 74px ${SANS}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('HR 26 NDR 01', w / 2, h / 2 + 4); });
  flat(plateTex, 0.62, 0.155, 0, -1.8, 0.042, 0, hinge);
  add(slab(W - 0.1, 0.16, 0.16, 0.05), trim, 0, Y0 - 0.12, back + 0.02, body);
  const tailGlow = new THREE.PointLight('#ff2a1a', 1, 4, 1.6); tailGlow.position.set(0, 1.3, back + 0.7); body.add(tailGlow);

  // cab: one continuous side profile, extruded across the width
  const prof = new THREE.Shape(); prof.moveTo(0, 0); prof.lineTo(1.72, 0); prof.quadraticCurveTo(2.0, 0.02, 2.0, 0.34); prof.lineTo(1.98, 0.86); prof.quadraticCurveTo(1.95, 1.02, 1.86, 1.2); prof.lineTo(1.42, 1.98); prof.quadraticCurveTo(1.26, 2.26, 0.92, 2.3); prof.lineTo(0, 2.36); prof.closePath();
  const cg = new THREE.ExtrudeGeometry(prof, { depth: W - 0.26, bevelSize: 0.08, bevelThickness: 0.08, bevelSegments: 7, curveSegments: 18 }); cg.rotateY(Math.PI / 2); cg.translate(-(W - 0.26) / 2, 0, 0);
  const cab = new THREE.Group(); cab.position.set(0, 0.56, -back - 0.1); body.add(cab); add(cg, paint, 0, 0, 0, cab);
  const visor = new THREE.Shape(); visor.moveTo(1.99, 1.1); visor.lineTo(1.5, 1.98); visor.lineTo(1.4, 1.94); visor.lineTo(1.86, 1.08); visor.closePath();
  const vg = new THREE.ExtrudeGeometry(visor, { depth: W - 0.34, bevelSize: 0.03, bevelThickness: 0.03, bevelSegments: 3 }); vg.rotateY(Math.PI / 2); vg.translate(-(W - 0.34) / 2, 0, 0); add(vg, glass, 0, 0.02, -0.035, cab);
  const win = new THREE.Shape(); win.moveTo(0.42, 1.16); win.lineTo(1.66, 1.16); win.lineTo(1.3, 1.86); win.quadraticCurveTo(1.22, 1.98, 1.06, 1.98); win.lineTo(0.54, 1.98); win.quadraticCurveTo(0.42, 1.98, 0.42, 1.86); win.closePath();
  for (const s of [-1, 1]) { const g = new THREE.ShapeGeometry(win, 12); const m = new THREE.Mesh(g, glass.clone()); m.material.side = THREE.DoubleSide; m.rotation.y = Math.PI / 2; m.position.x = s * (W / 2 - 0.044); cab.add(m); add(slab(0.05, 0.3, 0.16, 0.02, 0.01), trim, s * (W / 2 + 0.03), 1.45, -1.62, cab); add(slab(0.5, 0.055, 0.04, 0.02, 0.008), beam, s * 0.72, 0.62, -2.075, cab, false); }
  add(slab(W - 0.7, 0.018, 0.03, 0.006, 0.004), beam, 0, 0.62, -2.075, cab, false);
  flat(decal('dellivery', 200, '#fff'), 0.9, 0.225, 0, 0.9, -2.085, Math.PI, cab);
  const head = new THREE.SpotLight('#eef4ff', 0, 14, 0.5, 0.9, 1.2); head.position.set(0, 1.1, -back - 2.1); head.target.position.set(0, 0, -back - 9); body.add(head, head.target);

  const wheels = [], tyre = new THREE.TorusGeometry(0.36, 0.145, lite ? 12 : 18, lite ? 32 : 52), wall = new THREE.CylinderGeometry(0.4, 0.4, 0.25, 40), face = new THREE.CylinderGeometry(0.285, 0.3, 0.02, 40);
  for (const z of [-3.35, 1.45]) for (const s of [-1, 1]) {
    const arch = new THREE.Mesh(new THREE.TorusGeometry(0.57, 0.045, 8, 32, Math.PI * 0.72).rotateZ(Math.PI * 0.14), trim); arch.position.set(s * 1.1, 0.5, z); arch.rotation.y = Math.PI / 2; body.add(arch);
    const w = new THREE.Group(); w.position.set(s * 1.0, 0.505, z); const t = add(tyre, rubber, 0, 0, 0, w); t.rotation.y = Math.PI / 2; const c = add(wall, rubber, 0, 0, 0, w); c.rotation.z = Math.PI / 2; const f = add(face, alloy, s * 0.135, 0, 0, w); f.rotation.z = Math.PI / 2;
    for (let i = 0; i < 6; i++) { const k = add(new THREE.BoxGeometry(0.012, 0.2, 0.035), trim, s * 0.148, Math.cos(i * 1.047) * 0.15, Math.sin(i * 1.047) * 0.15, w, false); k.rotation.x = i * 1.047; }
    truck.add(w); wheels.push(w);
  }

  // cargo and the parcel the story follows
  const cardboard = new THREE.MeshStandardMaterial({ map: boxArt(), roughness: 0.7 });
  for (const [x, y, z, s] of [[-0.62, 0.36, 0.7, 0.72], [0.6, 0.31, 0.5, 0.62], [-0.6, 1.0, 0.65, 0.56], [0.1, 0.3, -0.5, 0.6], [0.62, 0.9, 0.45, 0.5]]) { const b = add(slab(s, s, s, 0.03, 0.012), cardboard, x, Y0 + 0.15 + y, z, body); b.geometry.computeBoundingBox(); boxUV(b.geometry, s); }
  const looks = { plain: cardboard.map, fail: boxArt('No one home', '#d92d20'), ok: boxArt('Booked', '#0a8f4e') };
  const parcel = new THREE.Group(); scene.add(parcel); const pmat = new THREE.MeshStandardMaterial({ map: looks.plain, roughness: 0.62 }); const pbox = add(slab(0.92, 0.92, 0.92, 0.035, 0.014), pmat, 0, 0, 0, parcel); boxUV(pbox.geometry, 0.92);
  const chips = [['कल शाम?', 0], ['kal aa jao', 1], ['நாளை மாலை', 1], ['Tomorrow, 6 pm', 0]].map(([t, d], i) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(1.32, 0.454), new THREE.MeshBasicMaterial({ map: chipArt(t, d), transparent: true, opacity: 0, depthWrite: false, toneMapped: false })); m.userData.at = [[-0.98, 0.8], [0.98, 0.98], [-1.0, 0.02], [1.02, 0.1]][i]; m.renderOrder = 5; scene.add(m); return m; });

  // extruded boxes get flat 0..1 mapping on every face
  function boxUV(g, s) { const p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv; for (let i = 0; i < p.count; i++) { const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i)), az = Math.abs(n.getZ(i)); const u = az >= ax && az >= ay ? p.getX(i) * Math.sign(n.getZ(i)) : ax >= ay ? -p.getZ(i) * Math.sign(n.getX(i)) : p.getX(i), v = ay > ax && ay > az ? p.getZ(i) : p.getY(i); uv.setXY(i, u / s + 0.5, v / s + 0.5); } uv.needsUpdate = true; }

  // ------------------------------------------------------------------ story keyframes, one per section
  const K = [
    { cam: [5.8, 2.4, 16.2], look: [0, 1.6, -0.3], turn: -0.62, gate: 0, par: [0.1, 1.5, 1.4], ins: 1, spin: 0, chip: 0, night: 0, go: 0, skin: 'plain' },
    { cam: [1.6, 1.7, 13], look: [0, 1.45, 1.6], turn: -0.12, gate: 1, par: [0.15, 0.47, 4.5], ins: 0, spin: 0.5, chip: 0, night: 1, go: 0, skin: 'fail' },
    { cam: [0.2, 2.2, 14], look: [0, 1.85, 2.4], turn: 0.1, gate: 1, par: [0, 1.75, 4.3], ins: 0, spin: 3.6, chip: 1, night: 0, go: 0, skin: 'fail' },
    { cam: [-1.2, 2.2, 18.5], look: [0.75, 1.5, 0.2], turn: -2.5, gate: 0, par: [0.1, 1.5, 1.4], ins: 1, spin: 6.28, chip: 0, night: 0, go: 0, skin: 'ok' },
    { cam: [-0.4, 1.9, 13.8], look: [0, 1.5, 0], turn: -1.85, gate: 0, par: [0.1, 1.5, 1.4], ins: 1, spin: 6.28, chip: 0, night: 0, go: 15, skin: 'ok' },
  ];
  let target = 0, p = 0, mx = 0, my = 0, px = 0, py = 0, flashAt = -9, visible = true, raf = 0, rolled = 0, lastGo = 0; const look = new THREE.Vector3();

  function size() {
    const w = host.clientWidth, h = host.clientHeight; if (!w || !h) return;
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.fov = w / h < 0.8 ? 50 : w < 900 ? 38 : 28;
    if (w >= 900) camera.setViewOffset(w, h, -w * 0.22, 0, w, h); else camera.setViewOffset(w, h, 0, h * 0.25, w, h);
    camera.updateProjectionMatrix();
  }
  function draw(now) {
    const t = now / 1000; p = still ? target : lerp(p, target, 0.09); px = lerp(px, mx, 0.05); py = lerp(py, my, 0.05);
    const i = Math.min(K.length - 2, Math.floor(p)), u = clamp(p - i), f = ease(u), a = K[i], b = K[i + 1], L = (k) => lerp(a[k], b[k], f), V = (k) => a[k].map((v, n) => lerp(v, b[k][n], f));
    const flash = Math.max(0, 1 - (t - flashAt) / 0.9), blink = flash > 0 ? (Math.sin(flash * 19) > 0 ? 1 : 0) : 0, night = L('night');
    const c = V('cam'); camera.position.set(c[0] + px * 0.9, c[1] - py * 0.4, c[2]); look.set(...V('look')); camera.lookAt(look);
    const turn = L('turn') + px * 0.05, go = i === 3 ? 15 * f * f : L('go'); truck.rotation.y = turn; truck.position.set(-Math.sin(turn) * go, 0, -Math.cos(turn) * go);
    rolled += (go - lastGo) / 0.5; lastGo = go; for (const w of wheels) w.rotation.x = -rolled;
    const gate = L('gate'); hinge.rotation.x = -gate * 1.78; bay.intensity = gate * (3 + night * 9); inside.emissiveIntensity = 0.12 + gate * 0.3; strip.visible = gate > 0.02;
    // lights go down when the delivery fails, and come back when the customer answers
    key.intensity = lerp(2.2, 0.35, night); scene.environmentIntensity = lerp(1, 0.32, night); floor.material.opacity = lerp(0.34, 0.6, night); renderer.toneMappingExposure = lerp(1.05, 1, night);
    tail.emissiveIntensity = 1.6 + night * 2.4 + blink * 5; tailGlow.intensity = (0.5 + blink * 8) * (1 - gate); beam.emissiveIntensity = 2 + blink * 6; head.intensity = (i === 3 ? 18 : 0) + blink * 40;
    const q = V('par'), th = lerp(a.ins, b.ins, f) * turn, arc = Math.sin(u * Math.PI) * (i === 0 ? 0.25 : i === 2 ? 0.45 : 0);
    parcel.position.set(q[0] * Math.cos(th) + q[2] * Math.sin(th) + truck.position.x, q[1] + arc + (L('chip') > 0.4 && !still ? Math.sin(t * 1.3) * 0.05 : 0), q[2] * Math.cos(th) - q[0] * Math.sin(th) + truck.position.z); parcel.rotation.y = L('spin') + turn * lerp(a.ins, b.ins, f); parcel.visible = !(i === 2 && u > 0.62) && i < 3 && !(i === 0 && u < 0.12);
    const skin = looks[(f < 0.5 ? a : b).skin]; if (pmat.map !== skin) { pmat.map = skin; pmat.needsUpdate = true; }
    chips.forEach((m, n) => { const o = clamp(L('chip') * 1.7 - 0.35 - n * 0.12), [ox, oy] = m.userData.at; m.visible = o > 0.01; m.material.opacity = o; m.position.set(parcel.position.x + ox * (0.7 + o * 0.3), parcel.position.y + oy + (still ? 0 : Math.sin(t * 1.2 + n * 1.7) * 0.035), parcel.position.z + 0.6); m.quaternion.copy(camera.quaternion); m.scale.setScalar(0.9 + o * 0.1); });
    renderer.render(scene, camera);
  }
  const loop = (now) => { raf = requestAnimationFrame(loop); if (visible && !document.hidden) draw(now); };
  const ray = new THREE.Raycaster(), pt = new THREE.Vector2();
  new ResizeObserver(() => { size(); if (still) draw(0); }).observe(host);
  size(); draw(performance.now()); if (!still) raf = requestAnimationFrame(loop);
  return {
    setProgress(v) { target = clamp(v, 0, K.length - 1); if (still) draw(0); },
    pointer(x, y) { mx = x; my = y; },
    hit(e) { const r = host.getBoundingClientRect(); pt.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1); ray.setFromCamera(pt, camera); return ray.intersectObject(truck, true).some((h) => h.object !== blob); },
    honk() { flashAt = performance.now() / 1000; if (still) draw(performance.now()); },
    setVisible(v) { visible = v; },
    destroy() { cancelAnimationFrame(raf); renderer.dispose(); renderer.domElement.remove(); },
  };
}
