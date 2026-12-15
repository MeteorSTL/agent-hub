// Live 3D members for the office (art.json "chars": { "<key>": { "model": "chars3d/<key>.glb", ... } }): one shared
// WebGL renderer draws each member's model in turn and copies the picture onto that member's own <canvas>, so the
// office keeps stacking members and furniture the way it always has (one element each, ordered by depth).
// The model: a glTF whose animations are named after the office's actions (idle, walk, work, sleep, coffee, read,
// snack, chat, chatcoffee, chatsnack; a missing one falls back to coffee/snack/idle), feet at the origin, facing +Z,
// props named Prop_Mug / Prop_Coffee / Prop_Cookie / Prop_Book / Prop_Pages that show only in their action,
// and conformal clay facial expression parts (Expr_EyeHappy_*, Expr_EyeSleep_*, Expr_EyeStar_*, Expr_Blush_*,
// Expr_MouthSmile / Open / Eat / Focus, Expr_Brow_* / Brow_*) supporting both action-driven and manual expressions!
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';

export const EXPRESSIONS = [
  { key: 'auto',      label: '動作自動（預設）' },
  { key: 'neutral',   label: '自然預設' },
  { key: 'happy',     label: '開心微笑 ^_^' },
  { key: 'wink',      label: '俏皮眨眼 ;)' },
  { key: 'talk',      label: '開心說話 :D' },
  { key: 'yum',       label: '美味嚼嚼' },
  { key: 'focus',     label: '專注工作' },
  { key: 'surprised', label: '驚喜星星眼 ✨' },
  { key: 'sleep',     label: '香甜熟睡 u_u' },
  { key: 'blush',     label: '害羞臉紅' },
];

// the office's view: x runs to the screen's right and down, y to the left and down, the camera 30 degrees above the
// floor (a tile x step is twice as wide as it is tall on screen). World: X = tile x, Z = tile y, Y up.
const EL = Math.PI / 6;
export const PX = 100;               // screen px per model unit (the figurines are about 1 unit tall: about 85 px)
export const BOX = { w: 128, up: 128, down: 12 }; // the canvas, in px: as wide as w, from `up` above the feet to `down` below

const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.96;
renderer.setClearColor(0x000000, 0);
renderer.localClippingEnabled = true;
const scene = new THREE.Scene();
scene.add(new THREE.HemisphereLight(0xfff7ee, 0x8f7f70, 1.45));
const key = new THREE.DirectionalLight(0xfff2e2, 2.05); key.position.set(2, 4, 3); scene.add(key);
const fill = new THREE.DirectionalLight(0xf3ecff, 0.55); fill.position.set(-2.5, 2.0, 2.5); scene.add(fill);
const rim = new THREE.DirectionalLight(0xdfe8ff, 0.85); rim.position.set(-3, 2.5, -2); scene.add(rim);

const camera = new THREE.OrthographicCamera(-BOX.w / 2 / PX, BOX.w / 2 / PX, BOX.up / PX, -BOX.down / PX, -20, 20);
const d = new THREE.Vector3(1, Math.tan(EL) * Math.SQRT2, 1).normalize();
camera.position.copy(d.multiplyScalar(10)); camera.up.set(0, 1, 0); camera.lookAt(0, 0, 0);

// Dedicated portrait close-up camera for the Facial Expression Preview Grid (cameraMode: 'face')
const faceCam = new THREE.OrthographicCamera(-0.27, 0.27, 0.27, -0.27, -20, 20);

// Soft radial ground contact shadow disc beneath standing/walking figurines (hidden while sleeping)
const shadowTex = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  const rad = g.createRadialGradient(32, 32, 4, 32, 32, 30);
  rad.addColorStop(0, 'rgba(38, 28, 22, 0.30)');
  rad.addColorStop(0.55, 'rgba(38, 28, 22, 0.14)');
  rad.addColorStop(1, 'rgba(38, 28, 22, 0)');
  g.fillStyle = rad; g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
})();
const shadowPlane = new THREE.Mesh(
  new THREE.PlaneGeometry(0.56, 0.56),
  new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false })
);
shadowPlane.rotation.x = -Math.PI / 2;
shadowPlane.position.y = 0.002;
shadowPlane.visible = false;
scene.add(shadowPlane);

const loader = new GLTFLoader();
const models = new Map(); // url -> { done, val: { root, clips } | null }
function load(url) {
  const e = { done: false, val: null };
  models.set(url, e);
  loader.loadAsync(url).then((g) => { e.val = { root: g.scene, clips: g.animations }; }).catch((x) => console.warn('office 3d:', url, x.message)).finally(() => { e.done = true; });
}
const CLIP = { chatcoffee: 'coffee', chatsnack: 'snack' };
const PROPS = {
  coffee: ['Prop_Mug', 'Prop_Coffee'],
  chatcoffee: ['Prop_Mug', 'Prop_Coffee'],
  snack: ['Prop_Cookie'],
  chatsnack: ['Prop_Cookie'],
  read: ['Prop_Book', 'Prop_Pages'],
};
const SLOW = 1 / 3; // the actions are 1 s loops; the office's sprite actions take 3 s (walking keeps 1 s: one stride pair)
const EXPR_BONE_NAMES = [
  'eyelid_L', 'eyelid_R', 'eye_iris_L', 'eye_iris_R', 'brow_L', 'brow_R',
  'expr_eye_happy_L', 'expr_eye_happy_R', 'expr_eye_sleep', 'expr_eye_star',
  'expr_blush', 'expr_mouth_base', 'expr_mouth_smile', 'expr_mouth_open',
  'expr_mouth_eat', 'expr_mouth_focus',
];
const Z_AXIS = new THREE.Vector3(0, 0, 1);
// Exact 2:1 isometric desk-edge occlusion normal when facing +Z ([0, 1]) toward the desk:
// Camera looks from D = (0.6124, 0.5000, 0.6124), so D x (1,0,0) = (0, 0.6124, -0.5000) keeps points above the desk top edge!
const DESK_CLIP_NORM = new THREE.Vector3(0, 1, -Math.sqrt(2 / 3)).normalize();
// Upper-body / arm / head / hair-front / wing meshes stay 100% UNCLIPPED so hands & sleeves extend ON TOP OF the keyboard!
// (Explicitly keep OrnHead/Ornament/Star_Hair unclipped while letting OrnWaist_*/Star_Waist clip cleanly under the desk!)
const DESK_KEEP_RE = /^(Sleeve|Cuff|Hand|Arm|Head|Neck|Collar|Bow_Neck|NeckBow|NeckTie|Scarf|Eye_|Mouth|Brow_|Expr_|Beauty|Blush|Horn_|Ear_|CatEar_|OrnHead|Ornament|Star_Hair|HairFlower|HairBow|HairBun|Hair_(Bangs|Ahoge|Side|Braid|Bun|Clip|Flower|Bow|Ribbon|Tassel)|Braid|Wing_|Prop_)/i;

const live = new Map(); // canvas -> one member's copy
function make(canvas, m) {
  const model = clone(m.root), holder = new THREE.Group();
  holder.add(model); scene.add(holder);
  const mixer = new THREE.AnimationMixer(model), actions = {};
  for (const c of m.clips) actions[c.name.replace(/^.*\|/, '')] = mixer.clipAction(c);

  const props = [];
  const bones = {};
  const restBones = {};
  const face = {
    eyeL: [], eyeR: [], lidL: [], lidR: [], browL: [], browR: [],
    happyL: [], happyR: [], sleepEyes: [], starEyes: [], blush: [],
    mouthBase: [], mouthSmile: [], mouthOpen: [], mouthEat: [], mouthFocus: [],
    hasNativeBrows: false,
  };
  let headObj = null;
  const deskClipMats = [];

  model.traverse((o) => {
    if (o.isBone) {
      bones[o.name] = o;
      if (EXPR_BONE_NAMES.includes(o.name)) {
        restBones[o.name] = {
          pos: o.position.clone(),
          quat: o.quaternion.clone(),
          scale: o.scale.clone(),
        };
      }
    }
    if (/^Prop_/.test(o.name)) { props.push(o); o.visible = false; }
    if (o.isMesh) {
      o.frustumCulled = false;
      const n = o.name;
      if (!DESK_KEEP_RE.test(n) && o.material) {
        if (Array.isArray(o.material)) {
          o.material = o.material.map((mat) => { const cm = mat.clone(); deskClipMats.push(cm); return cm; });
        } else {
          const cm = o.material.clone();
          o.material = cm;
          deskClipMats.push(cm);
        }
      }
      if (n === 'Head') headObj = o;
      if (/^Eye_Lid_L$/.test(n)) face.lidL.push(o);
      else if (/^Eye_Lid_R$/.test(n)) face.lidR.push(o);
      else if (/^Eye_.*_L$/.test(n)) face.eyeL.push(o);
      else if (/^Eye_.*_R$/.test(n)) face.eyeR.push(o);
      else if (/^(Expr_)?Brow_L$/.test(n)) { face.browL.push(o); if (n === 'Brow_L') face.hasNativeBrows = true; }
      else if (/^(Expr_)?Brow_R$/.test(n)) { face.browR.push(o); if (n === 'Brow_R') face.hasNativeBrows = true; }
      else if (/^Expr_EyeHappy_L$/.test(n)) face.happyL.push(o);
      else if (/^Expr_EyeHappy_R$/.test(n)) face.happyR.push(o);
      else if (/^Expr_EyeSleep_/.test(n)) face.sleepEyes.push(o);
      else if (/^Expr_EyeStar_/.test(n)) face.starEyes.push(o);
      else if (/^Expr_Blush_/.test(n)) face.blush.push(o);
      else if (/^Mouth/.test(n)) face.mouthBase.push(o);
      else if (n === 'Expr_MouthSmile') face.mouthSmile.push(o);
      else if (/^Expr_MouthOpen/.test(n)) face.mouthOpen.push(o);
      else if (/^Expr_MouthEat/.test(n)) face.mouthEat.push(o);
      else if (n === 'Expr_MouthFocus') face.mouthFocus.push(o);
    }
  });

  // Compute head center height for face portrait close-up camera
  model.updateMatrixWorld(true);
  let headY = 0.68;
  if (headObj) {
    if (!headObj.geometry.boundingBox) headObj.geometry.computeBoundingBox();
    const hb = headObj.geometry.boundingBox.clone().applyMatrix4(headObj.matrixWorld);
    headY = hb.getCenter(new THREE.Vector3()).y;
  }

  // Exact desk-edge clipping plane in world/model space (Y - 0.8165 * Z >= 0.376 terminates torso flush along wooden desk rim!)
  const deskPlane = new THREE.Plane(DESK_CLIP_NORM.clone(), -DESK_CLIP_NORM.y * 0.376);

  // Lying down (sleep):
  // - 'bed': aligned straight along bed axis (-Z = UP-RIGHT onto the white pillow, +Z = DOWN-LEFT along purple blanket, face gently propped +8° upward!)
  // - 'sofa': aligned along lounge sofa axis (-X = UP-LEFT along sofa cushion, +X = DOWN-RIGHT, face upward!)
  const computeLie = (quat) => {
    const lie = new THREE.Group();
    lie.quaternion.copy(quat);
    lie.updateMatrixWorld(true);
    const box = new THREE.Box3();
    model.traverse((o) => {
      if (!o.isMesh || /^(Prop_|Expr_)/.test(o.name)) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      const b = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld).applyMatrix4(lie.matrixWorld);
      box.union(b);
    });
    const c = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
    const minY = box.isEmpty() ? 0 : box.min.y;
    return { q: quat.clone(), at: new THREE.Vector3(-c.x, -minY, -c.z) };
  };
  const bedBaseQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2 + 0.14, 0, 0));
  const sleepBed = computeLie(bedBaseQ);
  const sleepSofa = computeLie(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2).multiply(bedBaseQ.clone()));
  return {
    holder, model, mixer, actions, props, bones, restBones, face, headY, deskClipMats, deskPlane, deskClipped: false,
    now: '', yaw: null, sleepBed, sleepSofa,
    canvas, ctx: canvas.getContext('2d'),
  };
}

function setVis(arr, v) { for (const m of arr) m.visible = v; }

function applyExpression(it, expr) {
  const { bones, restBones, face } = it;
  // Auto mode: let the glTF action clip animate facial bones, and snap visibility cleanly on < 0.45 scale
  // so 0.25s crossfades between actions NEVER show half-shrunk mouths or eyes!
  if (!expr || expr === 'auto') {
    const on = (bn) => !bones[bn] || bones[bn].scale.x >= 0.45;
    setVis(face.lidL, on('eyelid_L'));
    setVis(face.lidR, on('eyelid_R'));
    setVis(face.eyeL, on('eye_iris_L'));
    setVis(face.eyeR, on('eye_iris_R'));
    setVis(face.browL, on('brow_L'));
    setVis(face.browR, on('brow_R'));
    setVis(face.happyL, on('expr_eye_happy_L'));
    setVis(face.happyR, on('expr_eye_happy_R'));
    setVis(face.sleepEyes, on('expr_eye_sleep'));
    setVis(face.starEyes, on('expr_eye_star'));
    setVis(face.blush, on('expr_blush'));
    setVis(face.mouthBase, on('expr_mouth_base'));
    setVis(face.mouthSmile, on('expr_mouth_smile'));
    setVis(face.mouthOpen, on('expr_mouth_open'));
    setVis(face.mouthEat, on('expr_mouth_eat'));
    setVis(face.mouthFocus, on('expr_mouth_focus'));
    return;
  }

  // Manual expression override: reset facial bones cleanly to rest pose before applying crisp preset!
  for (const bn of EXPR_BONE_NAMES) {
    const b = bones[bn], r = restBones[bn];
    if (!b || !r) continue;
    b.position.copy(r.pos);
    b.quaternion.copy(r.quat);
    b.scale.set(1, 1, 1);
  }

  let eyeL = true, eyeR = true, happyL = false, happyR = false, sleepE = false, starE = false;
  let blush = false, blushScale = 1.0, mouth = 'base', eatScale = 1.0;
  let browVis = face.hasNativeBrows, browDz = 0, browLRot = 0, browRRot = 0;

  if (expr === 'happy') {
    eyeL = eyeR = false; happyL = happyR = true; mouth = 'smile'; blush = true; blushScale = 0.96; browVis = true; browDz = 0.005;
  } else if (expr === 'wink') {
    eyeL = true; eyeR = false; happyL = false; happyR = true; mouth = 'smile'; blush = true; blushScale = 0.96;
    browVis = true; browDz = 0.004; browLRot = 5; browRRot = -6;
  } else if (expr === 'talk') {
    mouth = 'open'; blush = true; blushScale = 0.90; browVis = true; browDz = 0.004;
  } else if (expr === 'yum') {
    eyeL = eyeR = false; happyL = happyR = true; mouth = 'eat'; blush = true; blushScale = 1.0; browVis = true; browDz = 0.004;
  } else if (expr === 'focus') {
    mouth = 'focus'; browVis = true; browDz = -0.006; browLRot = -14; browRRot = 14;
  } else if (expr === 'surprised') {
    starE = true; mouth = 'eat'; eatScale = 1.15; blush = true; blushScale = 0.92; browVis = true; browDz = 0.011;
  } else if (expr === 'sleep') {
    eyeL = eyeR = false; sleepE = true; mouth = 'eat'; eatScale = 0.72; blush = true; blushScale = 0.94; browVis = false;
  } else if (expr === 'blush') {
    mouth = 'smile'; blush = true; blushScale = 1.0; browVis = true; browDz = 0.003; browLRot = 10; browRRot = -10;
  }

  setVis(face.lidL, eyeL); setVis(face.eyeL, eyeL);
  setVis(face.lidR, eyeR); setVis(face.eyeR, eyeR);
  setVis(face.happyL, happyL); setVis(face.happyR, happyR);
  setVis(face.sleepEyes, sleepE);
  setVis(face.starEyes, starE);
  setVis(face.blush, blush);
  if (bones.expr_blush) bones.expr_blush.scale.setScalar(blushScale);
  setVis(face.mouthBase, mouth === 'base');
  setVis(face.mouthSmile, mouth === 'smile');
  setVis(face.mouthOpen, mouth === 'open');
  setVis(face.mouthEat, mouth === 'eat');
  if (bones.expr_mouth_eat) bones.expr_mouth_eat.scale.set(eatScale, eatScale, 1);
  setVis(face.mouthFocus, mouth === 'focus');

  setVis(face.browL, browVis); setVis(face.browR, browVis);
  if (browVis) {
    if (bones.brow_L && restBones.brow_L) {
      bones.brow_L.position.y = restBones.brow_L.pos.y + browDz;
      bones.brow_L.quaternion.copy(restBones.brow_L.quat).multiply(new THREE.Quaternion().setFromAxisAngle(Z_AXIS, browLRot * Math.PI / 180));
    }
    if (bones.brow_R && restBones.brow_R) {
      bones.brow_R.position.y = restBones.brow_R.pos.y + browDz;
      bones.brow_R.quaternion.copy(restBones.brow_R.quat).multiply(new THREE.Quaternion().setFromAxisAngle(Z_AXIS, browRRot * Math.PI / 180));
    }
  }
}

function play(it, anim) {
  const want = it.actions[anim] ? anim : (it.actions[CLIP[anim]] ? CLIP[anim] : 'idle');
  const show = new Set(PROPS[want] || PROPS[anim] || []);
  for (const p of it.props) p.visible = show.has(p.name);
  if (it.now === want) return;
  const next = it.actions[want], prev = it.actions[it.now];
  if (!next) return;
  next.reset().setEffectiveTimeScale(want === 'walk' ? 1 : SLOW).setEffectiveWeight(1).play();
  if (prev && want !== 'sleep' && it.now !== 'sleep') prev.crossFadeTo(next, 0.25, false); else prev?.stop();
  it.now = want;
}

let last = 0, res = 1;
// list: [{ canvas, url, anim, face: [dx, dy], expr?: string, cameraMode?: 'body'|'face', onScreen: bool }], k: zoom
export function frame(list, k, now = performance.now()) {
  const dt = Math.min(0.1, (now - (last || now)) / 1000); last = now;
  const r = Math.min(3, Math.max(1, Math.round(k * (devicePixelRatio || 1) * 2) / 2));
  const bw = Math.round(BOX.w * r), bh = Math.round((BOX.up + BOX.down) * r);
  const seen = new Set();
  for (const want of list) {
    const m = models.get(want.url);
    if (!m) { load(want.url); continue; }
    if (!m.val) continue;
    let it = live.get(want.canvas);
    if (!it) { it = make(want.canvas, m.val); live.set(want.canvas, it); }
    seen.add(want.canvas);
    play(it, want.anim);
    it.mixer.update(dt);
    applyExpression(it, want.expr || 'auto');
    if (want.cameraMode === 'face') {
      it.holder.position.set(0, 0, 0);
      it.holder.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.14);
      for (const p of it.props) p.visible = false;
    } else if (it.now === 'sleep') {
      const sl = want.sleepDir === 'sofa' ? it.sleepSofa : it.sleepBed;
      it.holder.quaternion.copy(sl.q); it.holder.position.copy(sl.at); it.yaw = null;
    } else {
      const goal = Math.atan2(want.face[0], want.face[1]);
      if (it.yaw == null) it.yaw = goal;
      let dy = ((goal - it.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
      it.yaw += dy * Math.min(1, dt * 10);
      it.holder.position.set(0, 0, 0); it.holder.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), it.yaw);
    }
    const wantClip = !!(want.atDesk && want.cameraMode !== 'face' && it.now !== 'sleep');
    if (wantClip !== it.deskClipped) {
      it.deskClipped = wantClip;
      const planes = wantClip ? [it.deskPlane] : [];
      for (const mat of it.deskClipMats) mat.clippingPlanes = planes;
    }
  }
  for (const [cv, it] of live) if (!seen.has(cv) && !cv.isConnected) { scene.remove(it.holder); it.mixer.stopAllAction(); live.delete(cv); }
  for (const it of live.values()) it.holder.visible = false;
  for (const want of list) {
    const it = live.get(want.canvas);
    if (!it || !want.onScreen) continue;
    const isFace = want.cameraMode === 'face';
    const tw = isFace ? Math.round(128 * r) : bw;
    const th = isFace ? Math.round(128 * r) : bh;
    if (renderer.domElement.width !== tw || renderer.domElement.height !== th) {
      res = r;
      renderer.setSize(tw, th, false);
    }
    it.holder.visible = true;
    if (isFace) {
      shadowPlane.visible = false;
      faceCam.position.set(0.30, it.headY + 0.08, 4.5);
      faceCam.up.set(0, 1, 0);
      faceCam.lookAt(0, it.headY - 0.01, 0);
      renderer.render(scene, faceCam);
    } else {
      shadowPlane.visible = it.now !== 'sleep' && !want.atDesk;
      renderer.render(scene, camera);
    }
    const cv = it.canvas;
    if (cv.width !== tw || cv.height !== th) { cv.width = tw; cv.height = th; }
    it.ctx.clearRect(0, 0, tw, th); it.ctx.drawImage(renderer.domElement, 0, 0);
    it.holder.visible = false;
    shadowPlane.visible = false;
  }
}
