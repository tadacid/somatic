// shaders.js — 「まぶたの裏」のような映像
// MASKP   : 人物マスクをなめらかにし、動いた跡（残像）と、ゆっくり追う値（動きの向きを出す用）を持つ
// FL_*    : 小さな解像度の流体。体の動きでかき回され、渦を巻きながらしばらく残る
// SCENE   : ゆっくりうねる模様を細い等高線で何層も重ねる。流体が線を引きずり、体は輪郭線と中の線で表す
// DOWN/UP : 光のにじみ（段階的に縮小してぼかし、拡大しながら足し合わせる）
// DISPLAY : にじみ、色のずれ、周辺を暗くする、うっすら粒子感

export const VERT = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const HEAD = `#version 300 es
precision highp float;
`;

const NOISE = `
float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + 17.1; a *= 0.5; }
  return v;
}
`;

// 画面の座標 → カメラ画像の座標（cover 表示とミラーを考慮）
const CAM = `
uniform vec2 uCamScale;
uniform float uMirror;
vec2 camUV(vec2 uv) {
  vec2 s = vec2(uv.x, 1.0 - uv.y);
  if (uMirror > 0.5) s.x = 1.0 - s.x;
  return (s - 0.5) / uCamScale + 0.5;
}
bool inCam(vec2 c) { return c.x >= 0.0 && c.y >= 0.0 && c.x <= 1.0 && c.y <= 1.0; }
`;

// 小さなテクスチャを拡大しても角が出ないように、なめらかな曲面で補間する（B スプライン）
const BICUBIC = `
vec4 bicubic(sampler2D tex, vec2 uv, vec2 size, float lod) {
  vec2 st = uv * size - 0.5;
  vec2 i = floor(st), f = st - i;
  vec2 f2 = f * f, f3 = f2 * f;
  vec2 w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  vec2 w2 = (1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3) / 6.0;
  vec2 w3 = f3 / 6.0;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 h0 = (i + w1 / g0 - 0.5) / size;
  vec2 h1 = (i + w3 / g1 + 1.5) / size;
  return g0.y * (g0.x * textureLod(tex, h0, lod) + g1.x * textureLod(tex, vec2(h1.x, h0.y), lod))
       + g1.y * (g0.x * textureLod(tex, vec2(h0.x, h1.y), lod) + g1.x * textureLod(tex, h1, lod));
}
`;

// ---------------- 人物マスクの下ごしらえ ----------------
// r: なめらかにした今の体 / g: 動いた跡（ゆっくり消える） / b: 遅れて追う体（r との差が動きの向きになる）
export const MASKP = `${HEAD}
uniform sampler2D uMask, uPrev;
uniform vec2 uSize;
uniform float uDt;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / uSize, px = 1.0 / uSize;
  float raw = texture(uMask, uv).r * 0.25;
  raw += (texture(uMask, uv + vec2(px.x, 0.0)).r + texture(uMask, uv - vec2(px.x, 0.0)).r
        + texture(uMask, uv + vec2(0.0, px.y)).r + texture(uMask, uv - vec2(0.0, px.y)).r) * 0.125;
  raw += (texture(uMask, uv + px).r + texture(uMask, uv - px).r
        + texture(uMask, uv + vec2(px.x, -px.y)).r + texture(uMask, uv - vec2(px.x, -px.y)).r) * 0.0625;
  raw = smoothstep(0.2, 0.8, raw);   // あいまいな値を締めて、体の中をむらなく 1 にする
  vec4 p = texture(uPrev, uv);
  float fast = mix(p.r, raw, 1.0 - exp(-uDt / 0.035));
  float trail = max(fast, p.g * exp(-uDt / 0.75) - 0.0025);
  float slow = mix(p.b, raw, 1.0 - exp(-uDt / 0.26));
  o = vec4(fast, trail, slow, 1.0);
}`;

// ---------------- 流体 ----------------
// xy: 速さ（画面の高さ／秒）, zw: 模様のずれ（流れに運ばれて溜まり、ゆっくり元へ戻る）
export const FL_ADVECT = `${HEAD}
uniform sampler2D uFl, uMaskP;
uniform vec2 uSize, uCenter;
uniform float uDt, uAsp, uTime, uEnergy, uBuild;
uniform vec4 uFlow[18];    // 体の各点 xy: 位置, zw: 動きの速さ（x < -1 なら未使用）
uniform vec4 uRip[8];      // xy: 位置, z: 経過秒, w: 強さ
out vec4 o;
${NOISE}
${CAM}
void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  vec2 A = vec2(uAsp, 1.0);
  vec4 c = texture(uFl, uv);
  vec4 s = texture(uFl, uv - c.xy * uDt / A);       // 流れに乗って運ばれる
  vec2 vel = s.xy * exp(-uDt / 1.7);
  vec2 warp = (s.zw + s.xy * uDt) * exp(-uDt / 2.2);

  // 頭・肘・手首・膝・足首：その場の流れを、動かした向きへ引っぱる
  float k = 1.0 - exp(-uDt * 16.0);
  for (int i = 0; i < 18; i++) {
    vec4 f = uFlow[i];
    if (f.x < -1.0) continue;
    vec2 d = (uv - f.xy) * A, v = f.zw * A;
    float g = exp(-dot(d, d) * 70.0) * smoothstep(0.08, 0.7, length(v));
    vel += (v * 0.5 - vel) * g * k;
  }

  // シルエット全体の動き：体が新しく入った所と抜けた所で、進んだ向きへ押す
  vec2 cu = camUV(uv);
  if (inCam(cu)) {
    vec2 tx = 2.0 / vec2(textureSize(uMaskP, 0));
    vec4 m = textureLod(uMaskP, cu, 1.0);
    vec2 g = vec2(textureLod(uMaskP, cu + vec2(tx.x, 0.0), 1.0).r - textureLod(uMaskP, cu - vec2(tx.x, 0.0), 1.0).r,
                  textureLod(uMaskP, cu + vec2(0.0, tx.y), 1.0).r - textureLod(uMaskP, cu - vec2(0.0, tx.y), 1.0).r);
    g *= vec2(uMirror > 0.5 ? -1.0 : 1.0, -1.0);
    vel -= (m.r - m.b) * g * 14.0 * uDt;
  }

  // 波紋：輪の広がりに合わせて外へ押す
  for (int i = 0; i < 8; i++) {
    vec4 r = uRip[i];
    if (r.w <= 0.0 || r.z < 0.0) continue;
    vec2 d = (uv - r.xy) * A;
    float dist = length(d);
    float band = exp(-pow((dist - r.z * 0.42) * 9.0, 2.0));
    vel += d / max(dist, 1e-3) * band * r.w * exp(-r.z * 1.6) * 2.4 * uDt;
  }

  // 誰も動かさなくても、ごくゆっくり漂わせる
  vec2 np = uv * A * 2.3 + vec2(0.0, uTime * 0.05);
  float e = 0.05, n0 = noise(np);
  vec2 curl = vec2(noise(np + vec2(0.0, e)) - n0, n0 - noise(np + vec2(e, 0.0))) / e;
  vel += curl * (0.02 + 0.05 * uEnergy) * uDt;

  // しゃがむ：中心へ巻き込む渦
  if (uBuild > 0.01) {
    vec2 tc = (uv - uCenter) * A;
    float r = length(tc);
    vec2 dir = tc / max(r, 1e-3);
    vel += (vec2(-dir.y, dir.x) * 0.9 - dir * 0.5) * uBuild * 1.6 * uDt * smoothstep(0.0, 0.1, r) * exp(-r * 1.2);
  }

  vel *= min(1.0, 1.6 / max(length(vel), 1e-4));
  float wl = length(warp);
  warp *= exp(-uDt * wl * 5.0) * min(1.0, 0.6 / max(wl, 1e-4));
  vec2 ed = min(uv, 1.0 - uv);
  vel *= smoothstep(0.0, 0.04, min(ed.x, ed.y));
  o = vec4(vel, warp);
}`;

export const FL_DIV = `${HEAD}
uniform sampler2D uFl;
uniform vec2 uSize;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / uSize, px = 1.0 / uSize;
  float l = texture(uFl, uv - vec2(px.x, 0.0)).x, r = texture(uFl, uv + vec2(px.x, 0.0)).x;
  float b = texture(uFl, uv - vec2(0.0, px.y)).y, t = texture(uFl, uv + vec2(0.0, px.y)).y;
  o = vec4(0.5 * (r - l + t - b), 0.0, 0.0, 1.0);
}`;

export const FL_JACOBI = `${HEAD}
uniform sampler2D uP, uDiv;
uniform vec2 uSize;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / uSize, px = 1.0 / uSize;
  float s = texture(uP, uv - vec2(px.x, 0.0)).x + texture(uP, uv + vec2(px.x, 0.0)).x
          + texture(uP, uv - vec2(0.0, px.y)).x + texture(uP, uv + vec2(0.0, px.y)).x;
  o = vec4((s - texture(uDiv, uv).x) * 0.25, 0.0, 0.0, 1.0);
}`;

// 圧力の勾配を引いて、湧き出しのない（渦を巻く）流れにする
export const FL_PROJECT = `${HEAD}
uniform sampler2D uFl, uP;
uniform vec2 uSize;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / uSize, px = 1.0 / uSize;
  vec4 c = texture(uFl, uv);
  float l = texture(uP, uv - vec2(px.x, 0.0)).x, r = texture(uP, uv + vec2(px.x, 0.0)).x;
  float b = texture(uP, uv - vec2(0.0, px.y)).x, t = texture(uP, uv + vec2(0.0, px.y)).x;
  o = vec4(c.xy - 0.5 * vec2(r - l, t - b), c.zw);
}`;

// ---------------- 模様・体・残像 ----------------
export const SCENE = `${HEAD}
uniform sampler2D uPrev, uMaskP, uFluid;
uniform vec2 uRes, uCenter, uHead, uMaskSize, uFluidSize;
uniform float uTime, uKick, uBass, uEnergy, uBuild, uDrop, uHue, uSpread, uHandsUp, uTilt;
uniform float uDecay, uAmount, uPulse, uFlowT, uDt, uBeat, uLine;   // uLine: 解像度に合わせた線の太さの倍率
uniform vec4 uRip[8];      // xy: 位置, z: 経過秒, w: 強さ
uniform float uRipHue[8];
uniform vec4 uPart[15];    // xy: 位置, z: 輪の半径（0 なら非表示）, w: 色相
out vec4 outColor;
${NOISE}
${CAM}
${BICUBIC}
vec3 hsv2rgb(vec3 c) {
  vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
}
// ぼかした人物マスク（縮小した段をなめらかに補間して読む。段の継ぎ目で線が折れないように）
float maskBlur(vec2 c, int level) {
  return bicubic(uMaskP, c, vec2(textureSize(uMaskP, level)), float(level)).r;
}
// 値 f の等高線を、太さ px ピクセルの細い線で描く
float iso(float f, float spacing, float px) {
  float x = f / spacing;
  float w = fwidth(x);
  float d = abs(fract(x + 0.5) - 0.5);
  return clamp(1.0 - d / max(w * px * uLine, 1e-4), 0.0, 1.0) * (1.0 - smoothstep(0.25, 0.6, w));
}
// 半径 r の円を細い線で描く
float ring(float dist, float r) {
  float fw = fwidth(dist);
  return 1.0 - smoothstep(0.0, fw * 1.3 * uLine, abs(dist - r));
}
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
vec2 kaleido(vec2 p, float n) {
  float r = length(p), a = atan(p.y, p.x), sec = 6.2831853 / n;
  a = abs(mod(a, sec) - sec * 0.5);
  return vec2(cos(a), sin(a)) * r;
}

void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  float asp = uRes.x / uRes.y;
  vec2 A = vec2(asp, 1.0);
  float t = uTime;
  vec3 col = vec3(0.0);

  // --- 波紋：空間をたわませ、細い輪を広げる（輪は色がわずかにずれて虹色になる）
  vec2 disp = vec2(0.0);
  for (int i = 0; i < 8; i++) {
    vec4 r = uRip[i];
    if (r.w <= 0.0 || r.z < 0.0) continue;
    vec2 d = (uv - r.xy) * A;
    float dist = length(d);
    float front = r.z * 0.42;
    float amp = r.w * exp(-r.z * 1.6);
    float band = exp(-pow((dist - front) * 11.0, 2.0));
    disp += d / max(dist, 1e-3) * band * amp * 0.03;
    vec3 rc = hsv2rgb(vec3(uRipHue[i], 0.5, 1.0));
    float sep = 0.004 + 0.01 * r.z;
    col += vec3(rc.r * ring(dist, front + sep), rc.g * ring(dist, front), rc.b * ring(dist, front - sep)) * amp * 0.7;
  }
  vec2 uvd = uv + disp / A;

  // --- 流体：体の動きでかき回された流れが、背景の線を引きずり、渦を巻かせる
  vec4 fl = bicubic(uFluid, uvd, uFluidSize, 0.0);
  float stir = smoothstep(0.04, 0.75, length(fl.xy));   // よく流れている所ほど 1
  float kAmt = smoothstep(0.45, 0.9, uSpread);            // 両手を広げると万華鏡に（対称が崩れないよう流れのずれを弱める）
  vec2 p = (uvd - 0.5) * A - fl.zw * (1.0 - 0.75 * kAmt);
  float ft = uFlowT; // 全身をよく動かすほど速く進む時間

  // --- 体：なめらかなシルエット、動いた跡、大きくぼかした「場」
  vec2 cu = camUV(uvd);
  vec4 mk = vec4(0.0);
  float b2 = 0.0, b3 = 0.0, b4 = 0.0, b5 = 0.0;
  if (inCam(cu)) {
    mk = bicubic(uMaskP, cu, uMaskSize, 0.0);
    b2 = maskBlur(cu, 2); b3 = maskBlur(cu, 3); b4 = maskBlur(cu, 4); b5 = maskBlur(cu, 5);
  }
  float m1 = mk.r, tr = mk.g;
  float mb = b2 * 0.25 + b3 * 0.25 + b4 * 0.3 + b5 * 0.2;
  float inside = smoothstep(0.42, 0.58, m1);
  float outside = 1.0 - smoothstep(0.3, 0.5, m1);
  float near = smoothstep(0.03, 0.22, mb) * (1.0 - inside); // 体のすぐ外側

  // --- まぶたの裏の暗い赤み＋ぼんやりした色の雲
  float cloud = fbm(p * 0.7 + vec2(t * 0.02, -t * 0.015));
  col += vec3(0.03, 0.005, 0.012) + hsv2rgb(vec3(fract(uHue + 0.95 + cloud * 0.25), 0.8, 1.0)) * 0.045 * smoothstep(0.45, 0.8, cloud);

  // --- にゅるにゅるうねる等高線を3層重ねる（モアレ）。両手を広げると万華鏡のように対称に
  vec2 pk = mix(p, kaleido(p, floor(3.0 + uSpread * 9.0)), kAmt);
  pk = rot(uTilt * 0.6 + t * 0.01) * pk;
  vec2 q = pk * 1.5;
  vec2 wv = vec2(fbm(q + vec2(0.0, ft * 0.07)), fbm(q + vec2(5.2, -ft * 0.06) + 1.3));
  float wig = 1.3 + 0.9 * uEnergy + 0.4 * uBass + 0.4 * uDrop;
  float fA = fbm(q * 1.15 + wv * wig + vec2(ft * 0.025, 0.0)) + mb * 0.55 + uKick * uPulse * 0.012;
  float fB = fbm(rot(0.9) * q * 1.6 - wv.yx * wig * 0.8 + vec2(0.0, -ft * 0.035) + 11.0) - mb * 0.4;
  float fC = fbm(rot(-0.5) * q * 3.3 + wv * wig * 1.7 + vec2(ft * 0.03, ft * 0.02) + 23.0) + mb * 0.3;
  // 地図の「計曲線」のように、5本に1本を少し太く明るくして奥行きを出す
  float lA = iso(fA, 0.035, 0.7) + 0.55 * iso(fA, 0.175, 1.25);
  float lB = iso(fB, 0.045, 0.7);
  float lC = iso(fC, 0.05, 0.6);
  // 線の上を光が走る（2拍で1周。もう一方の模様を「線に沿った位置」として使う）
  float bp = uBeat * 3.14159265;
  float gA = 0.5 + 0.5 * sin(fB * 38.0 - bp);
  float gB = 0.5 + 0.5 * sin(fA * 30.0 + bp * 0.5 + 1.7);
  gA = mix(1.0, 0.4 + 0.75 * gA * gA, uPulse);
  gB = mix(1.0, 0.55 + 0.5 * gB, uPulse);
  vec3 cA = hsv2rgb(vec3(fract(uHue + 0.86 + fA * 0.35 + stir * 0.1), 0.7 - 0.25 * stir, 1.0));
  vec3 cB = hsv2rgb(vec3(fract(uHue + 0.38 + fB * 0.3 - stir * 0.1), 0.65 - 0.2 * stir, 1.0));
  vec3 cC = hsv2rgb(vec3(fract(uHue + 0.62 + fC * 0.4), 0.5, 1.0));
  float base = (0.26 + 0.16 * uEnergy + 0.15 * uKick * uPulse + 0.3 * uDrop) * (1.0 - 0.55 * uBuild) * uAmount;
  float bgFade = 1.0 - 0.8 * near; // 体のまわりは背景の線を暗くして、人の形を浮かせる
  float lit = 1.0 + 1.5 * stir;    // かき回された所の線は明るくなる
  col += (cA * lA * gA + cB * lB * 0.6 * gB + cC * lC * 0.2) * base * bgFade * lit;

  // --- 動いた跡：腕や脚が通った所に、輪郭の残像が何本も残って追いかけてくる
  float echo = iso(tr + (fA - 0.5) * 0.05, 0.11, 0.9) * smoothstep(0.05, 0.14, tr) * outside;
  vec3 cEcho = hsv2rgb(vec3(fract(uHue + 0.1 + (1.0 - tr) * 0.55), 0.65, 1.0));
  col += cEcho * (echo * (0.2 + 0.8 * tr) * 0.85 + tr * outside * 0.045) * uAmount;

  // --- 体：白っぽく光る輪郭線（二重）、中は体の形に沿った線と細かい流れの線、外側に数本の等高線
  vec3 cBody = hsv2rgb(vec3(fract(uHue + 0.1 + t * 0.03), 0.3, 1.0));
  float fw1 = fwidth(m1);
  float outline = 1.0 - smoothstep(0.0, max(fw1 * 1.6 * uLine, 1e-4), abs(m1 - 0.5));
  float m2 = b3;
  float fw2 = fwidth(m2);
  float outline2 = 1.0 - smoothstep(0.0, max(fw2 * 1.3 * uLine, 1e-4), abs(m2 - 0.25));
  float mIn = mix(b3, b4, 0.3);
  float nest = iso(mIn + (fA - 0.5) * 0.2, 0.075, 0.8) * inside;
  float fill = iso(fA * 1.3 + m1 * 0.08, 0.022, 0.7) * inside;
  float aura = iso(mb + 0.03 * (fA - 0.5), 0.1, 0.8) * smoothstep(0.02, 0.08, mb) * (1.0 - inside) * (1.0 - smoothstep(0.3, 0.55, mb));
  float glow = 0.9 + 0.3 * uKick * uPulse;
  vec3 cIn = hsv2rgb(vec3(fract(uHue + 0.1 + (1.0 - mIn) * 0.3), 0.45, 1.0));
  col += (cBody * (outline * 1.3 + outline2 * 0.5 + aura * 0.3) + cIn * (nest * 0.5 + fill * 0.3)) * uAmount * glow;

  // --- 両手を上げる：頭から放射する細い線
  if (uHandsUp > 0.01) {
    vec2 hd = (uvd - uHead) * A;
    float rays = iso(atan(hd.y, hd.x) / 6.2831853 * 36.0 + t * 0.2, 1.0, 0.9);
    float fall = smoothstep(0.03, 0.12, length(hd)) * exp(-length(hd) * 1.3);
    col += hsv2rgb(vec3(fract(uHue + 0.15), 0.35, 1.0)) * rays * fall * uHandsUp * 0.6 * uAmount;
  }

  // --- しゃがむ：中心へ吸い込まれる細い渦
  if (uBuild > 0.01) {
    vec2 tc = (uvd - uCenter) * A;
    float lr = log(length(tc) + 0.02);
    float fT = lr * 5.0 + t * (0.6 + 3.0 * uBuild) + atan(tc.y, tc.x) * 2.0 / 6.2831853;
    col += hsv2rgb(vec3(fract(uHue + 0.6 - lr * 0.1), 0.55, 1.0)) * iso(fT, 1.0, 0.9) * uBuild * 0.7 * uAmount;
  }

  // --- 手・足・頭の細い輪
  for (int i = 0; i < 15; i++) {
    vec4 pr = uPart[i];
    if (pr.z <= 0.0) continue;
    float dd = length((uvd - pr.xy) * A);
    col += hsv2rgb(vec3(pr.w, 0.55, 1.0)) * (ring(dd, pr.z) * 0.8 + ring(dd, pr.z * 1.6) * 0.3) * uAmount;
  }

  // --- 残像：前のフレームを流れに乗せて運び、少しだけ残す（煙のように尾を引く）
  vec2 fq = (uv - uCenter) * (1.0 - 0.0015 - 0.012 * uBuild) + uCenter + disp / A * 0.5 - fl.xy * uDt / A;
  vec3 prev = max(texture(uPrev, fq).rgb * uDecay - 0.003, 0.0);
  outColor = vec4(max(col, prev), 1.0);
}`;

// ---------------- 光のにじみ ----------------
export const DOWN = `${HEAD}
uniform sampler2D uTex;
uniform vec2 uSize;   // 出力サイズ
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / uSize, h = 0.5 / uSize;
  vec3 c = texture(uTex, uv).rgb * 4.0;
  c += texture(uTex, uv - h).rgb + texture(uTex, uv + h).rgb;
  c += texture(uTex, uv + vec2(h.x, -h.y)).rgb + texture(uTex, uv - vec2(h.x, -h.y)).rgb;
  o = vec4(c / 8.0, 1.0);
}`;

export const UP = `${HEAD}
uniform sampler2D uLow, uCur;
uniform vec2 uSize;   // 出力サイズ
uniform float uMix;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / uSize, h = 1.0 / uSize;
  vec3 c = texture(uLow, uv + vec2(-h.x * 2.0, 0.0)).rgb + texture(uLow, uv + vec2(h.x * 2.0, 0.0)).rgb
         + texture(uLow, uv + vec2(0.0, h.y * 2.0)).rgb + texture(uLow, uv + vec2(0.0, -h.y * 2.0)).rgb;
  c += (texture(uLow, uv + vec2(-h.x, h.y)).rgb + texture(uLow, uv + h).rgb
      + texture(uLow, uv + vec2(h.x, -h.y)).rgb + texture(uLow, uv - h).rgb) * 2.0;
  o = vec4(mix(texture(uCur, uv).rgb, c / 12.0, uMix), 1.0);
}`;

export const DISPLAY = `${HEAD}
uniform sampler2D uFrame, uGlow;
uniform vec2 uRes;
uniform float uTime, uBloom, uChroma;
out vec4 outColor;
float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 d = uv - 0.5;
  // 画面の端ほど色がわずかにずれる（レンズを通したような、にじんだ虹色）
  vec2 ca = d * dot(d, d) * uChroma;
  vec3 col = vec3(texture(uFrame, uv + ca).r, texture(uFrame, uv).g, texture(uFrame, uv - ca).b);
  vec3 glow = vec3(texture(uGlow, uv + ca * 2.0).r, texture(uGlow, uv).g, texture(uGlow, uv - ca * 2.0).b);
  col += glow * uBloom;
  col = 1.0 - exp(-col * 1.5);
  col = mix(vec3(dot(col, vec3(0.299, 0.587, 0.114))), col, 1.12);   // わずかに彩度を上げる
  float vig = 1.0 - smoothstep(0.2, 1.05, length(d * vec2(1.0, 1.25)));
  col *= mix(0.25, 1.0, vig);
  col += (hash(gl_FragCoord.xy + fract(uTime) * 100.0) - 0.5) * 0.02;
  outColor = vec4(max(col, 0.0), 1.0);
}`;
