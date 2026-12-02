// ripples.js — 体の動きで広がる細い波紋（シェーダーへ渡す配列を作る）
export class Ripples {
  constructor(max = 8) {
    this.max = max;
    this.list = [];
    this.v4 = new Float32Array(max * 4);
    this.hue = new Float32Array(max);
  }

  // x, y は画面座標（0..1, 上が 1）。delay 秒あとに広がり始める
  add(x, y, strength, hue, delay = 0) {
    this.list.push({ x, y, age: -delay, s: strength, hue });
    if (this.list.length > this.max) this.list.shift();
  }

  update(dt) {
    for (const r of this.list) r.age += dt;
    this.list = this.list.filter((r) => r.age < 3);
    this.v4.fill(0);
    this.hue.fill(0);
    this.list.forEach((r, i) => {
      this.v4.set([r.x, r.y, r.age, r.s], i * 4);
      this.hue[i] = r.hue;
    });
  }
}
