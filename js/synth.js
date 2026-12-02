// synth.js — テクノの自動演奏エンジン。体の動き（ctl）で展開が変わる
// コード進行や盛り上げ用のシンバル・上昇音は使わない。調は A マイナーに固定し、
// 同じ音型の繰り返しと、フィルターの開閉・音の出入りだけで展開する
import * as V from './voices.js';

const ROOT = 45; // A2
const PENTA = [0, 3, 5, 7, 10]; // A マイナーペンタトニック
const penta = (i) => 12 * Math.floor(i / 5) + PENTA[((i % 5) + 5) % 5];
const DUB = [57, 60, 64, 67]; // Am7（ダブテクノの和音。ずっと同じ）
// 右手を上げた時のアシッドのフレーズ [半音, アクセント, スライド]。null は休み
const ACID = [
  [0, 1, 0], [0, 0, 0], [12, 0, 1], [0, 0, 0],
  [0, 0, 0], [3, 1, 0], [0, 0, 1], [15, 0, 0],
  null, [0, 1, 0], [10, 0, 0], [12, 0, 1],
  [0, 0, 0], [7, 1, 0], null, [3, 0, 1],
];
// 左手のフレーズ（音階の段のずれ）。null は休み
const LEFT = [0, null, 0, 2, null, 0, 1, null, 0, null, 2, 0, null, 1, 0, null];
// 両手を上げた時のシーケンス（半音）
const HYPNO = [0, 12, 0, 3, 0, 10, 0, 7, 0, 12, 0, 15, 0, 10, 3, 0];

export class TechnoSynth {
  constructor() {
    this.bpm = 130;
    this.volume = 0.8;
    this.ctl = { present: false, energy: 0, crouch: 0, rHand: 0, lHand: 0, lActive: 0, lX: 0, rX: 0, spread: 0, handsUp: 0, pan: 0, tilt: 0, rSpeed: 0, lSpeed: 0 };
    this.bendCents = 0;
    this.events = [];
    this.groove = 0;
    this.dropBoost = 0;
    this.step = 0;
    this.started = false;
    this.bands = { low: 0, mid: 0, high: 0 };
    this.chordNotes = DUB;
    this.rootMidi = ROOT;
  }

  stepDur() { return 60 / this.bpm / 4; }

  start() {
    if (this.started) { this.ctx.resume(); return; }
    const c = (this.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' }));
    const sr = c.sampleRate;
    this.noiseBuf = c.createBuffer(1, sr * 2, sr);
    const nd = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;

    // マスター：mix → しゃがみフィルター → まとめるコンプ → やわらかい天井（歪ませずに頭を丸める）→ 音量 → アナライザー
    this.limiter = c.createDynamicsCompressor();
    this.limiter.threshold.value = -13; this.limiter.knee.value = 9; this.limiter.ratio.value = 4;
    this.limiter.attack.value = 0.006; this.limiter.release.value = 0.16;
    this.ceiling = c.createWaveShaper(); this.ceiling.curve = V.softCeiling(0.62); this.ceiling.oversample = '4x';
    this.master = c.createGain(); this.master.gain.value = this.volume;
    this.analyser = c.createAnalyser(); this.analyser.fftSize = 1024; this.analyser.smoothingTimeConstant = 0.55;
    this.limiter.connect(this.ceiling); this.ceiling.connect(this.master);
    this.master.connect(this.analyser); this.analyser.connect(c.destination);
    this.lp = c.createBiquadFilter(); this.lp.type = 'lowpass'; this.lp.frequency.value = 20000; this.lp.Q.value = 0.7;
    this.lp.connect(this.limiter);
    this.mix = c.createGain(); this.mix.connect(this.lp);
    this.post = c.createGain(); this.post.connect(this.limiter); // しゃがみ中のノイズやドロップの一撃はフィルターを通さない

    this.drums = c.createGain(); this.drums.gain.value = 0.9; this.drums.connect(this.mix);
    this.kickBus = c.createWaveShaper(); this.kickBus.curve = V.softClip(1.5);
    const kickLevel = c.createGain(); kickLevel.gain.value = 0.8;
    this.kickBus.connect(kickLevel); kickLevel.connect(this.mix);
    this.duck = c.createGain(); // 伴奏：キックに合わせて沈む（サイドチェイン）
    this.focus = c.createGain(); // 体で鳴らした瞬間だけ伴奏を下げて、体の音を目立たせる
    this.duck.connect(this.focus); this.focus.connect(this.mix);

    // ランブル：キックを暗い残響に通し、低い所だけを残して歪ませる。キックに合わせて沈む（ベルリンのテクノの低音のうなり）
    this.rumbleIn = c.createGain();
    const rv = c.createConvolver(); rv.buffer = this.impulse(2.2);
    const rhp = c.createBiquadFilter(); rhp.type = 'highpass'; rhp.frequency.value = 34;
    const rlp = c.createBiquadFilter(); rlp.type = 'lowpass'; rlp.frequency.value = 160; rlp.Q.value = 0.9;
    const rdrive = c.createWaveShaper(); rdrive.curve = V.softClip(2.5);
    this.rumbleOut = c.createGain(); this.rumbleOut.gain.value = 0.9;
    this.rumbleIn.connect(rv); rv.connect(rhp); rhp.connect(rlp); rlp.connect(rdrive); rdrive.connect(this.rumbleOut);
    this.rumbleOut.connect(this.duck);
    this.play = c.createGain(); // 体で鳴らす音（スタブ・ブリープ・左手のフレーズ・シーケンス）
    this.headPan = c.createStereoPanner();
    this.play.connect(this.headPan); this.headPan.connect(this.mix);

    // リバーブ
    this.reverbIn = c.createGain();
    this.reverb = c.createConvolver(); this.reverb.buffer = this.impulse(3.4);
    this.reverbOut = c.createGain(); this.reverbOut.gain.value = 0.35;
    this.reverbIn.connect(this.reverb); this.reverb.connect(this.reverbOut); this.reverbOut.connect(this.duck);

    // ピンポンディレイ（付点8分）
    this.delayIn = c.createGain();
    this.tone = c.createBiquadFilter(); this.tone.type = 'lowpass'; this.tone.frequency.value = 2200; // 繰り返すたびに暗くなる（ダブ）
    this.dl = c.createDelay(2); this.dr = c.createDelay(2);
    this.fb = c.createGain(); this.fb.gain.value = 0.4;
    const merger = c.createChannelMerger(2);
    this.delayOut = c.createGain(); this.delayOut.gain.value = 0.5;
    this.delayIn.connect(this.tone); this.tone.connect(this.dl);
    this.dl.connect(merger, 0, 0); this.dl.connect(this.dr);
    this.dr.connect(merger, 0, 1); this.dr.connect(this.fb); this.fb.connect(this.tone);
    merger.connect(this.delayOut); this.delayOut.connect(this.duck);
    this.setBpm(this.bpm);

    this.bass = new V.AcidBass(this);
    this.pad = new V.Pad(this);
    this.hypno = new V.HypnoSeq(this);
    this.riser = new V.Riser(this);
    this.windR = new V.Wind(this, 0.3);
    this.windL = new V.Wind(this, 1.1);
    this.pad.bank.setChord(DUB, c.currentTime + 0.05, 0.01);

    this.freq = new Uint8Array(this.analyser.frequencyBinCount);
    this.nextTime = c.currentTime + 0.12;
    this.step = 0;
    this.timer = setInterval(() => this.schedule(), 25);
    this.started = true;
  }

  // リバーブの響き：少し間を置いて初期反射が数本、そのあと高い音から先に消えていく残響（左右は別々のノイズ）
  impulse(sec) {
    const c = this.ctx, sr = c.sampleRate, len = Math.floor(sr * sec), b = c.createBuffer(2, len, sr);
    const pre = Math.floor(sr * 0.012);
    for (let ch = 0; ch < 2; ch++) {
      const d = b.getChannelData(ch);
      let lp = 0;
      for (let i = pre; i < len; i++) {
        const x = (i - pre) / (len - pre);
        const a = 0.12 + 0.8 * Math.exp(-x * 5); // 時間が経つほど暗く
        lp += a * (Math.random() * 2 - 1 - lp);
        d[i] = lp * Math.exp(-x * 6.2) * Math.min(1, (i - pre) / (sr * 0.02));
      }
      for (let k = 0; k < 7; k++) {
        const at = pre + Math.floor(sr * (0.004 + Math.random() * 0.07));
        d[at] += (Math.random() < 0.5 ? -1 : 1) * (0.7 - k * 0.07);
      }
    }
    return b;
  }

  // 音源からリバーブ・ディレイへ送る。作ったノードを返す（後で切り離す用）
  send(node, rev, dly) {
    const out = [];
    if (rev > 0) { const g = this.ctx.createGain(); g.gain.value = rev; node.connect(g); g.connect(this.reverbIn); out.push(g); }
    if (dly > 0) { const g = this.ctx.createGain(); g.gain.value = dly; node.connect(g); g.connect(this.delayIn); out.push(g); }
    return out;
  }

  setBpm(b) {
    this.bpm = Math.max(90, Math.min(160, b));
    if (!this.ctx) return;
    const d = this.stepDur() * 3, now = this.ctx.currentTime;
    this.dl.delayTime.setTargetAtTime(d, now, 0.05);
    this.dr.delayTime.setTargetAtTime(d, now, 0.05);
  }

  setVolume(v) {
    this.volume = v;
    if (this.master) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
  }

  emit(t, type, v = 1, extra = null) {
    this.events.push(Object.assign({ t, type, v }, extra));
  }

  // 発音時刻になったイベントを映像側へ渡す
  drainEvents() {
    if (!this.started) return [];
    const now = this.ctx.currentTime, out = [], keep = [];
    for (const e of this.events) (e.t <= now ? out : keep).push(e);
    this.events = keep;
    return out;
  }

  // いまの演奏位置（16分音符単位）
  position() {
    if (!this.started) return performance.now() / 1000 / (60 / this.bpm / 4);
    return this.step - (this.nextTime - this.ctx.currentTime) / this.stepDur();
  }

  // 体で鳴らす音は32分音符の位置に揃える（リズムから外れず、動きへの反応も速い）
  quantizeFine(minDelay = 0.01) {
    const half = this.stepDur() / 2, target = this.ctx.currentTime + minDelay;
    let t = this.nextTime;
    while (t - half >= target) t -= half;
    while (t < target) t += half;
    return t;
  }

  // 次の拍の頭に合わせる（div=1:16分, 4:4分）
  quantize(div = 1, minDelay = 0.012) {
    const sd = this.stepDur(), target = this.ctx.currentTime + minDelay;
    let n = this.step, t = this.nextTime;
    while (t - sd >= target) { t -= sd; n--; }
    while (((n % div) + div) % div !== 0) { t += sd; n++; }
    return t;
  }

  schedule() {
    const c = this.ctx;
    if (this.nextTime < c.currentTime - 0.2) this.nextTime = c.currentTime + 0.05; // タブ復帰時のずれを戻す
    while (this.nextTime < c.currentTime + 0.12) {
      this.playStep(this.step, this.nextTime);
      this.nextTime += this.stepDur();
      this.step++;
    }
  }

  duckAt(t) {
    const g = this.duck.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(1, t);
    g.linearRampToValueAtTime(0.3, t + 0.008);
    g.setTargetAtTime(1, t + 0.01, 0.075);
  }

  playStep(step, t) {
    const s = step % 16, bar = Math.floor(step / 16), k = this.ctl, sd = this.stepDur();
    const groove = this.groove, build = k.crouch, live = groove > 0.3, boost = this.dropBoost;
    // 8小節ごとの区切り（和音は変えず、映像の色合いだけ移す）
    if (s === 0 && bar % 8 === 0) this.emit(t, 'chord', 1, { index: Math.floor(bar / 8) % 4 });

    // キック＋ランブル：しゃがみ込むと抜ける。人がいない時は心音のように弱く
    const kickOn = groove > 0.05 && build < 0.55;
    if (kickOn && s % 4 === 0) {
      V.kick(this, t, 0.95 * Math.min(1, 0.35 + groove));
      this.duckAt(t);
      this.emit(t, 'kick', 1);
    } else if (groove <= 0.05 && s === 0 && bar % 2 === 0) {
      V.kick(this, t, 0.3, 0.3);
      this.emit(t, 'kick', 0.35);
    }

    // 裏拍のオープンハイハット（動くほど長く鳴る）
    if (live && build < 0.85 && s % 4 === 2) {
      V.openHat(this, t, 0.3 + 0.3 * k.energy, 0.045 + 0.045 * k.energy + 0.04 * boost);
      this.emit(t, 'hat', 0.5);
    }
    // よく動いている時だけ、16分のクローズドハイハットが間を埋める
    if (live && build < 0.6 && k.energy > 0.45 && s % 2 === 1) {
      V.hat(this, t, 0.18 + 0.4 * (k.energy - 0.45), 0.012, s % 4 === 1 ? -0.3 : 0.3);
    }
    // ドロップのあとしばらくは、表拍にライドが加わる
    if (live && boost > 0.2 && build < 0.5 && s % 4 === 0) V.ride(this, t, 0.3 * boost);

    // しゃがむ＝ブレイク：キックが抜け、2・4拍のクラップが残響に溶け、深いほどリムが刻む
    if (build > 0.3 && groove > 0.05) {
      if (s % 8 === 4) { V.clap(this, t, 0.3 + 0.35 * build, 0, 0.5 + 0.5 * build); this.emit(t, 'snare', build); }
      if (build > 0.55 && (s % 4 === 3 || (build > 0.85 && s % 2 === 1))) {
        V.rim(this, t, 0.25 + 0.3 * build, s % 8 < 4 ? -0.4 : 0.4);
        this.emit(t, 'snare', 0.25);
      }
    }

    // ベース：普段は裏拍の低いルート音。右手を上げると 303 風のアシッドのフレーズに変わる
    if (groove > 0.15) {
      if (live && k.rHand > 0.45) {
        const a = ACID[s];
        if (a) {
          const nx = ACID[(s + 1) % 16];
          const hold = !!(nx && nx[2]); // 次の音へスライドする時は、音を切らずにつなぐ
          this.bass.note(t, this.rootMidi + a[0], sd * (hold ? 1.05 : 0.55), !!a[1], !!a[2]);
          this.emit(t, 'bass', a[1] ? 0.8 : 0.5);
        }
      } else if (s % 4 === 2) {
        this.bass.note(t, this.rootMidi, sd * 1.4, false, false);
        this.emit(t, 'bass', 0.6);
      }
    }

    // 左手を上げると、手の高さを起点にした短いフレーズ
    if (k.lActive > 0.05) {
      const d = LEFT[s];
      if (d !== null) {
        const midi = 69 + penta(Math.floor(k.lHand * 7) + d);
        V.pluck(this, t, midi, 0.3 + 0.5 * k.lActive, k.lX * 0.8);
        this.emit(t, 'arp', k.lActive, { midi });
      }
    } else if (groove < 0.05 && s % 4 === 0 && Math.random() < 0.15) {
      V.pluck(this, t, 69 + penta(Math.floor(Math.random() * 8)), 0.25, (Math.random() - 0.5) * 1.6);
      this.emit(t, 'ping', 0.5);
    }

    // 両手を上げると、16分で回り続けるシーケンス
    if (k.handsUp > 0.03) this.hypno.note(t, this.rootMidi + 24 + HYPNO[s], sd * 0.5, s % 4 === 0);
  }

  // 体の状態を毎フレーム反映
  update(dt) {
    if (!this.started) return;
    const now = this.ctx.currentTime, k = this.ctl;
    this.groove += ((k.present ? 1 : 0) - this.groove) * (1 - Math.exp(-dt / (k.present ? 0.6 : 1.8)));
    this.dropBoost = Math.max(0, this.dropBoost - dt / 30);

    const b = k.crouch;
    this.lp.frequency.setTargetAtTime(20000 * Math.pow(220 / 20000, Math.pow(b, 1.3)), now, 0.06);
    this.lp.Q.setTargetAtTime(0.7 + b * 6, now, 0.1);
    this.riser.set(b > 0.12 && this.groove > 0.05 ? (b - 0.12) / 0.88 : 0, now);

    // 右手の高さ：ベースのフィルターが開き、共鳴が強くなる（上げるほどアシッド）
    this.bass.cut = 110 * Math.pow(25, k.rHand);
    this.bass.res = 5 + k.rHand * 17;
    this.bass.envAmt = 2 + k.rHand * 4;

    // ドローンは人がいない時だけ鳴らし、演奏中は両手を広げた時だけ膨らむ
    this.pad.out.gain.setTargetAtTime(0.06 * (1 - this.groove) + this.groove * (0.003 + 0.05 * k.spread), now, 0.3);
    this.pad.filter.frequency.setTargetAtTime(300 + 1500 * k.spread + 400 * k.handsUp, now, 0.2);
    this.hypno.setLevel(k.handsUp, now);
    this.reverbOut.gain.setTargetAtTime(0.25 + 0.75 * k.spread, now, 0.2);
    this.fb.gain.setTargetAtTime(Math.min(0.82, 0.3 + 0.42 * k.spread + 0.25 * b), now, 0.2); // しゃがむとダブの繰り返しが長くなる
    this.headPan.pan.setTargetAtTime(k.pan * 0.6, now, 0.1);
    const live = this.groove > 0.3 ? 1 : 0;
    this.windR.set(k.rSpeed * live, k.rX, now);
    this.windL.set(k.lSpeed * live, k.lX, now);

    const bend = k.tilt * 100;
    if (Math.abs(bend - this.bendCents) > 1) {
      this.bendCents = bend;
      this.pad.bank.setBend(bend, now);
      this.hypno.setBend(bend, now);
    }

    this.analyser.getByteFrequencyData(this.freq);
    const avg = (a, z) => { let s = 0; for (let i = a; i < z; i++) s += this.freq[i]; return s / (z - a) / 255; };
    this.bands.low = avg(1, 5);
    this.bands.mid = avg(5, 40);
    this.bands.high = avg(40, 200);
  }

  // 体の音が鳴る瞬間、伴奏を少し下げて聞き分けやすくする
  spotlight(t, depth = 0.45) {
    const g = this.focus.gain;
    g.setTargetAtTime(depth, t, 0.008);
    g.setTargetAtTime(1, t + 0.1, 0.18);
  }

  // ---- 体からのトリガー（32分音符に揃えて鳴らす）----
  hit(part, strength = 1, pan = 0) {
    if (!this.started) return;
    const t = this.quantizeFine(), k = this.ctl, s = Math.max(0, Math.min(1, strength));
    this.spotlight(t);
    if (part === 'rHand') V.stab(this, t, this.chordNotes.map((n) => n + (k.rHand > 0.62 ? 12 : 0)), 0.55 + 0.45 * s, pan, k.rHand);
    else if (part === 'lHand') V.bleep(this, t, 0.5 + 0.5 * s, pan, k.lHand);
    else if (part === 'rFoot') V.tom(this, t, 0.6 + 0.4 * s, 0.9, pan);
    else if (part === 'lFoot') V.clap(this, t, 0.6 + 0.4 * s, pan);
    else if (part === 'head') V.ride(this, t, 0.45 + 0.45 * s);
    this.emit(t, 'hit', s, { part });
  }

  // 立ち上がる：キックが深い一撃とともに戻る
  drop(strength = 1) {
    if (!this.started) return;
    const t = this.quantize(4);
    this.spotlight(t, 0.3);
    V.slam(this, t, 0.75 + 0.25 * strength);
    this.duckAt(t);
    this.dropBoost = 1;
    this.emit(t, 'drop', strength);
  }

  jump(strength = 1) {
    if (!this.started) return;
    const t = this.quantize(1);
    V.kick(this, t, 1);
    V.openHat(this, t, 0.6 + 0.3 * strength, 0.2);
    this.emit(t, 'jump', strength);
  }

  enter() {
    if (!this.started) return;
    const t = this.ctx.currentTime + 0.02;
    V.whoosh(this, t, 0.5);
    this.emit(t + 1.1, 'enter', 1);
  }
}
