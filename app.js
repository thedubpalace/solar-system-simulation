/* ============================================================================
 * 3D Solar System Simulation
 * ---------------------------------------------------------------------------
 * Three.js r160 (ES modules) + OrbitControls.
 *
 * Architecture
 *   CONFIG / PLANET_DATA .... tunable constants & celestial body definitions
 *   textures ................ procedural canvas placeholders, upgraded to the
 *                             photographic maps in ./textures once loaded
 *   buildBodyMaterial() ..... single-key-light planet/moon/ring shaders
 *   CinematicShader ......... lens flare, grade, vignette, grain (post)
 *   buildScene() ............ scene graph construction
 *   CameraDirector .......... smooth focus transitions + moving-target follow
 *   UI ...................... panel bindings, info card, DOM labels
 *   animate() ............... single requestAnimationFrame loop
 *
 * Scene graph per planet:
 *   orbitPivot (Object3D, rotates -> revolution)
 *     └─ tiltGroup (Object3D, axial tilt, positioned at orbit radius)
 *          └─ mesh (rotates on local Y -> spin) [+ rings]
 * ==========================================================================*/

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

/* ========================================================================== */
/*  CONFIG                                                                    */
/* ========================================================================== */

const TAU = Math.PI * 2;

/** Sidereal rotation period of the Sun at its equator, in Earth days. */
const SUN_ROTATION_DAYS = 25.38;

/**
 * Keep accumulated angles inside [0, TAU).
 * At 1000x, Jupiter turns ~2400 rad/s; left unwrapped the angle would grow
 * large enough over a long session to lose meaningful float precision.
 */
function wrapAngle(a) {
  return a % TAU;
}

const CONFIG = {
  // Sizes and distances are stylised for visibility; TIME is not — periods
  // below are real, so every rotation:revolution ratio is physically correct.
  distanceScale: 1.0,        // multiplier applied to PLANET_DATA.distance
  starCount: 12000,
  overviewCamera: { x: 0, y: 155, z: 300 },
  focusDistanceFactor: 6.5,  // camera distance = planetRadius * this
  focusMinDistance: 9,
  transitionSpeed: 2.4,      // higher = snappier camera flight

  // Simulation clock. The base unit is one Earth day.
  // At 1x, one real second = one Earth day, so Earth spins once per second
  // and completes an orbit in 365 s. The speed slider is piecewise-linear
  // (see sliderToSpeed) and tops out at 2 simulated years per real second.
  maxYears: 2,
};

/**
 * Celestial body definitions.
 *
 * Visual (stylised):
 *   radius        sphere radius in scene units
 *   distance      orbital radius in scene units
 *
 * Temporal (real values — drive the simulation directly):
 *   orbitDays     sidereal orbital period, Earth days
 *   rotationHours sidereal rotation period, hours (negative = retrograde)
 *   tilt          axial tilt, degrees
 */
const PLANET_DATA = [
  {
    id: 'mercury', name: 'Mercury', color: 0x9c8e83, radius: 1.6, distance: 34,
    diameterKm: 4879, distanceKm: 57.9e6,
    orbitDays: 87.969, rotationHours: 1407.6, tilt: 0.03, roughness: 0.95,
    texture: { type: 'rocky', base: '#9c8e83', dark: '#5c5148', light: '#c4b7ab', craters: 90 },
    photo: '2k_mercury.jpg', bump: 1.0, lunar: 0.65,
    info: {
      diameter: '4,879 km', distance: '57.9 M km',
      period: '88 Earth days', day: '58.6 Earth days',
      fact: 'Despite being closest to the Sun, Mercury is not the hottest planet — it has almost no atmosphere to trap heat, so nights plunge to −180 °C.',
    },
  },
  {
    id: 'venus', name: 'Venus', color: 0xe4c27a, radius: 2.9, distance: 50,
    diameterKm: 12104, distanceKm: 108.2e6,
    // Retrograde spin is already encoded by the 177.4 degree tilt (IAU
    // convention), so the period stays positive — negating it too would
    // cancel out and spin Venus the wrong way.
    orbitDays: 224.701, rotationHours: 5832.5, tilt: 177.4, roughness: 0.9,
    texture: { type: 'clouds', base: '#e4c27a', dark: '#b08c4a', light: '#f7e3b4', bands: 14 },
    photo: '2k_venus_atmosphere.jpg',
    halo: { color: 0xffe2a8, twilight: 0xff9a3c, strength: 0.9, scale: 1.03 },
    info: {
      diameter: '12,104 km', distance: '108.2 M km',
      period: '225 Earth days', day: '243 Earth days (retrograde)',
      fact: 'Venus spins backwards and so slowly that a single Venusian day is longer than its entire year.',
    },
  },
  {
    id: 'earth', name: 'Earth', color: 0x3d7ec9, radius: 3.1, distance: 70,
    diameterKm: 12742, distanceKm: 149.6e6,
    orbitDays: 365.256, rotationHours: 23.9345, tilt: 23.44, roughness: 0.75,
    texture: { type: 'earth' },
    atmosphere: { color: 0x5aa9ff, opacity: 0.22 },
    moons: [{
      name: 'Moon', radius: 0.85, distance: 6.2, orbitDays: 27.322, color: 0xb9b4ad, map: '2k_moon.jpg',
      diameterKm: 3474, distanceKm: 384400,
    }],
    info: {
      diameter: '12,742 km', distance: '149.6 M km',
      period: '365.26 days', day: '23h 56m',
      fact: 'Earth is the only planet not named after a Greek or Roman deity — and the only one known to host liquid surface water and life.',
    },
  },
  {
    id: 'mars', name: 'Mars', color: 0xc1440e, radius: 2.1, distance: 92,
    diameterKm: 6779, distanceKm: 227.9e6,
    orbitDays: 686.980, rotationHours: 24.6229, tilt: 25.19, roughness: 0.92,
    texture: { type: 'rocky', base: '#c1440e', dark: '#7a2a08', light: '#e87846', craters: 55 },
    photo: '2k_mars.jpg', bump: 0.7, lunar: 0.3,
    // Martian sunsets are blue: fine dust forward-scatters blue light.
    halo: { color: 0xe8a27a, twilight: 0x5c8cff, strength: 0.45, scale: 1.02 },
    moons: [
      { name: 'Phobos', radius: 0.32, distance: 4.0, orbitDays: 0.3189, color: 0x8d7f74, diameterKm: 22.2, distanceKm: 9376 },
      { name: 'Deimos', radius: 0.24, distance: 5.6, orbitDays: 1.2624, color: 0x9a8d82, diameterKm: 12.4, distanceKm: 23463 },
    ],
    info: {
      diameter: '6,779 km', distance: '227.9 M km',
      period: '687 Earth days', day: '24h 37m',
      fact: 'Mars hosts Olympus Mons, the tallest volcano in the solar system — roughly 22 km high, nearly three times Everest.',
    },
  },
  {
    id: 'jupiter', name: 'Jupiter', color: 0xd8a86b, radius: 8.6, distance: 138,
    diameterKm: 139820, distanceKm: 778.5e6,
    orbitDays: 4332.589, rotationHours: 9.925, tilt: 3.13, roughness: 0.85,
    texture: { type: 'gas', base: '#d8a86b', dark: '#9c6b3d', light: '#f0d9b5', bands: 22, spot: true },
    photo: '2k_jupiter.jpg',
    halo: { color: 0xf3dcb8, twilight: 0xff8a4a, strength: 0.35, scale: 1.015 },
    info: {
      diameter: '139,820 km', distance: '778.5 M km',
      period: '11.9 Earth years', day: '9h 56m',
      fact: 'The Great Red Spot is a storm wider than Earth that has been raging for at least 350 years.',
    },
  },
  {
    id: 'saturn', name: 'Saturn', color: 0xe3c98f, radius: 7.2, distance: 186,
    diameterKm: 116460, distanceKm: 1433.5e6,
    orbitDays: 10759.22, rotationHours: 10.656, tilt: 26.73, roughness: 0.85,
    texture: { type: 'gas', base: '#e3c98f', dark: '#b89a5e', light: '#f7ecd0', bands: 18 },
    photo: '2k_saturn.jpg',
    halo: { color: 0xf5e6c4, twilight: 0xff9a50, strength: 0.32, scale: 1.015 },
    // The photographic strip runs from the C ring (1.24 R) to the F ring
    // edge (~2.27 R), so the mesh spans exactly that.
    rings: { inner: 1.24, outer: 2.27, color: 0xd9c9a3, opacity: 0.95, photo: '2k_saturn_ring_alpha.png' },
    info: {
      diameter: '116,460 km', distance: '1.43 B km',
      period: '29.5 Earth years', day: '10h 39m',
      fact: 'Saturn is less dense than water — given a bathtub big enough, it would float.',
    },
  },
  {
    id: 'uranus', name: 'Uranus', color: 0x8fd3de, radius: 4.6, distance: 232,
    diameterKm: 50724, distanceKm: 2872.5e6,
    // As with Venus, the >90 degree tilt already makes this retrograde.
    orbitDays: 30688.5, rotationHours: 17.24, tilt: 97.77, roughness: 0.7,
    texture: { type: 'gas', base: '#8fd3de', dark: '#5fa8b8', light: '#c8f0f5', bands: 8 },
    photo: '2k_uranus.jpg',
    halo: { color: 0xa8ecf5, twilight: 0x7fd0ff, strength: 0.55, scale: 1.02 },
    rings: { inner: 1.5, outer: 1.95, color: 0x9fd8e4, opacity: 0.32 },
    info: {
      diameter: '50,724 km', distance: '2.87 B km',
      period: '84 Earth years', day: '17h 14m (retrograde)',
      fact: 'Uranus is tipped 98° on its side, so it effectively rolls around the Sun with 21-year-long polar seasons.',
    },
  },
  {
    id: 'neptune', name: 'Neptune', color: 0x3f63d6, radius: 4.4, distance: 276,
    diameterKm: 49244, distanceKm: 4495.1e6,
    orbitDays: 60195, rotationHours: 16.11, tilt: 28.32, roughness: 0.7,
    texture: { type: 'gas', base: '#3f63d6', dark: '#22357f', light: '#7d99ee', bands: 10, spot: true },
    photo: '2k_neptune.jpg',
    halo: { color: 0x6f95ff, twilight: 0x8fb4ff, strength: 0.6, scale: 1.02 },
    info: {
      diameter: '49,244 km', distance: '4.50 B km',
      period: '164.8 Earth years', day: '16h 6m',
      fact: 'Neptune has the fastest winds in the solar system, reaching 2,100 km/h — supersonic by Earth standards.',
    },
  },
];

const SUN_INFO = {
  diameter: '1,392,700 km', distance: '—',
  period: '230 M yr (galactic)', day: '25.4 days (equator)',
  fact: 'The Sun holds 99.86% of all mass in the solar system, and a photon born in its core can take 100,000 years to reach the surface.',
};

/* ========================================================================== */
/*  PROCEDURAL TEXTURES                                                       */
/*  Generated on <canvas> so the app is fully self-contained (no image CDN).  */
/* ========================================================================== */

/** Create an offscreen 2D canvas context of the given size. */
function makeCanvas(w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return { canvas, ctx: canvas.getContext('2d') };
}

/** Cheap value noise used to break up flat procedural fills. */
function noiseOverlay(ctx, w, h, amount = 18) {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * amount;
    d[i] += n; d[i + 1] += n; d[i + 2] += n;
  }
  ctx.putImageData(img, 0, 0);
}

/** Horizontally banded gas-giant texture with optional storm spot. */
function gasGiantTexture(cfg) {
  const W = 1024, H = 512;
  const { canvas, ctx } = makeCanvas(W, H);

  ctx.fillStyle = cfg.base;
  ctx.fillRect(0, 0, W, H);

  // Latitude bands: alternating light/dark with wavy edges.
  const bands = cfg.bands || 14;
  for (let i = 0; i < bands; i++) {
    const y = (i / bands) * H;
    const bandH = H / bands;
    const t = Math.random();
    ctx.fillStyle = i % 2 === 0 ? cfg.light : cfg.dark;
    ctx.globalAlpha = 0.18 + t * 0.3;
    ctx.beginPath();
    ctx.moveTo(0, y);
    // Wobbly band boundary for a turbulent look.
    for (let x = 0; x <= W; x += 16) {
      ctx.lineTo(x, y + Math.sin(x * 0.012 + i) * bandH * 0.22 + Math.sin(x * 0.05 + i * 3) * 3);
    }
    ctx.lineTo(W, y + bandH);
    for (let x = W; x >= 0; x -= 16) {
      ctx.lineTo(x, y + bandH + Math.sin(x * 0.014 + i * 1.7) * bandH * 0.2);
    }
    ctx.closePath();
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Signature storm (Great Red Spot / Great Dark Spot).
  if (cfg.spot) {
    const cx = W * 0.68, cy = H * 0.62, rx = W * 0.075, ry = H * 0.055;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rx);
    g.addColorStop(0, cfg.dark);
    g.addColorStop(0.6, cfg.dark);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.save();
    ctx.translate(cx, cy); ctx.scale(1, ry / rx); ctx.translate(-cx, -cy);
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(cx, cy, rx, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  noiseOverlay(ctx, W, H, 10);
  return canvas;
}

/** Cratered rocky-body texture. */
function rockyTexture(cfg) {
  const W = 1024, H = 512;
  const { canvas, ctx } = makeCanvas(W, H);

  ctx.fillStyle = cfg.base;
  ctx.fillRect(0, 0, W, H);

  // Broad tonal blotches (maria / dust plains).
  for (let i = 0; i < 220; i++) {
    const x = Math.random() * W, y = Math.random() * H;
    const r = 18 + Math.random() * 90;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const c = Math.random() > 0.5 ? cfg.dark : cfg.light;
    g.addColorStop(0, c);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalAlpha = 0.12 + Math.random() * 0.16;
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }

  // Craters: dark rim shadow + bright highlight arc.
  for (let i = 0; i < (cfg.craters || 60); i++) {
    const x = Math.random() * W, y = Math.random() * H;
    const r = 3 + Math.random() * 16;
    ctx.globalAlpha = 0.35;
    ctx.strokeStyle = cfg.light; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(x, y, r, Math.PI * 0.9, Math.PI * 1.9); ctx.stroke();
    ctx.strokeStyle = cfg.dark;
    ctx.beginPath(); ctx.arc(x, y, r, Math.PI * 1.9, Math.PI * 2.9); ctx.stroke();
    ctx.globalAlpha = 0.18;
    ctx.fillStyle = cfg.dark;
    ctx.beginPath(); ctx.arc(x, y, r * 0.85, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalAlpha = 1;
  noiseOverlay(ctx, W, H, 16);
  return canvas;
}

/** Swirled cloud deck (Venus). */
function cloudTexture(cfg) {
  const W = 1024, H = 512;
  const { canvas, ctx } = makeCanvas(W, H);
  ctx.fillStyle = cfg.base;
  ctx.fillRect(0, 0, W, H);

  for (let i = 0; i < 160; i++) {
    const y = Math.random() * H;
    const x = Math.random() * W;
    const w = 60 + Math.random() * 320;
    const h = 6 + Math.random() * 26;
    ctx.globalAlpha = 0.06 + Math.random() * 0.14;
    ctx.fillStyle = Math.random() > 0.45 ? cfg.light : cfg.dark;
    ctx.beginPath();
    ctx.ellipse(x, y, w / 2, h / 2, Math.sin(y * 0.01) * 0.3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  noiseOverlay(ctx, W, H, 8);
  return canvas;
}

/**
 * Stylised Earth, generated as a matched set of maps.
 *
 * All four maps derive from one shared land mask, so city lights land on
 * continents and sun glint lands on water — mismatched maps are the usual
 * giveaway that a day/night blend is fake.
 *
 * @returns {{day: HTMLCanvasElement, night: HTMLCanvasElement,
 *            spec: HTMLCanvasElement, clouds: HTMLCanvasElement}}
 */
function earthTextureSet() {
  // Deliberately small: these are only on screen until the real NASA maps
  // finish downloading (see upgradeEarthTextures), and generating them at
  // 2048x1024 cost a few hundred ms of startup for frames nobody keeps.
  const W = 512, H = 256;

  // --- Shared land mask (white = land). Never uploaded to the GPU. ---
  const maskC = makeCanvas(W, H);
  maskC.ctx.fillStyle = '#000';
  maskC.ctx.fillRect(0, 0, W, H);

  const dayC = makeCanvas(W, H);
  const ctx = dayC.ctx;

  // Ocean base: deeper blue at the tropics, lighter toward the poles.
  const ocean = ctx.createLinearGradient(0, 0, 0, H);
  ocean.addColorStop(0, '#0d3a6b');
  ocean.addColorStop(0.5, '#1462a8');
  ocean.addColorStop(1, '#0d3a6b');
  ctx.fillStyle = ocean;
  ctx.fillRect(0, 0, W, H);

  // Continent blobs — drawn into the day map and the mask in the same pass so
  // the two can never drift apart.
  const landmasses = [
    { x: 0.17, y: 0.30, s: 0.10 }, { x: 0.22, y: 0.55, s: 0.07 },
    { x: 0.47, y: 0.28, s: 0.09 }, { x: 0.53, y: 0.52, s: 0.08 },
    { x: 0.62, y: 0.32, s: 0.12 }, { x: 0.78, y: 0.68, s: 0.06 },
    { x: 0.88, y: 0.34, s: 0.07 },
  ];
  for (const lm of landmasses) {
    const cx = lm.x * W, cy = lm.y * H, base = lm.s * W;
    for (let i = 0; i < 46; i++) {
      const a = Math.random() * Math.PI * 2;
      const d = Math.random() * base;
      const r = base * (0.25 + Math.random() * 0.45);
      const bx = cx + Math.cos(a) * d;
      const by = cy + Math.sin(a) * d * 0.65;

      // Muted, slightly desaturated greens — vivid greens read as plastic
      // once the whole day side is at full exposure.
      ctx.fillStyle = Math.random() > 0.72 ? '#4a5f3a' : '#38512f';
      ctx.globalAlpha = 0.8;
      ctx.beginPath();
      ctx.ellipse(bx, by, r, r * 0.7, a, 0, Math.PI * 2);
      ctx.fill();

      maskC.ctx.fillStyle = '#fff';
      maskC.ctx.beginPath();
      maskC.ctx.ellipse(bx, by, r, r * 0.7, a, 0, Math.PI * 2);
      maskC.ctx.fill();
    }
    // Arid interiors — colour only, still land as far as the mask is concerned.
    for (let i = 0; i < 12; i++) {
      const a = Math.random() * Math.PI * 2, d = Math.random() * base * 0.6;
      ctx.fillStyle = '#8a7548'; ctx.globalAlpha = 0.45;
      ctx.beginPath();
      ctx.ellipse(cx + Math.cos(a) * d, cy + Math.sin(a) * d * 0.6, base * 0.22, base * 0.15, a, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;

  // Polar ice caps.
  const cap = (c, y0, y1, color) => {
    const g = c.createLinearGradient(0, y0, 0, y1);
    g.addColorStop(0, color);
    g.addColorStop(1, color.replace(/[\d.]+\)$/, '0)'));
    c.fillStyle = g;
    c.fillRect(0, Math.min(y0, y1), W, Math.abs(y1 - y0));
  };
  cap(ctx, 0, H * 0.11, 'rgba(255,255,255,0.95)');
  cap(ctx, H, H * 0.89, 'rgba(255,255,255,0.95)');
  // Ice is bright but not glossy like open water — treat it as land.
  cap(maskC.ctx, 0, H * 0.09, 'rgba(255,255,255,1)');
  cap(maskC.ctx, H, H * 0.91, 'rgba(255,255,255,1)');

  // Break up the flat fills so the lit hemisphere has surface detail to catch.
  noiseOverlay(ctx, W, H, 12);

  // --- Read the mask once; night and specular maps both sample it. ---
  const maskData = maskC.ctx.getImageData(0, 0, W, H).data;
  const isLand = (x, y) => maskData[((y | 0) * W + (x | 0)) * 4] > 110;

  // --- Night map: city lights ---
  const nightC = makeCanvas(W, H);
  const nctx = nightC.ctx;
  nctx.fillStyle = '#000';
  nctx.fillRect(0, 0, W, H);
  nctx.globalCompositeOperation = 'lighter';

  // Population is not uniform: weight toward mid-northern latitudes, with a
  // weaker southern band. Without this the night side looks like static.
  const popWeight = (y) => {
    const lat = 90 - (y / H) * 180;
    const north = Math.exp(-Math.pow((lat - 42) / 26, 2));
    const south = Math.exp(-Math.pow((lat + 26) / 20, 2)) * 0.35;
    const tropic = Math.exp(-Math.pow((lat - 12) / 16, 2)) * 0.5;
    return Math.min(1, north + south + tropic);
  };

  let placed = 0, attempts = 0;
  while (placed < 260 && attempts < 12000) {
    attempts++;
    const x = Math.random() * W, y = Math.random() * H;
    if (!isLand(x, y)) continue;
    if (Math.random() > popWeight(y)) continue;

    // Coastal bias: cities cluster where land meets water.
    const nearWater = !isLand(Math.min(W - 1, x + 26), y) || !isLand(Math.max(0, x - 26), y) ||
                      !isLand(x, Math.min(H - 1, y + 26)) || !isLand(x, Math.max(0, y - 26));
    if (!nearWater && Math.random() > 0.45) continue;

    placed++;
    // Smaller and dimmer than instinct suggests: at this planet size, big
    // bright blobs read as orange confetti rather than cities.
    const size = (nearWater ? 3.5 : 2.5) + Math.random() * (Math.random() > 0.96 ? 12 : 4);

    // Warm sodium-vapour halo with a hot core.
    const g = nctx.createRadialGradient(x, y, 0, x, y, size);
    g.addColorStop(0, 'rgba(255,238,196,0.62)');
    g.addColorStop(0.35, 'rgba(255,186,92,0.26)');
    g.addColorStop(1, 'rgba(255,150,50,0)');
    nctx.fillStyle = g;
    nctx.beginPath(); nctx.arc(x, y, size, 0, Math.PI * 2); nctx.fill();

    // Speckle of individual lights inside the halo.
    const speckles = 2 + Math.floor(Math.random() * 5);
    for (let s = 0; s < speckles; s++) {
      const sx = x + (Math.random() - 0.5) * size * 1.6;
      const sy = y + (Math.random() - 0.5) * size * 1.6;
      if (!isLand(THREE.MathUtils.clamp(sx, 0, W - 1), THREE.MathUtils.clamp(sy, 0, H - 1))) continue;
      nctx.fillStyle = `rgba(255,${210 + Math.random() * 45 | 0},${140 + Math.random() * 80 | 0},${0.35 + Math.random() * 0.4})`;
      nctx.fillRect(sx, sy, 1.2, 1.2);
    }
  }
  nctx.globalCompositeOperation = 'source-over';

  // --- Specular map: water reflects, land does not (red channel only). ---
  const specC = makeCanvas(W, H);
  const specImg = specC.ctx.createImageData(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      // maskData is already at full resolution, so indices line up 1:1.
      const land = maskData[i] > 110;
      const v = land ? 12 : 255;
      specImg.data[i] = v; specImg.data[i + 1] = v; specImg.data[i + 2] = v;
      specImg.data[i + 3] = 255;
    }
  }
  specC.ctx.putImageData(specImg, 0, 0);

  // --- Cloud map: white wisps on transparent, used as its own layer. ---
  const cloudC = makeCanvas(W, H);
  const cctx = cloudC.ctx;
  // Left transparent: the shader reads coverage as alpha x luminance, which
  // matches both this placeholder and the RGBA cloud map that replaces it.

  // Many small overlapping puffs rather than a few long ellipses: wide
  // ellipses at consistent angles read as painted stripes, not weather.
  for (let i = 0; i < 420; i++) {
    const x = Math.random() * W, y = Math.random() * H;
    // Clouds still bunch along the ITCZ and the mid-latitude storm tracks,
    // but the bias is gentle enough to stay irregular.
    const lat = Math.abs(90 - (y / H) * 180);
    const bandBoost = Math.exp(-Math.pow((lat - 8) / 14, 2)) * 0.8
                    + Math.exp(-Math.pow((lat - 52) / 20, 2)) * 0.7;
    if (Math.random() > 0.30 + bandBoost * 0.55) continue;

    const r = 3 + Math.random() * 12;
    const g = cctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(255,255,255,0.42)');
    g.addColorStop(0.55, 'rgba(255,255,255,0.16)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    cctx.fillStyle = g;
    cctx.beginPath();
    // Random elongation and rotation keep swirl-like structure without bands.
    cctx.ellipse(x, y, r * (1.0 + Math.random() * 0.9), r * (0.55 + Math.random() * 0.45),
                 Math.random() * Math.PI, 0, Math.PI * 2);
    cctx.fill();
  }

  return { day: dayC.canvas, night: nightC.canvas, spec: specC.canvas, clouds: cloudC.canvas };
}

/** Radial ring texture with gaps (Cassini-division style). */
function ringTexture(colorHex, opacity) {
  const S = 1024;
  const { canvas, ctx } = makeCanvas(S, 8);
  const c = new THREE.Color(colorHex);
  const rgb = `${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)}`;

  for (let x = 0; x < S; x++) {
    const t = x / S;
    // Layered sine bands + a hard gap around 60% radius.
    let a = 0.35 + 0.4 * Math.abs(Math.sin(t * 46)) + 0.2 * Math.abs(Math.sin(t * 137));
    if (t > 0.58 && t < 0.64) a *= 0.12;           // Cassini division
    if (t > 0.90) a *= (1 - t) / 0.10;             // outer fade
    if (t < 0.05) a *= t / 0.05;                   // inner fade
    ctx.fillStyle = `rgba(${rgb},${Math.min(1, a) * opacity})`;
    ctx.fillRect(x, 0, 1, 8);
  }
  return canvas;
}

/** Wrap a canvas into a Three.js texture with sane defaults. */
function toTexture(canvas, renderer) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return tex;
}

/** Soft radial sprite used for the sun glow / lens flare. */
function glowSprite(colorStops) {
  const S = 512;
  const { canvas, ctx } = makeCanvas(S, S);
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  for (const [stop, color] of colorStops) g.addColorStop(stop, color);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  return canvas;
}

/* ========================================================================== */
/*  RENDERER / SCENE / CAMERA                                                 */
/* ========================================================================== */

const container = document.getElementById('scene-container');

// Note on True Scale's huge far plane (up to ~1.4M units): standard depth
// buffer precision is skewed toward the near plane regardless of how far the
// far plane sits, so this only bites objects competing for the same depth at
// extreme range — nothing here does (bodies are always far apart at True
// Scale, and orbit lines/rings already render with depthWrite off). A
// logarithmic depth buffer was considered and dropped: three.js only injects
// it into built-in materials, and this scene's Sun/Earth/atmosphere/cloud
// shaders are all hand-written ShaderMaterials that would silently keep
// using linear depth anyway, creating a mismatch instead of fixing anything.
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setSize(window.innerWidth, window.innerHeight);
// Cap DPR at 2 — beyond that the fill cost outruns the visual gain.
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
// A touch hotter than neutral: with no fill light, the lit hemispheres carry
// the whole frame, and ACES' shoulder keeps the Sun from clipping flat.
renderer.toneMappingExposure = 1.15;
renderer.outputColorSpace = THREE.SRGBColorSpace;
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = null;

const camera = new THREE.PerspectiveCamera(
  55,
  window.innerWidth / window.innerHeight,
  0.1,
  5000
);
camera.position.set(CONFIG.overviewCamera.x, CONFIG.overviewCamera.y, CONFIG.overviewCamera.z);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.rotateSpeed = 0.55;
controls.panSpeed = 0.6;
controls.zoomSpeed = 0.9;
controls.minDistance = 3;
controls.maxDistance = 1400;

/* ========================================================================== */
/*  LIGHTING                                                                  */
/* ========================================================================== */

// Every body in the scene is drawn with a hand-written shader that takes the
// Sun's position directly (see buildBodyMaterial), so there are no three.js
// lights at all. That is what makes the lighting "cinematic" rather than
// merely correct: one hard key light, no fill washing out the shadows, and
// the night sides fall to near-black so the terminator reads as a crisp,
// curved edge. The only light on the dark side is a faint cold "space
// bounce" built into each shader, just enough to keep a silhouette.
//
// Intensity is distance-independent (as Earth's shader always was), with a
// gentle per-planet falloff from DESIGN distance rather than live distance:
// real inverse-square would leave Neptune 66x darker than Mercury, and live
// distance would black out every planet the moment True Scale is enabled.
const SUN_COLOR = new THREE.Color(0xfff1dc);
/** Exposure for a body orbiting at the given design distance. */
function sunGainAt(designDistance) {
  return Math.pow(70 / designDistance, 0.3);
}

/* ========================================================================== */
/*  STARFIELD                                                                 */
/* ========================================================================== */

/** Particle-system starfield distributed on a large spherical shell. */
function buildStarfield() {
  const positions = new Float32Array(CONFIG.starCount * 3);
  const colors = new Float32Array(CONFIG.starCount * 3);
  const sizes = new Float32Array(CONFIG.starCount);
  const tint = new THREE.Color();

  for (let i = 0; i < CONFIG.starCount; i++) {
    // Uniform point on a sphere shell, radius jittered for depth parallax.
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(2 * Math.random() - 1);
    const r = 900 + Math.random() * 1400;

    positions[i * 3]     = r * Math.sin(phi) * Math.cos(theta);
    positions[i * 3 + 1] = r * Math.cos(phi);
    positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);

    // Stellar colour range: cool blue-white through warm orange.
    const h = 0.55 + (Math.random() - 0.5) * 0.16;
    const s = Math.random() * 0.45;
    tint.setHSL(h, s, 0.7 + Math.random() * 0.3);
    colors[i * 3] = tint.r; colors[i * 3 + 1] = tint.g; colors[i * 3 + 2] = tint.b;

    sizes[i] = Math.random() < 0.04 ? 3.2 + Math.random() * 2.5 : 0.9 + Math.random() * 1.4;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('size', new THREE.BufferAttribute(sizes, 1));

  // Custom shader: round soft points that twinkle slowly and scale with distance.
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uPixelRatio: { value: renderer.getPixelRatio() } },
    vertexShader: /* glsl */`
      attribute float size;
      varying vec3 vColor;
      varying float vTwinkle;
      uniform float uTime;
      uniform float uPixelRatio;
      void main() {
        vColor = color;
        // Per-star phase from position keeps twinkle uncorrelated.
        vTwinkle = 0.65 + 0.35 * sin(uTime * 1.4 + position.x * 0.05 + position.y * 0.03);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = size * uPixelRatio * (320.0 / -mv.z);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      varying vec3 vColor;
      varying float vTwinkle;
      void main() {
        // Soft circular falloff -> no square points.
        float d = length(gl_PointCoord - vec2(0.5));
        if (d > 0.5) discard;
        float alpha = smoothstep(0.5, 0.06, d) * vTwinkle;
        gl_FragColor = vec4(vColor, alpha);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexColors: true,
  });

  return new THREE.Points(geo, mat);
}

const starfield = buildStarfield();
scene.add(starfield);

/**
 * Milky Way backdrop: a photographic all-sky panorama on an inside-out sphere.
 *
 * Kept dim on purpose — it is there to give the black a sense of depth, not
 * to compete with the planets. Drawn first and without depth so the point
 * starfield and everything else simply paints over it.
 */
function buildMilkyWay() {
  const mat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(1.7, 1.7, 1.85),   // the photo is mostly near-black   // the photo is already dark; keep it near unity
    side: THREE.BackSide, depthWrite: false, depthTest: false,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(2400, 64, 32), mat);
  sky.renderOrder = -10;
  // Oriented for composition rather than astronomy: the -27 degree tilt puts
  // the galactic band through the sky the overview camera looks down into
  // (the plane holding the X axis and the camera's line of sight), and the
  // roll about Z turns it into a diagonal across the frame.
  sky.rotation.set(THREE.MathUtils.degToRad(-27.3), 0, THREE.MathUtils.degToRad(35));
  // Hidden until the panorama arrives: a flat grey sphere is worse than none.
  sky.visible = false;
  const backdrop = { sky, loaded: false, wanted: true };
  backdrop.sync = () => { sky.visible = backdrop.loaded && backdrop.wanted; };
  new THREE.TextureLoader().load('textures/8k_stars_milky_way.jpg', (tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    mat.map = tex;
    mat.needsUpdate = true;
    backdrop.loaded = true;
    backdrop.sync();
  });
  return backdrop;
}
const milkyWay = buildMilkyWay();
scene.add(milkyWay.sky);

/* ========================================================================== */
/*  SUN                                                                       */
/* ========================================================================== */

const SUN_RADIUS = 15;
const SUN_DIAMETER_KM = 1392700;

/**
 * True Scale support.
 *
 * The stylised sizes/distances above are what make the app watchable — at
 * real proportions Earth is a speck 3,200 units from a Sun it can't be seen
 * next to. True Scale is an alternate, consistent set of radii/distances
 * derived from real kilometres, pegged to the SAME visual Sun size so the
 * Sun itself does not jump between modes.
 *
 * realRadiusUnits/realDistanceUnits convert real km using one constant
 * (km-per-scene-unit), which is what makes the result "true scale": the
 * ratio between any two bodies' sizes or distances in this mode matches
 * their real-world ratio exactly.
 */
const KM_PER_UNIT = SUN_DIAMETER_KM / 2 / SUN_RADIUS;
function realRadiusUnits(diameterKm) { return diameterKm / 2 / KM_PER_UNIT; }
function realDistanceUnits(distanceKm) { return distanceKm / KM_PER_UNIT; }

/**
 * Shared GLSL: 3D value noise + fbm.
 *
 * Sampled in 3D from the sphere's own position rather than from UVs, which
 * avoids the pinching at the poles and the visible seam an equirectangular
 * texture would give on a body this large on screen.
 */
const GLSL_NOISE = /* glsl */`
  float hash13(vec3 p) {
    p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }

  float vnoise(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);            // smoothstep interpolation
    return mix(
      mix(mix(hash13(i + vec3(0,0,0)), hash13(i + vec3(1,0,0)), f.x),
          mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x),
          mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y),
      f.z);
  }

  float fbm(vec3 p, int octaves) {
    float sum = 0.0, amp = 0.5, norm = 0.0;
    for (int i = 0; i < 8; i++) {
      if (i >= octaves) break;
      sum += amp * vnoise(p);
      norm += amp;
      p *= 2.02;                            // slightly off 2.0 to break lattice
      amp *= 0.5;
    }
    return sum / norm;
  }

  vec3 hash33(vec3 p) {
    p = vec3(dot(p, vec3(127.1, 311.7, 74.7)),
             dot(p, vec3(269.5, 183.3, 246.1)),
             dot(p, vec3(113.5, 271.9, 124.6)));
    return fract(sin(p) * 43758.5453);
  }

  /**
   * Worley / cellular noise. Returns (F1, F2): distance to the nearest and
   * second-nearest feature point.
   *
   * Convection cells have sharp cool boundaries between them, which value
   * noise cannot produce — fbm gives soft blobs, and the difference F2-F1
   * gives the lane structure that actually reads as granulation.
   */
  vec2 cellular(vec3 p) {
    vec3 ip = floor(p);
    vec3 fp = fract(p);
    float f1 = 9.0, f2 = 9.0;
    for (int x = -1; x <= 1; x++) {
      for (int y = -1; y <= 1; y++) {
        for (int z = -1; z <= 1; z++) {
          vec3 g = vec3(float(x), float(y), float(z));
          vec3 off = hash33(ip + g);
          vec3 d = g + off - fp;
          float dist = dot(d, d);
          if (dist < f1) { f2 = f1; f1 = dist; }
          else if (dist < f2) { f2 = dist; }
        }
      }
    }
    return vec2(sqrt(f1), sqrt(f2));
  }

  /** Rotate about Y — used for the Sun's latitude-dependent rotation. */
  vec3 rotY(vec3 p, float a) {
    float s = sin(a), c = cos(a);
    return vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z);
  }
`;

function buildSun() {
  const group = new THREE.Group();
  group.name = 'sun';

  /* ---- Photosphere -----------------------------------------------------
   * Procedural convective plasma instead of a banded texture: the previous
   * gas-giant map read as an orange Jupiter, because banding is what rotation
   * does to a gas giant's atmosphere, not what convection does to a star.
   */
  const core = new THREE.Mesh(
    new THREE.SphereGeometry(SUN_RADIUS, 128, 128),
    new THREE.ShaderMaterial({
      uniforms: {
        uTime:   { value: 0 },
        // Accumulated differential-rotation offset, wrapped in JS so the
        // angle never grows large enough to lose float precision.
        uShear:  { value: 0 },
        uHot:    { value: new THREE.Color(0xfff3c0) },   // cell cores
        uGlow:   { value: new THREE.Color(0xffb32e) },   // incandescent yellow
        uMid:    { value: new THREE.Color(0xff6a0d) },   // molten orange
        uCool:   { value: new THREE.Color(0x781a00) },   // cooled lanes
      },
      vertexShader: /* glsl */`
        varying vec3 vPos;
        varying vec3 vNormal;
        varying vec3 vView;
        void main() {
          vPos = position;
          vNormal = normalize(normalMatrix * normal);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vView = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */`
        uniform float uTime;
        uniform float uShear;
        uniform vec3 uHot, uGlow, uMid, uCool;
        varying vec3 vPos;
        varying vec3 vNormal;
        varying vec3 vView;

        ${GLSL_NOISE}

        void main() {
          vec3 p = normalize(vPos);

          // Differential rotation. The mesh already spins at the equatorial
          // rate (~25 days), so this only applies the DIFFERENCE: latitudes
          // away from the equator lag behind, reaching ~36 days at the poles.
          // Applying the full rate here as well would double the spin.
          float sinLat = clamp(p.y, -1.0, 1.0);
          vec3 ps = rotY(p, -uShear * sinLat * sinLat);

          // --- Granulation -------------------------------------------------
          // Convection cells, from cellular noise so each granule has a cool
          // lane around it. fbm alone gives soft blobs with no cell edges.
          vec2 cg = cellular(ps * 34.0 + vec3(0.0, uTime * 0.05, 0.0));
          float lane = smoothstep(0.0, 0.30, cg.y - cg.x);   // 0 in the lanes
          float cellBody = 1.0 - smoothstep(0.15, 0.85, cg.x);

          // Supergranulation: a much larger cell network the granules ride on.
          vec2 sg = cellular(ps * 7.0 - vec3(uTime * 0.02, 0.0, 0.0));
          float superLane = smoothstep(0.0, 0.42, sg.y - sg.x);

          // Turbulent detail keeps the cells from looking stamped out.
          float turb = fbm(ps * 48.0 + vec3(uTime * 0.09), 4);
          float fine = fbm(ps * 120.0 - vec3(uTime * 0.15), 3);

          float pattern = lane * 0.40
                        + cellBody * 0.18
                        + superLane * 0.14
                        + turb * 0.20
                        + fine * 0.08;

          // Wide contrast, biased dark: the lanes drop into deep red while
          // only the cell cores reach white. Mapping the pattern linearly
          // across 0..1 instead lifts the whole disc into the pale end and
          // reads as foam, but flattening it too far kills the molten look.
          float heat = 0.40 + (pattern - 0.5) * 1.15;
          heat = clamp(heat, 0.0, 1.0);

          // Molten fissures: hot plasma welling up through the intergranular
          // lanes. These are real — magnetic bright points sit in exactly
          // these gaps — and they are what makes the surface read as liquid
          // rock rather than a textured ball.
          float fissure = (1.0 - lane) * pow(clamp(turb, 0.0, 1.0), 0.55);
          float molten = smoothstep(0.42, 0.92, fissure);

          // --- Active regions ----------------------------------------------
          // Sunspots occur in belts either side of the equator, not at the
          // poles, so the spot field is masked by latitude.
          float belt = exp(-pow((abs(sinLat) - 0.28) / 0.18, 2.0));
          float spotField = fbm(ps * 4.2 + vec3(11.0, 0.0, 3.0), 4);
          // Tight threshold: a handful of small groups, not continents.
          float spotMask = (1.0 - smoothstep(0.30, 0.39, spotField)) * belt;

          // Penumbra: the outer ring, striped with radial filaments. Widened
          // so the spot fades into the surface instead of ending on a hard
          // edge, which is what made the earlier spots look like decals.
          float penumbra = smoothstep(0.015, 0.34, spotMask);
          float filament = fbm(ps * 90.0 + vec3(spotField * 20.0), 3);
          // Umbra: the dark core, much cooler still.
          float umbra = smoothstep(0.34, 0.62, spotMask);

          // Faculae: bright magnetic threads ringing the spots, most visible
          // near the limb where they stand above the cooler surrounding gas.
          float facula = smoothstep(0.0, 0.06, spotMask) * (1.0 - smoothstep(0.06, 0.18, spotMask));
          heat += facula * 0.22 * (0.6 + 0.8 * turb);

          heat = clamp(heat, 0.0, 1.0);

          // Four-stop ramp: deep red lanes -> orange -> yellow -> white cores,
          // the same progression as cooling molten rock.
          vec3 col = mix(uCool, uMid, smoothstep(0.0, 0.40, heat));
          col = mix(col, uGlow, smoothstep(0.34, 0.70, heat));
          col = mix(col, uHot, smoothstep(0.68, 1.0, heat));

          // Incandescent plasma in the lanes, pushed well past white.
          col = mix(col, uGlow * 1.35, molten * 0.65);

          // Spots get explicit colours rather than being pushed down the heat
          // ramp: that ramp bottoms out at uCool, which is a red, and produced
          // blood-coloured blotches. A real umbra is a dim grey-brown.
          vec3 penumbraCol = mix(col, vec3(0.42, 0.20, 0.07), 0.72) * (0.7 + 0.55 * filament);
          col = mix(col, penumbraCol, penumbra);
          col = mix(col, vec3(0.15, 0.075, 0.035), umbra);

          // Limb darkening: the line of sight near the edge exits the
          // photosphere higher up, where the plasma is cooler and dimmer.
          float mu = max(dot(normalize(vNormal), normalize(vView)), 0.0);
          float limb = 0.35 + 0.65 * pow(mu, 0.55);
          col *= limb;

          // Faculae contrast rises toward the limb — the one part of the disc
          // that gets brighter, not darker, off-centre.
          col += vec3(1.0, 0.85, 0.55) * facula * (1.0 - mu) * 0.5;

          // Non-uniform HDR headroom. This is what actually produces the
          // glowing-magma look: a flat multiplier lifts the whole disc so
          // bloom smears it evenly, whereas an exponential curve leaves the
          // lanes below 1.0 and sends only the hot cores and fissures far
          // above it, so the glow comes from specific places on the surface.
          float emissive = 0.45
                         + pow(heat, 2.3) * 2.5
                         + molten * 2.2;
          // Spots emit almost nothing, whatever the surrounding heat.
          emissive *= 1.0 - umbra * 0.88 - penumbra * 0.30;
          col *= emissive;

          gl_FragColor = vec4(col, 1.0);

          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    })
  );
  core.name = 'sun';
  core.userData.bodyId = 'sun';
  group.add(core);

  /* ---- Chromosphere ----------------------------------------------------
   * Thin turbulent shell just above the surface, seen edge-on as a rim.
   */
  const shell = new THREE.Mesh(
    new THREE.SphereGeometry(SUN_RADIUS * 1.045, 96, 96),
    new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      vertexShader: /* glsl */`
        varying vec3 vPos; varying vec3 vNormal; varying vec3 vView;
        void main() {
          vPos = position;
          vNormal = normalize(normalMatrix * normal);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vView = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */`
        uniform float uTime;
        varying vec3 vPos; varying vec3 vNormal; varying vec3 vView;

        ${GLSL_NOISE}

        void main() {
          vec3 p = normalize(vPos);
          float rim = 1.0 - abs(dot(normalize(vNormal), normalize(vView)));

          // Spicules: fine jets standing in the chromosphere. Stretched
          // radially by sampling with a compressed vertical component, so
          // they read as upright filaments rather than isotropic mottling.
          float fil = fbm(p * vec3(30.0, 12.0, 30.0) + vec3(uTime * 0.10, uTime * 0.05, 0.0), 4);
          float mottle = fbm(p * 70.0 - vec3(uTime * 0.12), 3);
          float glow = pow(rim, 2.6) * (0.30 + 0.42 * fil + 0.18 * mottle);

          vec3 col = mix(vec3(1.0, 0.30, 0.05), vec3(1.0, 0.85, 0.45), rim);
          gl_FragColor = vec4(col * 1.3, glow);

          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      transparent: true, blending: THREE.AdditiveBlending,
      side: THREE.BackSide, depthWrite: false,
    })
  );
  group.add(shell);

  /* ---- Prominences -----------------------------------------------------
   * Loops of cooler plasma suspended on magnetic field lines, visible past
   * the limb. Its own shell so they can stand well clear of the surface;
   * front-facing geometry is culled by the alpha mask, which only opens up
   * where the shell is seen edge-on.
   */
  const prominences = new THREE.Mesh(
    new THREE.SphereGeometry(SUN_RADIUS * 1.28, 96, 96),
    new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      vertexShader: /* glsl */`
        varying vec3 vPos; varying vec3 vNormal; varying vec3 vView;
        void main() {
          vPos = position;
          vNormal = normalize(normalMatrix * normal);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vView = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */`
        uniform float uTime;
        varying vec3 vPos; varying vec3 vNormal; varying vec3 vView;

        ${GLSL_NOISE}

        void main() {
          vec3 p = normalize(vPos);

          // Only the silhouette contributes: a prominence is only separable
          // from the disc when you are looking along the limb.
          float rim = 1.0 - abs(dot(normalize(vNormal), normalize(vView)));
          float limbOnly = smoothstep(0.72, 0.99, rim);
          if (limbOnly < 0.01) discard;

          // Sparse arcs. High-contrast thresholding leaves a handful of
          // structures rather than a continuous fringe.
          float arc = fbm(p * vec3(7.0, 3.2, 7.0) + vec3(0.0, uTime * 0.03, 0.0), 4);
          float detail = fbm(p * 26.0 + vec3(uTime * 0.06), 3);

          float mass = smoothstep(0.56, 0.78, arc * 0.75 + detail * 0.25);

          // Same active latitudes as the sunspots — prominences trace the
          // same magnetic field that produces them.
          float sinLat = clamp(p.y, -1.0, 1.0);
          float belt = exp(-pow((abs(sinLat) - 0.30) / 0.28, 2.0));

          float a = mass * limbOnly * belt * 0.85;
          if (a < 0.004) discard;

          // H-alpha: prominences are markedly redder than the photosphere.
          vec3 col = mix(vec3(1.0, 0.16, 0.06), vec3(1.0, 0.52, 0.22), detail);
          gl_FragColor = vec4(col * 1.5, a);

          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      transparent: true, blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide, depthWrite: false,
    })
  );
  group.add(prominences);

  /* ---- Corona ----------------------------------------------------------
   * A camera-facing quad rather than a sprite: SpriteMaterial cannot take a
   * custom shader, and the radial streamers need one. Billboarded each frame
   * by copying the camera's rotation.
   */
  const corona = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      vertexShader: /* glsl */`
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */`
        uniform float uTime;
        varying vec2 vUv;

        ${GLSL_NOISE}

        void main() {
          vec2 d = vUv - 0.5;
          float r = length(d) * 2.0;             // 0 at centre, 1 at quad edge
          if (r > 1.0) discard;

          float ang = atan(d.y, d.x);

          // Streamers: noise sampled on a ring, so the pattern is continuous
          // across the atan seam at +/-PI, then stretched radially.
          vec3 ringPos = vec3(cos(ang), sin(ang), 0.0);
          float streamer = fbm(ringPos * 3.0 + vec3(0.0, 0.0, uTime * 0.05), 4);
          float fineRay  = fbm(ringPos * 9.0 - vec3(0.0, 0.0, uTime * 0.09), 3);
          float rays = streamer * 0.65 + fineRay * 0.35;
          rays = pow(clamp(rays * 1.7, 0.0, 1.0), 1.9);

          // The disc itself is drawn by the photosphere mesh; start the corona
          // just outside it and fall off steeply.
          float inner = smoothstep(0.085, 0.16, r);
          float falloff = pow(1.0 - r, 3.2);

          // Rays reach further out than the smooth halo.
          float halo = falloff * 0.30;
          float ray  = falloff * rays * 0.85 * smoothstep(0.10, 0.45, r);

          float a = (halo + ray) * inner;

          // Cooler and thinner with distance, like real coronal plasma.
          vec3 col = mix(vec3(1.0, 0.78, 0.42), vec3(1.0, 0.42, 0.12), smoothstep(0.1, 0.7, r));
          col = mix(col, vec3(0.85, 0.55, 1.0), smoothstep(0.55, 1.0, r) * 0.35);

          gl_FragColor = vec4(col * 1.15, a);

          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      transparent: true, blending: THREE.AdditiveBlending,
      depthWrite: false, depthTest: true,
    })
  );
  corona.scale.setScalar(SUN_RADIUS * 7);
  group.add(corona);

  scene.add(group);
  return { group, core, shell, corona, prominences };
}

const sun = buildSun();

/* ========================================================================== */
/*  PLANETS                                                                   */
/* ========================================================================== */

/** Build the texture map appropriate to a body's texture config. */
function bodyTexture(cfg) {
  switch (cfg.type) {
    case 'gas':   return toTexture(gasGiantTexture(cfg), renderer);
    case 'clouds':return toTexture(cloudTexture(cfg), renderer);
    default:      return toTexture(rockyTexture(cfg), renderer);
  }
}

/* -------------------------------------------------------------------------
 * Earth shading
 *
 * Earth gets a hand-written material instead of MeshStandardMaterial so the
 * day/night terminator can be controlled directly. A standard material fades
 * to flat black at the terminator; the real thing shows city lights, a warm
 * scattering band, and a soft edge several degrees wide.
 * ---------------------------------------------------------------------- */

/** Shared GLSL: world-space normal and position, needed for sun-relative math. */
const WORLD_SPACE_VERT = /* glsl */`
  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying vec3 vWorldTangent;
  varying vec3 vObjPos;
  void main() {
    vUv = uv;
    // Object space: procedural detail sampled from this stays welded to the
    // surface. Sampling from world position instead would make the noise
    // field slide as the planet travels its orbit, so the detail would crawl.
    vObjPos = normalize(position);
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorldPos = world.xyz;
    // No non-uniform scaling on these bodies, so mat3(modelMatrix) is safe.
    vWorldNormal = normalize(mat3(modelMatrix) * normal);

    // Analytic tangent for an equirectangular sphere: +u runs east, so the
    // tangent is perpendicular to both the polar axis and the surface normal.
    // Cheaper and more stable here than shipping a tangent attribute.
    vec3 t = cross(vec3(0.0, 1.0, 0.0), normal);
    // Degenerate exactly at the poles; any perpendicular will do there.
    t = length(t) < 1e-4 ? vec3(1.0, 0.0, 0.0) : normalize(t);
    vWorldTangent = normalize(mat3(modelMatrix) * t);

    gl_Position = projectionMatrix * viewMatrix * world;
  }`;

/** 1x1 neutral normal map, used until the real relief map loads. */
function flatNormalTexture() {
  const { canvas, ctx } = makeCanvas(1, 1);
  ctx.fillStyle = 'rgb(128,128,255)';
  ctx.fillRect(0, 0, 1, 1);
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.NoColorSpace;
  return t;
}

/**
 * Real Earth imagery (NASA Blue Marble and friends), shipped inside the
 * three.js repository and served via jsDelivr's GitHub proxy — the npm
 * package excludes examples/textures, so unpkg 404s on these paths.
 */
const EARTH_TEXTURE_BASE =
  'https://cdn.jsdelivr.net/gh/mrdoob/three.js@r160/examples/textures/planets/';

/**
 * Swap the procedural placeholders for photographic maps once they arrive.
 *
 * Written as an upgrade rather than a blocking load so the scene is
 * interactive immediately and a CDN failure degrades to the procedural Earth
 * instead of a black sphere.
 */
function upgradeEarthTextures(earthMat, cloudMat) {
  const loader = new THREE.TextureLoader();
  loader.setCrossOrigin('anonymous');

  const swap = (file, uniform, material, { color = true, onDone } = {}) => {
    loader.load(
      EARTH_TEXTURE_BASE + file,
      (tex) => {
        tex.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        tex.wrapS = THREE.RepeatWrapping;
        tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
        const old = material.uniforms[uniform].value;
        material.uniforms[uniform].value = tex;
        // onDone before dispose: the cloud map is shared with the surface
        // material for shadowing, and that reference has to be repointed
        // before the placeholder it currently holds is freed.
        onDone?.(tex);
        if (old && old.dispose) old.dispose();   // release the placeholder
      },
      undefined,
      () => console.warn(`[solar] texture unavailable, keeping placeholder: ${file}`)
    );
  };

  swap('earth_atmos_2048.jpg', 'uDayMap', earthMat);
  swap('earth_lights_2048.png', 'uNightMap', earthMat);
  swap('earth_specular_2048.jpg', 'uSpecMap', earthMat, { color: false });
  swap('earth_normal_2048.jpg', 'uNormalMap', earthMat, {
    color: false,
    // Only enable the perturbation once a real relief map is in place.
    onDone: () => { earthMat.uniforms.uNormalScale.value = 0.85; },
  });
  // 2048 rather than 1024: four times the texels, and unlike the 1024 file
  // (an indexed PNG) this one is RGBA with real coverage in the alpha channel.
  swap('earth_clouds_2048.png', 'uCloudMap', cloudMat, {
    onDone: (tex) => { earthMat.uniforms.uCloudMap.value = tex; },
  });
}

function buildEarthMaterial(maps) {
  const day = toTexture(maps.day, renderer);
  const night = toTexture(maps.night, renderer);
  const spec = toTexture(maps.spec, renderer);
  // The specular map is data, not colour — leave it in linear space.
  spec.colorSpace = THREE.NoColorSpace;

  return new THREE.ShaderMaterial({
    uniforms: {
      uDayMap:    { value: day },
      uNightMap:  { value: night },
      uSpecMap:   { value: spec },
      uNormalMap: { value: flatNormalTexture() },
      // Starts at 0 so the placeholder's flat normal map costs nothing;
      // raised once the real relief map arrives.
      uNormalScale: { value: 0.0 },
      uSunPos:    { value: new THREE.Vector3(0, 0, 0) },
      uSunColor:  { value: new THREE.Color(0xfff4e0) },
      // NASA's Blue Marble is true-colour and therefore fairly dark. Without
      // a lift the lit hemisphere sits well below the twilight band and the
      // clouds, which inverts the intended visual hierarchy.
      uDayBoost:  { value: 1.85 },
      // Muted next to the atmosphere's own twilight colour — the ground at
      // dusk is lit indirectly, so it should be the dimmer of the two layers.
      uTwilight:  { value: new THREE.Color(0xc25f33) },
      // NASA's lights map is genuinely dim; it needs a lift to survive tone
      // mapping and the atmosphere layer drawn over it.
      uNightGain: { value: 1.9 },
      uAmbient:   { value: 0.025 },
      // Cloud shadowing. The deck rotates slightly faster than the ground, so
      // the surface has to sample the cloud map at a shifting longitude
      // offset — updated per frame from the two meshes' rotations.
      uCloudMap:    { value: null },
      uCloudUvOff:  { value: 0.0 },
      uCloudShadow: { value: 0.0 },
    },
    vertexShader: WORLD_SPACE_VERT,
    fragmentShader: /* glsl */`
      uniform sampler2D uDayMap;
      uniform sampler2D uNightMap;
      uniform sampler2D uSpecMap;
      uniform sampler2D uNormalMap;
      uniform float uNormalScale;
      uniform vec3 uSunPos;
      uniform vec3 uSunColor;
      uniform float uDayBoost;
      uniform vec3 uTwilight;
      uniform float uNightGain;
      uniform float uAmbient;
      uniform sampler2D uCloudMap;
      uniform float uCloudUvOff;
      uniform float uCloudShadow;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      varying vec3 vWorldTangent;

      void main() {
        vec3 N = normalize(vWorldNormal);

        // Perturb by the relief map. This is what makes mountain ranges and
        // ocean trenches catch the low sun near the terminator.
        if (uNormalScale > 0.0) {
          vec3 T = normalize(vWorldTangent - N * dot(N, vWorldTangent));
          vec3 B = cross(N, T);
          vec3 nm = texture2D(uNormalMap, vUv).xyz * 2.0 - 1.0;
          nm.xy *= uNormalScale;
          N = normalize(mat3(T, B, N) * nm);
        }

        vec3 L = normalize(uSunPos - vWorldPos);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float ndl = dot(N, L);

        vec3 dayCol   = texture2D(uDayMap, vUv).rgb;
        vec3 nightCol = texture2D(uNightMap, vUv).rgb;
        float water   = texture2D(uSpecMap, vUv).r;

        // Lit side. The terminator is soft because the Sun is a ~0.5 degree
        // disc rather than a point, so the shadow edge is penumbral.
        float dayAmount = smoothstep(-0.05, 0.09, ndl);
        // Slight wrap on the diffuse term: atmosphere scatters light a few
        // degrees past the geometric terminator, so the falloff is not a
        // hard cosine cliff.
        float wrapped = clamp((ndl + 0.06) / 1.06, 0.0, 1.0);
        vec3 lit = dayCol * wrapped * uSunColor * uDayBoost;

        // Cloud shadows. Sampling the same map the cloud shell uses, offset in
        // longitude by how far the deck has drifted ahead of the ground.
        // Without this the clouds look pasted on rather than floating above.
        float shade = 0.0;
        if (uCloudShadow > 0.0) {
          // Coverage is in alpha (see the cloud shader for why).
          shade = texture2D(uCloudMap, vec2(fract(vUv.x - uCloudUvOff), vUv.y)).a;
        }
        lit *= 1.0 - shade * uCloudShadow;

        // Sun glint: sharp on water, absent on land, and only where lit.
        // Overcast water does not glint, so the shadow suppresses it too.
        vec3 H = normalize(L + V);
        // Tight exponent: at this planet size a broader lobe smears into a
        // blown-out blob covering half an ocean.
        float glint = pow(max(dot(N, H), 0.0), 220.0) * water
                    * smoothstep(0.0, 0.12, ndl) * (1.0 - shade * 0.9);

        // City lights emerge as the day side falls away. Squaring the falloff
        // keeps them off the bright limb where they would look like noise.
        float nightAmount = pow(1.0 - dayAmount, 2.0);
        vec3 cities = nightCol * nightAmount * uNightGain;

        // Sunrise / sunset: a warm band peaking exactly at the terminator,
        // reaching a little onto the night side the way real scattering does.
        // Kept narrow — from orbit the lit edge of dawn is a thin arc, not a
        // wide painted stripe.
        // ~5 degrees wide. Twilight on the ground lasts far longer than this,
        // but the band bright enough to see from orbit is narrow — widening it
        // reads as an orange floodlight and buries the city lights behind it.
        float twilight = smoothstep(-0.055, -0.002, ndl) * (1.0 - smoothstep(-0.002, 0.05, ndl));
        vec3 sunset = uTwilight * twilight * 0.06;

        vec3 color = lit
                   + cities
                   + sunset
                   + glint * vec3(1.0, 0.96, 0.88) * 1.2
                   + dayCol * uAmbient;

        gl_FragColor = vec4(color, 1.0);

        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

/**
 * Cloud shell: lit like the surface, so clouds also go dark at night.
 *
 * The texture only carries detail down to one texel per ~10 km, which goes
 * soft as soon as the camera is close. Fractal noise adds structure below
 * that limit, so the edges stay crisp at any zoom instead of turning into
 * blurred grey smudges.
 */
function buildCloudMaterial(cloudCanvas) {
  const tex = toTexture(cloudCanvas, renderer);
  return new THREE.ShaderMaterial({
    uniforms: {
      uCloudMap: { value: tex },
      uSunPos:   { value: new THREE.Vector3(0, 0, 0) },
      uTwilight: { value: new THREE.Color(0xff8a4a) },
      uDetail:   { value: 1.0 },
    },
    vertexShader: WORLD_SPACE_VERT,
    fragmentShader: /* glsl */`
      uniform sampler2D uCloudMap;
      uniform vec3 uSunPos;
      uniform vec3 uTwilight;
      uniform float uDetail;
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      varying vec3 vObjPos;

      ${GLSL_NOISE}

      void main() {
        // Coverage lives in alpha for both sources: the NASA map is RGBA with
        // near-white RGB (the cloud's colour, measured 178-245) and coverage
        // in alpha, and the procedural placeholder is white-on-transparent.
        // Multiplying by luminance as well would scale coverage by ~0.8 for
        // no reason and wash the deck out.
        vec4 c = texture2D(uCloudMap, vUv);
        float base = c.a;
        if (base < 0.004) discard;          // fully clear sky, nothing to shade

        vec3 p = vObjPos;

        // Three octave bands below the texture's resolution. The medium band
        // breaks up flat interiors; the fine band frays the edges.
        float coarse = fbm(p * 22.0, 4);
        float fine   = fbm(p * 68.0, 4);
        float wisp   = fbm(p * 165.0, 3);

        float detail = coarse * 0.5 + fine * 0.35 + wisp * 0.15;

        // Modulate rather than replace: the real map keeps deciding WHERE
        // weather is, noise only decides what it looks like up close.
        float cover = base * mix(1.0, 0.35 + 1.5 * detail, uDetail);

        // Erode thin edges with the fine band so boundaries become ragged
        // instead of the soft ramp bilinear filtering would give.
        cover *= mix(1.0, smoothstep(0.0, 0.22, base - (1.0 - fine) * 0.16), uDetail);

        cover = clamp(cover, 0.0, 1.0);
        if (cover < 0.004) discard;

        vec3 N = normalize(vWorldNormal);
        vec3 L = normalize(uSunPos - vWorldPos);
        float ndl = dot(N, L);

        float dayAmount = smoothstep(-0.05, 0.09, ndl);
        // Cloud tops catch the low sun and glow orange before the ground does,
        // so their band sits slightly wider than the surface one.
        float twilight = smoothstep(-0.075, 0.0, ndl) * (1.0 - smoothstep(0.0, 0.07, ndl));

        // Self-shading: thicker cloud is brighter on top, and the fine noise
        // doubles as relief so the deck is not a flat white sheet.
        float relief = 0.82 + 0.35 * (fine - 0.5) + 0.18 * (coarse - 0.5);
        // Use the map's own RGB as cloud tint rather than pure white.
        vec3 tint = max(c.rgb, vec3(0.85));
        vec3 col = tint * max(ndl, 0.0) * relief + uTwilight * twilight * 0.45;

        // Fade the whole layer out on the night side rather than leaving grey.
        float alpha = cover * (dayAmount * 0.92 + twilight * 0.5 + 0.03);
        gl_FragColor = vec4(col, alpha);

        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
  });
}

/**
 * Atmosphere shell rendered from the inside (BackSide) so it reads as a halo.
 * Unlike a plain fresnel rim, the colour tracks the sun angle: blue where the
 * air is lit, orange at the limb near the terminator, nothing on the far side.
 */
function buildAtmosphereMaterial(colorHex, { twilight = 0xff5e1f, strength = 1 } = {}) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor:    { value: new THREE.Color(colorHex) },
      uTwilight: { value: new THREE.Color(twilight) },
      uSunPos:   { value: new THREE.Vector3(0, 0, 0) },
      uStrength: { value: strength },
    },
    vertexShader: WORLD_SPACE_VERT,
    fragmentShader: /* glsl */`
      uniform vec3 uColor;
      uniform vec3 uTwilight;
      uniform vec3 uSunPos;
      uniform float uStrength;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uSunPos - vWorldPos);

        // Tight rim: the atmosphere is a thin shell, so the halo should hug
        // the limb rather than bloom across the disc.
        float rim = pow(1.0 - abs(dot(N, V)), 4.0);
        float ndl = dot(N, L);

        float dayLit = smoothstep(-0.14, 0.18, ndl);
        float twilight = smoothstep(-0.095, -0.004, ndl) * (1.0 - smoothstep(-0.004, 0.075, ndl));

        // Blue scatter over the sunlit air, warm scatter at the day/night edge.
        vec3 col = uColor * dayLit + uTwilight * twilight * 0.38;

        // A faint cold rim survives on the night side. Without it the unlit
        // hemisphere is pure black against black space and the planet looks
        // sliced in half rather than round.
        // Kept dim: this sits in front of the city lights, and anything
        // brighter turns the night side into a flat blue wash.
        col += vec3(0.05, 0.09, 0.19) * (1.0 - dayLit);

        float alpha = rim * (dayLit * 0.50 + twilight * 0.42 + 0.14) * uStrength;

        gl_FragColor = vec4(col, alpha);

        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true,
    blending: THREE.AdditiveBlending,
    side: THREE.BackSide,
    depthWrite: false,
  });
}

/* -------------------------------------------------------------------------
 * Photographic textures
 *
 * Planet maps are Solar System Scope's (CC BY 4.0, derived from NASA
 * mission imagery), self-hosted in ./textures so they share the app's origin
 * and cache policy. Loaded as an upgrade over the procedural placeholders,
 * exactly like Earth's: the scene is usable at once, and a missing file
 * degrades to the procedural look rather than a black sphere.
 * ---------------------------------------------------------------------- */
const TEXTURE_BASE = 'textures/';
const photoLoader = new THREE.TextureLoader();

function loadPhoto(file, onLoad, { color = true } = {}) {
  photoLoader.load(
    TEXTURE_BASE + file,
    (tex) => {
      tex.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
      onLoad(tex);
    },
    undefined,
    () => console.warn(`[solar] texture unavailable, keeping placeholder: ${file}`)
  );
}

/** Swap a uniform's texture, freeing the placeholder it replaces. */
function swapUniformTexture(material, name, tex) {
  const old = material.uniforms[name].value;
  material.uniforms[name].value = tex;
  if (old && old !== tex && old.dispose) old.dispose();
}

/* -------------------------------------------------------------------------
 * Body shading (every planet but Earth, and every moon)
 *
 * One key light, and nothing else, is what gives the scene its cinematic
 * look — so rather than three's lights plus a standard material (which mixes
 * in ambient and point-light falloff we do not want), each body computes its
 * lighting from the Sun's position directly:
 *
 *   - Lambert blended with Lommel-Seeliger for airless rock. Pure Lambert
 *     makes the Moon and Mercury look like plaster balls; regolith scatters
 *     light back toward the source and keeps the disc bright almost to the
 *     limb, with a sharp terminator.
 *   - Relief from the photograph's own luminance (screen-space derivatives),
 *     so craters and canyons catch the low sun near the terminator.
 *   - Limb darkening and a lit atmospheric rim on the gas giants.
 *   - Ring shadows cast onto the planet, computed analytically: from each
 *     fragment, cast a ray to the Sun, intersect the ring plane, and sample
 *     the ring's own opacity at that radius.
 *   - A faint cold rim on the night side ("space bounce") so the dark
 *     hemisphere keeps a silhouette instead of vanishing into the sky.
 * ---------------------------------------------------------------------- */
function buildBodyMaterial({ map, bump = 0, lunar = 0, gain = 1, gas = false, rimColor = 0xffffff, rimStrength = 0 }) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap:          { value: map },
      uSunPos:       { value: new THREE.Vector3(0, 0, 0) },
      uSunColor:     { value: SUN_COLOR },
      uGain:         { value: gain },
      uBump:         { value: bump },
      uLunar:        { value: lunar },
      uGas:          { value: gas ? 1 : 0 },
      uRimColor:     { value: new THREE.Color(rimColor) },
      uRimStrength:  { value: rimStrength },
      uCenter:       { value: new THREE.Vector3() },
      uRadius:       { value: 1 },
      // Ring shadow (Saturn, Uranus). uRingMap stays null on ringless bodies.
      uRingMap:      { value: null },
      uRingNormal:   { value: new THREE.Vector3(0, 1, 0) },
      uRingInner:    { value: 0 },
      uRingOuter:    { value: 0 },
      uRingOpacity:  { value: 0 },
    },
    // dFdx/dFdy for the relief term (core in WebGL2; an extension in WebGL1).
    extensions: { derivatives: true },
    vertexShader: WORLD_SPACE_VERT,
    fragmentShader: /* glsl */`
      uniform sampler2D uMap;
      uniform vec3 uSunPos;
      uniform vec3 uSunColor;
      uniform float uGain;
      uniform float uBump;
      uniform float uLunar;
      uniform float uGas;
      uniform vec3 uRimColor;
      uniform float uRimStrength;
      uniform vec3 uCenter;
      uniform float uRadius;
      uniform sampler2D uRingMap;
      uniform vec3 uRingNormal;
      uniform float uRingInner;
      uniform float uRingOuter;
      uniform float uRingOpacity;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vec3 albedo = texture2D(uMap, vUv).rgb;
        vec3 Ng = normalize(vWorldNormal);
        vec3 N = Ng;

        // Relief from the albedo itself (Mikkelsen's surface-gradient bump).
        // Height is in units of the planet's radius so it reads the same in
        // both scale modes.
        if (uBump > 0.0) {
          float h = dot(albedo, vec3(0.299, 0.587, 0.114));
          vec3 dpdx = dFdx(vWorldPos);
          vec3 dpdy = dFdy(vWorldPos);
          float scale = uBump * uRadius * 0.012;
          float dhx = dFdx(h) * scale;
          float dhy = dFdy(h) * scale;
          vec3 r1 = cross(dpdy, Ng);
          vec3 r2 = cross(Ng, dpdx);
          float det = dot(dpdx, r1);
          vec3 grad = sign(det) * (dhx * r1 + dhy * r2);
          N = normalize(abs(det) * Ng - grad);
        }

        vec3 L = normalize(uSunPos - vWorldPos);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float ndl = dot(N, L);
        float ndlGeo = dot(Ng, L);
        float ndv = max(dot(Ng, V), 0.0);

        // Diffuse. Lommel-Seeliger (mu0 / (mu0 + mu)) is normalised so a
        // face-on fragment matches Lambert, then blended in for rocky bodies.
        float lambert = max(ndl, 0.0);
        float ls = 2.0 * lambert / (lambert + ndv + 1e-3);
        // Capped: right at the limb ls tends toward 2, which reads as a halo.
        float diffuse = mix(lambert, min(ls, 1.5) * 0.9, uLunar);

        // Penumbral terminator: the Sun is a disc, not a point, so the shadow
        // edge has a few degrees of softness — tighter on airless bodies.
        float soft = mix(0.035, 0.015, uLunar);
        diffuse *= smoothstep(-soft, soft, ndlGeo);

        // Gas giants: no hard surface, so the limb darkens as the line of
        // sight grazes through ever more haze.
        float limb = mix(1.0, 0.55 + 0.45 * pow(ndv, 0.45), uGas);

        // Ring shadow.
        float ringShadow = 0.0;
        if (uRingOpacity > 0.0) {
          float denom = dot(L, uRingNormal);
          if (abs(denom) > 1e-4) {
            float t = dot(uCenter - vWorldPos, uRingNormal) / denom;
            if (t > 0.0) {
              float r = length(vWorldPos + L * t - uCenter) / uRadius;
              float u = (r - uRingInner) / (uRingOuter - uRingInner);
              if (u > 0.0 && u < 1.0) {
                ringShadow = texture2D(uRingMap, vec2(u, 0.5)).a * uRingOpacity;
              }
            }
          }
        }

        vec3 col = albedo * uSunColor * diffuse * limb * uGain * (1.0 - ringShadow * 0.85);

        // Lit atmospheric rim: haze at the limb scatters sunlight toward us.
        float rim = pow(1.0 - ndv, 3.0);
        col += uRimColor * rim * smoothstep(-0.15, 0.45, ndlGeo) * uRimStrength * uGain;

        // Space bounce: a whisper of cold light on the night limb.
        col += vec3(0.010, 0.016, 0.030) * pow(1.0 - ndv, 2.0) * (1.0 - smoothstep(-0.2, 0.1, ndlGeo));

        gl_FragColor = vec4(col, 1.0);

        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

/**
 * Lit ring material.
 *
 * Rings are a slab of ice particles, so they behave nothing like a surface:
 *   - the lit face back-scatters (bright when the Sun is behind the camera);
 *   - the unlit face glows only by light diffusing THROUGH the thin parts,
 *     so dense rings go dark and gaps shine when backlit;
 *   - the planet casts a shadow across them, found with a ray-sphere test
 *     from each ring fragment toward the Sun.
 */
function buildRingMaterial(map, opacity, gain) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap:      { value: map },
      uOpacity:  { value: opacity },
      uGain:     { value: gain },
      uSunPos:   { value: new THREE.Vector3(0, 0, 0) },
      uSunColor: { value: SUN_COLOR },
      uCenter:   { value: new THREE.Vector3() },
      uRadius:   { value: 1 },
      uTint:     { value: new THREE.Color(1, 1, 1) },
    },
    vertexShader: WORLD_SPACE_VERT,
    fragmentShader: /* glsl */`
      uniform sampler2D uMap;
      uniform float uOpacity;
      uniform float uGain;
      uniform vec3 uSunPos;
      uniform vec3 uSunColor;
      uniform vec3 uCenter;
      uniform float uRadius;
      uniform vec3 uTint;
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vec4 tex = texture2D(uMap, vec2(vUv.x, 0.5));
        float a = tex.a * uOpacity;
        if (a < 0.004) discard;

        vec3 Nr = normalize(vWorldNormal);
        vec3 L = normalize(uSunPos - vWorldPos);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float sl = dot(Nr, L);
        float sv = dot(Nr, V);

        // Planet shadow: does the ray toward the Sun pass through the globe?
        vec3 oc = vWorldPos - uCenter;
        float b = dot(oc, L);
        float perp = sqrt(max(dot(oc, oc) - b * b, 0.0));
        float shadow = b < 0.0 ? 1.0 - smoothstep(uRadius * 0.97, uRadius * 1.03, perp) : 0.0;

        // Same side as the Sun: reflected light. Opposite side: transmitted,
        // strongest where the ring is thin.
        float sameSide = step(0.0, sl * sv);
        float lit = mix((1.0 - a) * 1.4 + 0.08, 1.0, sameSide);
        // A slab lit at a grazing angle is still bright; it does not fall off
        // like a cosine surface would.
        lit *= 0.35 + 0.65 * sqrt(abs(sl));

        // Phase: particles back-scatter, so the ring brightens as the
        // Sun-object-camera angle closes (the "opposition surge").
        float phase = 0.85 + 0.35 * pow(max(dot(L, V), 0.0), 4.0);

        vec3 col = tex.rgb * uTint * uSunColor * lit * phase * uGain * 3.4 * (1.0 - shadow * 0.96);
        gl_FragColor = vec4(col, a);

        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
}

/** Translucent circular orbit path drawn in the ecliptic plane. */
/**
 * Unit circle (radius 1) in the ecliptic plane. The caller sets
 * `.scale.set(r, 1, r)` to place it at an actual orbital radius, which lets
 * True Scale toggle the radius later with no geometry rebuild.
 */
function buildOrbitLine() {
  const segments = 256;
  const pts = [];
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a), 0, Math.sin(a)));
  }
  const geo = new THREE.BufferGeometry().setFromPoints(pts);
  const mat = new THREE.LineBasicMaterial({
    color: 0x6c8fd6, transparent: true, opacity: 0.22, depthWrite: false,
  });
  return new THREE.Line(geo, mat);
}

const bodies = [];   // flat registry: { id, name, mesh, anchor, data, ... }
const orbitLines = [];
const labelLayer = document.getElementById('label-layer');

/** Create a DOM label element tracked in the animation loop. */
function makeLabel(text) {
  const el = document.createElement('div');
  el.className = 'planet-label';
  el.textContent = text;
  labelLayer.appendChild(el);
  return el;
}

function buildPlanet(data) {
  // Pivot at origin — rotating it revolves the planet around the Sun.
  const pivot = new THREE.Object3D();
  // Random starting angle so planets are not artificially aligned at t=0.
  pivot.rotation.y = Math.random() * Math.PI * 2;
  scene.add(pivot);

  // Anchor sits at orbital radius. Its rotation is driven each frame to cancel
  // the pivot's, which leaves everything below it aligned to world axes.
  const anchor = new THREE.Object3D();
  anchor.position.x = data.distance * CONFIG.distanceScale;
  pivot.add(anchor);

  // Axial tilt lives below the counter-rotation, so the spin axis keeps a
  // FIXED direction in space as the planet orbits — that is what produces
  // seasons, and what makes the terminator sweep across the poles over a year.
  // (Putting the tilt directly on the anchor would drag the axis around with
  // the orbit, permanently aiming it at the Sun.)
  //
  // tiltGroup also carries the planet's SIZE: mesh/clouds/atmosphere/rings are
  // all built at fixed proportions relative to a unit sphere, and tiltGroup's
  // own scale is what turns "unit sphere" into "this planet's actual radius".
  // Toggling True Scale then only means changing this one scale value, rather
  // than rebuilding geometry — everything nested under it resizes together
  // and stays correctly proportioned to each other.
  const tiltGroup = new THREE.Object3D();
  tiltGroup.rotation.z = THREE.MathUtils.degToRad(data.tilt);
  tiltGroup.scale.setScalar(data.radius);   // design (visual) size by default
  anchor.add(tiltGroup);
  anchor.rotation.y = -pivot.rotation.y;   // correct before the first frame too

  const isEarth = data.id === 'earth';
  const earthMaps = isEarth ? earthTextureSet() : null;
  const designDistance = data.distance * CONFIG.distanceScale;
  const gain = sunGainAt(designDistance);

  const mesh = new THREE.Mesh(
    // Denser than before: the photographs carry enough detail that a
    // 48-segment silhouette visibly faceted on the larger planets.
    new THREE.SphereGeometry(1, isEarth ? 96 : 80, isEarth ? 96 : 64),
    isEarth
      ? buildEarthMaterial(earthMaps)
      : buildBodyMaterial({
          map: bodyTexture(data.texture),
          bump: data.bump ?? 0,
          lunar: data.lunar ?? 0,
          gas: data.texture.type === 'gas',
          gain,
          rimColor: data.halo?.color ?? 0xffffff,
          rimStrength: (data.halo?.strength ?? 0) * 0.35,
        })
  );
  if (!isEarth && data.photo) {
    loadPhoto(data.photo, (tex) => swapUniformTexture(mesh.material, 'uMap', tex));
  }
  mesh.name = data.name;
  mesh.userData.bodyId = data.id;
  tiltGroup.add(mesh);

  // Cloud deck: its own shell, rotating slightly faster than the surface so
  // weather visibly drifts relative to the ground.
  let clouds = null;
  if (isEarth) {
    clouds = new THREE.Mesh(
      new THREE.SphereGeometry(1.012, 128, 128),
      buildCloudMaterial(earthMaps.clouds)
    );
    tiltGroup.add(clouds);

    // The surface samples the same cloud texture to cast shadows, so both
    // materials share one texture object rather than loading it twice.
    mesh.material.uniforms.uCloudMap.value = clouds.material.uniforms.uCloudMap.value;
    mesh.material.uniforms.uCloudShadow.value = 0.32;

    // Photographic maps replace the placeholders as soon as they download.
    upgradeEarthTextures(mesh.material, clouds.material);
  }

  // Optional atmosphere shell (Earth).
  if (data.atmosphere) {
    const atmo = new THREE.Mesh(
      new THREE.SphereGeometry(1.022, 48, 48),
      buildAtmosphereMaterial(data.atmosphere.color)
    );
    tiltGroup.add(atmo);
  }

  // Thinner haze halos for the other atmosphered planets. Same shader as
  // Earth's, at lower strength, each with its own twilight colour.
  if (data.halo) {
    const halo = new THREE.Mesh(
      new THREE.SphereGeometry(data.halo.scale, 48, 48),
      buildAtmosphereMaterial(data.halo.color, {
        twilight: data.halo.twilight, strength: data.halo.strength,
      })
    );
    tiltGroup.add(halo);
  }

  // Ring system (Saturn, Uranus). Radii are already expressed relative to the
  // unit sphere (e.g. Saturn's 1.35-2.5), so no data.radius multiply here —
  // tiltGroup's scale applies it along with everything else.
  let ringMesh = null;
  if (data.rings) {
    const inner = data.rings.inner;
    const outer = data.rings.outer;
    const geo = new THREE.RingGeometry(inner, outer, 180, 4);

    // Remap UVs so the ring texture runs radially (u = normalized radius).
    const pos = geo.attributes.position;
    const uv = geo.attributes.uv;
    const v3 = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v3.fromBufferAttribute(pos, i);
      const t = (v3.length() - inner) / (outer - inner);
      uv.setXY(i, t, 1);
    }

    // Procedural ring first (opacity baked into its alpha), photograph after.
    const tex = toTexture(ringTexture(data.rings.color, data.rings.opacity), renderer);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    const ring = new THREE.Mesh(geo, buildRingMaterial(tex, 1, gain));
    ring.rotation.x = Math.PI / 2;   // lie in the planet's equatorial plane
    tiltGroup.add(ring);             // so the rings inherit the fixed axial tilt
    ringMesh = ring;

    // The planet samples the same texture to receive the rings' shadow.
    const pu = mesh.material.uniforms;
    pu.uRingMap.value = tex;
    pu.uRingInner.value = inner;
    pu.uRingOuter.value = outer;
    pu.uRingOpacity.value = 1;

    if (data.rings.photo) {
      loadPhoto(data.rings.photo, (photo) => {
        photo.wrapS = THREE.ClampToEdgeWrapping;
        ring.material.uniforms.uOpacity.value = data.rings.opacity;
        pu.uRingOpacity.value = data.rings.opacity;
        pu.uRingMap.value = photo;
        swapUniformTexture(ring.material, 'uMap', photo);
      });
    }
  }

  // Moons orbit the anchor, i.e. roughly in the ecliptic rather than the
  // planet's equator — close enough for the Moon, whose orbit sits ~5 degrees
  // off the ecliptic, not off Earth's equator.
  //
  // Built the same "unit geometry + scale" way as the planet: mMesh.scale and
  // mMesh.position.x are set below to their design values, then reset by
  // applyScaleMode() whenever True Scale is toggled.
  const moons = [];
  if (data.moons) {
    for (const m of data.moons) {
      const mPivot = new THREE.Object3D();
      mPivot.rotation.y = Math.random() * Math.PI * 2;
      anchor.add(mPivot);
      // Airless rock: strong Lommel-Seeliger and relief. Small moons get a
      // procedural grey regolith; the Moon a photograph once it arrives.
      const grey = '#' + new THREE.Color(m.color).getHexString();
      const mMat = buildBodyMaterial({
        map: bodyTexture({ type: 'rocky', base: grey, dark: '#4a4440', light: '#cfc8c0', craters: 70 }),
        bump: 1.0, lunar: 0.7, gain,
      });
      if (m.map) loadPhoto(m.map, (tex) => swapUniformTexture(mMat, 'uMap', tex));
      const mMesh = new THREE.Mesh(
        new THREE.SphereGeometry(1, m.map ? 64 : 32, m.map ? 48 : 24),
        mMat
      );
      mMesh.scale.setScalar(m.radius);
      mMesh.position.x = m.distance;
      mPivot.add(mMesh);
      moons.push({
        pivot: mPivot, mesh: mMesh, orbitDays: m.orbitDays,
        designRadius: m.radius, designDistance: m.distance,
        realRadius: realRadiusUnits(m.diameterKm), realDistance: realDistanceUnits(m.distanceKm),
        name: m.name, label: makeLabel(m.name),
      });
    }
  }

  // Unit circle scaled to the design (visual) orbital radius; applyScaleMode
  // rescales it in place when True Scale is toggled.
  const orbit = buildOrbitLine();
  orbit.scale.set(designDistance, 1, designDistance);
  scene.add(orbit);
  orbitLines.push(orbit);

  const body = {
    id: data.id,
    name: data.name,
    data,
    pivot, anchor, tiltGroup, mesh, clouds, moons, ring: ringMesh, orbitLine: orbit,
    radius: data.radius,
    designRadius: data.radius,
    designDistance,
    realRadius: realRadiusUnits(data.diameterKm),
    realDistance: realDistanceUnits(data.distanceKm),
    label: makeLabel(data.name),
    color: data.color,
    info: data.info,
  };
  bodies.push(body);
  return body;
}

PLANET_DATA.forEach(buildPlanet);

// Register the Sun in the same body registry so focus/labels treat it uniformly.
const sunBody = {
  id: 'sun', name: 'Sun', mesh: sun.core, anchor: sun.group,
  // The Sun's size is what True Scale is pegged to (see KM_PER_UNIT), so it
  // is identical in both modes — design and real collapse to the same value.
  radius: SUN_RADIUS, designRadius: SUN_RADIUS, realRadius: SUN_RADIUS,
  label: makeLabel('Sun'),
  color: 0xffb347, info: SUN_INFO, moons: [],
};
bodies.push(sunBody);

/** Fast id -> body lookup for UI handlers. */
const bodyById = new Map(bodies.map((b) => [b.id, b]));

// Outermost orbit in each mode (always Neptune, but computed rather than
// assumed in case the data above ever changes) — used to frame the overview
// camera and to size the camera's far/max-zoom range for True Scale.
const maxDesignOrbit = Math.max(...bodies.filter((b) => b.id !== 'sun').map((b) => b.designDistance));
const maxRealOrbit = Math.max(...bodies.filter((b) => b.id !== 'sun').map((b) => b.realDistance));
function orbitExtent(real) { return real ? maxRealOrbit : maxDesignOrbit; }

/**
 * Overview camera position for a given mode, keeping the same elevation
 * angle as the original hand-tuned {x:0,y:155,z:300} (derived once below and
 * reused so both modes frame the system the same way, just at different
 * absolute distances).
 */
const OVERVIEW_Y_RATIO = 155 / Math.hypot(155, 300);
const OVERVIEW_Z_RATIO = 300 / Math.hypot(155, 300);
function computeOverviewCamera(real) {
  const dist = orbitExtent(real) * 1.22;   // margin so Neptune's orbit isn't edge-to-edge
  return { x: 0, y: dist * OVERVIEW_Y_RATIO, z: dist * OVERVIEW_Z_RATIO };
}

/* ========================================================================== */
/*  CAMERA DIRECTOR                                                           */
/*  Handles: overview <-> planet focus transitions, and orbiting a target     */
/*  that is itself moving through space.                                      */
/* ========================================================================== */

// Scratch vectors — camera framing runs per click, but allocating Vector3s
// inside the follow path would churn garbage every frame.
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();

const CameraDirector = {
  mode: 'free',              // 'free' | 'transition' | 'follow'
  target: null,              // body being followed
  desiredPos: new THREE.Vector3(),
  desiredLook: new THREE.Vector3(),
  followOffset: new THREE.Vector3(),
  prevTargetPos: new THREE.Vector3(),
  _tmp: new THREE.Vector3(),

  /** World-space position of a body (planets sit inside rotating pivots). */
  worldPos(body, out = new THREE.Vector3()) {
    return body.mesh.getWorldPosition(out);
  },

  /** Begin a smooth flight to a body, then lock into follow mode. */
  focus(body) {
    this.target = body;
    this.mode = 'transition';
    const p = this.worldPos(body);
    this.prevTargetPos.copy(p);

    // The 9-unit floor exists so the camera does not sit inside a tiny visual
    // planet — but a real-scale Mercury has radius ~0.05, and that floor
    // would then hold the camera 9 units away, making "focus" look identical
    // to "not focused". Use a much smaller floor when True Scale is active.
    const minFloor = state.realScale ? 0.06 : CONFIG.focusMinDistance;
    const dist = Math.max(body.radius * CONFIG.focusDistanceFactor, minFloor);
    const dir = this._tmp;

    if (body.id === 'sun') {
      // Nothing to frame against — keep the current approach side.
      dir.copy(camera.position).sub(p);
      if (dir.lengthSq() < 1e-6) dir.set(0, 0.4, 1);
      dir.normalize();
      dir.y = Math.max(dir.y, 0.22);
      dir.normalize();
    } else {
      // Frame the terminator. Viewing a planet straight down the sun line
      // shows a flat, fully-lit disc; approaching ~70 degrees off it puts the
      // day side, the dawn/dusk band and the night side all in shot at once.
      const toSun = _v1.copy(p).negate().normalize();
      const up = _v2.set(0, 1, 0);
      const side = _v3.crossVectors(up, toSun);
      if (side.lengthSq() < 1e-6) side.set(1, 0, 0);   // planet directly overhead
      side.normalize();

      // Keep the camera on whichever side it is already closest to, so the
      // flight in never swings all the way around the planet.
      if (side.dot(_v4.copy(camera.position).sub(p)) < 0) side.negate();

      dir.copy(side).multiplyScalar(0.88)
         .addScaledVector(toSun, 0.34)     // lean slightly into the lit face
         .addScaledVector(up, 0.30)        // three-quarter elevation
         .normalize();
    }

    this.followOffset.copy(dir).multiplyScalar(dist);
    const zoomFloor = state.realScale ? 0.02 : 2;
    controls.minDistance = Math.max(body.radius * 1.5, zoomFloor);
    controls.maxDistance = Math.max(body.radius * 60, 200);
  },

  /** Fly back out to the wide solar-system view. */
  overview() {
    this.target = null;
    this.mode = 'transition-out';
    const p = computeOverviewCamera(state.realScale);
    this.desiredPos.set(p.x, p.y, p.z);
    this.desiredLook.set(0, 0, 0);
    controls.minDistance = 3;
    controls.maxDistance = state.realScale ? maxRealOrbit * 10 : 1400;
  },

  update(dt) {
    // Exponential smoothing — frame-rate independent via the dt exponent.
    const k = 1 - Math.exp(-CONFIG.transitionSpeed * dt);

    if (this.mode === 'transition' && this.target) {
      // Ride along with the target first, then ease in relative to it.
      // Lerping straight at a moving point leaves the camera trailing it by
      // speed / transitionSpeed — harmless at design scale, but in True Scale
      // a planet covers hundreds of units per second, the camera never got
      // within the hand-over threshold, and the fly-in kept overriding every
      // drag the user made.
      const p = this.worldPos(this.target);
      const delta = this._tmp.copy(p).sub(this.prevTargetPos);
      camera.position.add(delta);
      controls.target.add(delta);
      this.prevTargetPos.copy(p);

      this.desiredPos.copy(p).add(this.followOffset);
      camera.position.lerp(this.desiredPos, k);
      controls.target.lerp(p, k);

      // Close enough? hand over to follow mode so the user regains full orbit
      // control. Threshold is relative to the framing distance, so a tiny
      // True Scale planet does not hand over while still far out.
      const arrive = Math.min(this.target.radius * 0.35 + 0.4, this.followOffset.length() * 0.08);
      if (camera.position.distanceTo(this.desiredPos) < arrive) {
        this.mode = 'follow';
        this.followOffset.copy(camera.position).sub(p);
      }
    } else if (this.mode === 'follow' && this.target) {
      // Translate camera + orbit pivot by the target's per-frame displacement.
      // This lets OrbitControls orbit a body that is itself revolving.
      const p = this.worldPos(this.target);
      const delta = this._tmp.copy(p).sub(this.prevTargetPos);
      camera.position.add(delta);
      controls.target.add(delta);
      this.prevTargetPos.copy(p);
    } else if (this.mode === 'transition-out') {
      camera.position.lerp(this.desiredPos, k);
      controls.target.lerp(this.desiredLook, k);
      // Arrival threshold scales with the flight distance — at True Scale's
      // ~100,000-unit overview distance, a fixed 2.5-unit threshold could
      // take an exponential lerp many extra seconds to close the last gap.
      const arrived = Math.max(this.desiredPos.length() * 0.004, 2.5);
      if (camera.position.distanceTo(this.desiredPos) < arrived) {
        this.mode = 'free';
        controls.target.set(0, 0, 0);
      }
    }
  },
};

/**
 * Switch every body between its stylised "design" size/distance and its
 * real-proportion equivalent (see KM_PER_UNIT above the Sun's radius).
 *
 * Called once at boot (to apply a saved/linked preference) and again each
 * time the True Scale toggle changes. Geometry is never rebuilt here — every
 * planet, moon and orbit line was constructed at a fixed unit size and is
 * simply rescaled/repositioned, so this is cheap enough to run on every
 * toggle click without a hitch.
 */
function applyScaleMode(real) {
  state.realScale = real;

  for (const body of bodies) {
    if (body.id === 'sun') continue;   // pegged — identical in both modes

    const radius = real ? body.realRadius : body.designRadius;
    const distance = real ? body.realDistance : body.designDistance;
    body.radius = radius;
    body.tiltGroup.scale.setScalar(radius);
    body.anchor.position.x = distance;
    body.orbitLine.scale.set(distance, 1, distance);

    for (const m of body.moons) {
      const mr = real ? m.realRadius : m.designRadius;
      const md = real ? m.realDistance : m.designDistance;
      m.mesh.scale.setScalar(mr);
      m.mesh.position.x = md;
    }
  }

  // Neptune's real orbit is ~350x its design distance, so the camera needs a
  // far plane and zoom ceiling to match — otherwise the outer planets are
  // clipped or unreachable. (Left generous in visual mode too: unchanged
  // from the values already tuned before this feature existed.)
  camera.far = real ? maxRealOrbit * 15 : 5000;
  // Real-scale Mercury has radius ~0.05 and the zoom floor is 1.5 radii, so a
  // 0.1 near plane would slice the planet open as you zoom in.
  camera.near = real ? 0.01 : 0.1;
  camera.updateProjectionMatrix();
  controls.maxDistance = real ? maxRealOrbit * 10 : 1400;

  // Reframe: a focused planet needs its follow offset recomputed at the new
  // radius/position (its world position just jumped instantly), and the free
  // overview needs to pull back far enough to fit the now-huge orbits. Both
  // reuse the existing fly-to animation, which turns this into a visible
  // "zoom out to reveal true scale" moment rather than a hard cut.
  if (CameraDirector.target) {
    CameraDirector.focus(CameraDirector.target);
  } else {
    CameraDirector.overview();
  }
}

/* ========================================================================== */
/*  UI                                                                        */
/* ========================================================================== */

const ui = {
  panel:        document.getElementById('panel'),
  panelToggle:  document.getElementById('panel-toggle'),
  targetSelect: document.getElementById('target-select'),
  resetView:    document.getElementById('reset-view'),
  playPause:    document.getElementById('play-pause'),
  speed:        document.getElementById('speed'),
  speedValue:   document.getElementById('speed-value'),
  speedPresets: document.getElementById('speed-presets'),
  simClock:     document.getElementById('sim-clock'),
  toggleOrbits: document.getElementById('toggle-orbits'),
  toggleLabels: document.getElementById('toggle-labels'),
  toggleClouds: document.getElementById('toggle-clouds'),
  toggleStars:  document.getElementById('toggle-stars'),
  toggleBloom:  document.getElementById('toggle-bloom'),
  toggleCinematic: document.getElementById('toggle-cinematic'),
  toggleRealScale: document.getElementById('toggle-realscale'),
  infoCard:     document.getElementById('info-card'),
  infoName:     document.getElementById('info-name'),
  infoSwatch:   document.getElementById('info-swatch'),
  infoDiameter: document.getElementById('info-diameter'),
  infoDistance: document.getElementById('info-distance'),
  infoPeriod:   document.getElementById('info-period'),
  infoDay:      document.getElementById('info-day'),
  infoFact:     document.getElementById('info-fact'),
  infoClose:    document.getElementById('info-close'),
  fps:          document.getElementById('fps'),
  loader:       document.getElementById('loader'),
};

const state = {
  playing: true,
  speed: 1,        // simulated Earth days per real second
  elapsed: 0,      // simulated Earth days since start
  showLabels: true,
  bloom: true,     // with cinematic also off, the composer is skipped entirely
  cinematic: true, // lens flare, grade, vignette, grain
  realScale: false, // true = real relative sizes/distances (see applyScaleMode)
};

// Suppresses saving while boot replays stored settings, so a half-applied
// restore is never written back over the complete one.
let restoring = true;

/** Populate and reveal the floating information card. */
function showInfo(body) {
  const i = body.info;
  ui.infoName.textContent = body.name;
  ui.infoSwatch.style.color = '#' + new THREE.Color(body.color).getHexString();
  ui.infoDiameter.textContent = i.diameter;
  ui.infoDistance.textContent = i.distance;
  ui.infoPeriod.textContent = i.period;
  ui.infoDay.textContent = i.day;
  ui.infoFact.textContent = i.fact;
  ui.infoCard.classList.remove('hidden');
}

function hideInfo() {
  ui.infoCard.classList.add('hidden');
}

/** Single entry point for changing camera target (dropdown, click, reset). */
function selectTarget(id) {
  if (id === 'free' || !bodyById.has(id)) {
    CameraDirector.overview();
    hideInfo();
    ui.targetSelect.value = 'free';
    return;
  }
  const body = bodyById.get(id);
  CameraDirector.focus(body);
  showInfo(body);
  ui.targetSelect.value = id;
  // Single choke point for target changes — the dropdown, 3D clicks, the reset
  // button and the keyboard shortcut all land here, and assigning
  // targetSelect.value above fires no 'change' event of its own.
  saveSettings();
}

ui.targetSelect.addEventListener('change', (e) => selectTarget(e.target.value));
ui.resetView.addEventListener('click', () => selectTarget('free'));
ui.infoClose.addEventListener('click', hideInfo);

ui.playPause.addEventListener('click', () => {
  state.playing = !state.playing;
  ui.playPause.textContent = state.playing ? '❚❚ Pause' : '▶ Play';
});

/**
 * Slider <-> speed mapping, in simulated Earth days per real second.
 *
 * Three linear segments instead of one curve, so each order of magnitude
 * gets its own dedicated span of the track rather than being crushed into a
 * few pixels at one end:
 *   v  0 -  4  (40%)  ->  0 to      1 day/s    hour/day-level control
 *   v  4 -  7  (30%)  ->  1 to  30.44 days/s    day/week/month control
 *   v  7 - 10  (30%)  -> 30.44 to 730.512 d/s     month/year control, up to 2 yr/s
 * A single curve (e.g. cubic) does give fine control near zero in principle,
 * but on a fixed-width track the pixel range devoted to the hour/day band
 * ends up tiny; splitting the domain keeps that band easy to land on with
 * the mouse, not just mathematically fine-grained.
 */
const SPEED_SEGMENTS = [
  { v: 0, days: 0 },
  { v: 4, days: 1 },
  { v: 7, days: 365.256 / 12 },
  { v: 10, days: CONFIG.maxYears * 365.256 },
];

function sliderToSpeed(v) {
  v = THREE.MathUtils.clamp(v, 0, 10);
  for (let i = 1; i < SPEED_SEGMENTS.length; i++) {
    const a = SPEED_SEGMENTS[i - 1], b = SPEED_SEGMENTS[i];
    if (v <= b.v) {
      const t = (v - a.v) / (b.v - a.v);
      return a.days + t * (b.days - a.days);
    }
  }
  return SPEED_SEGMENTS[SPEED_SEGMENTS.length - 1].days;
}

/** Inverse of sliderToSpeed — used to park the handle under a preset chip. */
function speedToSlider(days) {
  days = THREE.MathUtils.clamp(days, 0, SPEED_SEGMENTS[SPEED_SEGMENTS.length - 1].days);
  for (let i = 1; i < SPEED_SEGMENTS.length; i++) {
    const a = SPEED_SEGMENTS[i - 1], b = SPEED_SEGMENTS[i];
    if (days <= b.days) {
      const t = (days - a.days) / (b.days - a.days);
      return a.v + t * (b.v - a.v);
    }
  }
  return SPEED_SEGMENTS[SPEED_SEGMENTS.length - 1].v;
}

/** Human-readable simulation rate, e.g. "1.0 day/s" or "18 min/s". */
function formatRate(daysPerSecond) {
  if (daysPerSecond === 0) return 'paused';
  if (daysPerSecond >= 365.256) return (daysPerSecond / 365.256).toFixed(1) + ' yr/s';
  if (daysPerSecond >= 1) return daysPerSecond.toFixed(daysPerSecond < 10 ? 1 : 0) + ' d/s';
  const hours = daysPerSecond * 24;
  if (hours >= 1) return hours.toFixed(1) + ' h/s';
  return (hours * 60).toFixed(0) + ' min/s';
}

// Highlight a preset chip only when the slider sits within rounding error of
// its exact value — avoids a chip looking "active" while the user is still
// dragging past it.
function syncPresetHighlight() {
  const chips = ui.speedPresets.querySelectorAll('.chip');
  for (const chip of chips) {
    const target = parseFloat(chip.dataset.speed);
    chip.classList.toggle('active', Math.abs(state.speed - target) / Math.max(target, 1e-6) < 0.01);
  }
}

function syncSpeedFill() {
  const v = parseFloat(ui.speed.value);
  ui.speed.style.setProperty('--fill', (v / 10) * 100 + '%');
  ui.speedValue.textContent = formatRate(state.speed);
  ui.speedValue.title = `${state.speed.toLocaleString(undefined, { maximumFractionDigits: 2 })} simulated Earth days per real second`;
  syncPresetHighlight();
}
ui.speed.addEventListener('input', () => {
  state.speed = sliderToSpeed(parseFloat(ui.speed.value));
  syncSpeedFill();
});
state.speed = sliderToSpeed(parseFloat(ui.speed.value));
syncSpeedFill();

// Quick-select chips: jump straight to a named rate (1 hour/s, 1 day/s, ...)
// instead of hunting for it by dragging the slider.
ui.speedPresets.addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  const days = parseFloat(chip.dataset.speed);
  state.speed = days;
  ui.speed.value = String(speedToSlider(days));
  syncSpeedFill();
});

ui.toggleOrbits.addEventListener('change', (e) => {
  orbitLines.forEach((l) => (l.visible = e.target.checked));
});
ui.toggleLabels.addEventListener('change', (e) => {
  state.showLabels = e.target.checked;
  labelLayer.classList.toggle('hidden', !e.target.checked);
});
ui.toggleStars.addEventListener('change', (e) => {
  starfield.visible = e.target.checked;
  milkyWay.wanted = e.target.checked;
  milkyWay.sync();
});
ui.toggleBloom.addEventListener('change', (e) => {
  state.bloom = e.target.checked;
});
ui.toggleCinematic.addEventListener('change', (e) => {
  state.cinematic = e.target.checked;
});
ui.toggleRealScale.addEventListener('change', (e) => {
  applyScaleMode(e.target.checked);
});
// Hides the separate cloud shell only. Polar ice and snow are painted into
// the surface map itself, so those stay put.
ui.toggleClouds.addEventListener('change', (e) => {
  for (const b of bodies) {
    if (!b.clouds) continue;
    b.clouds.visible = e.target.checked;
    // Hiding the deck has to drop its shadows too, or the ground keeps
    // darkening under clouds that are no longer drawn.
    b.mesh.material.uniforms.uCloudShadow.value = e.target.checked ? 0.32 : 0.0;
  }
});
ui.panelToggle.addEventListener('click', () => {
  const collapsed = ui.panel.classList.toggle('collapsed');
  ui.panelToggle.textContent = collapsed ? '+' : '–';
});

/* ---- Keyboard shortcuts ---------------------------------------------- */
window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.code === 'Space') { e.preventDefault(); ui.playPause.click(); }
  if (e.key.toLowerCase() === 'r') selectTarget('free');
  if (e.key.toLowerCase() === 'o') { ui.toggleOrbits.checked = !ui.toggleOrbits.checked; ui.toggleOrbits.dispatchEvent(new Event('change')); }
  if (e.key.toLowerCase() === 'l') { ui.toggleLabels.checked = !ui.toggleLabels.checked; ui.toggleLabels.dispatchEvent(new Event('change')); }
  if (e.key.toLowerCase() === 'c') { ui.toggleClouds.checked = !ui.toggleClouds.checked; ui.toggleClouds.dispatchEvent(new Event('change')); }
});

/* ---- Click / tap picking --------------------------------------------- */
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
const pickables = bodies.map((b) => b.mesh);
let pointerDownPos = null;

renderer.domElement.addEventListener('pointerdown', (e) => {
  pointerDownPos = { x: e.clientX, y: e.clientY };
});

renderer.domElement.addEventListener('pointerup', (e) => {
  // Ignore drags — only treat near-stationary pointer events as clicks.
  if (!pointerDownPos) return;
  const moved = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
  pointerDownPos = null;
  if (moved > 5) return;

  pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
  pointer.y = -(e.clientY / window.innerHeight) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  const hits = raycaster.intersectObjects(pickables, false);
  if (hits.length) {
    const id = hits[0].object.userData.bodyId;
    if (id) selectTarget(id);
  }
});

// Cursor affordance on hover.
let hoverRaf = 0;
renderer.domElement.addEventListener('pointermove', (e) => {
  if (hoverRaf) return;                       // throttle to one test per frame
  hoverRaf = requestAnimationFrame(() => {
    hoverRaf = 0;
    pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
    pointer.y = -(e.clientY / window.innerHeight) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    renderer.domElement.style.cursor =
      raycaster.intersectObjects(pickables, false).length ? 'pointer' : 'grab';
  });
});

/* ========================================================================== */
/*  POST-PROCESSING                                                           */
/* ========================================================================== */

/*
 * Bloom is what sells the Sun as a light source rather than a bright ball:
 * the photosphere shader writes values well above 1.0, and bloom is what
 * turns that headroom into glare that spills over everything in front of it.
 *
 * Note on tone mapping: three skips a material's tonemapping chunk when it
 * renders into an offscreen target, so with the composer active the mapping
 * happens exactly once, in OutputPass, rather than twice.
 */
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));

const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(window.innerWidth, window.innerHeight),
  0.9,    // strength
  0.7,    // radius — wide, soft glare reads as lens scatter, not a halo
  1.05    // threshold — sits above the Sun's cooler lanes, so only the hot
          // cell cores and fissures bleed; planets stay crisp either way
);
composer.addPass(bloomPass);
composer.addPass(new OutputPass());

/*
 * Cinematic lens pass. Runs AFTER OutputPass, i.e. on the tone-mapped,
 * display-encoded image, because everything it does is a property of the
 * camera and the grade rather than of the scene's light:
 *
 *   - lens flare: an anamorphic horizontal streak through the Sun plus a
 *     chain of coloured ghosts mirrored through the frame centre, faded by
 *     how much of the Sun is actually visible (see updateSunFlare);
 *   - radial chromatic aberration, strongest at the frame edges;
 *   - a split-tone grade (cool shadows, warm highlights) with a gentle
 *     S-curve, the look audiences read as "film";
 *   - vignette and fine animated grain, which also hides banding in the
 *     deep blacks of the night sides.
 */
const CinematicShader = {
  uniforms: {
    tDiffuse:    { value: null },
    uTime:       { value: 0 },
    uAspect:     { value: 1 },
    uResolution: { value: new THREE.Vector2(1, 1) },
    uSunUv:      { value: new THREE.Vector2(0.5, 0.5) },
    uFlare:      { value: 0 },
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uAspect;
    uniform vec2 uResolution;
    uniform vec2 uSunUv;
    uniform float uFlare;
    varying vec2 vUv;

    float hash12(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    // One soft disc ghost, aspect-corrected so it stays round.
    vec3 ghost(vec2 uv, vec2 c, float size, vec3 tint) {
      vec2 d = uv - c; d.x *= uAspect;
      float r = length(d);
      float disc = smoothstep(size, size * 0.55, r);
      float edge = smoothstep(size * 0.75, size, r) * disc;   // brighter rim
      return tint * (disc * 0.55 + edge * 0.9);
    }

    void main() {
      vec2 uv = vUv;
      vec2 dc = uv - 0.5;

      // Radial chromatic aberration.
      float ca = 0.0035 * dot(dc, dc) * 4.0;
      vec3 col;
      col.r = texture2D(tDiffuse, uv - dc * ca).r;
      col.g = texture2D(tDiffuse, uv).g;
      col.b = texture2D(tDiffuse, uv + dc * ca).b;

      // Lens flare.
      if (uFlare > 0.002) {
        vec2 p = uv - uSunUv; p.x *= uAspect;
        // Anamorphic streak: very thin vertically, long horizontally.
        float streak = exp(-abs(p.y) * 140.0) * exp(-abs(p.x) * 1.8);
        float core = exp(-length(p) * 9.0);
        vec3 flare = vec3(0.55, 0.72, 1.0) * streak * 0.55 + vec3(1.0, 0.85, 0.6) * core * 0.35;

        // Ghosts lie on the line from the Sun through the frame centre.
        vec2 axis = vec2(0.5) - uSunUv;
        flare += ghost(uv, uSunUv + axis * 0.55, 0.030, vec3(0.30, 0.55, 0.45)) * 0.25;
        flare += ghost(uv, uSunUv + axis * 1.25, 0.065, vec3(0.45, 0.30, 0.70)) * 0.16;
        flare += ghost(uv, uSunUv + axis * 1.55, 0.018, vec3(0.90, 0.60, 0.30)) * 0.35;
        flare += ghost(uv, uSunUv + axis * 2.10, 0.110, vec3(0.25, 0.45, 0.80)) * 0.09;

        // Faint halo ring centred on the Sun.
        float hr = length(p);
        flare += vec3(0.8, 0.6, 1.0) * smoothstep(0.03, 0.0, abs(hr - 0.42)) * 0.022;

        col += flare * uFlare;
      }

      // Split-tone grade: shadows lean teal, highlights lean warm.
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col += vec3(-0.010, 0.004, 0.018) * (1.0 - smoothstep(0.0, 0.35, l));
      col *= mix(vec3(1.0), vec3(1.04, 1.0, 0.95), smoothstep(0.45, 1.0, l));
      // Mild S-curve for contrast.
      vec3 c = clamp(col, 0.0, 1.0);
      col = mix(col, c * c * (3.0 - 2.0 * c), 0.18);

      // Vignette.
      vec2 vd = dc; vd.x *= mix(1.0, uAspect, 0.5);
      float vig = smoothstep(0.95, 0.30, length(vd));
      col *= mix(0.62, 1.0, vig);

      // Film grain, weighted to the shadows where film shows it most.
      float n = hash12(uv * uResolution + fract(uTime * 7.31) * 911.0) - 0.5;
      col += n * 0.028 * (1.0 - l * 0.7);

      gl_FragColor = vec4(max(col, 0.0), 1.0);
    }`,
};
const cinematicPass = new ShaderPass(CinematicShader);
composer.addPass(cinematicPass);

/*
 * Flare visibility. The flare is a lens effect, so it must disappear when
 * anything blocks the Sun — otherwise it shines straight through a planet.
 * Each body is tested as a sphere against the camera-to-Sun ray; partial
 * cover is estimated from how far the ray passes inside the silhouette,
 * relative to the Sun's own projected size at that depth.
 */
const _sunNdc = new THREE.Vector3();
const _camToSun = new THREE.Vector3();
const _bodyPos = new THREE.Vector3();
let flareLevel = 0;

function sunVisibility() {
  _camToSun.copy(camera.position).negate();          // Sun is at the origin
  const dSun = _camToSun.length();
  if (dSun < SUN_RADIUS * 1.05) return 0;
  _camToSun.divideScalar(dSun);

  let vis = 1;
  const test = (pos, r) => {
    _bodyPos.copy(pos).sub(camera.position);
    const t = _bodyPos.dot(_camToSun);
    if (t <= 0 || t >= dSun) return;
    const perp = Math.sqrt(Math.max(_bodyPos.lengthSq() - t * t, 0));
    const sunR = SUN_RADIUS * (t / dSun);             // Sun's radius at depth t
    const cover = 1 - THREE.MathUtils.smoothstep(perp, r - sunR, r + sunR);
    vis *= 1 - cover;
  };
  for (const b of bodies) {
    if (b.id === 'sun') continue;
    b.mesh.getWorldPosition(_v1);
    test(_v1, b.radius);
    for (const m of b.moons) {
      m.mesh.getWorldPosition(_v1);
      test(_v1, m.mesh.scale.x);
    }
  }
  return vis;
}

function updateSunFlare(dt) {
  _sunNdc.set(0, 0, 0).project(camera);
  let target = 0;
  if (_sunNdc.z > -1 && _sunNdc.z < 1) {
    // Fade out as the Sun leaves the frame instead of popping.
    const edge = Math.max(Math.abs(_sunNdc.x), Math.abs(_sunNdc.y));
    const onScreen = 1 - THREE.MathUtils.smoothstep(edge, 0.9, 1.25);
    // A Sun filling the frame should glare, not throw neat ghosts.
    const angular = SUN_RADIUS / Math.max(camera.position.length(), 1e-3);
    const sizeFade = 1 - THREE.MathUtils.smoothstep(angular, 0.12, 0.45);
    target = onScreen * sizeFade * (onScreen > 0 ? sunVisibility() : 0);
  }
  // Ease toward the target so occlusion fades like a real eclipse edge.
  flareLevel += (target - flareLevel) * (1 - Math.exp(-dt * 12));
  const u = cinematicPass.uniforms;
  u.uFlare.value = flareLevel;
  u.uSunUv.value.set(_sunNdc.x * 0.5 + 0.5, _sunNdc.y * 0.5 + 0.5);
  u.uTime.value = clock.elapsedTime;
}

/* ========================================================================== */
/*  RESIZE                                                                    */
/* ========================================================================== */

function onResize() {
  const w = window.innerWidth, h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  composer.setSize(w, h);
  composer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  bloomPass.setSize(w, h);
  cinematicPass.uniforms.uAspect.value = w / h;
  cinematicPass.uniforms.uResolution.value.set(w, h);
  starfield.material.uniforms.uPixelRatio.value = renderer.getPixelRatio();
}
window.addEventListener('resize', onResize);

/* ========================================================================== */
/*  ANIMATION LOOP                                                            */
/* ========================================================================== */

const clock = new THREE.Clock();
const labelPos = new THREE.Vector3();
let fpsAccum = 0, fpsFrames = 0;

/** Project one world position to screen space and show/hide/position its label. */
function placeLabel(el, worldPos, radius, maxDist, fadeSpan) {
  const distance = camera.position.distanceTo(worldPos);
  // Offset the label just above the body's silhouette.
  labelPos.copy(worldPos);
  labelPos.y += radius * 1.35;
  labelPos.project(camera);

  // z outside [-1,1] means the point is behind the camera / beyond far plane.
  const visible = labelPos.z > -1 && labelPos.z < 1 && distance < maxDist;
  if (!visible) { el.style.display = 'none'; return; }

  const w = window.innerWidth, h = window.innerHeight;
  el.style.display = 'block';
  el.style.left = ((labelPos.x * 0.5 + 0.5) * w) + 'px';
  el.style.top  = ((-labelPos.y * 0.5 + 0.5) * h) + 'px';
  // Fade distant labels so the overview does not turn into text soup.
  el.style.opacity = String(THREE.MathUtils.clamp(1.6 - distance / fadeSpan, 0.15, 1));
}

const moonLabelPos = new THREE.Vector3();

function updateLabels() {
  if (!state.showLabels) return;

  // Cutoffs scale with the current orbit extent rather than a fixed 1500:
  // True Scale's overview camera sits ~118,000 units out, and a fixed
  // design-tuned distance would hide every planet label out there.
  const planetMaxDist = orbitExtent(state.realScale) * 6;
  const planetFadeSpan = planetMaxDist * 0.47;   // keeps the visual-mode falloff feel (1500 * 0.47 ~= 700)

  for (const body of bodies) {
    body.mesh.getWorldPosition(labelPos);
    placeLabel(body.label, labelPos, body.radius, planetMaxDist, planetFadeSpan);

    // Moons: only worth labelling once you're already close to their planet,
    // so this uses a much tighter cutoff than the planets above rather than
    // the same orbit-wide one.
    const moonMaxDist = Math.max(body.radius * 40, state.realScale ? 60 : 40);
    for (const m of body.moons) {
      m.mesh.getWorldPosition(moonLabelPos);
      // mesh.scale is uniform, so .x doubles as "current effective radius"
      // without needing a separate field kept in sync by applyScaleMode.
      placeLabel(m.label, moonLabelPos, m.mesh.scale.x, moonMaxDist, moonMaxDist * 0.47);
    }
  }
}

/**
 * Feed each body's shader the world-space facts it shades against: where its
 * centre is, how big it is right now (True Scale changes this), and which
 * way its ring plane faces for the ring-shadow test.
 */
const _q = new THREE.Quaternion();
function updateBodyUniforms() {
  for (const b of bodies) {
    if (b.id === 'sun') continue;
    b.mesh.getWorldPosition(_v2);
    const mu = b.mesh.material.uniforms;
    if (mu.uCenter) {
      mu.uCenter.value.copy(_v2);
      mu.uRadius.value = b.radius;
    }
    if (b.ring) {
      const ru = b.ring.material.uniforms;
      ru.uCenter.value.copy(_v2);
      ru.uRadius.value = b.radius;
      if (mu.uRingNormal) {
        mu.uRingNormal.value.set(0, 1, 0).applyQuaternion(b.tiltGroup.getWorldQuaternion(_q));
      }
    }
    for (const m of b.moons) {
      const u = m.mesh.material.uniforms;
      m.mesh.getWorldPosition(u.uCenter.value);
      u.uRadius.value = m.mesh.scale.x;
    }
  }
}

function animate() {
  requestAnimationFrame(animate);

  const dt = Math.min(clock.getDelta(), 0.1);   // clamp after tab-switch stalls
  // state.speed is expressed in simulated Earth days per real second.
  const simDays = state.playing ? dt * state.speed : 0;
  state.elapsed += simDays;

  // --- Orbital revolution + axial spin (real periods, so ratios are exact) ---
  for (const body of bodies) {
    if (body.id === 'sun') continue;
    const d = body.data;
    // One full revolution per orbitDays.
    body.pivot.rotation.y = wrapAngle(body.pivot.rotation.y + (simDays / d.orbitDays) * TAU);
    // Undo the orbital rotation so the axial tilt below stays fixed in space.
    body.anchor.rotation.y = -body.pivot.rotation.y;
    // One full spin per rotationHours; negative values spin retrograde.
    body.mesh.rotation.y = wrapAngle(body.mesh.rotation.y + (simDays / (d.rotationHours / 24)) * TAU);
    // Clouds run ~2% fast, so weather drifts over the ground instead of
    // sitting welded to it.
    if (body.clouds) {
      body.clouds.rotation.y = wrapAngle(body.clouds.rotation.y + (simDays / (d.rotationHours / 24)) * TAU * 1.02);
      // Keep the surface's shadow lookup aligned with where the deck actually
      // is now. Both angles are already wrapped, so the difference is small.
      const drift = (body.clouds.rotation.y - body.mesh.rotation.y) / TAU;
      body.mesh.material.uniforms.uCloudUvOff.value = drift - Math.floor(drift);
    }
    for (const m of body.moons) {
      m.pivot.rotation.y = wrapAngle(m.pivot.rotation.y + (simDays / m.orbitDays) * TAU);
    }
  }

  // --- Sun animation ---
  // Mesh spin runs at the equatorial rate; the shader shears higher latitudes
  // backwards from it by up to 30%, giving ~36-day poles against ~25-day
  // equator. Driven by sim time, so it tracks the speed slider.
  const sunSpin = (simDays / SUN_ROTATION_DAYS) * TAU;
  sun.core.rotation.y = wrapAngle(sun.core.rotation.y + sunSpin);
  sun.core.material.uniforms.uShear.value =
    wrapAngle(sun.core.material.uniforms.uShear.value + sunSpin * 0.30);
  // Plasma churn runs on wall-clock time, not sim time: convection should keep
  // boiling while paused, and must not turn into a strobe at 2 years/second.
  const t = clock.elapsedTime;
  sun.core.material.uniforms.uTime.value = t;
  sun.shell.material.uniforms.uTime.value = t;
  sun.corona.material.uniforms.uTime.value = t;
  sun.prominences.material.uniforms.uTime.value = t;
  // Billboard the corona quad and let it breathe slightly.
  sun.corona.quaternion.copy(camera.quaternion);
  sun.corona.scale.setScalar(SUN_RADIUS * 7 * (1 + Math.sin(t * 0.6) * 0.025));

  // --- Starfield twinkle + very slow drift ---
  starfield.material.uniforms.uTime.value = clock.elapsedTime;
  starfield.rotation.y += dt * 0.0035;

  // Skybox trick: keep the star shell and Milky Way centred on the camera every
  // frame instead of at the world origin. Real stars are so much farther away
  // than anything else in the scene that camera movement inside the solar
  // system produces no visible parallax — recentring each frame reproduces
  // that "always surrounds you" effect. It also sidesteps True Scale
  // entirely: with the backdrop decoupled from world position, Neptune's
  // orbit being ~350x larger in that mode has no bearing on where the stars
  // need to sit.
  starfield.position.copy(camera.position);
  milkyWay.sky.position.copy(camera.position);

  // --- Camera + controls ---
  CameraDirector.update(dt);
  controls.update();

  updateBodyUniforms();
  updateSunFlare(dt);

  updateLabels();
  // The composer runs if either effect is wanted; with both off the scene
  // goes straight to the canvas for weak GPUs.
  bloomPass.enabled = state.bloom;
  cinematicPass.enabled = state.cinematic;
  if (state.bloom || state.cinematic) composer.render();
  else renderer.render(scene, camera);

  // --- FPS readout (sampled ~2x/sec) ---
  fpsAccum += dt; fpsFrames++;
  if (fpsAccum >= 0.5) {
    ui.fps.textContent = Math.round(fpsFrames / fpsAccum);
    fpsAccum = 0; fpsFrames = 0;

    // Simulated calendar, in Earth years/days since t=0.
    const years = Math.floor(state.elapsed / 365.256);
    const days = Math.floor(state.elapsed - years * 365.256);
    ui.simClock.textContent = `Year ${(years + 1).toLocaleString()}, Day ${days}`;
  }
}

/* ========================================================================== */
/*  BOOT                                                                      */
/* ========================================================================== */

onResize();
animate();

/* ---- Settings persistence ---------------------------------------------
 * Camera target, time rate and display toggles survive a reload.
 *
 * Precedence is URL params > saved settings > defaults: a shared deep link
 * must show the same thing to everyone, regardless of what the person opening
 * it last had selected.
 */
const STORE_KEY = 'solar-system.settings.v1';

function loadSettings() {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY)) || {};
  } catch {
    return {};   // private mode, disabled storage, or corrupt JSON
  }
}

function saveSettings() {
  if (restoring) return;
  const data = {
    target: ui.targetSelect.value,
    speed: parseFloat(ui.speed.value),
    playing: state.playing,
    orbits: ui.toggleOrbits.checked,
    labels: ui.toggleLabels.checked,
    clouds: ui.toggleClouds.checked,
    stars: ui.toggleStars.checked,
    bloom: ui.toggleBloom.checked,
    cinematic: ui.toggleCinematic.checked,
    realScale: ui.toggleRealScale.checked,
  };
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(data));
  } catch { /* storage unavailable — settings just will not persist */ }
}

/** Focus a body without the fly-in, for restoring a view on load. */
function jumpToTarget(id) {
  if (!bodyById.has(id)) return;
  selectTarget(id);
  const b = bodyById.get(id);
  const p = CameraDirector.worldPos(b);
  camera.position.copy(p).add(CameraDirector.followOffset);
  controls.target.copy(p);
  CameraDirector.mode = 'follow';
  CameraDirector.prevTargetPos.copy(p);
}

function applySpeedSlider(v) {
  v = THREE.MathUtils.clamp(v, 0, 10);
  ui.speed.value = String(v);
  state.speed = sliderToSpeed(v);
  syncSpeedFill();
}

/** Set a toggle and fire its handler, so visibility follows the checkbox. */
function applyToggle(el, on) {
  el.checked = on;
  el.dispatchEvent(new Event('change'));
}

const saved = loadSettings();
const params = new URLSearchParams(location.search);

// Display toggles: saved value unless the URL overrides.
if (typeof saved.orbits === 'boolean') applyToggle(ui.toggleOrbits, saved.orbits);
if (typeof saved.labels === 'boolean') applyToggle(ui.toggleLabels, saved.labels);
if (typeof saved.clouds === 'boolean') applyToggle(ui.toggleClouds, saved.clouds);
if (typeof saved.stars === 'boolean') applyToggle(ui.toggleStars, saved.stars);
if (typeof saved.bloom === 'boolean') applyToggle(ui.toggleBloom, saved.bloom);
if (typeof saved.cinematic === 'boolean') applyToggle(ui.toggleCinematic, saved.cinematic);
// Applied before the target restore below: applyScaleMode repositions every
// body, so the saved camera target has to jump to its final (real or design)
// position on the first try rather than landing, then snapping again.
if (typeof saved.realScale === 'boolean') applyToggle(ui.toggleRealScale, saved.realScale);

if (typeof saved.speed === 'number') applySpeedSlider(saved.speed);
if (saved.playing === false) {
  state.playing = false;
  ui.playPause.textContent = '▶ Play';
}
if (saved.target && saved.target !== 'free') jumpToTarget(saved.target);

// Deep link, e.g. /solar/?target=earth&speed=6 — wins over saved settings so
// a shared URL is reproducible.
if (params.has('speed')) applySpeedSlider(parseFloat(params.get('speed')) || 0);
if (params.has('clouds')) applyToggle(ui.toggleClouds, params.get('clouds') !== '0');
if (params.has('bloom')) applyToggle(ui.toggleBloom, params.get('bloom') !== '0');
if (params.has('cinematic')) applyToggle(ui.toggleCinematic, params.get('cinematic') !== '0');
// Same ordering reason as the saved-settings restore above: scale before target.
if (params.has('realScale')) applyToggle(ui.toggleRealScale, params.get('realScale') !== '0');
if (params.has('paused')) {
  state.playing = false;
  ui.playPause.textContent = '▶ Play';
}
if (params.has('target')) jumpToTarget(params.get('target').toLowerCase());

// Restore is complete; from here on every change is the user's and is saved.
// Target changes save from inside selectTarget, which all paths funnel through.
restoring = false;
// Commit whatever the restore settled on. Without this a deep link would show
// its view but never persist it, so reopening without the query string would
// silently fall back to the previous session.
saveSettings();

for (const el of [ui.toggleOrbits, ui.toggleLabels, ui.toggleClouds,
                  ui.toggleStars, ui.toggleBloom, ui.toggleCinematic, ui.toggleRealScale]) {
  el.addEventListener('change', saveSettings);
}
ui.playPause.addEventListener('click', saveSettings);
// The slider fires 'input' while dragging and 'change' on release; saving on
// 'change' alone would miss nothing, but 'input' also covers keyboard nudges.
ui.speed.addEventListener('input', saveSettings);
ui.speedPresets.addEventListener('click', saveSettings);

// Hide the splash once the first frames are on screen.
requestAnimationFrame(() => requestAnimationFrame(() => {
  ui.loader.classList.add('hidden');
}));
