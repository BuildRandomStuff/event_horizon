/**
 * GLSL for the space renderer. Every material renders in camera-relative
 * world space (floating origin: the camera sits at the origin and the
 * universe is moved around it) with a logarithmic depth buffer, so a 20 m
 * radiator and a 10¹² m orbit can share one frame without z-fighting.
 */

/** Hash/value-noise helpers shared by several shaders. */
export const NOISE = /* glsl */ `
float hash13(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}
float vnoise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float a = hash13(i), b = hash13(i + vec3(1, 0, 0)), c = hash13(i + vec3(0, 1, 0)), d = hash13(i + vec3(1, 1, 0));
  float e = hash13(i + vec3(0, 0, 1)), g = hash13(i + vec3(1, 0, 1)), h = hash13(i + vec3(0, 1, 1)), k = hash13(i + vec3(1, 1, 1));
  return mix(mix(mix(a, b, u.x), mix(c, d, u.x), u.y), mix(mix(e, g, u.x), mix(h, k, u.x), u.y), u.z);
}
float fbm(vec3 p, int oct) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 9; i++) {
    if (i >= oct) break;
    s += a * vnoise(p);
    p = p * 2.03 + vec3(1.7, 9.2, 3.1);
    a *= 0.5;
  }
  return s;
}
float ridged(vec3 p, int oct) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 9; i++) {
    if (i >= oct) break;
    s += a * (1.0 - abs(vnoise(p) * 2.0 - 1.0));
    p = p * 2.07 + vec3(4.1, 1.3, 7.7);
    a *= 0.5;
  }
  return s;
}
/** Approximate blackbody colour (normalised) for temperature T in kelvin. */
vec3 blackbody(float T) {
  T = clamp(T, 800.0, 40000.0) / 100.0;
  vec3 c;
  c.r = T <= 66.0 ? 1.0 : clamp(1.292936 * pow(T - 60.0, -0.1332047), 0.0, 1.0);
  c.g = T <= 66.0 ? clamp(0.3900816 * log(T) - 0.6318414, 0.0, 1.0) : clamp(1.1298909 * pow(T - 60.0, -0.0755148), 0.0, 1.0);
  c.b = T >= 66.0 ? 1.0 : (T <= 19.0 ? 0.0 : clamp(0.5432068 * log(T - 10.0) - 1.1962541, 0.0, 1.0));
  return c;
}
`;

const LOG_V_PARS = /* glsl */ `#include <common>
#include <logdepthbuf_pars_vertex>`;
const LOG_V = /* glsl */ `#include <logdepthbuf_vertex>`;
const LOG_F_PARS = /* glsl */ `#include <logdepthbuf_pars_fragment>`;
const LOG_F = /* glsl */ `#include <logdepthbuf_fragment>`;

const BASIC_VERT = /* glsl */ `
${LOG_V_PARS}
varying vec3 vObj;
varying vec3 vWorld;
varying vec3 vNormalW;
varying vec2 vUv;
void main() {
  vObj = position;
  vUv = uv;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * w;
  ${LOG_V}
}`;

// ------------------------------------------------------------------ sky
/**
 * The sky sphere: the Milky Way's disc (with dust lanes), and every nearby
 * nebula raymarched from the ship's actual galactic position, so the Veil
 * looks like a starless hole from Halcyon and like smoke from inside it.
 */
export const SKY = {
  vertex: /* glsl */ `
${LOG_V_PARS}
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 p = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
  gl_Position = p;
  ${LOG_V}
}`,
  fragment: /* glsl */ `
${LOG_F_PARS}
uniform vec3 shipLy;
uniform vec3 galCenter;
uniform float steps;
uniform int nebCount;
uniform vec4 nebPos[8];   // xyz = position (ly), w = radius (ly)
uniform vec4 nebCol[8];   // rgb = colour, a = kind (0 dark, 1 emission, 2 planetary, 3 reflection)
uniform float nebDensity[8];
uniform float exposure;
uniform float dim; // 0..1 daylight / interior dimming
varying vec3 vDir;
${NOISE}
vec2 sphereHit(vec3 ro, vec3 rd, vec3 c, float r) {
  vec3 oc = ro - c;
  float b = dot(oc, rd);
  float h = b * b - dot(oc, oc) + r * r;
  if (h < 0.0) return vec2(-1.0);
  h = sqrt(h);
  return vec2(-b - h, -b + h);
}
void main() {
  ${LOG_F}
  vec3 d = normalize(vDir);
  // --- Milky Way: a thin disc seen from 40 ly above the plane.
  float lat = d.y;
  float toward = dot(normalize(vec3(d.x, 0.0, d.z)), galCenter) * 0.5 + 0.5;
  float band = exp(-pow(lat / (0.11 + 0.05 * (1.0 - toward)), 2.0));
  float clouds = fbm(d * 7.0, 6);
  float lanes = smoothstep(0.45, 0.75, fbm(d * 13.0 + vec3(3.0), 5)) * exp(-pow(lat / 0.035, 2.0));
  float bulge = exp(-pow(acos(clamp(dot(d, galCenter), -1.0, 1.0)) / 0.35, 2.0));
  vec3 mw = vec3(0.55, 0.52, 0.48) * band * (0.35 + 0.9 * clouds) * (0.4 + 0.8 * toward);
  mw += vec3(0.9, 0.72, 0.5) * bulge * 0.9;
  mw *= 1.0 - 0.85 * lanes;
  vec3 col = mw * 0.06;

  // --- Nebulae, raymarched in light-years from the ship's position.
  float trans = 1.0;
  for (int i = 0; i < 8; i++) {
    if (i >= nebCount) break;
    vec3 c = nebPos[i].xyz;
    float R = nebPos[i].w;
    vec2 t = sphereHit(shipLy, d, c, R * 1.6);
    if (t.y < 0.0) continue;
    float t0 = max(t.x, 0.0);
    float len = t.y - t0;
    float stepLen = len / steps;
    float kind = nebCol[i].a;
    vec3 emitAcc = vec3(0.0);
    float tau = 0.0;
    for (float s = 0.0; s < 64.0; s += 1.0) {
      if (s >= steps) break;
      vec3 p = shipLy + d * (t0 + (s + 0.5) * stepLen);
      vec3 q = (p - c) / R;
      float r = length(q);
      float shape = smoothstep(1.6, 0.4, r + 0.55 * (fbm(q * 2.2 + c * 0.01, 5) - 0.5));
      if (kind > 1.5 && kind < 2.5) shape *= smoothstep(0.35, 0.85, r) * smoothstep(1.25, 0.9, r); // planetary shell
      float rho = shape * (0.6 + 0.8 * fbm(q * 5.0, 4));
      float dtau = rho * stepLen / R * nebDensity[i];
      if (kind < 0.5) {
        tau += dtau * 3.0; // dark: pure extinction with a faint rim of reflected starlight
        emitAcc += nebCol[i].rgb * dtau * 0.05 * exp(-tau);
      } else {
        emitAcc += nebCol[i].rgb * dtau * exp(-tau * 0.3) * (kind > 2.5 ? 0.6 : 1.0);
        tau += dtau * 0.15;
      }
    }
    col = col * exp(-tau) + emitAcc * 0.22;
    trans *= exp(-tau);
  }
  gl_FragColor = vec4(col * exposure * (1.0 - dim), 1.0);
}`,
};

/** Point stars on the sky sphere; brightness from apparent magnitude, extinction applied on the CPU. */
export const SKY_STARS = {
  vertex: /* glsl */ `
${LOG_V_PARS}
attribute float flux;
attribute vec3 tint;
uniform float pixelScale;
uniform float twinkle;
uniform float time;
uniform float dim;
varying vec3 vCol;
varying float vSize;
void main() {
  vec4 mv = viewMatrix * modelMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float f = flux * (1.0 - dim);
  float tw = 1.0 + twinkle * 0.25 * sin(time * 3.0 + position.x * 0.01 + position.z * 0.013);
  vSize = clamp(1.2 + 2.6 * log(1.0 + f * 4.0), 1.0, 9.0) * pixelScale;
  vCol = tint * clamp(f, 0.02, 6.0) * tw;
  gl_PointSize = vSize;
  ${LOG_V}
}`,
  fragment: /* glsl */ `
${LOG_F_PARS}
varying vec3 vCol;
varying float vSize;
void main() {
  ${LOG_F}
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(p, p);
  if (r2 > 1.0) discard;
  float core = exp(-r2 * 9.0);
  float halo = exp(-r2 * 2.5) * 0.25;
  gl_FragColor = vec4(vCol * (core + halo), 1.0);
}`,
};

// ------------------------------------------------------------------ stars
export const STAR = {
  vertex: BASIC_VERT,
  fragment: /* glsl */ `
${LOG_F_PARS}
uniform vec3 color;
uniform float temperature;
uniform float time;
uniform float seed;
uniform float intensity;
uniform float spots;
varying vec3 vObj;
varying vec3 vWorld;
varying vec3 vNormalW;
${NOISE}
void main() {
  ${LOG_F}
  vec3 n = normalize(vObj);
  vec3 V = normalize(-vWorld);
  float mu = clamp(dot(normalize(vNormalW), V), 0.0, 1.0);
  // Eddington limb darkening, stronger for cool stars.
  float u = mix(0.85, 0.45, clamp((temperature - 3000.0) / 12000.0, 0.0, 1.0));
  float limb = 1.0 - u * (1.0 - pow(mu, 0.8));
  float gran = fbm(n * 38.0 + vec3(seed, time * 0.02, 0.0), 5);
  float cells = 0.82 + 0.36 * gran;
  float spot = spots * smoothstep(0.72, 0.78, fbm(n * 4.0 + vec3(seed * 3.0, time * 0.002, 1.0), 4)) * smoothstep(0.75, 0.2, abs(n.y));
  vec3 c = color * limb * cells * (1.0 - 0.75 * spot);
  // Reddened limb: the upper photosphere is cooler.
  c *= mix(vec3(1.0, 0.72, 0.5), vec3(1.0), pow(mu, 0.35));
  gl_FragColor = vec4(c * intensity, 1.0);
}`,
};

/** Billboard glow/corona with diffraction spikes, sized on the CPU from apparent brightness. */
export const GLOW = {
  vertex: /* glsl */ `
${LOG_V_PARS}
varying vec2 vUv;
uniform float sizePx;
uniform vec2 viewport;
void main() {
  vUv = uv * 2.0 - 1.0;
  vec4 c = projectionMatrix * viewMatrix * modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  vec2 off = position.xy * 2.0 * sizePx / viewport * c.w;
  gl_Position = c + vec4(off, 0.0, 0.0);
  ${LOG_V}
}`,
  fragment: /* glsl */ `
${LOG_F_PARS}
uniform vec3 color;
uniform float strength;
uniform float spikes;
varying vec2 vUv;
void main() {
  ${LOG_F}
  float r = length(vUv);
  if (r > 1.0) discard;
  float g = exp(-r * 9.0) * 1.4 + exp(-r * 3.5) * 0.18 + 0.02 * (1.0 - r);
  float sp = spikes * (exp(-abs(vUv.x) * 160.0) + exp(-abs(vUv.y) * 160.0)) * pow(1.0 - r, 3.0) * 0.6;
  float a = (g + sp) * strength;
  gl_FragColor = vec4(color * a, 1.0);
}`,
};

// ------------------------------------------------------------------ planets
/**
 * Procedural planet surface: continents/oceans/ice for terrestrials, zonal
 * bands and storms for giants, glowing fissures for lava worlds, with a
 * moving cloud deck and a soft terminator.
 */
export const PLANET = {
  vertex: BASIC_VERT,
  fragment: /* glsl */ `
${LOG_F_PARS}
uniform vec3 sunDir;      // world-space direction to the star
uniform vec3 sunColor;
uniform float sunIntensity;
uniform vec3 pal0, pal1, pal2, pal3;
uniform float giant;      // 1 = banded giant
uniform float lava;
uniform float ocean;      // ocean fraction
uniform float ice;        // ice-cap fraction
uniform float clouds;     // cloud cover
uniform float seed;
uniform float time;
uniform float bands;
uniform vec3 atmoColor;
uniform float atmoThick;
uniform float selfGlow;   // brown dwarfs / hot giants
uniform float detail;
uniform float biosig;
varying vec3 vObj;
varying vec3 vWorld;
varying vec3 vNormalW;
${NOISE}
void main() {
  ${LOG_F}
  vec3 n = normalize(vObj);
  vec3 N = normalize(vNormalW);
  vec3 V = normalize(-vWorld);
  vec3 L = normalize(sunDir);
  int oct = int(detail);
  vec3 albedo;
  float spec = 0.0;
  float emit = 0.0;
  vec3 emitCol = vec3(1.0, 0.35, 0.08);
  if (giant > 0.5) {
    float lat = n.y;
    float turb = fbm(n * vec3(3.0, 14.0, 3.0) + vec3(seed, 0.0, time * 0.004), oct);
    float b = sin((lat + 0.12 * (turb - 0.5)) * bands * 3.14159);
    float bb = 0.5 + 0.5 * b;
    albedo = mix(pal0, pal1, bb);
    albedo = mix(albedo, pal2, smoothstep(0.55, 0.9, fbm(n * 9.0 + seed, oct)) * 0.5);
    // A long-lived anticyclone
    vec3 sc = normalize(vec3(cos(seed), -0.35, sin(seed)));
    float st = smoothstep(0.16, 0.0, length(n - sc) + 0.03 * turb);
    albedo = mix(albedo, pal3, st * 0.8);
  } else {
    float h = fbm(n * 2.4 + seed, oct) + 0.35 * ridged(n * 6.0 + seed * 1.7, max(oct - 2, 1)) - 0.18;
    float sea = mix(0.2, 0.62, ocean);
    float land = smoothstep(sea, sea + 0.04, h);
    vec3 ground = mix(pal1, pal2, smoothstep(sea, sea + 0.35, h));
    ground = mix(ground, pal3, smoothstep(0.62, 0.8, h));
    ground *= 0.85 + 0.3 * vnoise(n * 60.0 + seed);
    if (biosig > 0.5) ground = mix(ground, vec3(0.16, 0.3, 0.12), smoothstep(sea + 0.02, sea + 0.15, h) * (1.0 - smoothstep(sea + 0.25, sea + 0.4, h)) * smoothstep(0.75, 0.2, abs(n.y)) * 0.8);
    vec3 water = mix(pal0 * 0.6, pal0, smoothstep(sea - 0.2, sea, h));
    albedo = ocean > 0.01 ? mix(water, ground, land) : ground;
    spec = ocean > 0.01 ? (1.0 - land) : 0.0;
    float capLat = 1.0 - ice * 0.9;
    float cap = smoothstep(capLat - 0.05, capLat + 0.02, abs(n.y) + 0.06 * (fbm(n * 8.0, 4) - 0.5));
    if (ice > 0.85) cap = 1.0;
    albedo = mix(albedo, vec3(0.92, 0.95, 1.0), cap);
    spec *= 1.0 - cap;
    if (lava > 0.5) {
      float cr = ridged(n * 7.0 + seed, oct);
      emit = smoothstep(0.82, 0.95, cr) * 2.5;
      albedo = mix(vec3(0.06, 0.05, 0.05), albedo * 0.4, 0.5);
    }
  }
  // Cloud deck, drifting.
  float cl = 0.0;
  if (clouds > 0.01) {
    vec3 q = n * 3.0 + vec3(time * 0.01, 0.0, seed);
    float c = fbm(q + 0.6 * vec3(fbm(q * 1.7, 4)), oct);
    cl = smoothstep(1.0 - clouds * 0.85, 1.05 - clouds * 0.6, c + 0.1);
    albedo = mix(albedo, mix(vec3(0.95), atmoColor * 1.3 + 0.4, 0.25), cl);
    spec *= 1.0 - cl;
  }
  float ndl = dot(N, L);
  float diff = smoothstep(-0.08, 0.5, ndl) * max(ndl + 0.08, 0.0) / 1.08;
  vec3 H = normalize(L + V);
  float sp = spec * pow(max(dot(N, H), 0.0), 80.0) * 0.8 * step(0.0, ndl);
  // Atmosphere tints the terminator and adds forward-scattered light.
  vec3 twilight = atmoColor * atmoThick * smoothstep(-0.25, 0.15, ndl) * (1.0 - smoothstep(0.15, 0.6, ndl)) * 0.6;
  vec3 c = albedo * diff * sunColor * sunIntensity + sp * sunColor * sunIntensity + twilight * sunIntensity;
  c += emit * emitCol * (1.0 - cl * 0.7);
  c += albedo * selfGlow * vec3(1.0, 0.4, 0.2);
  c += albedo * 0.002; // faint starlight
  gl_FragColor = vec4(c, 1.0);
}`,
};

/**
 * Single-scattering atmosphere (Rayleigh + Mie) raymarched through the
 * shell around a planet, in metres, with optical depth integrated toward the
 * star at each sample. Rendered additively on a back-faced sphere.
 */
export const ATMOSPHERE = {
  vertex: /* glsl */ `
${LOG_V_PARS}
varying vec3 vWorld;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
  ${LOG_V}
}`,
  fragment: /* glsl */ `
${LOG_F_PARS}
uniform vec3 center;     // planet centre (camera-relative, m)
uniform float Rp;        // planet radius (m)
uniform float Ra;        // atmosphere top (m)
uniform float Hr;        // Rayleigh scale height
uniform float Hm;        // Mie scale height
uniform vec3 betaR;      // Rayleigh scattering at sea level (1/m)
uniform float betaM;     // Mie scattering
uniform vec3 sunDir;
uniform float sunIntensity;
uniform float samples;
varying vec3 vWorld;
vec2 hit(vec3 ro, vec3 rd, float r) {
  float b = dot(ro, rd);
  float h = b * b - dot(ro, ro) + r * r;
  if (h < 0.0) return vec2(1e30, -1e30);
  h = sqrt(h);
  return vec2(-b - h, -b + h);
}
void main() {
  ${LOG_F}
  vec3 rd = normalize(vWorld);
  vec3 ro = -center; // camera relative to planet centre
  vec2 ta = hit(ro, rd, Ra);
  if (ta.x > ta.y) discard;
  vec2 tp = hit(ro, rd, Rp);
  float t0 = max(ta.x, 0.0);
  float t1 = ta.y;
  if (tp.x < tp.y && tp.x > 0.0) t1 = min(t1, tp.x);
  if (t1 <= t0) discard;
  float seg = (t1 - t0) / samples;
  vec3 L = normalize(sunDir);
  float mu = dot(rd, L);
  float phR = 3.0 / (16.0 * 3.14159) * (1.0 + mu * mu);
  float g = 0.76;
  float phM = 3.0 / (8.0 * 3.14159) * ((1.0 - g * g) * (1.0 + mu * mu)) / ((2.0 + g * g) * pow(1.0 + g * g - 2.0 * g * mu, 1.5));
  vec3 sumR = vec3(0.0), sumM = vec3(0.0);
  float odR = 0.0, odM = 0.0;
  for (float i = 0.0; i < 24.0; i += 1.0) {
    if (i >= samples) break;
    vec3 p = ro + rd * (t0 + seg * (i + 0.5));
    float h = length(p) - Rp;
    float hr = exp(-h / Hr) * seg, hm = exp(-h / Hm) * seg;
    odR += hr; odM += hm;
    // Optical depth toward the sun.
    vec2 tl = hit(p, L, Ra);
    vec2 tlp = hit(p, L, Rp);
    if (tlp.x < tlp.y && tlp.x > 0.0) continue; // in the planet's shadow
    float sl = tl.y / 4.0;
    float lR = 0.0, lM = 0.0;
    for (float j = 0.0; j < 4.0; j += 1.0) {
      vec3 q = p + L * (sl * (j + 0.5));
      float hq = length(q) - Rp;
      lR += exp(-hq / Hr) * sl; lM += exp(-hq / Hm) * sl;
    }
    vec3 tau = betaR * (odR + lR) + betaM * 1.1 * (odM + lM);
    vec3 att = exp(-tau);
    sumR += att * hr; sumM += att * hm;
  }
  vec3 c = (sumR * betaR * phR + sumM * betaM * phM) * sunIntensity * 7.0;
  gl_FragColor = vec4(c, 1.0);
}`,
};

export const RINGS = {
  vertex: BASIC_VERT,
  fragment: /* glsl */ `
${LOG_F_PARS}
uniform vec3 color;
uniform float opacity;
uniform float inner;
uniform float outer;
uniform float seed;
uniform vec3 sunDir;
uniform vec3 planetCenter;
uniform float planetR;
uniform float sunIntensity;
varying vec3 vObj;
varying vec3 vWorld;
${NOISE}
void main() {
  ${LOG_F}
  float r = length(vObj.xy);
  float f = (r - inner) / (outer - inner);
  if (f < 0.0 || f > 1.0) discard;
  float bandsA = vnoise(vec3(f * 90.0, seed, 0.0));
  float bandsB = vnoise(vec3(f * 23.0, seed + 4.0, 0.0));
  float gap = smoothstep(0.02, 0.0, abs(f - 0.62)) * 0.9 + smoothstep(0.01, 0.0, abs(f - 0.83)) * 0.7;
  float a = opacity * (0.25 + 0.75 * bandsA * bandsB) * (1.0 - gap) * smoothstep(0.0, 0.05, f) * smoothstep(1.0, 0.94, f);
  // Planet shadow
  vec3 L = normalize(sunDir);
  vec3 oc = vWorld - planetCenter;
  float b = dot(oc, L);
  float h = b * b - dot(oc, oc) + planetR * planetR;
  float shadow = (h > 0.0 && b < 0.0) ? 0.08 : 1.0;
  vec3 c = color * (0.55 + 0.45 * bandsB) * sunIntensity * shadow;
  gl_FragColor = vec4(c * a, a);
}`,
};

// ------------------------------------------------------------------ black holes
/** Thin accretion disk: T ∝ r^(−3/4), Keplerian shear, relativistic beaming on the approaching side. */
export const DISK = {
  vertex: BASIC_VERT,
  fragment: /* glsl */ `
${LOG_F_PARS}
uniform float inner;
uniform float outer;
uniform float tInner;
uniform float time;
uniform float brightness;
uniform vec3 axisW;     // disk normal in world space
uniform vec3 centerW;   // hole centre, camera-relative
varying vec3 vObj;
varying vec3 vWorld;
${NOISE}
void main() {
  ${LOG_F}
  float r = length(vObj.xy);
  if (r < inner || r > outer) discard;
  float x = r / inner;
  float T = tInner * pow(x, -0.75) * pow(max(1.0 - sqrt(1.0 / x), 0.02), 0.25) * 1.6;
  float ang = atan(vObj.y, vObj.x);
  float omega = pow(x, -1.5);
  float sw = fbm(vec3(cos(ang - time * omega * 0.6) * x * 1.5, sin(ang - time * omega * 0.6) * x * 1.5, x * 0.6), 5);
  float rings = 0.6 + 0.4 * vnoise(vec3(x * 18.0, 0.0, 1.0));
  // Orbital velocity direction (counter-clockwise about the local z axis) in world space.
  vec3 radial = normalize(vWorld - centerW);
  vec3 vel = normalize(cross(axisW, radial));
  float beta = clamp(0.55 / sqrt(x), 0.0, 0.7);
  vec3 V = normalize(-vWorld);
  float cosT = dot(vel, V);
  float D = 1.0 / (sqrt(1.0 / (1.0 - beta * beta)) * (1.0 - beta * cosT));
  float beam = pow(D, 3.0);
  vec3 col = blackbody(T * D) * brightness * beam * (0.4 + 0.9 * sw) * rings;
  float edge = smoothstep(outer, outer * 0.7, r) * smoothstep(inner, inner * 1.15, r);
  gl_FragColor = vec4(col * edge, 1.0);
}`,
};

/**
 * Gravitational lensing as a post-process: each hole is a point lens with
 * Einstein radius θ_E = √(2 r_s / D). A pixel at angle θ sees the source at
 * β = θ − θ_E²/θ; inside the photon-capture radius the sky is black, and a
 * thin photon ring brightens its edge.
 */
export const LENS = {
  uniforms: {
    tDiffuse: { value: null },
    count: { value: 0 },
    aspect: { value: 1 },
    lensPos: { value: [] as any[] },
    lensE: { value: [0, 0] },
    lensShadow: { value: [0, 0] },
  },
  vertexShader: /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
uniform sampler2D tDiffuse;
uniform int count;
uniform float aspect;
uniform vec2 lensPos[2];
uniform float lensE[2];
uniform float lensShadow[2];
varying vec2 vUv;
void main() {
  vec2 src = vUv;
  float black = 0.0;
  float ring = 0.0;
  for (int i = 0; i < 2; i++) {
    if (i >= count) break;
    vec2 d = (vUv - lensPos[i]) * vec2(aspect, 1.0);
    float r = length(d);
    float s = lensShadow[i];
    if (r < s) black = 1.0;
    ring += exp(-pow((r - s * 1.04) / (s * 0.035 + 1e-5), 2.0)) * 0.9;
    float e2 = lensE[i] * lensE[i];
    vec2 defl = d * (e2 / max(r * r, 1e-7));
    src -= defl / vec2(aspect, 1.0);
  }
  vec2 m = abs(fract(src * 0.5 + 0.5) * 2.0 - 1.0); // mirror-wrap off-screen samples
  vec3 c = texture2D(tDiffuse, m).rgb;
  if (black > 0.5) c = vec3(0.0);
  c += vec3(1.0, 0.85, 0.65) * ring * (1.0 - black) * 0.6;
  gl_FragColor = vec4(c, 1.0);
}`,
};

/** Pulsar/magnetar beams: soft additive cones. */
export const BEAM = {
  vertex: BASIC_VERT,
  fragment: /* glsl */ `
${LOG_F_PARS}
uniform vec3 color;
uniform float strength;
varying vec2 vUv;
void main() {
  ${LOG_F}
  float along = 1.0 - vUv.y; // 0 at the star, 1 at the far end of the beam
  float a = (1.0 - along) * (1.0 - along) * strength;
  gl_FragColor = vec4(color * a, 1.0);
}`,
};

/** Metric-drive transit: the sky is compressed ahead and stretched behind. */
export const WARP = {
  uniforms: {
    tDiffuse: { value: null },
    amount: { value: 0 },
    time: { value: 0 },
    center: { value: [0.5, 0.5] },
  },
  vertexShader: LENS.vertexShader,
  fragmentShader: /* glsl */ `
uniform sampler2D tDiffuse;
uniform float amount;
uniform float time;
uniform vec2 center;
varying vec2 vUv;
void main() {
  vec2 d = vUv - center;
  float r = length(d);
  vec3 acc = vec3(0.0);
  float k = amount;
  for (int i = 0; i < 8; i++) {
    float f = float(i) / 7.0;
    vec2 uv = center + d * (1.0 - k * 0.35 * f) * (1.0 + 0.04 * k * sin(r * 40.0 - time * 6.0));
    acc += texture2D(tDiffuse, uv).rgb;
  }
  acc /= 8.0;
  float shell = exp(-pow((r - 0.32 - 0.02 * sin(time * 2.0)) / 0.05, 2.0)) * k * 0.25;
  acc += vec3(0.5, 0.7, 1.0) * shell;
  gl_FragColor = vec4(acc, 1.0);
}`,
};

/** Atmospheric sky dome for planetary surfaces (analytic single scattering). */
export const SURFACE_SKY = {
  vertex: /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
}`,
  fragment: /* glsl */ `
uniform vec3 sunDir;
uniform vec3 scatter;   // atmosphere scattering colour
uniform float density;  // ~ column density (1 = Earth)
uniform float haze;
uniform vec3 sunColor;
uniform float sunSize;
uniform float sunIntensity;
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  vec3 L = normalize(sunDir);
  float mu = dot(d, L);
  float h = max(d.y, 0.0);
  float air = density / (h + 0.12) * 0.12;
  vec3 extinction = exp(-air * (1.0 - scatter) * 2.2);
  float sunUp = smoothstep(-0.2, 0.15, L.y);
  vec3 ray = scatter * (1.0 + mu * mu) * 0.75 * (1.0 - exp(-air * 1.5)) * sunUp;
  float g = 0.8;
  float mie = (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * mu, 1.5) * 0.02 * haze;
  vec3 c = (ray + mie * sunColor) * sunIntensity;
  // Sunset reddening near the horizon.
  c *= mix(vec3(1.0), vec3(1.2, 0.6, 0.35), (1.0 - smoothstep(0.0, 0.25, L.y)) * (1.0 - h));
  float disc = smoothstep(cos(sunSize * 1.15), cos(sunSize), mu);
  c += sunColor * disc * 30.0 * extinction * sunIntensity;
  c += sunColor * exp((mu - 1.0) * 400.0) * 0.8 * sunIntensity;
  if (d.y < 0.0) c *= 0.3;
  gl_FragColor = vec4(c, 1.0);
}`,
};

/** Terrain: slope/height materials, sun + sky light, distance haze. */
export const TERRAIN = {
  vertex: /* glsl */ `
${LOG_V_PARS}
attribute vec3 color;
varying vec3 vCol;
varying vec3 vN;
varying vec3 vW;
void main() {
  vCol = color;
  vN = normalize(mat3(modelMatrix) * normal);
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
  ${LOG_V}
}`,
  fragment: /* glsl */ `
${LOG_F_PARS}
uniform vec3 sunDir;
uniform vec3 sunColor;
uniform float sunIntensity;
uniform vec3 skyColor;
uniform vec3 fogColor;
uniform float fogDensity;
uniform float lavaGlow;
uniform float lamp;
uniform vec3 lampDir;
varying vec3 vCol;
varying vec3 vN;
varying vec3 vW;
${NOISE}
void main() {
  ${LOG_F}
  vec3 N = normalize(vN);
  vec3 L = normalize(sunDir);
  float ndl = max(dot(N, L), 0.0);
  float detail = 0.85 + 0.3 * vnoise(vW * 0.9) * vnoise(vW * 0.21);
  vec3 alb = vCol * detail;
  vec3 c = alb * (sunColor * ndl * sunIntensity + skyColor * (0.35 + 0.35 * N.y));
  // Suit headlamp: a cone from the eye, inverse-square falloff.
  if (lamp > 0.0) {
    vec3 toP = vW - cameraPosition;
    float d = length(toP);
    vec3 ld = toP / d;
    float cone = smoothstep(0.80, 0.94, dot(ld, normalize(lampDir)));
    c += alb * vec3(1.0, 0.95, 0.86) * lamp * cone * max(dot(N, -ld), 0.0) * 40.0 / (d * d + 6.0);
  }
  if (lavaGlow > 0.0) {
    float cr = smoothstep(0.86, 0.97, ridged(vW * 0.02, 4));
    c += vec3(1.6, 0.45, 0.08) * cr * lavaGlow;
  }
  float dist = length(vW - cameraPosition);
  float fog = 1.0 - exp(-dist * fogDensity);
  c = mix(c, fogColor, fog);
  gl_FragColor = vec4(c, 1.0);
}`,
};
