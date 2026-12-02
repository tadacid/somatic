// voices.js — すべての音を Web Audio の発振器とノイズから合成する
// 方向性：ベルリン／デトロイトのテクノ。909 系のドラム、低くうなるランブル、303 風アシッド、ダブのコード、FM のブリープ
export const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

export function softClip(k = 2, n = 2048) {
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = ((1 + k) * x) / (1 + k * Math.abs(x));
  }
  return curve;
}

// 小さい音はそのまま通し、lin を超えた分だけなめらかに丸める（最大でも約 0.9）
export function softCeiling(lin = 0.6, n = 4096) {
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1, a = Math.abs(x);
    curve[i] = Math.sign(x) * (a <= lin ? a : lin + (1 - lin) * Math.tanh((a - lin) / (1 - lin)));
  }
  return curve;
}

// 鳴り終わったノードを切り離す（メモリ節約）
function done(src, nodes) {
  src.onended = () => { for (const n of nodes) { try { n.disconnect(); } catch (_) {} } };
}

function noise(E, t, dur) {
  const s = E.ctx.createBufferSource();
  s.buffer = E.noiseBuf;
  s.loop = true;
  s.start(t, Math.random() * 1.5);
  s.stop(t + dur);
  return s;
}

function panner(E, pan) {
  const p = E.ctx.createStereoPanner();
  p.pan.value = Math.max(-1, Math.min(1, pan || 0));
  return p;
}

// ---------------- ドラム（909 系） ----------------
// キック：短いアタックと太い胴。一部をランブル（暗い残響）へ送って、低音のうなりを作る
export function kick(E, t, vel = 1, rumble = 1) {
  const c = E.ctx, o = c.createOscillator(), g = c.createGain();
  o.frequency.setValueAtTime(240, t);
  o.frequency.exponentialRampToValueAtTime(60, t + 0.04);
  o.frequency.exponentialRampToValueAtTime(45, t + 0.4);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vel, t + 0.002);
  g.gain.setTargetAtTime(0, t + 0.11, 0.12);
  o.connect(g); g.connect(E.kickBus);
  const rs = c.createGain();
  rs.gain.value = 0.9 * rumble;
  g.connect(rs); rs.connect(E.rumbleIn);
  o.start(t); o.stop(t + 1);
  done(o, [o, g, rs]);
  const n = noise(E, t, 0.02), f = c.createBiquadFilter(), ng = c.createGain();
  f.type = 'highpass'; f.frequency.value = 3200;
  ng.gain.setValueAtTime(0.22 * vel, t);
  ng.gain.exponentialRampToValueAtTime(0.001, t + 0.012);
  n.connect(f); f.connect(ng); ng.connect(E.drums);
  done(n, [n, f, ng]);
}

// 6 つの矩形波を重ねた金属音（909 のハイハット・ライドの元）
const METAL = [205.3, 304.4, 369.6, 522.7, 540, 800];
export function metal(E, t, vel, decay, hpf = 7000, dest = null, ratio = 1.6) {
  const c = E.ctx, mix = c.createGain(), bp = c.createBiquadFilter(), hp = c.createBiquadFilter(), g = c.createGain();
  mix.gain.value = 0.16;
  bp.type = 'bandpass'; bp.frequency.value = 10000; bp.Q.value = 0.7;
  hp.type = 'highpass'; hp.frequency.value = hpf;
  g.gain.setValueAtTime(vel, t);
  g.gain.setTargetAtTime(0, t + 0.002, decay);
  const end = t + decay * 7 + 0.05;
  const oscs = METAL.map((f) => {
    const o = c.createOscillator();
    o.type = 'square'; o.frequency.value = f * ratio;
    o.connect(mix); o.start(t); o.stop(end);
    return o;
  });
  mix.connect(bp); bp.connect(hp); hp.connect(g); g.connect(dest || E.drums);
  done(oscs[0], [...oscs, mix, bp, hp, g]);
}

function hiss(E, t, vel, decay, hpf, dest) {
  const c = E.ctx, n = noise(E, t, decay * 7 + 0.05), hp = c.createBiquadFilter(), g = c.createGain();
  hp.type = 'highpass'; hp.frequency.value = hpf;
  g.gain.setValueAtTime(vel, t);
  g.gain.setTargetAtTime(0, t + 0.002, decay);
  n.connect(hp); hp.connect(g); g.connect(dest);
  done(n, [n, hp, g]);
}

// 一時的な中継ノードを、鳴り終わる頃に切り離す
function releaseLater(E, t, sec, nodes) {
  setTimeout(() => { for (const n of nodes) { try { n.disconnect(); } catch (_) {} } }, (t - E.ctx.currentTime + sec) * 1000);
}

// クローズドハイハット
export function hat(E, t, vel = 0.5, decay = 0.02, pan = 0) {
  const p = panner(E, pan);
  p.connect(E.drums);
  metal(E, t, vel * 4, decay, 7500, p);
  hiss(E, t, vel * 0.35, decay * 0.8, 8500, p);
  releaseLater(E, t, decay * 8 + 0.5, [p]);
}

// オープンハイハット（裏拍の「チッ」ではなく「ツー」）
export function openHat(E, t, vel = 0.5, decay = 0.08) {
  metal(E, t, vel * 3.5, decay, 6500);
  hiss(E, t, vel * 0.3, decay, 7500, E.drums);
}

// ライド：長く鳴る金属音（ドロップ後と頭の動き）
export function ride(E, t, vel = 0.4) {
  const g = E.ctx.createGain();
  g.connect(E.drums);
  metal(E, t, vel * 1.2, 0.45, 4200, g, 2.45);
  metal(E, t, vel * 0.5, 0.12, 2500, g, 3.1); // 叩いた瞬間の「カン」
  hiss(E, t, vel * 0.08, 0.35, 6000, g);
  const s = E.send(g, 0.12, 0);
  releaseLater(E, t, 4, [g, ...s]);
}

// リムショット（乾いた「コッ」）
export function rim(E, t, vel = 0.5, pan = 0) {
  const c = E.ctx, a = c.createOscillator(), b = c.createOscillator(), bp = c.createBiquadFilter(), g = c.createGain(), p = panner(E, pan);
  a.type = 'triangle'; a.frequency.value = 480;
  b.type = 'square'; b.frequency.value = 1650;
  bp.type = 'bandpass'; bp.frequency.value = 1800; bp.Q.value = 1.2;
  g.gain.setValueAtTime(vel * 0.5, t);
  g.gain.setTargetAtTime(0, t + 0.001, 0.009);
  a.connect(bp); b.connect(bp); bp.connect(g); g.connect(p); p.connect(E.drums);
  const s = E.send(p, 0.1, 0.35);
  a.start(t); b.start(t); a.stop(t + 0.12); b.stop(t + 0.12);
  done(a, [a, b, bp, g, p, ...s]);
}

// クラップ（rev: 残響へ送る量。しゃがんでいる間は残響に溶かす）
export function clap(E, t, vel = 0.8, pan = 0, rev = 0.3) {
  const c = E.ctx, n = noise(E, t, 0.7), bp = c.createBiquadFilter(), g = c.createGain(), p = panner(E, pan);
  bp.type = 'bandpass'; bp.frequency.value = 1150; bp.Q.value = 1.1;
  g.gain.setValueAtTime(0, t);
  for (let i = 0; i < 3; i++) {
    const tt = t + i * 0.01;
    g.gain.setValueAtTime(vel, tt);
    g.gain.setTargetAtTime(0.04, tt + 0.001, 0.004);
  }
  g.gain.setValueAtTime(vel * 0.9, t + 0.03);
  g.gain.setTargetAtTime(0, t + 0.031, 0.06);
  n.connect(bp); bp.connect(g); g.connect(p); p.connect(E.drums);
  const s = E.send(p, rev, rev > 0.5 ? 0.25 : 0);
  done(n, [n, bp, g, p, ...s]);
}

// タム（低く、ディレイで余韻を残す）
export function tom(E, t, vel = 0.9, pitch = 1, pan = 0) {
  const c = E.ctx, o = c.createOscillator(), g = c.createGain(), p = panner(E, pan);
  o.frequency.setValueAtTime(165 * pitch, t);
  o.frequency.exponentialRampToValueAtTime(68 * pitch, t + 0.2);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vel * 0.85, t + 0.003);
  g.gain.setTargetAtTime(0, t + 0.04, 0.12);
  o.connect(g); g.connect(p); p.connect(E.drums);
  const s = E.send(p, 0.15, 0.3);
  o.start(t); o.stop(t + 1.1);
  done(o, [o, g, p, ...s]);
}

// ---------------- 効果音 ----------------
// ドロップ：シンバルや破裂音は使わず、深い低音の一撃とランブルでキックの復帰を強調する
export function slam(E, t, vel = 1) {
  const c = E.ctx, o = c.createOscillator(), g = c.createGain(), rs = c.createGain();
  o.frequency.setValueAtTime(95, t);
  o.frequency.exponentialRampToValueAtTime(36, t + 0.7);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vel * 0.75, t + 0.004);
  g.gain.setTargetAtTime(0, t + 0.12, 0.38);
  rs.gain.value = 1.2;
  o.connect(g); g.connect(E.post); g.connect(rs); rs.connect(E.rumbleIn);
  o.start(t); o.stop(t + 3);
  done(o, [o, g, rs]);
  kick(E, t, 1, 1.4);
}

export function whoosh(E, t, vel = 0.5) {
  const c = E.ctx, n = noise(E, t, 1.6), bp = c.createBiquadFilter(), g = c.createGain();
  bp.type = 'bandpass'; bp.Q.value = 2.5;
  bp.frequency.setValueAtTime(160, t);
  bp.frequency.exponentialRampToValueAtTime(2200, t + 1.2);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vel * 0.25, t + 1.1);
  g.gain.setTargetAtTime(0, t + 1.2, 0.05);
  n.connect(bp); bp.connect(g); g.connect(E.post);
  const s = E.send(g, 0.4, 0);
  done(n, [n, bp, g, ...s]);
}

// 左手の素早い振り：FM のブリープ（デトロイト風の金属的な電子音）。手の高さで音程
export function bleep(E, t, vel = 0.7, pan = 0, hi = 0.5) {
  const c = E.ctx, car = c.createOscillator(), mod = c.createOscillator(), mg = c.createGain(), g = c.createGain(), p = panner(E, pan);
  const f = mtof(69 + [0, 3, 7, 10, 12, 15, 19][Math.min(6, Math.floor(hi * 7))]);
  car.frequency.value = f; car.detune.value = E.bendCents;
  mod.frequency.value = f * 3.5;
  mg.gain.setValueAtTime(f * 5, t);
  mg.gain.setTargetAtTime(f * 0.3, t + 0.002, 0.035);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vel * 0.2, t + 0.002);
  g.gain.setTargetAtTime(0, t + 0.04, 0.05);
  mod.connect(mg); mg.connect(car.frequency);
  car.connect(g); g.connect(p); p.connect(E.play);
  const s = E.send(p, 0.15, 0.55);
  car.start(t); mod.start(t); car.stop(t + 0.6); mod.stop(t + 0.6);
  done(car, [car, mod, mg, g, p, ...s]);
}

// 右手のコードスタブ（ダブテクノ：暗く短い和音を、ディレイと残響へ流す）
export function stab(E, t, notes, vel = 0.8, pan = 0, bright = 0.5) {
  const c = E.ctx, f = c.createBiquadFilter(), g = c.createGain(), p = panner(E, pan);
  f.type = 'lowpass'; f.Q.value = 3;
  f.frequency.setValueAtTime(800 + bright * 3200, t);
  f.frequency.setTargetAtTime(300, t + 0.01, 0.11);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vel * 0.17, t + 0.004);
  g.gain.setTargetAtTime(0, t + 0.08, 0.09);
  const oscs = [];
  for (const m of notes) {
    for (const d of [-7, 7]) {
      const o = c.createOscillator();
      o.type = 'sawtooth'; o.frequency.value = mtof(m); o.detune.value = d + E.bendCents;
      o.connect(f); o.start(t); o.stop(t + 0.8);
      oscs.push(o);
    }
  }
  f.connect(g); g.connect(p); p.connect(E.play);
  const s = E.send(p, 0.4, 0.7);
  done(oscs[0], [...oscs, f, g, p, ...s]);
}

// 左手のフレーズ：短い矩形波を、共鳴の強いフィルターで弾く
export function pluck(E, t, midi, vel = 0.5, pan = 0) {
  const c = E.ctx, a = c.createOscillator(), f = c.createBiquadFilter(), g = c.createGain(), p = panner(E, pan);
  a.type = 'square'; a.frequency.value = mtof(midi); a.detune.value = E.bendCents;
  f.type = 'lowpass'; f.Q.value = 9;
  f.frequency.setValueAtTime(2800, t);
  f.frequency.setTargetAtTime(380, t + 0.003, 0.045);
  g.gain.setValueAtTime(vel * 0.13, t);
  g.gain.setTargetAtTime(0, t + 0.01, 0.07);
  a.connect(f); f.connect(g); g.connect(p); p.connect(E.play);
  const s = E.send(p, 0.15, 0.45);
  a.start(t); a.stop(t + 0.6);
  done(a, [a, f, g, p, ...s]);
}

// ---------------- 鳴り続ける音源 ----------------
// 303 風のアシッドベース（のこぎり波＋共鳴の強いフィルター＋歪み、アクセントとスライド付き）
export class AcidBass {
  constructor(E) {
    const c = E.ctx;
    this.osc = c.createOscillator(); this.osc.type = 'sawtooth';
    this.sub = c.createOscillator(); this.sub.type = 'sine';
    this.filter = c.createBiquadFilter(); this.filter.type = 'lowpass'; this.filter.Q.value = 10;
    this.drive = c.createWaveShaper(); this.drive.curve = softClip(3); this.drive.oversample = '2x';
    this.vca = c.createGain(); this.vca.gain.value = 0;
    this.subVca = c.createGain(); this.subVca.gain.value = 0;
    this.osc.connect(this.filter); this.filter.connect(this.drive); this.drive.connect(this.vca); this.vca.connect(E.duck);
    this.sub.connect(this.subVca); this.subVca.connect(E.duck);
    this.osc.start(); this.sub.start();
    this.cut = 220; this.res = 8; this.envAmt = 3;
  }
  note(t, midi, dur, accent, slide) {
    const f = mtof(midi);
    if (slide) {
      this.osc.frequency.setTargetAtTime(f, t, 0.035);
      this.sub.frequency.setTargetAtTime(f / 2, t, 0.035);
    } else {
      this.osc.frequency.setValueAtTime(f, t);
      this.sub.frequency.setValueAtTime(f / 2, t);
    }
    const fq = this.filter.frequency, base = this.cut;
    const peak = Math.min(14000, base * (accent ? this.envAmt * 1.8 : this.envAmt));
    fq.cancelScheduledValues(t);
    fq.setValueAtTime(peak, t);
    fq.setTargetAtTime(base, t + 0.004, accent ? 0.12 : 0.07);
    this.filter.Q.setValueAtTime(this.res, t);
    const v = accent ? 0.36 : 0.26;
    for (const [g, lv] of [[this.vca.gain, v], [this.subVca.gain, v * 1.1]]) {
      g.cancelScheduledValues(t);
      if (slide) g.setValueAtTime(lv, t);
      else { g.setValueAtTime(0, t); g.linearRampToValueAtTime(lv, t + 0.004); }
      g.setTargetAtTime(0, t + dur, 0.012);
    }
  }
}

class ChordBank {
  constructor(E, dest, detunes, type = 'sawtooth') {
    const c = E.ctx;
    this.voices = [];
    for (let i = 0; i < 4; i++) {
      for (const d of detunes) {
        const o = c.createOscillator();
        o.type = type; o.frequency.value = 220; o.detune.value = d;
        o.connect(dest); o.start();
        this.voices.push({ o, d, i });
      }
    }
  }
  setChord(notes, t, glide = 0.25) {
    for (const v of this.voices) v.o.frequency.setTargetAtTime(mtof(notes[v.i % notes.length]), t, glide);
  }
  setBend(cents, now) {
    for (const v of this.voices) v.o.detune.setTargetAtTime(v.d + cents, now, 0.08);
  }
}

// 暗いドローン（和音は変えず、フィルターがゆっくり揺れる）
export class Pad {
  constructor(E) {
    const c = E.ctx;
    this.filter = c.createBiquadFilter(); this.filter.type = 'lowpass'; this.filter.frequency.value = 400; this.filter.Q.value = 2;
    this.out = c.createGain(); this.out.gain.value = 0;
    this.lfo = c.createOscillator(); this.lfo.frequency.value = 0.045;
    this.lfoAmt = c.createGain(); this.lfoAmt.gain.value = 180;
    this.lfo.connect(this.lfoAmt); this.lfoAmt.connect(this.filter.frequency); this.lfo.start();
    this.bank = new ChordBank(E, this.filter, [-6, 6]);
    this.filter.connect(this.out); this.out.connect(E.duck);
    E.send(this.out, 0.7, 0.2);
  }
}

// 両手を上げた時の 16 分のシーケンス（同じ音型を繰り返し、フィルターの開きで高揚させる）
export class HypnoSeq {
  constructor(E) {
    const c = E.ctx;
    this.osc = c.createOscillator(); this.osc.type = 'sawtooth';
    this.osc2 = c.createOscillator(); this.osc2.type = 'square'; this.osc2.detune.value = 8;
    const mix = c.createGain(); mix.gain.value = 0.5;
    this.filter = c.createBiquadFilter(); this.filter.type = 'lowpass'; this.filter.Q.value = 11; this.filter.frequency.value = 400;
    this.env = c.createGain(); this.env.gain.value = 0;
    this.level = c.createGain(); this.level.gain.value = 0;
    this.osc.connect(mix); this.osc2.connect(mix); mix.connect(this.filter);
    this.filter.connect(this.env); this.env.connect(this.level); this.level.connect(E.play);
    E.send(this.level, 0.3, 0.55);
    this.osc.start(); this.osc2.start();
    this.cut = 400;
  }
  note(t, midi, dur, accent) {
    const f = mtof(midi);
    this.osc.frequency.setValueAtTime(f, t);
    this.osc2.frequency.setValueAtTime(f, t);
    const fq = this.filter.frequency;
    fq.cancelScheduledValues(t);
    fq.setValueAtTime(Math.min(12000, this.cut * (accent ? 4.5 : 2.6)), t);
    fq.setTargetAtTime(this.cut, t + 0.003, 0.05);
    const g = this.env.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(0, t);
    g.linearRampToValueAtTime(accent ? 1 : 0.7, t + 0.003);
    g.setTargetAtTime(0, t + dur, 0.015);
  }
  setLevel(x, now) {
    this.level.gain.setTargetAtTime(x * 0.16, now, 0.15);
    this.cut = 250 + x * 1600;
  }
  setBend(cents, now) {
    this.osc.detune.setTargetAtTime(cents, now, 0.08);
    this.osc2.detune.setTargetAtTime(cents + 8, now, 0.08);
  }
}

// しゃがんでいる間のノイズ（音程を持たない、ゆっくり開く空気の音）
export class Riser {
  constructor(E) {
    const c = E.ctx;
    this.src = c.createBufferSource(); this.src.buffer = E.noiseBuf; this.src.loop = true;
    this.bp = c.createBiquadFilter(); this.bp.type = 'bandpass'; this.bp.Q.value = 1.6; this.bp.frequency.value = 200;
    this.ng = c.createGain(); this.ng.gain.value = 0;
    this.src.connect(this.bp); this.bp.connect(this.ng); this.ng.connect(E.post);
    E.send(this.ng, 0.6, 0);
    this.src.start();
  }
  set(b, now) {
    this.bp.frequency.setTargetAtTime(200 * Math.pow(20, b), now, 0.15);
    this.ng.gain.setTargetAtTime(b * b * 0.16, now, 0.15);
  }
}

// 手を振る速さに合わせて鳴る「風を切る音」（速いほど大きく、高く）。叩く音と違って、ゆっくりした動きにも応える
export class Wind {
  constructor(E, offset = 0) {
    const c = E.ctx;
    this.src = c.createBufferSource(); this.src.buffer = E.noiseBuf; this.src.loop = true;
    this.bp = c.createBiquadFilter(); this.bp.type = 'bandpass'; this.bp.Q.value = 1.1; this.bp.frequency.value = 500;
    this.hp = c.createBiquadFilter(); this.hp.type = 'highpass'; this.hp.frequency.value = 280;
    this.g = c.createGain(); this.g.gain.value = 0;
    this.pan = c.createStereoPanner();
    this.src.connect(this.bp); this.bp.connect(this.hp); this.hp.connect(this.g); this.g.connect(this.pan); this.pan.connect(E.play);
    E.send(this.pan, 0.35, 0);
    this.src.start(0, offset);
  }
  // speed: 胴の長さ／秒
  set(speed, pan, now) {
    const x = Math.max(0, Math.min(1, (speed - 1.3) / 6.5));
    this.g.gain.setTargetAtTime(x * x * 0.08, now, x > 0 ? 0.04 : 0.12);
    this.bp.frequency.setTargetAtTime(420 * Math.pow(8, x), now, 0.05);
    this.pan.pan.setTargetAtTime(Math.max(-1, Math.min(1, pan || 0)) * 0.8, now, 0.05);
  }
}
