// demo.js — カメラが無くても試せる「自動で踊る人」。MediaPipe と同じ 33 点の骨格を作る
const TAU = Math.PI * 2;
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
// [a, b] の間だけ 1 になる窓（f 秒でフェード）
const win = (x, a, b, f = 0.8) => sstep(a - f, a, x) * (1 - sstep(b, b + f, x));
// 拍に合わせた「素早い突き」：拍頭で一気に伸びて、ゆっくり戻る
const punch = (beat, every, offset = 0) => {
  const ph = (((beat - offset) % every) + every) % every;
  return ph < 0.12 ? sstep(0, 0.12, ph) : Math.exp(-(ph - 0.12) * 3.2);
};

export class DemoDancer {
  constructor() {
    this.aspect = 4 / 3;
    this.t0 = null;
    this.mask = document.createElement('canvas');
    this.mask.width = 320; this.mask.height = 240;
    this.mctx = this.mask.getContext('2d');
  }

  update(nowMs, pos) {
    if (this.t0 === null) this.t0 = nowMs;
    const t = ((nowMs - this.t0) / 1000) % 44;
    const beat = pos / 4, ph = beat * TAU, A = this.aspect;
    if (t > 41) { this.drawMask(null); return { poses: [], worlds: null, mask: this.mask, phase: 'away' }; }

    const T = 0.2, UA = 0.62 * T, FA = 0.58 * T, TH = 0.9 * T, SH = 0.86 * T;
    const wGroove = win(t, 0, 6), wRight = win(t, 6, 12), wLeft = win(t, 12, 17), wSpread = win(t, 17, 21);
    const wUp = win(t, 21, 25), wWild = win(t, 31.5, 39), wCalm = win(t, 39, 41);
    // しゃがみ込み → 30.4 秒で一気に立ち上がる（ドロップ）
    const crouch = t > 25 && t < 30.4 ? sstep(25, 29.5, t) : t >= 30.4 && t < 30.7 ? 1 - sstep(30.4, 30.65, t) : 0;
    const jumpUp = t > 30.45 && t < 30.9 ? Math.sin(((t - 30.45) / 0.45) * Math.PI) * 0.05 : 0;
    const energy = 0.4 + 0.6 * wWild - 0.3 * wCalm;

    const cx = 0.5 + Math.sin(ph / 4) * (0.04 + 0.05 * wWild) / A;
    const bounce = (1 - Math.cos(ph)) * 0.5 * 0.014 * energy * (1 - crouch);
    const hipY = 0.56 + crouch * 0.17 + bounce - jumpUp;
    const lean = Math.sin(ph / 2) * 0.05 * energy;
    const sh = { x: cx + Math.sin(lean) * T / A, y: hipY - Math.cos(lean) * T * (1 - 0.12 * crouch) };
    const hip = { x: cx, y: hipY };

    // 頭：ヘドバンと傾き
    const bang = wWild * punch(beat, 2, 1) * 0.06;
    const tilt = wLeft * Math.sin(t * 2.2) * 0.35 + wCalm * Math.sin(t) * 0.2;
    const nose = { x: sh.x + Math.sin(tilt) * 0.3 * T / A, y: sh.y - 0.42 * T + bang };

    // 腕の角度（0=真下, π/2=横, π=真上）。r が右腕（画像の左側）
    // 普段は腕を体から少し離し、肘を曲げて振る（人の形が読み取りやすいように）
    let rA = 0.85 + 0.3 * Math.sin(ph), rB = -(1.4 + 0.5 * Math.sin(ph + 1));
    let lA = 0.85 + 0.3 * Math.sin(ph + Math.PI), lB = -(1.4 + 0.5 * Math.sin(ph + 2));
    const mix = (cur, target, w) => cur + (target - cur) * w;
    rA = mix(rA, 2.75 + 0.25 * Math.sin(ph / 2), wRight); rB = mix(rB, 0.25 * Math.sin(ph), wRight);
    const pr = punch(beat, 2, 0) * wRight; rA -= pr * 1.2;
    lA = mix(lA, 1.9 + 1.0 * (0.5 + 0.5 * Math.sin(t * 1.4)), wLeft); lB = mix(lB, 0.3, wLeft);
    rA = mix(rA, Math.PI / 2, wSpread); rB = mix(rB, 0.05, wSpread);
    lA = mix(lA, Math.PI / 2 + 0.1 * Math.sin(t * 2), wSpread); lB = mix(lB, 0.05, wSpread);
    rA = mix(rA, 2.9 + 0.12 * Math.sin(ph), wUp); rB = mix(rB, 0.15, wUp);
    lA = mix(lA, 2.9 + 0.12 * Math.sin(ph + 1), wUp); lB = mix(lB, 0.15, wUp);
    const cw = sstep(25, 26, t) * (1 - sstep(30.4, 30.8, t));
    rA = mix(rA, 0.6, cw); rB = mix(rB, -1.2, cw); lA = mix(lA, 0.6, cw); lB = mix(lB, -1.2, cw);
    const pR = punch(beat, 2, 0) * wWild, pL = punch(beat, 2, 1) * wWild;
    rA = mix(rA, 1.4 + pR * 0.9, wWild); rB = mix(rB, 1.6 - pR * 1.4, wWild);
    lA = mix(lA, 1.4 + pL * 0.9, wWild); lB = mix(lB, 1.6 - pL * 1.4, wWild);

    const arm = (s, side, a, b) => {
      const e = { x: s.x + side * Math.sin(a) * UA / A, y: s.y + Math.cos(a) * UA };
      return [e, { x: e.x + side * Math.sin(a + b) * FA / A, y: e.y + Math.cos(a + b) * FA }];
    };
    const halfSh = 0.4 * T / A, halfHip = 0.24 * T / A;
    const rSh = { x: sh.x - halfSh, y: sh.y }, lSh = { x: sh.x + halfSh, y: sh.y };
    const rHip = { x: hip.x - halfHip, y: hip.y }, lHip = { x: hip.x + halfHip, y: hip.y };
    const [rEl, rWr] = arm(rSh, -1, rA, rB), [lEl, lWr] = arm(lSh, 1, lA, lB);

    // 脚：床に足を置き、膝を外へ逃がして長さを保つ
    const floorY = 0.904;
    const stance = (0.3 + 0.18 * crouch) * T / A;
    const stomp = (o) => wWild * punch(beat, 2, o) * 0.07;
    const liftR = stomp(0.5) + wGroove * punch(beat, 4, 1.5) * 0.04;
    const liftL = stomp(1.5) + wGroove * punch(beat, 4, 3.5) * 0.04;
    const leg = (hp, side, lift) => {
      const an = { x: hp.x + side * stance * 0.5, y: floorY - lift - jumpUp * 1.2 };
      const d = Math.hypot((an.x - hp.x) * A, an.y - hp.y);
      const out = Math.sqrt(Math.max(0, TH * TH - (d / 2) ** 2));
      return [{ x: (hp.x + an.x) / 2 + side * out / A, y: (hp.y + an.y) / 2 }, an];
    };
    const [rKn, rAn] = leg(rHip, -1, liftR), [lKn, lAn] = leg(lHip, 1, liftL);

    const P = new Array(33);
    const put = (i, q) => { P[i] = { x: q.x, y: q.y, z: 0, visibility: 0.99 }; };
    const rot = (dx, dy) => ({
      x: nose.x + ((dx * Math.cos(tilt) - dy * Math.sin(tilt)) * T) / A,
      y: nose.y + (dx * Math.sin(tilt) + dy * Math.cos(tilt)) * T,
    });
    put(0, nose);
    put(1, rot(0.05, -0.07)); put(2, rot(0.09, -0.07)); put(3, rot(0.12, -0.07));
    put(4, rot(-0.05, -0.07)); put(5, rot(-0.09, -0.07)); put(6, rot(-0.12, -0.07));
    put(7, rot(0.17, -0.03)); put(8, rot(-0.17, -0.03));
    put(9, rot(0.05, 0.07)); put(10, rot(-0.05, 0.07));
    put(11, lSh); put(12, rSh); put(13, lEl); put(14, rEl); put(15, lWr); put(16, rWr);
    for (const [i, w] of [[17, lWr], [19, lWr], [21, lWr], [18, rWr], [20, rWr], [22, rWr]]) put(i, { x: w.x, y: w.y + 0.02 });
    put(23, lHip); put(24, rHip); put(25, lKn); put(26, rKn); put(27, lAn); put(28, rAn);
    put(29, { x: lAn.x, y: lAn.y + 0.01 }); put(30, { x: rAn.x, y: rAn.y + 0.01 });
    put(31, { x: lAn.x + 0.02, y: lAn.y + 0.025 }); put(32, { x: rAn.x - 0.02, y: rAn.y + 0.025 });

    this.drawMask([P]);
    return { poses: [P], worlds: null, mask: this.mask };
  }

  // デモ用のシルエット（太い線で人の形を描いてぼかす）
  // list: 人ごとの 33 点の配列（複数人に対応）。null なら真っ黒
  drawMask(list) {
    const g = this.mctx, W = this.mask.width, H = this.mask.height;
    g.filter = 'none';
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    if (list) for (const P of list) this.drawOne(P);
  }

  drawOne(P) {
    const g = this.mctx, W = this.mask.width, H = this.mask.height;
    const X = (i) => P[i].x * W, Y = (i) => P[i].y * H;
    // 胴の長さを基準に、手足の太さを人の体に近い比率で描く
    const T = Math.hypot((X(11) + X(12) - X(23) - X(24)) / 2, (Y(11) + Y(12) - Y(23) - Y(24)) / 2) || 40;
    g.filter = 'blur(1.5px)';
    g.strokeStyle = '#fff'; g.fillStyle = '#fff'; g.lineCap = 'round'; g.lineJoin = 'round';
    g.beginPath();
    g.moveTo(X(11), Y(11)); g.lineTo(X(12), Y(12)); g.lineTo(X(24), Y(24)); g.lineTo(X(23), Y(23));
    g.closePath(); g.fill();
    g.lineWidth = T * 0.3; g.stroke();
    const limb = (a, b, w) => { g.lineWidth = w * T; g.beginPath(); g.moveTo(X(a), Y(a)); g.lineTo(X(b), Y(b)); g.stroke(); };
    limb(11, 13, 0.27); limb(13, 15, 0.21); limb(12, 14, 0.27); limb(14, 16, 0.21);
    limb(23, 25, 0.36); limb(25, 27, 0.26); limb(24, 26, 0.36); limb(26, 28, 0.26);
    limb(27, 31, 0.16); limb(28, 32, 0.16);
    g.lineWidth = T * 0.2;
    g.beginPath(); g.moveTo(X(0), Y(0) + T * 0.1); g.lineTo((X(11) + X(12)) / 2, (Y(11) + Y(12)) / 2); g.stroke();
    g.beginPath(); g.ellipse(X(0), Y(0) - T * 0.1, T * 0.22, T * 0.28, 0, 0, TAU); g.fill();
    for (const i of [15, 16]) { g.beginPath(); g.arc(X(i), Y(i) + T * 0.06, T * 0.12, 0, TAU); g.fill(); }
  }
}
