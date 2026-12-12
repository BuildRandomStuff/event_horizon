/** Graphics quality tiers: everything that scales with GPU budget lives here. */
export type Tier = 'low' | 'medium' | 'high' | 'ultra';

export interface Gfx {
  tier: Tier;
  pixelRatio: number; // multiplier on devicePixelRatio (capped)
  bloom: boolean;
  lensing: boolean;
  skySteps: number; // nebula raymarch steps
  atmoSamples: number; // scattering samples
  planetDetail: number; // fbm octaves
  sphereSegments: number;
  terrainRes: number;
  skyStarRadius: number; // ly of real catalogue stars on the sky
  backgroundStars: number;
  interiorLights: boolean;
  antialias: boolean;
}

export const TIERS: Record<Tier, Gfx> = {
  low: { tier: 'low', pixelRatio: 0.6, bloom: false, lensing: true, skySteps: 8, atmoSamples: 6, planetDetail: 4, sphereSegments: 32, terrainRes: 96, skyStarRadius: 30, backgroundStars: 3000, interiorLights: false, antialias: false },
  medium: { tier: 'medium', pixelRatio: 0.85, bloom: true, lensing: true, skySteps: 16, atmoSamples: 10, planetDetail: 6, sphereSegments: 64, terrainRes: 160, skyStarRadius: 45, backgroundStars: 7000, interiorLights: true, antialias: false },
  high: { tier: 'high', pixelRatio: 1, bloom: true, lensing: true, skySteps: 28, atmoSamples: 16, planetDetail: 7, sphereSegments: 96, terrainRes: 256, skyStarRadius: 60, backgroundStars: 12000, interiorLights: true, antialias: true },
  ultra: { tier: 'ultra', pixelRatio: 1.5, bloom: true, lensing: true, skySteps: 48, atmoSamples: 24, planetDetail: 8, sphereSegments: 128, terrainRes: 384, skyStarRadius: 75, backgroundStars: 20000, interiorLights: true, antialias: true },
};

/** Pick a starting tier from what the browser tells us about the device. */
export function detectTier(): Tier {
  if (typeof navigator === 'undefined') return 'medium';
  const mobile = /Android|iPhone|iPad|Quest|Pico|OculusBrowser/i.test(navigator.userAgent);
  const cores = navigator.hardwareConcurrency ?? 4;
  if (mobile) return 'low';
  if (cores >= 12) return 'high';
  return 'medium';
}
