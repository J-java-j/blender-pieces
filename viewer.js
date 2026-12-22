// One WebGL canvas moves between the three stages; every stage starts as a Cycles still taken from the same camera.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

const PIECES = {
  watch: {
    glb: 'models/watch.json', env: 'img/env-watch.png',
    cam: { target: [0, 0, 20], az: -66, el: 41, dist: 470, roll: -58, fov: 12.7249, aspect: 1.4286 },
    tall: { target: [0, 0, 24], az: -66, el: 38, dist: 470, roll: -14, fov: 18.4, aspect: .62 },
    home: { target: [0, -2.6, 1], fov: 8.3, az: -84, el: 50, roll: -24 }, row: [[.065, -.385], [.56, .075]],
    minor: ['Motion works', 'Reverser wheels', 'Minute flange', 'Mainspring barrel', 'Hairspring', 'Ratchet and crown wheels', 'Crown and stem', 'Winding rotor', 'Bezel']
  },
  engine: {
    glb: 'models/turbofan.json', env: 'img/env-engine.png',
    cam: { target: [0, 0, -24], az: -90, el: 33, dist: 560, roll: -68, fov: 11.2895, aspect: 1.626 },
    tall: { target: [0, 0, -24], az: -90, el: 33, dist: 560, roll: -10, fov: 17.8, aspect: .56 },
    home: { target: [0, 0, -15], fov: 8.6, az: -90, el: 47, roll: -60 }, row: [[.16, -.385], [.60, .03]],
    minor: ['Exhaust plug', 'Rear frame', 'Shafts', 'Split compressor case', 'Spinner', 'Fan frame', 'Chevron bypass duct', 'Outlet guide vanes']
  },
  chest: {
    glb: 'models/chest.json', env: 'img/env-chest.png',
    cam: { target: [0, .07, .405], az: -66, el: 19, dist: 4.3, roll: 0, fov: 21.4603, aspect: 1.25 },
    tall: { target: [0, .07, .47], az: -66, el: 19, dist: 4.3, roll: 0, fov: 19.4, aspect: .98 },
    lid: true
  }
};
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const D = Math.PI / 180;
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const ease = x => (x = clamp(x), x * x * x * (x * (6 * x - 15) + 10));
const V = (x, y, z) => new THREE.Vector3(x, z, -y);            // Blender axes -> three axes

let renderer, canvas, active = null, last = 0;
const state = {};

function boot() {
  canvas = document.createElement('canvas');
  canvas.className = 'live';
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  } catch (e) { return document.body.classList.add('nogl'); }
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.CustomToneMapping;
  renderer.setClearColor(0, 0);
  for (const el of document.querySelectorAll('.stage')) setup(el);
  const seen = new Map();
  const io = new IntersectionObserver(es => {
    for (const e of es) seen.set(e.target, e.intersectionRatio * e.boundingClientRect.height);
    let best = null, m = 60;
    for (const [el, r] of seen) if (r > m) { m = r; best = el; }
    activate(best);
  }, { threshold: [0, .1, .25, .4, .55, .7, .85, 1] });
  document.querySelectorAll('.stage').forEach(el => io.observe(el));
  requestAnimationFrame(loop);
}

// AgX with the same added contrast as the stills
THREE.ShaderChunk.tonemapping_pars_fragment = THREE.ShaderChunk.tonemapping_pars_fragment.replace(
  'vec3 CustomToneMapping( vec3 color ) { return color; }',
  `vec3 CustomToneMapping( vec3 color ) {
    vec3 c = AgXToneMapping( color );
    float l = dot( c, vec3( .2126, .7152, .0722 ) );
    c = mix( vec3( l ), c, 1.16 );
    c = pow( max( c, 0. ), vec3( 1.32 ) ) * 1.13;
    return clamp( c, 0., 1. );
  }`);

async function envMap(url) {
  const im = await new THREE.ImageLoader().loadAsync(url);
  const c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(im, 0, 0);
  const p = g.getImageData(0, 0, c.width, c.height).data, out = new Float32Array(p.length);
  for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
    const i = (y * c.width + x) * 4, o = ((c.height - 1 - y) * c.width + x) * 4;
    for (let k = 0; k < 3; k++) out[o + k] = (p[i + k] / 255) ** 2 * 16;
    out[o + 3] = 1;
  }
  const t = new THREE.DataTexture(out, c.width, c.height, THREE.RGBAFormat, THREE.FloatType);
  t.mapping = THREE.EquirectangularReflectionMapping; t.colorSpace = THREE.LinearSRGBColorSpace;
  t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true;
  const gen = new THREE.PMREMGenerator(renderer), r = gen.fromEquirectangular(t).texture;
  t.dispose(); gen.dispose();
  return r;
}

async function fetchBytes(url, onBytes) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(url + ' ' + r.status);
  if (!r.body) return new Uint8Array(await r.arrayBuffer());
  const rd = r.body.getReader(), parts = []; let n = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; onBytes(n); }
  const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
// models travel as JSON text: an array of base64 chunks of one .glb
async function fetchModel(url, onBytes) {
  const rows = JSON.parse(new TextDecoder().decode(await fetchBytes(url, onBytes)));
  const bin = rows.map(atob), out = new Uint8Array(bin.reduce((a, b) => a + b.length, 0)); let o = 0;
  for (const b of bin) for (let i = 0; i < b.length; i++) out[o++] = b.charCodeAt(i);
  return out.buffer;
}

function setup(el) {
  const id = el.dataset.piece, sec = el.closest('section');
  const s = state[id] = {
    id, el, sec, cfg: PIECES[id], t: 1, goal: 1, rate: 1, az: 0, el_: 0, zoom: 1, vaz: 0, vel: 0, gz: 1, labels: true, mode: 'shaded', lod: 0, auto: !calm,
    slider: sec.querySelector('input[type=range]'), status: sec.querySelector('.status'), name: sec.querySelector('.partname'), clock: 0
  };
  still(s); addEventListener('resize', () => still(s));
  s.slider?.addEventListener('input', () => { s.auto = false; s.seq = null; s.goal = s.slider.value / 1000; s.rate = 6; });
  sec.querySelectorAll('button[data-mode]').forEach(b => b.addEventListener('click', () => {
    s.mode = b.dataset.mode; sec.querySelectorAll('button[data-mode]').forEach(q => q.setAttribute('aria-pressed', q === b)); look(s);
  }));
  sec.querySelectorAll('button[data-lod]').forEach(b => b.addEventListener('click', () => {
    s.lod = +b.dataset.lod; sec.querySelectorAll('button[data-lod]').forEach(q => q.setAttribute('aria-pressed', q === b)); look(s);
  }));
  sec.querySelector('button[data-labels]')?.addEventListener('click', e => { s.labels = !s.labels; e.currentTarget.setAttribute('aria-pressed', s.labels); });
  // drag: sideways spins the object about its own axis, up/down tilts it; pinch or ctrl-wheel zooms
  const pts = new Map(); let pinch = 0, moved = 0;
  el.addEventListener('pointerdown', e => {
    if (e.target.closest('button,input,a')) return;
    pts.set(e.pointerId, [e.clientX, e.clientY]); moved = 0; el.setPointerCapture(e.pointerId); el.classList.add('grab');
  });
  el.addEventListener('pointermove', e => {
    const p = pts.get(e.pointerId);
    if (!p) { if (e.pointerType === 'mouse') s.hover = [e.clientX, e.clientY]; return; }
    const dx = e.clientX - p[0], dy = e.clientY - p[1]; moved += Math.abs(dx) + Math.abs(dy);
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 2) {
      const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (pinch) s.gz = clamp(s.gz * d / pinch, .8, 6); pinch = d;
    } else { s.vaz -= dx * .045; if (e.pointerType === 'mouse') s.vel += dy * .03; }
  });
  const up = e => {
    if (pts.has(e.pointerId) && moved < 6) { s.hover = [e.clientX, e.clientY]; s.tap = true; }
    pts.delete(e.pointerId); pinch = 0; if (!pts.size) el.classList.remove('grab');
  };
  el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  el.addEventListener('pointerleave', () => { s.hover = null; pick(s, null); });
  el.addEventListener('wheel', e => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); s.gz = clamp(s.gz * Math.exp(-e.deltaY * .01), .8, 6); } }, { passive: false });
  el.addEventListener('keydown', e => {
    const k = { ArrowLeft: [-6, 0], ArrowRight: [6, 0], ArrowUp: [0, 4], ArrowDown: [0, -4] }[e.key];
    if (k && e.target === el) { e.preventDefault(); s.vaz += k[0]; s.vel += k[1]; }
    if ((e.key === '+' || e.key === '=') && e.target === el) s.gz = clamp(s.gz * 1.2, .8, 6);
    if (e.key === '-' && e.target === el) s.gz = clamp(s.gz / 1.2, .8, 6);
  });
  sec.querySelector('button[data-zoom]')?.addEventListener('click', e => { s.gz = s.gz > 1.3 ? 1 : 2.4; e.currentTarget.textContent = s.gz > 1.3 ? 'Zoom out' : 'Zoom in'; });
}

async function load(s) {
  if (s.loading) return; s.loading = true;
  try {
    const mb = n => (n / 1e6).toFixed(1);
    const [buf, env] = await Promise.all([fetchModel(s.cfg.glb, n => { if (s.status) s.status.textContent = 'Loading the 3D model, ' + mb(n) + ' MB'; }), envMap(s.cfg.env)]);
    const ld = new GLTFLoader(); ld.setMeshoptDecoder(MeshoptDecoder);
    const g = await ld.parseAsync(buf, '');
    const sc = s.scene = new THREE.Scene(); s.env = env; s.rotm = new THREE.Euler(); sc.add(g.scene);
    s.root = g.scene; s.cam = new THREE.PerspectiveCamera(20, 1, 1, 5000);
    if (s.id === 'chest') { s.cam.near = .1; s.cam.far = 60; }
    s.parts = [];
    g.scene.updateMatrixWorld(true);
    g.scene.traverse(o => { if (o.userData.ex || o.userData.open !== undefined || o.isMesh) prep(s, o); });
    if (s.cfg.lid) ground(s);
    labels(s); look(s);
    await renderer.compileAsync?.(sc, s.cam).catch(() => 0);
    s.ready = true; if (s.status && s.id !== 'chest') s.status.textContent = '';
    if (active === s) attach(s);
  } catch (e) {
    console.error(e); if (s.status) s.status.textContent = '3D view could not load here. The image above is the full-quality render.';
  }
}

function prep(s, o) {
  const u = o.userData;
  if (u.ex) {                                                    // remember how the file placed the mesh relative to the part's own pivot
    const p = { o, name: u.name || o.name, u, home: V(...u.home), ex: V(...u.ex), t0: u.t0, t1: u.t1, label: u.label };
    p.q = new THREE.Quaternion().setFromEuler(new THREE.Euler(u.rot[0], u.rot[1], u.rot[2], 'ZYX'));
    p.q.set(p.q.x, p.q.z, -p.q.y, p.q.w);
    const H = new THREE.Matrix4().compose(p.home, p.q, new THREE.Vector3(1, 1, 1));
    o.updateMatrix(); p.Q = H.invert().multiply(o.matrix);
    o.matrixAutoUpdate = false; p.k = -1;
    s.parts.push(p); o.userData.part = p;
  }
  if (o.isMesh) {
    const fix = m => {
      if (m.userData.done) return m; m.userData.done = true;
      if (/crystal/i.test(m.name)) return new THREE.MeshPhysicalMaterial({ name: m.name, color: 0, roughness: .02, metalness: 0, ior: 1.6, transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor, depthWrite: false, envMapIntensity: .35 });
      for (const t of ['normalMap', 'map', 'roughnessMap']) if (m[t]) m[t].anisotropy = 8;
      if (/treasure/i.test(m.name)) m.color.setRGB(1, .84, .58);
      if (/ruby/i.test(m.name)) { m.emissive.setRGB(.045, 0, .003); m.envMapIntensity = 1.3; }
      return m;
    };
    s.mats ??= new Map();
    const get = m => {
      if (!s.mats.has(m)) { const q = fix(m); q.envMap = s.env; if (!/crystal|ruby/i.test(q.name)) q.envMapIntensity = q.metalness > .5 && !q.metalnessMap ? 1.05 : 1.7; s.mats.set(m, q); }
      return s.mats.get(m);
    };
    o.material = Array.isArray(o.material) ? o.material.map(get) : get(o.material);
    o.userData.base = o.material;
  }
}

function ground(s) {
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const l = s.key = new THREE.DirectionalLight(0xfff0dc, 1.9); l.castShadow = true;
  l.shadow.mapSize.set(2048, 2048); l.shadow.bias = -.0006; l.shadow.normalBias = .006; l.shadow.radius = 5;
  Object.assign(l.shadow.camera, { left: -1.1, right: 1.1, top: 1.1, bottom: -1.1, near: .5, far: 8 });
  s.scene.add(l, l.target); l.target.position.set(0, .35, 0);
  s.root.traverse(o => { if (o.isMesh) o.castShadow = o.receiveShadow = true; });
  const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d');
  g.filter = 'blur(20px)'; g.fillStyle = 'rgba(4,14,16,.85)'; g.fillRect(58, 80, 140, 96);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1.8, 1.8), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false, toneMapped: false }));
  const f = new THREE.Mesh(new THREE.PlaneGeometry(6, 6), new THREE.ShadowMaterial({ color: 0x04100f, opacity: .22 }));
  for (const q of [m, f]) { q.rotation.x = -Math.PI / 2; q.userData.isWire = true; s.scene.add(q); } m.position.y = .001; f.receiveShadow = true;
}

function look(s) {                                               // shading modes and levels of detail
  if (!s.scene) return;
  s.root.traverse(o => {
    if (!o.isMesh || o.userData.isWire) return;
    let n = o.name, p = o; while (p && !/^SM_/.test(n)) { p = p.parent; n = p?.name || ''; if (!p) break; }
    if (s.id === 'chest') { const l = /LOD(\d)/.exec(n); o.visible = (l ? +l[1] : 0) === s.lod; }
    o.userData.wire?.removeFromParent(); o.userData.wire = null;
    const glass = /crystal/i.test(o.userData.base.name || '');
    if (s.mode === 'shaded') { o.material = o.userData.base; if (glass) o.visible = true; }
    if (s.mode === 'wire') {
      if (glass) { o.visible = false; return; }
      o.material = new THREE.MeshStandardMaterial({ color: 0xf4f1ea, roughness: .75, envMap: s.env, envMapIntensity: 1.5, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
      const w = new THREE.Mesh(o.geometry, new THREE.MeshBasicMaterial({ color: 0x14110c, wireframe: true, transparent: true, opacity: s.id === 'chest' ? .5 : .2 }));
      w.userData.isWire = true; o.add(w); o.userData.wire = w;
    }
    if (s.mode === 'normal') { const b = o.userData.base; o.material = new THREE.MeshNormalMaterial({ normalMap: b.normalMap, normalScale: b.normalScale }); }
    if (s.mode === 'map') { const b = o.userData.base; o.material = new THREE.MeshBasicMaterial({ map: b.map, toneMapped: false }); }
  });
  if (s.id === 'chest') {
    let n = 0; s.root.traverse(o => { if (o.isMesh && o.visible && !o.userData.isWire) n += o.geometry.index.count / 3; });
    s.status.textContent = Math.round(n).toLocaleString('en-US') + ' triangles';
  }
}

function pose(s, time) {
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), hinge = new THREE.Vector3(1, 0, 0), one = new THREE.Vector3(1, 1, 1), v = new THREE.Vector3();
  for (const p of s.parts) {
    const k = ease((s.t - p.t0) / Math.max(1e-6, p.t1 - p.t0)), u = p.u;
    let a = 0;
    if (u.spin) a = u.step ? Math.floor(time * 8 + 1e-6) / 8 : time;       // 8 beats a second
    if (u.spin) a *= u.spin * 2 * Math.PI * (u.step && s.id === 'watch' ? 1 : 1);
    if (u.osc) a = Math.sin(time * 4 * 2 * Math.PI) * u.osc * D;            // balance: 4 Hz
    if (u.rock) a = (Math.floor(time * 8) % 2 ? 1 : -1) * u.rock * D;
    if (u.rotor) a = Math.sin(time * .9) * .5;
    if (u.lid) a = -108 * D * s.t;
    if (k === p.k && a === p.a) continue;
    p.k = k; p.a = a;
    v.copy(p.home).addScaledVector(p.ex, k);
    q.setFromAxisAngle(u.lid ? hinge : up, a).multiply(p.q);
    p.o.matrix.compose(v, q, one).multiply(p.Q); p.o.matrixWorldNeedsUpdate = true;
  }
}

const X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3();
const nudge = (s, w, h) => w <= 900 || w < h ? 0 : s.cfg.lid ? .14 : clamp((w / h - s.cfg.cam.aspect) * .14, 0, .07);
function still(s) { const w = s.el.clientWidth, h = s.el.clientHeight, p = s.el.querySelector('.poster'); if (p) p.style.transform = `translateX(${nudge(s, w, h) * w}px)`; }
function camera(s) {
  const w = s.el.clientWidth, h = s.el.clientHeight, A = w / h, c = s.cfg, wide = A > 1;
  const b = wide ? c.cam : c.tall, near = c.home ? ease(1 - s.t) : 0;
  const mix = (a, q) => a + (q - a) * near;
  const tgt = c.home ? b.target.map((x, i) => mix(x, c.home.target[i])) : b.target;
  let f = Math.tan((c.home ? mix(b.fov, c.home.fov * (wide ? 1 : 1.25)) : b.fov) * D / 2);
  if (A < b.aspect) f *= b.aspect / A;
  s.cam.fov = 2 * Math.atan(f / s.zoom) / D; s.cam.aspect = A;
  const shift = nudge(s, w, h);
  s.cam.setViewOffset(w, h, -shift * w, 0, w, h);
  const H = c.home, az = ((H ? mix(b.az, H.az) : b.az) + s.az) * D, el = clamp((H ? mix(b.el, H.el) : b.el) + s.el_, -80, 88) * D, r = (H ? mix(b.roll, H.roll) : b.roll) * D;
  Z.set(Math.cos(az) * Math.cos(el), Math.sin(az) * Math.cos(el), Math.sin(el));
  const right = X.set(-Math.sin(az), Math.cos(az), 0), upv = Y.crossVectors(Z, right);
  const t = V(...tgt), pos = V(tgt[0] + Z.x * b.dist, tgt[1] + Z.y * b.dist, tgt[2] + Z.z * b.dist);
  const u = upv.clone().multiplyScalar(Math.cos(r)).addScaledVector(right, -Math.sin(r));
  if (s.scene) {
    const B = (z, r_) => { const m = new THREE.Matrix4(); return m.makeBasis(V(r_.x, r_.y, r_.z), V(...new THREE.Vector3().crossVectors(z, r_).toArray()), V(z.x, z.y, z.z)); };
    const roll = (z, r_, a) => { const y = new THREE.Vector3().crossVectors(z, r_); return r_.clone().multiplyScalar(Math.cos(a)).addScaledVector(y, Math.sin(a)); };
    const zb = b.az * D, eb = b.el * D, z0 = new THREE.Vector3(Math.cos(zb) * Math.cos(eb), Math.sin(zb) * Math.cos(eb), Math.sin(eb)), r0 = new THREE.Vector3(-Math.sin(zb), Math.cos(zb), 0);
    const m0 = B(z0, roll(z0, r0, b.roll * D)), m1 = B(Z.clone(), roll(Z, right, r));
    s.rotm.setFromRotationMatrix(m1.multiply(m0.invert()));
    if (s.mats) for (const m of s.mats.values()) m.envMapRotation?.copy(s.rotm);
    s.scene.environmentRotation.copy(s.rotm);
  }
  if (s.key) s.key.position.copy(V(...[0, 1, 2].map(i => [0, 0, .35][i] + right.getComponent(i) * -2.4 + upv.getComponent(i) * 3.6 + Z.getComponent(i) * 2.0)));
  s.cam.up.copy(V(u.x, u.y, u.z)); s.cam.position.copy(pos); s.cam.lookAt(t); s.cam.updateProjectionMatrix(); s.cam.updateMatrixWorld();
}

function attach(s) {
  s.el.insertBefore(canvas, s.el.querySelector('.over')); size(s);
  s.t = s.goal = 1; s.clock = s.clock || 0; step(s, 0); renderer.render(s.scene, s.cam);
  s.el.classList.add('on');
  if (s.auto && !s.seq) s.seq = s.cfg.lid ? [[1.0, 1], [2.2, 0], [1.2, 0], [2.4, 1]] : [[1.1, 1], [3.4, 0], [2.4, 0], [4.6, 1]];
}
function size(s) { const w = s.el.clientWidth, h = s.el.clientHeight; if (s.w !== w || s.h !== h || canvas.dataset.for !== s.id) { s.w = w; s.h = h; canvas.dataset.for = s.id; renderer.setSize(w, h, false); } }
function activate(el) {
  const s = el ? state[el.dataset.piece] : null;
  if (s === active) return;
  if (active) active.el.classList.remove('on');
  active = s; if (!s) return;
  if (s.ready) attach(s); else load(s);
}

function step(s, dt) {
  s.clock += dt;
  if (s.seq) {                                                   // opening demo: together, pause, apart
    const [d, to] = s.seq[0]; s.sf ??= s.t; s.st = (s.st || 0) + dt;
    s.t = s.goal = s.sf + (to - s.sf) * clamp(s.st / d);
    if (s.st >= d) { s.seq.shift(); s.st = 0; s.sf = s.t; if (!s.seq.length) { s.seq = null; s.sf = null; s.auto = false; } }
    if (s.slider) s.slider.value = s.t * 1000;
  } else s.t += (s.goal - s.t) * Math.min(1, dt * s.rate);
  s.vaz *= Math.exp(-dt * 7); s.vel *= Math.exp(-dt * 7);
  s.az += s.vaz * Math.min(1, dt * 60) * .16; s.el_ = clamp(s.el_ + s.vel * Math.min(1, dt * 60) * .16, -60, 46);
  s.zoom += (s.gz - s.zoom) * Math.min(1, dt * 7);
  camera(s); pose(s, calm ? 0 : s.clock);
}

function loop(now) {
  requestAnimationFrame(loop);
  const dt = Math.min(.05, (now - last) / 1000 || 0); last = now;
  const s = active; if (!s?.ready || document.hidden || window.__hold) return;
  size(s); step(s, dt); renderer.render(s.scene, s.cam); drawLabels(s);
  if (s.hover && (s.tap || now - (s.ph || 0) > 90)) { s.ph = now; s.tap = false; pick(s, s.hover); }
}

// ---- callouts: one leader per named part, set in a tidy row beside the stack
function labels(s) {
  const box = s.el.querySelector('.labels'); if (!box || !s.parts.length) return;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); box.append(svg);
  s.labs = [];
  const bb = new THREE.Box3();
  for (const p of s.parts) {
    if (!p.label) continue;
    bb.makeEmpty(); p.o.traverse(o => { if (o.isMesh) { o.geometry.computeBoundingBox(); bb.union(o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld)); } });
    const c = bb.getCenter(new THREE.Vector3());
    const e = document.createElement('span'); e.textContent = p.label; box.append(e);
    const l = document.createElementNS(svg.namespaceURI, 'path'); svg.append(l);
    s.labs.push({ p, e, l, c: c.sub(p.home), z: p.home.y + p.ex.y, near: /gearbox/i.test(p.label) });
    s.labs.at(-1).z += s.labs.at(-1).c.y;
  }
  s.labs.sort((i, j) => j.z - i.z);
}
function drawLabels(s) {
  if (!s.labs) return;
  const w = s.w, h = s.h, vis = s.labels && w >= 860 && s.zoom < 1.25 ? clamp((s.t - .9) / .1) : 0;
  const box = s.el.querySelector('.labels'); box.style.opacity = vis; if (!vis) return;
  const P = v => { v.project(s.cam); return [(v.x + 1) / 2 * w, (1 - v.y) / 2 * h]; };
  const Hf = Math.min(h, w / s.cfg.cam.aspect), [p, q] = s.cfg.row, far = s.labs.filter(l => !l.near);
  const top = Math.max(84, h / 2 + p[1] * Hf), end = h / 2 + q[1] * Hf;
  const drop = s.cfg.minor.slice(0, Math.max(0, far.length - 1 - Math.floor((end - top) / 21)));   // short window: fewer callouts
  const n = far.length - drop.length; let i = 0;
  for (const l of s.labs) {
    const off = drop.includes(l.p.label); l.e.hidden = off; l.l.style.display = off ? 'none' : ''; if (off) continue;
    const a = P(l.c.clone().add(l.p.home).addScaledVector(l.p.ex, l.p.k)), f = n > 1 ? i / (n - 1) : 0;
    const x = l.near ? a[0] + .07 * Hf : w / 2 + (p[0] + (q[0] - p[0]) * f) * Hf, y = l.near ? a[1] + .055 * Hf : top + (end - top) * f;
    if (!l.near) i++;
    l.e.style.transform = `translate(${x + 7}px,${y}px) translateY(-50%)`;
    l.l.setAttribute('d', `M${a[0]} ${a[1]}L${x} ${y}`);
  }
}

const ray = new THREE.Raycaster();
function pick(s, xy) {
  let hit = null;
  if (xy && s.parts?.length) {
    const r = s.el.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2((xy[0] - r.left) / r.width * 2 - 1, 1 - (xy[1] - r.top) / r.height * 2), s.cam);
    for (const h of ray.intersectObjects(s.root.children, true)) {
      if (h.object.userData.isWire || /crystal/i.test(h.object.userData.base?.name || '') && s.t < .5) continue;
      let o = h.object; while (o && !o.userData.part) o = o.parent; hit = o?.userData.part; break;
    }
  }
  if (hit === s.hit) return; s.hit = hit;
  if (s.name) s.name.textContent = hit ? hit.name.replace(/^SM_Chest_|_LOD\d$|[._]\d+$/g, '').replace(/_/g, ' ') : '';
}

window.__v = { state, get renderer() { return renderer; }, step, camera, pose, drawLabels, activate, THREE };
boot();
