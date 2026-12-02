// main.js — カメラ → 体の解析 → シンセ / 映像 をつなぐ
import { TechnoSynth } from './synth.js';
import { PoseTracker } from './tracker.js';
import { BodyAnalyzer } from './body.js';
import { DemoDancer } from './demo.js';
import { Visuals } from './visuals.js';
import { Ripples } from './ripples.js';

const $ = (id) => document.getElementById(id);
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const SCALES = [0.5, 0.75, 1];
const PARTS = ['rHand', 'lHand', 'rFoot', 'lFoot', 'head'];
const PART_HUE = { rHand: 0.93, lHand: 0.52, rFoot: 0.1, lFoot: 0.3, head: 0.76 };
const PART_SIZE = { rHand: 0.1, lHand: 0.1, rFoot: 0.1, lFoot: 0.1, head: 0.3 };
const FLOW_IDX = [0, 13, 14, 15, 16, 25, 26, 27, 28]; // 頭・肘・手首・膝・足首（背景を引きずる点）

const S = {
  mode: null, playing: false, mirror: true, flash: true, mask: true, hud: true, scaleIdx: 2,
  vis: 1, sens: 1, vol: 0.8, bpm: 130, numPoses: 2, model: 'lite', camId: '',
};
try { Object.assign(S, JSON.parse(localStorage.getItem('somatic') || '{}'), { mode: null, playing: false }); } catch (_) {}
const save = () => {
  try {
    const { mirror, flash, mask, hud, scaleIdx, vis, sens, vol, bpm, numPoses, model, camId } = S;
    localStorage.setItem('somatic', JSON.stringify({ mirror, flash, mask, hud, scaleIdx, vis, sens, vol, bpm, numPoses, model, camId }));
  } catch (_) {}
};

const synth = new TechnoSynth();
const tracker = new PoseTracker($('video'));
const body = new BodyAnalyzer();
const demo = new DemoDancer();
const ripples = new Ripples(8);
const partArr = new Float32Array(15 * 4);
const flowArr = new Float32Array(18 * 4);
const flowVel = new Map();
let flowT = 0;
const CHORD_HUE = [0, 0.17, 0.42, 0.68]; // コードが変わるたびに全体の色合いも移る
let chordHue = 0, chordHueTo = 0;
const pulse = { rHand: 0, lHand: 0, rFoot: 0, lFoot: 0, head: 0 };
let visuals = null;
try { visuals = new Visuals($('gl')); } catch (e) {
  status(e.message, true);
  $('btnCam').disabled = true; $('btnDemo').disabled = true;
}
window.SOMATIC = { synth, body, tracker, demo, ripples, S, visuals };

function status(msg, err = false) {
  const el = $('loadStatus');
  el.textContent = msg;
  el.classList.toggle('err', err);
}

let toastTimer = 0;
function toast(msg) {
  $('hudMsg').textContent = msg;
  toastTimer = performance.now() + 1800;
}

function cameraError(e) {
  const n = e && e.name;
  if (n === 'NotAllowedError') return 'カメラの使用が許可されていません。アドレスバー左のアイコンからカメラを許可して、もう一度押してください。';
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'カメラが見つかりません。接続を確認してください（設定 P でカメラを選べます）。';
  if (n === 'NotReadableError') return 'カメラを他のアプリが使っています。Zoom などを閉じてからもう一度押してください。';
  return '起動できませんでした: ' + (e && e.message ? e.message : e);
}

// ---------------- 起動 ----------------
async function start(mode) {
  synth.start(); // ボタンを押した瞬間に音を有効化（ブラウザの制限）
  synth.setBpm(S.bpm);
  synth.setVolume(S.vol);
  body.sensitivity = S.sens;
  if (mode === 'camera') {
    $('btnCam').disabled = true; $('btnDemo').disabled = true;
    try {
      status('カメラを起動中…');
      await tracker.startCamera(S.camId);
      await tracker.load({ model: S.model, numPoses: +S.numPoses, segmentation: S.mask }, status);
      await tracker.warmUp(status);
      fillCameraList();
      status('');
    } catch (e) {
      console.error(e);
      tracker.stopCamera();
      status(cameraError(e), true);
      $('btnCam').disabled = false; $('btnDemo').disabled = false;
      return;
    }
  }
  S.mode = mode;
  $('start').hidden = true;
  $('hud').hidden = !S.hud;
  document.body.classList.add('playing');
  toast(mode === 'demo' ? 'デモモード：自動で踊る人が操作しています（D でカメラへ）' : 'カメラの前に全身が映るように立ってください');
  if (!S.playing) { S.playing = true; requestAnimationFrame(loop); }
  keepAwake();
}

// 投影中に画面が暗くならないようにする（対応ブラウザのみ）
let wakeLock = null;
async function keepAwake() {
  try {
    if (!navigator.wakeLock || wakeLock) return;
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch (_) {}
}
document.addEventListener('visibilitychange', () => { if (S.playing && document.visibilityState === 'visible') keepAwake(); });

async function restartCamera() {
  try {
    toast('カメラを再起動中…');
    await tracker.startCamera(S.camId);
    await tracker.load({ model: S.model, numPoses: +S.numPoses, segmentation: S.mask }, toast);
    await tracker.warmUp(toast);
    S.mode = 'camera';
    toast(`カメラ起動（${tracker.delegate}${tracker.mode === 'worker' ? '・別スレッド' : ''}）`);
  } catch (e) {
    console.error(e);
    toast(cameraError(e));
  }
}

async function fillCameraList() {
  try {
    const cams = await tracker.listCameras();
    const sel = $('selCam');
    const cur = tracker.stream?.getVideoTracks()[0]?.getSettings().deviceId || S.camId;
    sel.innerHTML = '';
    cams.forEach((c, i) => {
      const o = document.createElement('option');
      o.value = c.deviceId; o.textContent = c.label || `カメラ ${i + 1}`;
      if (c.deviceId === cur) o.selected = true;
      sel.appendChild(o);
    });
  } catch (_) {}
}

// ---------------- 座標の変換（カメラ → 画面） ----------------
function camScale(videoAspect, screenAspect) {
  return screenAspect > videoAspect ? [1, screenAspect / videoAspect] : [videoAspect / screenAspect, 1];
}
function toScreen(x, y, sc) {
  let sx = 0.5 + (x - 0.5) * sc[0];
  const sy = 0.5 + (y - 0.5) * sc[1];
  if (S.mirror) sx = 1 - sx;
  return [sx, sy];
}

// ---------------- メインループ ----------------
let last = performance.now(), hudT = 0, fpsN = 0, fpsT = performance.now(), fps = 0;
let kickEnv = 0, dropEnv = 0, hue = 0, noPersonT = 0, idleShown = null, autoDrop = 0, slowSec = 0;

function loop(now) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const scale = SCALES[Math.max(0, S.scaleIdx - autoDrop)] || 0.75;
  const W = Math.max(2, Math.round(innerWidth * scale)), H = Math.max(2, Math.round(innerHeight * scale));
  visuals.resize(W, H);

  // 1) 骨格
  let frame = null, aspect = demo.aspect;
  if (S.mode === 'camera') { frame = tracker.detect(now); aspect = tracker.aspect; }
  else if (S.mode === 'demo') frame = demo.update(now, synth.position());
  const sc = camScale(aspect, W / H);
  let F = body.features;
  if (frame) {
    F = body.update(frame.poses, frame.worlds, aspect, now);
    // 人物マスクが取れない時（シルエット設定オフ・空のマスク）は骨格から人の形を描いて代わりに使う
    if (frame.mask instanceof HTMLCanvasElement) visuals.setMaskCanvas(frame.mask);
    else if (frame.mask && (frame.mask.max > 0 || !frame.poses.length)) visuals.setMaskData(frame.mask);
    else if (frame.poses.length) { demo.drawMask(frame.poses); visuals.setMaskCanvas(demo.mask); }
    else visuals.clearMask();

    const pan = (x, y) => (toScreen(x, y, sc)[0] - 0.5) * 2;
    for (const h of F.hits) synth.hit(h.part, h.strength, pan(h.x, h.y));
    for (const e of F.events) {
      if (e.type === 'drop') synth.drop(e.strength);
      else if (e.type === 'jump') synth.jump(e.strength);
      else if (e.type === 'enter') synth.enter();
    }
  }

  // 2) シンセへ体の状態を渡す
  const prim = F.primary, k = synth.ctl;
  const uvOf = (q) => { const s = toScreen(q.x, q.y, sc); return [s[0], 1 - s[1]]; };
  k.present = F.present; k.energy = F.energy; k.crouch = F.present ? F.crouch : 0;
  k.rHand = F.rHand; k.lHand = F.lHand; k.lActive = F.lActive; k.spread = F.spread; k.handsUp = F.handsUp; k.tilt = F.tilt;
  let center = [0.5, 0.5], head = [0.5, 0.7];
  if (prim) {
    head = uvOf(prim.p[0]);
    k.pan = (head[0] - 0.5) * 2;
    k.lX = (uvOf(prim.p[prim.li.w])[0] - 0.5) * 2;
    center = uvOf(prim.hip);
    // 手を振る速さ（胴の長さを基準）→ 風を切る音
    const sp = (i) => (prim.p[i].vis > 0.5 ? Math.hypot(prim.p[i].vx, prim.p[i].vy) / prim.torso : 0);
    k.rSpeed = sp(prim.ri.w); k.lSpeed = sp(prim.li.w);
    k.rX = (uvOf(prim.p[prim.ri.w])[0] - 0.5) * 2;
  } else { k.rSpeed = 0; k.lSpeed = 0; }
  synth.update(dt);

  // 3) 手足の細い輪
  const partPos = {};
  partArr.fill(0);
  F.persons.slice(0, 3).forEach((per, pi) => {
    const size = per.torso * sc[1];
    const idx = { rHand: per.ri.w, lHand: per.li.w, rFoot: per.ri.a, lFoot: per.li.a, head: 0 };
    PARTS.forEach((name, j) => {
      const q = per.p[idx[name]];
      if (q.vis < 0.5) return;
      const pos = uvOf(q);
      const act = clamp(Math.hypot(q.vx, q.vy) / per.torso / (name.endsWith('Foot') ? 4 : 6));
      const pl = per === prim ? pulse[name] : 0;
      const o = (pi * 5 + j) * 4;
      partArr[o] = pos[0]; partArr[o + 1] = pos[1];
      partArr[o + 2] = size * (PART_SIZE[name] + 0.08 * act + 0.25 * pl);
      partArr[o + 3] = PART_HUE[name];
      if (per === prim) partPos[name] = pos;
    });
  });

  // 3b) 体の各点の動き → 流体をかき回す力（背景の線が引きずられ、渦を巻いてしばらく残る）
  for (let i = 0; i < 18; i++) flowArr[i * 4] = -10;
  const vScale = [((S.mirror ? -1 : 1) * sc[0]) / aspect, -sc[1]];
  const ka = 1 - Math.exp(-dt / 0.07);
  F.persons.slice(0, 2).forEach((per, pi) => {
    FLOW_IDX.forEach((li, j) => {
      const q = per.p[li];
      if (q.vis < 0.5) return;
      const key = per.id * 100 + li;
      const sv = flowVel.get(key) || [0, 0];
      sv[0] += (q.vx * vScale[0] - sv[0]) * ka;
      sv[1] += (q.vy * vScale[1] - sv[1]) * ka;
      flowVel.set(key, sv);
      const pos = uvOf(q), o = (pi * 9 + j) * 4;
      flowArr[o] = pos[0]; flowArr[o + 1] = pos[1]; flowArr[o + 2] = sv[0]; flowArr[o + 3] = sv[1];
    });
  });
  if (flowVel.size > 60) flowVel.clear();
  flowT += dt * (0.35 + 3 * F.energy);

  // 4) 音が鳴ったタイミングで波紋を広げる
  for (const e of synth.drainEvents()) {
    if (e.type === 'kick') kickEnv = Math.max(kickEnv, e.v);
    else if (e.type === 'hit') {
      const at = partPos[e.part] || center;
      ripples.add(at[0], at[1], 0.6 + 0.6 * e.v, PART_HUE[e.part] ?? 0.5);
      pulse[e.part] = 1;
    } else if (e.type === 'arp') {
      if (partPos.lHand) ripples.add(partPos.lHand[0], partPos.lHand[1], 0.2, 0.45 + ((e.midi || 60) % 12) / 24);
      pulse.lHand = Math.max(pulse.lHand, 0.5);
    } else if (e.type === 'drop') {
      dropEnv = 1;
      for (let i = 0; i < 3; i++) ripples.add(center[0], center[1], 1.4 - i * 0.35, (hue + i * 0.2) % 1, i * 0.18);
    } else if (e.type === 'jump') {
      const f = partPos.rFoot && partPos.lFoot
        ? [(partPos.rFoot[0] + partPos.lFoot[0]) / 2, (partPos.rFoot[1] + partPos.lFoot[1]) / 2] : center;
      ripples.add(f[0], f[1], 1.2, 0.15);
    } else if (e.type === 'enter') ripples.add(center[0], center[1], 1, 0.5);
    else if (e.type === 'snare') ripples.add(center[0], center[1], 0.12 + 0.25 * e.v, 0.6);
    else if (e.type === 'ping') ripples.add(Math.random(), Math.random(), 0.35, Math.random());
    else if (e.type === 'chord') chordHueTo = CHORD_HUE[e.index % CHORD_HUE.length];
  }
  for (const n of PARTS) pulse[n] *= Math.exp(-dt / 0.25);
  kickEnv *= Math.exp(-dt / 0.11);
  dropEnv *= Math.exp(-dt / 0.8);
  ripples.update(dt);

  // 5) WebGL
  hue += dt * (0.01 + 0.03 * F.energy);
  const dh = ((chordHueTo - chordHue + 1.5) % 1) - 0.5; // 色相の輪を近い側へ回す
  chordHue = (chordHue + dh * (1 - Math.exp(-dt / 1.2)) + 1) % 1;
  visuals.render({
    uCamScale: sc, uCenter: center, uHead: head, uTime: (now / 1000) % 1000,
    uKick: kickEnv * (0.4 + 0.6 * synth.groove), uBass: synth.bands.low, uEnergy: F.energy, uBuild: k.crouch,
    uDrop: S.flash ? dropEnv : dropEnv * 0.3, uHue: hue + chordHue + k.pan * 0.1, uSpread: F.spread, uHandsUp: F.handsUp,
    uTilt: F.tilt, uMirror: S.mirror ? 1 : 0, uDecay: clamp(0.7 + 0.05 * S.vis + 0.12 * k.crouch, 0.6, 0.92),
    uAmount: S.vis, uPulse: S.flash ? 1 : 0, uBloom: 0.45 + 0.2 * S.vis, uFlowT: flowT,
    uDt: dt, uBeat: (synth.position() / 4) % 64, uChroma: 0.015,
  }, { uRip: ripples.v4, uRipHue: ripples.hue, uPart: partArr, uFlow: flowArr });

  // 6) 表示
  if (idleShown !== !F.present) { idleShown = !F.present; $('idle').hidden = !idleShown; }
  fpsN++;
  if (now - fpsT > 1000) {
    fps = Math.round((fpsN * 1000) / (now - fpsT)); fpsN = 0; fpsT = now;
    // 重くてコマ落ちが続く時は、自動で描画の解像度を一段下げる（Q キーで戻せる）
    slowSec = fps < 45 && document.visibilityState === 'visible' ? slowSec + 1 : 0;
    if (slowSec >= 4 && S.scaleIdx - autoDrop > 0) { autoDrop++; slowSec = 0; toast(`動きを保つため画質を ${Math.round(SCALES[S.scaleIdx - autoDrop] * 100)}% に下げました`); }
  }
  noPersonT = F.present ? 0 : noPersonT + dt;
  if (now - hudT > 100) { hudT = now; updateHud(F, now); }
}

function updateHud(F, now) {
  if (!S.hud) return;
  let st = 'IDLE', cls = '';
  if (F.present) {
    if (F.crouch > 0.3) { st = 'BUILD'; cls = 'build'; }
    else if (synth.dropBoost > 0.6) { st = 'DROP'; cls = 'drop'; }
    else if (F.handsUp > 0.5) { st = 'HANDS UP'; cls = 'up'; }
    else { st = 'GROOVE'; cls = 'groove'; }
  }
  const b = $('hudState');
  b.textContent = st; b.className = 'badge ' + cls;
  $('hudBpm').textContent = `${synth.bpm} BPM`;
  $('hudPeople').textContent = `${F.count}人`;
  $('hudFps').textContent = `${fps} fps`;
  const m = (id, v) => { $(id).style.width = `${Math.round(clamp(v) * 100)}%`; };
  m('mEnergy', F.energy); m('mCrouch', F.crouch); m('mRHand', F.rHand); m('mLHand', F.lHand); m('mSpread', F.spread);
  if (now > toastTimer) {
    $('hudMsg').textContent = S.mode === 'camera' && noPersonT > 5 ? '人が見つかりません。全身が映る位置まで離れてください' : '';
  }
}

// ---------------- 操作 ----------------
$('btnCam').addEventListener('click', () => start('camera'));
$('btnDemo').addEventListener('click', () => start('demo'));

function buildLegend() {
  const items = [...document.querySelectorAll('.map-grid div')]
    .map((d) => `<dt>${d.querySelector('b').textContent}</dt><dd>${d.querySelector('span').textContent}</dd>`).join('');
  $('legend').innerHTML = `<h2>操作一覧</h2><dl>${items}</dl><p class="keys">${document.querySelector('.keys').textContent}</p>`;
}
buildLegend();

const bindRange = (id, out, key, fmt, apply) => {
  const el = $(id);
  el.value = S[key];
  $(out).textContent = fmt(S[key]);
  el.addEventListener('input', () => { S[key] = +el.value; $(out).textContent = fmt(S[key]); apply(S[key]); save(); });
};
bindRange('rngBpm', 'outBpm', 'bpm', (v) => v, (v) => synth.setBpm(v));
bindRange('rngSens', 'outSens', 'sens', (v) => v.toFixed(1), (v) => { body.sensitivity = v; });
$('rngVol').value = Math.round(S.vol * 100);
$('outVol').textContent = Math.round(S.vol * 100);
$('rngVol').addEventListener('input', () => { S.vol = $('rngVol').value / 100; $('outVol').textContent = $('rngVol').value; synth.setVolume(S.vol); save(); });
bindRange('rngVis', 'outVis', 'vis', (v) => v.toFixed(1), () => {});
const bindCheck = (id, key) => {
  $(id).checked = !!S[key];
  $(id).addEventListener('change', () => { S[key] = $(id).checked; save(); });
};
bindCheck('chkMirror', 'mirror'); bindCheck('chkFlash', 'flash'); bindCheck('chkSil', 'mask');
$('selPeople').value = String(S.numPoses);
$('selPeople').addEventListener('change', () => { S.numPoses = +$('selPeople').value; save(); });
$('selModel').value = S.model;
$('selModel').addEventListener('change', () => { S.model = $('selModel').value; save(); });
$('selCam').addEventListener('change', () => { S.camId = $('selCam').value; save(); });
$('btnRestart').addEventListener('click', () => restartCamera());
$('btnClose').addEventListener('click', () => { $('panel').hidden = true; });

function setToggle(key, label) {
  S[key] = !S[key];
  const box = { mirror: 'chkMirror', flash: 'chkFlash' }[key];
  if (box) $(box).checked = S[key];
  toast(`${label}: ${S[key] ? 'オン' : 'オフ'}`);
  save();
}

window.addEventListener('keydown', (e) => {
  if (e.target.closest('input, select, textarea')) return;
  const key = e.key.toLowerCase();
  if (key === 'f') {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
    else document.exitFullscreen?.();
  } else if (key === 'escape') { $('panel').hidden = true; $('legend').hidden = true; }
  if (!S.playing) return;
  if (key === 'h') { S.hud = !S.hud; $('hud').hidden = !S.hud; save(); }
  else if (key === 'p') {
    $('panel').hidden = !$('panel').hidden;
    if (!$('panel').hidden) { $('legend').hidden = true; fillCameraList(); }
  } else if (key === 'l' || key === '?') {
    $('legend').hidden = !$('legend').hidden;
    if (!$('legend').hidden) $('panel').hidden = true;
  }
  else if (key === 'm') setToggle('mirror', 'ミラー表示');
  else if (key === 's') setToggle('flash', '明滅');
  else if (key === 'x') { body.swapLR = !body.swapLR; toast(`左右の入れ替え: ${body.swapLR ? 'オン' : 'オフ'}`); }
  else if (key === 'q') { autoDrop = 0; slowSec = 0; S.scaleIdx = (S.scaleIdx + 1) % SCALES.length; toast(`画質: ${Math.round(SCALES[S.scaleIdx] * 100)}%`); save(); }
  else if (key === 'd') {
    if (S.mode === 'demo') { if (tracker.landmarker && tracker.stream) { S.mode = 'camera'; toast('カメラに切り替えました'); } else restartCamera(); }
    else { S.mode = 'demo'; demo.t0 = null; toast('デモモードに切り替えました'); }
  } else if (key === ' ') { e.preventDefault(); synth.drop(1); }
  else if (key === 'arrowup' || key === 'arrowdown') {
    e.preventDefault();
    S.bpm = clamp(S.bpm + (key === 'arrowup' ? 2 : -2), 100, 150);
    synth.setBpm(S.bpm); $('rngBpm').value = S.bpm; $('outBpm').textContent = S.bpm;
    toast(`BPM ${S.bpm}`); save();
  }
});

let cursorTimer = 0;
window.addEventListener('mousemove', () => {
  document.body.classList.add('cursor');
  clearTimeout(cursorTimer);
  cursorTimer = setTimeout(() => document.body.classList.remove('cursor'), 2000);
});
