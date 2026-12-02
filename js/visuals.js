// visuals.js — WebGL2 で「まぶたの裏」の映像を描く
// 1フレームの流れ：人物マスクの下ごしらえ → 流体 → 模様・体・残像 → 光のにじみ → 画面
import { VERT, MASKP, FL_ADVECT, FL_DIV, FL_JACOBI, FL_PROJECT, SCENE, DOWN, UP, DISPLAY } from './shaders.js';

const MASK_W = 320, MASK_H = 240; // 下ごしらえ後の人物マスク
const SIM_H = 160;                // 流体の縦の解像度（横は画面の比率に合わせる）
const JACOBI = 10;                // 圧力を解く反復の回数
const GLOW_LEVELS = 5;            // 光のにじみの段数

export class Visuals {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = (this.gl = canvas.getContext('webgl2', {
      antialias: false, alpha: false, depth: false, stencil: false,
      premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance',
    }));
    if (!gl) throw new Error('このブラウザでは WebGL2 が使えません');
    this.float = !!gl.getExtension('EXT_color_buffer_float');
    this.vao = gl.createVertexArray();
    this.pMask = this.program(MASKP);
    this.pAdv = this.program(FL_ADVECT);
    this.pDiv = this.program(FL_DIV);
    this.pJac = this.program(FL_JACOBI);
    this.pProj = this.program(FL_PROJECT);
    this.pScene = this.program(SCENE);
    this.pDown = this.program(DOWN);
    this.pUp = this.program(UP);
    this.pDisp = this.program(DISPLAY);

    this.rawMask = this.texture();
    this.clearMask();
    this.zero = this.texture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    if (this.float) {
      // 浮動小数のテクスチャへ実際に描けるか確かめる（描けない環境では流体を使わない）
      const probe = this.target(4, 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, probe.fb);
      this.float = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.free([probe]);
    }
    this.mk = [this.target(MASK_W, MASK_H, true), this.target(MASK_W, MASK_H, true)];
    this.mc = 0;
    this.fbs = []; this.cur = 0;        // 模様（残像つき）
    this.fl = null; this.pr = null; this.div = null; this.pc = 0; // 流体
    this.down = []; this.up = [];       // 光のにじみ
    this.w = 0; this.h = 0;
    this.maskSize = '';
  }

  program(fsSrc) {
    const gl = this.gl;
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('シェーダーのエラー: ' + gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VERT));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('シェーダーのリンクエラー: ' + gl.getProgramInfoLog(p));
    const u = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const name = gl.getActiveUniform(p, i).name.replace(/\[0\]$/, '');
      u[name] = gl.getUniformLocation(p, name);
    }
    return { p, u };
  }

  texture(mip = false) {
    const gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  // 描き込み先（テクスチャ＋フレームバッファ）
  target(w, h, mip = false) {
    const gl = this.gl, tex = this.texture(mip);
    if (this.float) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (mip) gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fb, tex, w, h };
  }

  free(list) {
    for (const t of list || []) { this.gl.deleteFramebuffer(t.fb); this.gl.deleteTexture(t.tex); }
  }

  resize(w, h) {
    if (w === this.w && h === this.h) return;
    this.canvas.width = w; this.canvas.height = h;
    this.w = w; this.h = h;
    this.free(this.fbs); this.free(this.fl); this.free(this.pr); this.free(this.div && [this.div]);
    this.free(this.down); this.free(this.up);
    this.fbs = [this.target(w, h), this.target(w, h)];
    if (this.float) {
      const sw = Math.max(16, Math.round((SIM_H * w) / h));
      this.fl = [this.target(sw, SIM_H), this.target(sw, SIM_H)];
      this.pr = [this.target(sw, SIM_H), this.target(sw, SIM_H)];
      this.div = this.target(sw, SIM_H);
    }
    this.down = []; this.up = [];
    for (let i = 0; i < GLOW_LEVELS; i++) {
      const gw = Math.max(2, w >> (i + 1)), gh = Math.max(2, h >> (i + 1));
      this.down.push(this.target(gw, gh));
      if (i < GLOW_LEVELS - 1) this.up.push(this.target(gw, gh));
    }
  }

  // MediaPipe のマスク（Uint8, 1ch）
  setMaskData(m) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.rawMask);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const size = `${m.width}x${m.height}`;
    if (size !== this.maskSize) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, m.width, m.height, 0, gl.RED, gl.UNSIGNED_BYTE, m.data);
      this.maskSize = size;
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, m.width, m.height, gl.RED, gl.UNSIGNED_BYTE, m.data);
    }
  }

  // デモや骨格から描いたマスク（キャンバス）
  setMaskCanvas(c) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.rawMask);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
    this.maskSize = 'canvas';
  }

  clearMask() {
    const gl = this.gl;
    if (this.maskSize === '1x1') return;
    gl.bindTexture(gl.TEXTURE_2D, this.rawMask);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([0]));
    this.maskSize = '1x1';
  }

  // プログラム P を使って dst（null なら画面）へ描く準備をする
  begin(P, dst) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst ? dst.fb : null);
    gl.viewport(0, 0, dst ? dst.w : this.w, dst ? dst.h : this.h);
    gl.useProgram(P.p);
    this.P = P;
    if (P.u.uSize) gl.uniform2f(P.u.uSize, dst ? dst.w : this.w, dst ? dst.h : this.h);
  }

  tex(name, unit, texture) {
    const gl = this.gl, loc = this.P.u[name];
    if (!loc) return;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(loc, unit);
  }

  // U のうち、このプログラムが持っている uniform だけ設定する（数値か2要素の配列）
  uniforms(U) {
    const gl = this.gl, u = this.P.u;
    for (const k in U) {
      const loc = u[k];
      if (!loc) continue;
      const v = U[k];
      if (Array.isArray(v)) gl.uniform2f(loc, v[0], v[1]);
      else gl.uniform1f(loc, v);
    }
  }

  draw() { this.gl.drawArrays(this.gl.TRIANGLES, 0, 3); }

  // U: 数値・2要素配列の uniform、arrays: { uRip, uRipHue, uPart, uFlow }（Float32Array）
  render(U, arrays) {
    const gl = this.gl;
    if (!this.fbs.length) return;
    gl.bindVertexArray(this.vao);
    const dt = Math.min(Math.max(U.uDt || 0.016, 0.001), 1 / 30);
    const V = Object.assign({}, U, { uDt: dt, uAsp: this.w / this.h });

    // 1) 人物マスク：なめらかにして、動いた跡を残す
    const mDst = this.mk[1 - this.mc];
    this.begin(this.pMask, mDst);
    this.tex('uMask', 0, this.rawMask);
    this.tex('uPrev', 1, this.mk[this.mc].tex);
    this.uniforms(V);
    this.draw();
    this.mc = 1 - this.mc;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, mDst.tex);
    gl.generateMipmap(gl.TEXTURE_2D);

    // 2) 流体：運ぶ＋体の動きで押す → 湧き出しを消して渦にする
    let fluid = this.zero, fluidSize = [1, 1];
    if (this.fl) {
      const [a, b] = this.fl;
      this.begin(this.pAdv, b);
      this.tex('uFl', 0, a.tex);
      this.tex('uMaskP', 1, mDst.tex);
      this.uniforms(V);
      if (this.P.u.uFlow) gl.uniform4fv(this.P.u.uFlow, arrays.uFlow);
      if (this.P.u.uRip) gl.uniform4fv(this.P.u.uRip, arrays.uRip);
      this.draw();
      this.begin(this.pDiv, this.div);
      this.tex('uFl', 0, b.tex);
      this.draw();
      for (let i = 0; i < JACOBI; i++) {
        this.begin(this.pJac, this.pr[1 - this.pc]);
        this.tex('uP', 0, this.pr[this.pc].tex);
        this.tex('uDiv', 1, this.div.tex);
        this.draw();
        this.pc = 1 - this.pc;
      }
      this.begin(this.pProj, a);
      this.tex('uFl', 0, b.tex);
      this.tex('uP', 1, this.pr[this.pc].tex);
      this.draw();
      fluid = a.tex; fluidSize = [a.w, a.h];
    }

    // 3) 模様＋体＋残像
    const src = this.fbs[this.cur], dst = this.fbs[1 - this.cur];
    this.begin(this.pScene, dst);
    this.tex('uPrev', 0, src.tex);
    this.tex('uMaskP', 1, mDst.tex);
    this.tex('uFluid', 2, fluid);
    this.uniforms(V);
    // 高い解像度でも線が細くなりすぎないよう、720p を基準に太さを合わせる
    const line = Math.max(0.75, Math.min(2, this.h / 720));
    this.uniforms({ uRes: [this.w, this.h], uMaskSize: [MASK_W, MASK_H], uFluidSize: fluidSize, uLine: line });
    const S = this.P.u;
    if (S.uRip) gl.uniform4fv(S.uRip, arrays.uRip);
    if (S.uRipHue) gl.uniform1fv(S.uRipHue, arrays.uRipHue);
    if (S.uPart) gl.uniform4fv(S.uPart, arrays.uPart);
    this.draw();
    this.cur = 1 - this.cur;

    // 4) 光のにじみ：半分ずつ縮めてぼかし、拡大しながら混ぜる
    let from = dst;
    for (const d of this.down) {
      this.begin(this.pDown, d);
      this.tex('uTex', 0, from.tex);
      this.draw();
      from = d;
    }
    let low = this.down[GLOW_LEVELS - 1];
    for (let i = GLOW_LEVELS - 2; i >= 0; i--) {
      this.begin(this.pUp, this.up[i]);
      this.tex('uLow', 0, low.tex);
      this.tex('uCur', 1, this.down[i].tex);
      this.uniforms({ uMix: 0.62 });
      this.draw();
      low = this.up[i];
    }

    // 5) 画面へ
    this.begin(this.pDisp, null);
    this.tex('uFrame', 0, dst.tex);
    this.tex('uGlow', 1, low.tex);
    this.uniforms(V);
    this.uniforms({ uRes: [this.w, this.h] });
    this.draw();
  }
}
