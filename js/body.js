// body.js — 骨格の座標から「体の状態」と「動きのきっかけ（ヒット）」を取り出す
// 座標は MediaPipe Pose の 33 点（0..1 正規化、ミラー前のカメラ画像基準）

const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const KEY = [0, 15, 16, 13, 14, 27, 28, 25, 26, 23, 24];

// 1€フィルター：止まっている時は滑らかに、速い時は遅れなく
class OneEuro {
  constructor(minCutoff = 1.5, beta = 4, dCutoff = 1.2) {
    this.minCutoff = minCutoff; this.beta = beta; this.dCutoff = dCutoff;
    this.x = null; this.dx = 0;
  }
  static a(cutoff, dt) { return 1 / (1 + 1 / (2 * Math.PI * cutoff) / dt); }
  filter(x, dt) {
    if (this.x === null) { this.x = x; return x; }
    this.dx += OneEuro.a(this.dCutoff, dt) * ((x - this.x) / dt - this.dx);
    this.x += OneEuro.a(this.minCutoff + this.beta * Math.abs(this.dx), dt) * (x - this.x);
    return this.x;
  }
}

function kneeAngle(a, b, c) {
  const u = [a.x - b.x, a.y - b.y, a.z - b.z], v = [c.x - b.x, c.y - b.y, c.z - b.z];
  const d = u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const n = Math.hypot(...u) * Math.hypot(...v) || 1;
  return (Math.acos(clamp(d / n, -1, 1)) * 180) / Math.PI;
}

class Person {
  constructor(id) {
    this.id = id;
    this.f = Array.from({ length: 33 }, () => [new OneEuro(), new OneEuro()]);
    this.p = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, vx: 0, vy: 0, vis: 0 }));
    this.t = null; this.torso = 0.2; this.hs = {};
    this.legBase = null; this.shBase = null;
    this.crouch = 0; this.handsUp = 0; this.energy = 0; this.tilt = 0;
    this.buildPeak = 0; this.lastJump = 0; this.seen = 0; this.age = 0;
  }

  center(lm) {
    const ids = [11, 12, 23, 24];
    return { x: ids.reduce((s, i) => s + lm[i].x, 0) / 4, y: ids.reduce((s, i) => s + lm[i].y, 0) / 4 };
  }

  update(lm, world, aspect, now, sens, swap, out) {
    const dt = this.t === null ? 1 / 30 : clamp(now - this.t, 0.001, 0.1);
    this.t = now; this.seen = now; this.age += dt;
    const p = this.p;
    for (let i = 0; i < 33; i++) {
      const L = lm[i], q = p[i];
      const x = this.f[i][0].filter(L.x, dt), y = this.f[i][1].filter(L.y, dt);
      q.vx = this.age > dt ? ((x - q.x) / dt) * aspect : 0;
      q.vy = this.age > dt ? (y - q.y) / dt : 0;
      q.x = x; q.y = y; q.vis = L.visibility ?? 1;
    }
    const sh = { x: (p[11].x + p[12].x) / 2, y: (p[11].y + p[12].y) / 2 };
    const hip = { x: (p[23].x + p[24].x) / 2, y: (p[23].y + p[24].y) / 2 };
    let torso = Math.hypot((sh.x - hip.x) * aspect, sh.y - hip.y);
    if (torso < 0.03) torso = Math.max(0.03, Math.abs(p[11].x - p[12].x) * aspect * 1.5);
    this.torso += (torso - this.torso) * 0.3;
    torso = this.torso;
    this.sh = sh; this.hip = hip;

    const R = { w: swap ? 15 : 16, a: swap ? 27 : 28 }, Lf = { w: swap ? 16 : 15, a: swap ? 28 : 27 };
    this.ri = R; this.li = Lf;
    const vis = (i) => p[i].vis > 0.5;
    const hh = (i) => clamp(((sh.y - p[i].y) / torso + 1.0) / 2.4);
    this.rHand = vis(R.w) ? hh(R.w) : 0;
    this.lHand = vis(Lf.w) ? hh(Lf.w) : 0;
    this.lActive = vis(Lf.w) ? clamp((this.lHand - 0.42) / 0.2) : 0;
    this.spread = vis(15) && vis(16) ? clamp((Math.abs(p[15].x - p[16].x) * aspect / torso - 0.7) / 2.0) : 0;
    const up = (i) => (p[0].y - p[i].y) / torso;
    const hu = vis(15) && vis(16) ? clamp(Math.min(up(15), up(16)) / 0.35) : 0;
    const k = 1 - Math.exp(-dt / 0.15);
    this.handsUp += (hu - this.handsUp) * k;
    const tiltRaw = clamp(Math.atan2(p[2].y - p[5].y, (p[2].x - p[5].x) * aspect) / 0.45, -1, 1);
    this.tilt += (tiltRaw - this.tilt) * k;

    // しゃがみ：脚の縦の長さ（2D）と膝の角度（3D）を合わせて判定
    let c2 = null, c3 = null, craw;
    if (vis(27) && vis(28) && vis(23) && vis(24)) {
      const ratio = ((p[27].y + p[28].y) / 2 - hip.y) / torso;
      this.legBase = this.legBase === null ? Math.max(1.2, ratio) : Math.max(this.legBase - 0.012 * dt, ratio);
      this.legBase = clamp(this.legBase, 1.1, 2.4);
      c2 = clamp((this.legBase - ratio) / (this.legBase * 0.42));
    }
    if (world && vis(25) && vis(26) && vis(27) && vis(28)) {
      const ang = (kneeAngle(world[23], world[25], world[27]) + kneeAngle(world[24], world[26], world[28])) / 2;
      c3 = clamp((160 - ang) / 70);
    }
    if (c2 !== null && c3 !== null) craw = (c2 + c3) / 2;
    else if (c2 !== null) craw = c2;
    else if (c3 !== null) craw = c3;
    else {
      this.shBase = this.shBase === null ? sh.y : Math.min(this.shBase + 0.03 * dt, sh.y);
      craw = clamp((sh.y - this.shBase) / (torso * 0.7));
    }
    this.crouch += (craw - this.crouch) * (1 - Math.exp(-dt / 0.12));

    // ドロップ：深くしゃがんでから立ち上がる
    let dropped = false;
    if (this.crouch > 0.3) this.buildPeak = Math.max(this.buildPeak, this.crouch);
    if (this.buildPeak > 0.55 && this.crouch < 0.22) {
      out.events.push({ type: 'drop', strength: this.buildPeak, person: this.id });
      this.buildPeak = 0; dropped = true; this.lastDrop = now;
    }
    if (this.crouch < 0.1) this.buildPeak = 0;

    // ジャンプ：腰が素早く上がる（しゃがみからの立ち上がりはドロップ扱い）
    const hipVy = (p[23].vy + p[24].vy) / 2 / torso;
    const rising = this.buildPeak > 0.45 || now - (this.lastDrop || -9) < 0.8;
    if (!dropped && !rising && this.age > 0.5 && hipVy < -2.6 / sens && now - this.lastJump > 0.7) {
      this.lastJump = now;
      out.events.push({ type: 'jump', strength: clamp((-hipVy - 2.6) / 3 + 0.5), person: this.id });
    }

    // 動きの量
    let sum = 0, n = 0;
    for (const i of KEY) if (vis(i)) { sum += Math.hypot(p[i].vx, p[i].vy) / torso; n++; }
    const e = n ? clamp(((sum / n) / 2.2) * sens) : 0;
    this.energy += (e - this.energy) * (1 - Math.exp(-dt / (e > this.energy ? 0.25 : 2.5)));

    // ヒット：手足を素早く動かした瞬間
    if (this.age > 0.4) {
      const parts = [['rHand', R.w, 5.0], ['lHand', Lf.w, 5.0], ['rFoot', R.a, 3.4], ['lFoot', Lf.a, 3.4]];
      for (const [name, i, th0] of parts) {
        if (!vis(i)) continue;
        this.trigger(name, Math.hypot(p[i].vx, p[i].vy) / torso, th0 / sens, now, p[i], out);
      }
      if (vis(0)) {
        const headVy = (p[0].vy - (p[11].vy + p[12].vy) / 2) / torso;
        this.trigger('head', headVy, 2.4 / sens, now, p[0], out);
      }
    }
  }

  trigger(name, sp, th, now, q, out) {
    const st = this.hs[name] || (this.hs[name] = { armed: true, last: 0 });
    if (!st.armed && sp < th * 0.45) st.armed = true;
    if (st.armed && sp > th && now - st.last > 0.18) {
      st.armed = false; st.last = now;
      out.hits.push({ part: name, strength: clamp((sp - th) / th), x: q.x, y: q.y, person: this.id });
    }
  }
}

export class BodyAnalyzer {
  constructor() {
    this.persons = [];
    this.nextId = 1;
    this.sensitivity = 1;
    this.swapLR = false;
    this.present = false;
    this.lastPresentT = -1e9;
    this.features = this.empty();
  }

  empty() {
    return { present: false, count: 0, energy: 0, crouch: 0, rHand: 0, lHand: 0, lActive: 0, spread: 0, handsUp: 0, tilt: 0,
      primary: null, persons: [], hits: [], events: [] };
  }

  // poses: 人ごとのランドマーク配列, worlds: 3D座標（無ければ null）, aspect: 映像の横/縦
  update(poses, worlds, aspect, nowMs) {
    const now = nowMs / 1000, out = { hits: [], events: [] };
    const dets = poses.map((lm, i) => ({ lm, w: worlds ? worlds[i] : null, c: Person.prototype.center(lm), used: false }));
    const order = [...this.persons].sort((a, b) => b.age - a.age);
    for (const per of order) {
      let best = null, bd = 0.25;
      for (const d of dets) {
        if (d.used) continue;
        const dist = Math.hypot((d.c.x - per.hip.x) * aspect, d.c.y - (per.hip.y + per.sh.y) / 2);
        if (dist < bd) { bd = dist; best = d; }
      }
      if (best) { best.used = true; per.update(best.lm, best.w, aspect, now, this.sensitivity, this.swapLR, out); }
    }
    for (const d of dets) {
      if (d.used) continue;
      const per = new Person(this.nextId++);
      per.update(d.lm, d.w, aspect, now, this.sensitivity, this.swapLR, out);
      this.persons.push(per);
    }
    this.persons = this.persons.filter((p) => now - p.seen < 0.6);

    if (this.persons.length) {
      if (!this.present && now - this.lastPresentT > 2) out.events.push({ type: 'enter' });
      this.present = true;
      this.lastPresentT = now;
    } else if (this.present && now - this.lastPresentT > 1.5) {
      this.present = false;
    }

    const F = this.empty();
    F.present = this.present;
    F.count = this.persons.length;
    F.persons = this.persons;
    F.hits = out.hits;
    F.events = out.events;
    const prim = this.persons.reduce((a, b) => (!a || b.torso > a.torso ? b : a), null);
    if (prim) {
      F.primary = prim;
      F.crouch = prim.crouch; F.rHand = prim.rHand; F.lHand = prim.lHand; F.lActive = prim.lActive;
      F.spread = prim.spread; F.handsUp = prim.handsUp; F.tilt = prim.tilt;
      F.energy = Math.max(...this.persons.map((p) => p.energy));
    }
    this.features = F;
    return F;
  }
}
