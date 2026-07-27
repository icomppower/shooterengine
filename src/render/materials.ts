/**
 * Procedural materials. There are no image files in this engine — every texture
 * is drawn into a canvas at load and uploaded once.
 *
 * Textures are 256px, which is not a budget compromise: it is the CS 1.6 look.
 * At this resolution a texture reads as pattern and grain rather than as detail,
 * which is exactly the stylised bar the project is aiming at. Going to 1024
 * would make the game look worse, not better, because the geometry underneath is
 * 800–2000 triangles and the mismatch is what reads as cheap.
 */

import * as THREE from 'three';
import type { MaterialDecl } from '../types.js';

const TEX_SIZE = 256;

type TexKind = NonNullable<MaterialDecl['texture']>;

/** Deterministic per-texture noise. Textures must be identical run to run or
 *  the pixel-diff gate reports the texture generator as a regression. */
function texRandom(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

function canvas2d(): { cv: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const cv = document.createElement('canvas');
  cv.width = TEX_SIZE;
  cv.height = TEX_SIZE;
  const ctx = cv.getContext('2d')!;
  return { cv, ctx };
}

/** Speckle overlay used by nearly every surface to kill flat-colour banding. */
function speckle(ctx: CanvasRenderingContext2D, rnd: () => number, count: number, alpha: number, size = 3): void {
  for (let i = 0; i < count; i++) {
    const x = rnd() * TEX_SIZE, y = rnd() * TEX_SIZE;
    const v = Math.floor(rnd() * 255);
    ctx.fillStyle = `rgba(${v},${v},${v},${alpha})`;
    ctx.fillRect(x, y, rnd() * size + 1, rnd() * size + 1);
  }
}

function drawConcrete(ctx: CanvasRenderingContext2D, rnd: () => number): void {
  ctx.fillStyle = '#8a8a86';
  ctx.fillRect(0, 0, TEX_SIZE, TEX_SIZE);
  speckle(ctx, rnd, 4200, 0.14, 4);

  // Blotches read as damp patches and stop the surface tiling visibly.
  for (let i = 0; i < 26; i++) {
    const x = rnd() * TEX_SIZE, y = rnd() * TEX_SIZE, r = rnd() * 34 + 10;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(60,60,58,${rnd() * 0.16})`);
    g.addColorStop(1, 'rgba(60,60,58,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  ctx.strokeStyle = 'rgba(50,50,48,0.30)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 7; i++) {
    ctx.beginPath();
    let x = rnd() * TEX_SIZE, y = rnd() * TEX_SIZE;
    ctx.moveTo(x, y);
    for (let k = 0; k < 6; k++) {
      x += (rnd() - 0.5) * 60;
      y += (rnd() - 0.5) * 60;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
}

function drawPlaster(ctx: CanvasRenderingContext2D, rnd: () => number): void {
  ctx.fillStyle = '#bdb6a4';
  ctx.fillRect(0, 0, TEX_SIZE, TEX_SIZE);
  speckle(ctx, rnd, 2600, 0.08, 3);

  // Peeled patches showing the darker layer beneath.
  for (let i = 0; i < 14; i++) {
    const x = rnd() * TEX_SIZE, y = rnd() * TEX_SIZE;
    ctx.fillStyle = `rgba(122,112,96,${rnd() * 0.4 + 0.15})`;
    ctx.beginPath();
    ctx.ellipse(x, y, rnd() * 22 + 6, rnd() * 18 + 5, rnd() * 3, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawCrate(ctx: CanvasRenderingContext2D, rnd: () => number): void {
  ctx.fillStyle = '#9a7546';
  ctx.fillRect(0, 0, TEX_SIZE, TEX_SIZE);

  // Plank seams. Hard dark lines are most of what makes a box read as a crate
  // at the distance this game is actually played at.
  const planks = 5;
  const pw = TEX_SIZE / planks;
  for (let i = 0; i < planks; i++) {
    ctx.fillStyle = `rgba(${120 + rnd() * 30},${90 + rnd() * 24},${52 + rnd() * 18},1)`;
    ctx.fillRect(i * pw + 1, 0, pw - 2, TEX_SIZE);
    ctx.fillStyle = 'rgba(48,32,16,0.85)';
    ctx.fillRect(i * pw, 0, 2, TEX_SIZE);
  }

  // Wood grain.
  ctx.strokeStyle = 'rgba(70,48,24,0.35)';
  for (let i = 0; i < 90; i++) {
    const x = rnd() * TEX_SIZE;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.bezierCurveTo(x + (rnd() - 0.5) * 10, 85, x + (rnd() - 0.5) * 10, 170, x, TEX_SIZE);
    ctx.stroke();
  }

  ctx.fillStyle = 'rgba(40,28,14,0.9)';
  ctx.fillRect(0, 6, TEX_SIZE, 5);
  ctx.fillRect(0, TEX_SIZE - 11, TEX_SIZE, 5);
  speckle(ctx, rnd, 900, 0.1, 2);
}

function drawMetal(ctx: CanvasRenderingContext2D, rnd: () => number): void {
  ctx.fillStyle = '#6d7176';
  ctx.fillRect(0, 0, TEX_SIZE, TEX_SIZE);

  // Brushed streaks.
  for (let i = 0; i < 260; i++) {
    const y = rnd() * TEX_SIZE;
    ctx.fillStyle = `rgba(255,255,255,${rnd() * 0.05})`;
    ctx.fillRect(0, y, TEX_SIZE, 1);
  }
  // Rivets on a grid — cheap, and instantly reads as industrial.
  for (let x = 16; x < TEX_SIZE; x += 48) {
    for (let y = 16; y < TEX_SIZE; y += 48) {
      ctx.fillStyle = 'rgba(40,42,45,0.8)';
      ctx.beginPath(); ctx.arc(x, y, 3.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(190,195,200,0.45)';
      ctx.beginPath(); ctx.arc(x - 0.8, y - 0.8, 2, 0, Math.PI * 2); ctx.fill();
    }
  }
  // Rust bleed.
  for (let i = 0; i < 18; i++) {
    const x = rnd() * TEX_SIZE, y = rnd() * TEX_SIZE, r = rnd() * 18 + 4;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(122,66,28,${rnd() * 0.45})`);
    g.addColorStop(1, 'rgba(122,66,28,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
}

function drawTile(ctx: CanvasRenderingContext2D, rnd: () => number): void {
  ctx.fillStyle = '#3e4348';
  ctx.fillRect(0, 0, TEX_SIZE, TEX_SIZE);
  const n = 4, ts = TEX_SIZE / n;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const v = 96 + rnd() * 26;
      ctx.fillStyle = `rgb(${v},${v + 3},${v + 6})`;
      ctx.fillRect(i * ts + 2, j * ts + 2, ts - 4, ts - 4);
      ctx.fillStyle = `rgba(0,0,0,${rnd() * 0.14})`;
      ctx.fillRect(i * ts + 2, j * ts + 2, ts - 4, ts - 4);
    }
  }
  speckle(ctx, rnd, 1400, 0.08, 2);
}

function drawDirt(ctx: CanvasRenderingContext2D, rnd: () => number): void {
  ctx.fillStyle = '#6b5f4a';
  ctx.fillRect(0, 0, TEX_SIZE, TEX_SIZE);
  speckle(ctx, rnd, 6000, 0.2, 5);
  for (let i = 0; i < 40; i++) {
    const x = rnd() * TEX_SIZE, y = rnd() * TEX_SIZE, r = rnd() * 26 + 6;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(${40 + rnd() * 40},${34 + rnd() * 30},${22 + rnd() * 20},${rnd() * 0.3})`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
}

function drawSandbag(ctx: CanvasRenderingContext2D, rnd: () => number): void {
  ctx.fillStyle = '#7d7250';
  ctx.fillRect(0, 0, TEX_SIZE, TEX_SIZE);
  // Stacked bag lobes.
  const rows = 4, cols = 3;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = (c + (r % 2 ? 0.5 : 0)) * (TEX_SIZE / cols);
      const y = (r + 0.5) * (TEX_SIZE / rows);
      const g = ctx.createRadialGradient(x, y - 6, 2, x, y, TEX_SIZE / cols * 0.7);
      const v = 130 + rnd() * 26;
      g.addColorStop(0, `rgba(${v},${v - 12},${v - 46},1)`);
      g.addColorStop(1, 'rgba(70,64,42,1)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(x, y, TEX_SIZE / cols * 0.56, TEX_SIZE / rows * 0.44, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  speckle(ctx, rnd, 3000, 0.12, 3);
}

const DRAWERS: Record<Exclude<TexKind, 'none'>, (c: CanvasRenderingContext2D, r: () => number) => void> = {
  concrete: drawConcrete,
  plaster: drawPlaster,
  crate: drawCrate,
  metal: drawMetal,
  tile: drawTile,
  dirt: drawDirt,
  sandbag: drawSandbag,
};

/**
 * Builds and caches every material a game declares. One instance per game.
 */
export class MaterialLibrary {
  private readonly textures = new Map<string, THREE.Texture>();
  private readonly materials = new Map<string, THREE.MeshLambertMaterial>();
  private readonly decls: Readonly<Record<string, MaterialDecl>>;
  private seedCounter = 1;

  constructor(decls: Readonly<Record<string, MaterialDecl>>) {
    this.decls = decls;
  }

  private texture(kind: Exclude<TexKind, 'none'>): THREE.Texture {
    const existing = this.textures.get(kind);
    if (existing) return existing;

    const { cv, ctx } = canvas2d();
    DRAWERS[kind](ctx, texRandom(0x5eed + this.seedCounter++ * 7919));

    const tex = new THREE.CanvasTexture(cv);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    // Anisotropy matters far more than resolution on floors viewed at a grazing
    // angle, which is most of the screen in a first-person game.
    tex.anisotropy = 4;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    // Nearest magnification keeps the chunky, unsmoothed CS 1.6 read up close.
    tex.magFilter = THREE.NearestFilter;

    this.textures.set(kind, tex);
    return tex;
  }

  /**
   * Lambert, not Standard. The target is flat, near-baked lighting with no PBR
   * specular response — and the reference project's single most damaging bug was
   * specular dominance being misread as "untextured", which three rounds of
   * critics then made worse by crushing albedo. Lambert cannot have that bug.
   */
  get(name: string): THREE.MeshLambertMaterial {
    const cached = this.materials.get(name);
    if (cached) return cached;

    const d = this.decls[name];
    if (!d) {
      const fallback = new THREE.MeshLambertMaterial({ color: 0xff00ff });
      this.materials.set(name, fallback);
      return fallback;
    }

    const mat = new THREE.MeshLambertMaterial({
      color: new THREE.Color(d.color),
      emissive: d.emissive ? new THREE.Color(d.emissive) : new THREE.Color(0x000000),
      emissiveIntensity: d.emissiveIntensity ?? 1,
    });

    if (d.texture && d.texture !== 'none') {
      const base = this.texture(d.texture);
      // Clone so each material can set its own repeat without fighting others
      // over a shared texture's uv transform.
      const tex = base.clone();
      tex.needsUpdate = true;
      const scale = d.textureScale ?? 2;
      tex.repeat.set(1 / scale, 1 / scale);
      mat.map = tex;
    }

    if (d.grain) {
      mat.vertexColors = true;
    }

    this.materials.set(name, mat);
    return mat;
  }

  /** Vertex-colour grain, applied per geometry so tiling never lines up. */
  applyGrain(geo: THREE.BufferGeometry, amount: number, seed: number): void {
    if (amount <= 0) return;
    const rnd = texRandom(seed);
    const count = geo.attributes.position.count;
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const v = 1 - rnd() * amount;
      colors[i * 3] = v;
      colors[i * 3 + 1] = v;
      colors[i * 3 + 2] = v;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }

  /**
   * Force every material through a real compile before gameplay starts.
   *
   * Lazy shader compilation is a documented trap: in the reference project, 34
   * shaders compiling mid-frame produced 728–1236ms stalls while a static
   * benchmark still reported 94fps. `renderer.compile` walks the scene and
   * builds every program up front, so those stalls land on the loading screen
   * where they belong.
   */
  prewarm(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): void {
    const probe = new THREE.Group();
    const geo = new THREE.BoxGeometry(0.01, 0.01, 0.01);
    for (const name of Object.keys(this.decls)) {
      const m = new THREE.Mesh(geo, this.get(name));
      m.position.set(0, -9999, 0);
      probe.add(m);
    }
    scene.add(probe);
    renderer.compile(scene, camera);
    // One real render: compile() misses programs that only exist once a draw
    // call actually binds them, which is where the worst stalls come from.
    renderer.render(scene, camera);
    scene.remove(probe);
    geo.dispose();
  }

  dispose(): void {
    for (const t of this.textures.values()) t.dispose();
    for (const m of this.materials.values()) {
      m.map?.dispose();
      m.dispose();
    }
    this.textures.clear();
    this.materials.clear();
  }
}
