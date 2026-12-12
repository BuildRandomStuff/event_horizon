/** Procedural canvas textures (no image assets are shipped). */
import * as THREE from 'three';

const cache = new Map<string, THREE.Texture>();

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
}

function make(key: string, w: number, h: number, draw: (g: CanvasRenderingContext2D, w: number, h: number) => void, repeat = true, srgb = true): THREE.Texture {
  const hit = cache.get(key);
  if (hit) return hit;
  const [c, g] = canvas(w, h);
  draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  cache.set(key, t);
  return t;
}

function rand(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

/** Hull plating with panel seams, fasteners and slight tonal variation. */
export function hullTexture(): THREE.Texture {
  return make('hull', 512, 512, (g, w, h) => {
    const r = rand(7);
    g.fillStyle = '#b9bcc0';
    g.fillRect(0, 0, w, h);
    const rows = 8, cols = 4;
    for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
      const v = 175 + Math.floor(r() * 30);
      g.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
      g.fillRect(i * (w / cols) + 2, j * (h / rows) + 2, w / cols - 4, h / rows - 4);
      g.fillStyle = 'rgba(60,60,70,0.5)';
      for (let k = 0; k < 4; k++) g.fillRect(i * (w / cols) + 6 + k * (w / cols - 12) / 3, j * (h / rows) + 5, 2, 2);
    }
    g.strokeStyle = 'rgba(40,40,48,0.7)';
    g.lineWidth = 2;
    for (let i = 0; i <= cols; i++) { g.beginPath(); g.moveTo(i * w / cols, 0); g.lineTo(i * w / cols, h); g.stroke(); }
    for (let j = 0; j <= rows; j++) { g.beginPath(); g.moveTo(0, j * h / rows); g.lineTo(w, j * h / rows); g.stroke(); }
    // Thermal blanket patches
    for (let k = 0; k < 5; k++) {
      g.fillStyle = `rgba(200,170,90,${0.25 + r() * 0.2})`;
      g.fillRect(r() * w, r() * h, 40 + r() * 60, 30 + r() * 40);
    }
  });
}

export function solarTexture(): THREE.Texture {
  return make('solar', 256, 256, (g, w, h) => {
    g.fillStyle = '#0b1a3a';
    g.fillRect(0, 0, w, h);
    const n = 8;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      g.fillStyle = (i + j) % 2 ? '#132b5e' : '#10244f';
      g.fillRect(i * w / n + 2, j * h / n + 2, w / n - 4, h / n - 4);
      g.fillStyle = 'rgba(160,180,255,0.15)';
      g.fillRect(i * w / n + 2, j * h / n + h / n / 2, w / n - 4, 1);
    }
  });
}

export function radiatorTexture(): THREE.Texture {
  return make('radiator', 256, 256, (g, w, h) => {
    g.fillStyle = '#d8d8d4';
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 16; i++) {
      g.fillStyle = i % 2 ? '#c8c8c4' : '#e2e2de';
      g.fillRect(0, (i * h) / 16, w, h / 16 - 1);
    }
    g.fillStyle = '#9a9a98';
    for (let i = 0; i < 4; i++) g.fillRect((i * w) / 4, 0, 2, h);
  });
}

export function floorTexture(): THREE.Texture {
  return make('floor', 256, 256, (g, w, h) => {
    g.fillStyle = '#3a3f46';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#2c3036';
    for (let i = 0; i < 16; i++) for (let j = 0; j < 16; j++) if ((i + j) % 2 === 0) g.fillRect(i * 16 + 3, j * 16 + 3, 10, 10);
    g.strokeStyle = '#1e2126';
    g.lineWidth = 3;
    g.strokeRect(1, 1, w - 2, h - 2);
    g.fillStyle = 'rgba(230,180,40,0.6)';
    g.fillRect(0, 0, w, 6);
  });
}

export function wallTexture(): THREE.Texture {
  return make('wall', 256, 256, (g, w, h) => {
    g.fillStyle = '#d6d9dc';
    g.fillRect(0, 0, w, h);
    g.strokeStyle = '#aab0b6';
    g.lineWidth = 2;
    g.strokeRect(4, 4, w - 8, h / 2 - 8);
    g.strokeRect(4, h / 2 + 4, w / 2 - 8, h / 2 - 8);
    g.strokeRect(w / 2 + 4, h / 2 + 4, w / 2 - 8, h / 2 - 8);
    g.fillStyle = '#8e959c';
    g.fillRect(w / 2 + 20, h / 2 + 30, 30, 12);
    g.fillStyle = '#c33';
    g.fillRect(w / 2 + 24, h / 2 + 33, 6, 6);
  });
}

export function glowSprite(): THREE.Texture {
  return make('glow', 128, 128, (g, w, h) => {
    const grd = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    grd.addColorStop(0, 'rgba(255,255,255,1)');
    grd.addColorStop(0.2, 'rgba(255,255,255,0.5)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, w, h);
  }, false, false);
}

/** A live screen: the caller draws into the returned context and flags `needsUpdate`. */
export function screenCanvas(w = 512, h = 320): { tex: THREE.CanvasTexture; g: CanvasRenderingContext2D; c: HTMLCanvasElement } {
  const [c, g] = canvas(w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return { tex, g, c };
}
