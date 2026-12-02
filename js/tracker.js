// tracker.js — カメラ映像から MediaPipe Pose で骨格（33点）と人のシルエットを取る
// 推定は別スレッド（pose-worker.js）で行い、画面の描画を止めない。使えないブラウザでは同じスレッドで行う
const VER = '0.10.14';
const BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VER}`;
const MODEL = (m) =>
  `https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_${m}/float16/1/pose_landmarker_${m}.task`;

export class PoseTracker {
  constructor(video) {
    this.video = video;
    this.landmarker = null; // 同じスレッドで動かす時
    this.worker = null; // 別スレッドで動かす時
    this.workerReady = false;
    this.useWorker = typeof Worker !== 'undefined' && typeof createImageBitmap === 'function' && typeof OffscreenCanvas !== 'undefined';
    this.busy = false;
    this.busySince = 0;
    this.latest = null;
    this.frameId = 0;
    this.stream = null;
    this.lastVideoTime = -1;
    this.lastTs = 0;
    this.mask8 = null;
    this.key = '';
    this.procW = 320; // 推定に使う画像の幅（人物マスクの読み出しを軽くする）
    this.delegate = '';
    this.mode = '';
  }

  async load({ model = 'lite', numPoses = 2, segmentation = true } = {}, onStatus) {
    const key = `${model}/${numPoses}/${segmentation}`;
    if (this.key === key && (this.workerReady || this.landmarker)) return;
    onStatus?.('骨格検出モデルを読み込み中…');
    const opts = { modelUrl: MODEL(model), numPoses, segmentation };
    if (this.useWorker) {
      try {
        await this.loadWorker(opts);
        this.key = key;
        return;
      } catch (e) {
        console.warn('別スレッドで起動できないため、同じスレッドで検出します', e);
        this.useWorker = false;
        this.stopWorker();
      }
    }
    await this.loadMain(opts);
    this.key = key;
  }

  loadWorker(opts) {
    if (!this.worker) {
      this.worker = new Worker(new URL('./pose-worker.js', import.meta.url));
      this.worker.onmessage = (e) => this.onWorker(e.data);
    }
    this.workerReady = false;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('worker timeout')), 60000);
      this.loadWaiter = {
        resolve: (d) => { clearTimeout(timer); resolve(d); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      };
      this.worker.onerror = (ev) => { ev.preventDefault?.(); this.loadWaiter?.reject(new Error(ev.message || 'worker error')); };
      this.worker.postMessage({ type: 'load', ...opts });
    });
  }

  onWorker(msg) {
    if (msg.type === 'loaded') {
      this.workerReady = true;
      this.delegate = msg.delegate;
      this.mode = 'worker';
      this.busy = false;
      this.loadWaiter?.resolve(msg);
      this.loadWaiter = null;
    } else if (msg.type === 'error') {
      this.loadWaiter?.reject(new Error(msg.message));
      this.loadWaiter = null;
    } else if (msg.type === 'result') {
      this.busy = false;
      if (msg.error) console.warn('pose worker:', msg.error);
      this.latest = { poses: msg.poses, worlds: msg.worlds, mask: msg.mask };
      if (this.resultWaiter) { this.resultWaiter(); this.resultWaiter = null; }
    }
  }

  stopWorker() {
    if (this.worker) this.worker.terminate();
    this.worker = null;
    this.workerReady = false;
    this.busy = false;
  }

  async loadMain(opts) {
    if (this.landmarker) { this.landmarker.close(); this.landmarker = null; }
    this.vision = this.vision || (await import(`${BASE}/vision_bundle.mjs`));
    this.fileset = this.fileset || (await this.vision.FilesetResolver.forVisionTasks(`${BASE}/wasm`));
    const o = (delegate) => ({
      baseOptions: { modelAssetPath: opts.modelUrl, delegate },
      runningMode: 'VIDEO',
      numPoses: opts.numPoses,
      outputSegmentationMasks: opts.segmentation,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
    try {
      this.landmarker = await this.vision.PoseLandmarker.createFromOptions(this.fileset, o('GPU'));
      this.delegate = 'GPU';
    } catch (e) {
      console.warn('GPU で起動できないため CPU で検出します', e);
      this.landmarker = await this.vision.PoseLandmarker.createFromOptions(this.fileset, o('CPU'));
      this.delegate = 'CPU';
    }
    this.mode = 'main';
    this.lastTs = 0;
  }

  // 初回の推定は GPU の準備で数秒かかるので、開始前に一度済ませておく
  async warmUp(onStatus) {
    if (!this.ready) return;
    onStatus?.('検出の準備中…（数秒かかります）');
    await new Promise((r) => setTimeout(r, 60));
    this.lastVideoTime = -1;
    if (this.mode === 'worker') {
      const done = new Promise((r) => { this.resultWaiter = r; setTimeout(r, 20000); });
      this.detect(performance.now());
      await done;
      this.latest = null;
    } else {
      this.detect(performance.now());
    }
  }

  async startCamera(deviceId) {
    this.stopCamera();
    const video = { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } };
    if (deviceId) video.deviceId = { exact: deviceId };
    this.stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
    this.video.srcObject = this.stream;
    await this.video.play();
    this.lastVideoTime = -1;
  }

  stopCamera() {
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }

  async listCameras() {
    const devs = await navigator.mediaDevices.enumerateDevices();
    return devs.filter((d) => d.kind === 'videoinput');
  }

  get aspect() { return (this.video.videoWidth || 4) / (this.video.videoHeight || 3); }
  get ready() { return (this.workerReady || !!this.landmarker) && !!this.stream && this.video.readyState >= 2; }

  procSize(vid) {
    const w = this.procW;
    return [w, Math.round((w * (vid.videoHeight || 3)) / (vid.videoWidth || 4))];
  }

  shrink(vid) {
    const [w, h] = this.procSize(vid);
    if (!this.small) { this.small = document.createElement('canvas'); this.sctx = this.small.getContext('2d'); }
    if (this.small.width !== w || this.small.height !== h) { this.small.width = w; this.small.height = h; }
    this.sctx.drawImage(vid, 0, 0, w, h);
    return this.small;
  }

  // 新しい推定結果があれば返す（無ければ null）
  detect(nowMs) {
    if (!this.ready) return null;
    const vid = this.video;
    if (this.mode === 'worker') {
      if (this.busy && nowMs - this.busySince > 1500) this.busy = false; // 応答が途切れた時の保険
      if (!this.busy && vid.currentTime !== this.lastVideoTime) {
        this.lastVideoTime = vid.currentTime;
        this.busy = true;
        this.busySince = nowMs;
        const [w, h] = this.procSize(vid);
        createImageBitmap(vid, { resizeWidth: w, resizeHeight: h, resizeQuality: 'low' })
          .then((bitmap) => this.worker.postMessage({ type: 'frame', bitmap, ts: nowMs, id: ++this.frameId }, [bitmap]))
          .catch(() => { this.busy = false; });
      }
      const r = this.latest;
      this.latest = null;
      return r;
    }

    // 同じスレッドで推定する場合
    if (vid.currentTime === this.lastVideoTime) return null;
    this.lastVideoTime = vid.currentTime;
    const ts = Math.max(Math.round(nowMs), this.lastTs + 1);
    this.lastTs = ts;
    // コールバック形式だと GPU のマスクが空（全部 0）で読めるため、戻り値形式で受け取り、使い終わったら close する
    const res = this.landmarker.detectForVideo(this.shrink(vid), ts);
    const out = { poses: res.landmarks || [], worlds: res.worldLandmarks || null, mask: null };
    const masks = res.segmentationMasks || [];
    if (masks.length) {
      const w = masks[0].width, h = masks[0].height, n = w * h;
      if (!this.mask8 || this.mask8.length !== n) this.mask8 = new Uint8Array(n);
      const m8 = this.mask8;
      m8.fill(0);
      let max = 0;
      for (const m of masks) {
        const a = m.getAsFloat32Array();
        for (let i = 0; i < n; i++) {
          const val = a[i] * 255;
          if (val > m8[i]) { m8[i] = val; if (val > max) max = val; }
        }
      }
      out.mask = { data: m8, width: w, height: h, max };
    }
    for (const m of masks) m.close();
    return out;
  }
}
