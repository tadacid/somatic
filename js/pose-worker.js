// pose-worker.js — 別スレッドで MediaPipe Pose を動かす（推定中も画面の描画を止めないため）
// クラシックワーカーとして読み込む（MediaPipe が内部で importScripts を使うため）
const BASE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';

// MediaPipe はマスクを読み出す時に「'ontouchend' in self.document」で iPad 判定をする。
// ワーカーには document が無く例外になるので、空のオブジェクトを置いておく（他の用途では使われない）
if (typeof self.document === 'undefined') self.document = {};

let lib = null;
let landmarker = null;
let lastTs = 0;

const errText = (e) => String((e && e.message) || e);

// jsDelivr は .cjs を application/node で返し importScripts が拒否するため、中身を取得して読み込む
async function loadLib() {
  if (lib) return lib;
  const res = await fetch(`${BASE}/vision_bundle.cjs`);
  if (!res.ok) throw new Error(`MediaPipe の読み込みに失敗 (${res.status})`);
  const url = URL.createObjectURL(new Blob([await res.text()], { type: 'text/javascript' }));
  self.exports = {};
  importScripts(url);
  URL.revokeObjectURL(url);
  lib = self.exports;
  return lib;
}

async function load(msg) {
  const { FilesetResolver, PoseLandmarker } = await loadLib();
  const fileset = await FilesetResolver.forVisionTasks(`${BASE}/wasm`);
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: msg.modelUrl, delegate },
    runningMode: 'VIDEO',
    numPoses: msg.numPoses,
    outputSegmentationMasks: msg.segmentation,
    minPoseDetectionConfidence: 0.5,
    minPosePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
  if (landmarker) { landmarker.close(); landmarker = null; }
  let delegate = 'GPU';
  try {
    landmarker = await PoseLandmarker.createFromOptions(fileset, opts('GPU'));
  } catch (e) {
    delegate = 'CPU';
    landmarker = await PoseLandmarker.createFromOptions(fileset, opts('CPU'));
  }
  lastTs = 0;
  return delegate;
}

function detect(msg) {
  const ts = Math.max(Math.round(msg.ts), lastTs + 1);
  lastTs = ts;
  // 戻り値形式で受け取る（コールバック形式だと GPU のマスクが空で読めるため）
  const res = landmarker.detectForVideo(msg.bitmap, ts);
  const masks = res.segmentationMasks || [];
  let mask = null;
  if (masks.length) {
    const w = masks[0].width, h = masks[0].height, n = w * h;
    const data = new Uint8Array(n);
    let max = 0;
    for (const m of masks) {
      const a = m.getAsFloat32Array();
      for (let i = 0; i < n; i++) {
        const v = a[i] * 255;
        if (v > data[i]) { data[i] = v; if (v > max) max = v; }
      }
    }
    mask = { data, width: w, height: h, max };
  }
  masks.forEach((m) => m.close());
  return { poses: res.landmarks || [], worlds: res.worldLandmarks || null, mask };
}

self.onmessage = async (e) => {
  const msg = e.data;
  if (msg.type === 'load') {
    try {
      self.postMessage({ type: 'loaded', delegate: await load(msg) });
    } catch (err) {
      self.postMessage({ type: 'error', message: errText(err) });
    }
  } else if (msg.type === 'frame') {
    try {
      const out = detect(msg);
      self.postMessage({ type: 'result', id: msg.id, ...out }, out.mask ? [out.mask.data.buffer] : []);
    } catch (err) {
      self.postMessage({ type: 'result', id: msg.id, error: errText(err), poses: [], worlds: null, mask: null });
    } finally {
      msg.bitmap.close();
    }
  }
};
