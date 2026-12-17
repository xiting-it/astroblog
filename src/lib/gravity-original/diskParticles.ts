import * as THREE from 'three';
import { DISK_PARTICLES_FRAGMENT_SHADER, DISK_PARTICLES_VERTEX_SHADER } from './shaders';

export interface DiskParticlesHandle {
  points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
}

interface StarCluster {
  radius: number;
  angle: number;
  spreadR: number;
  spreadA: number;
  warmBias: number;
}

/**
 * GPT-Astra-inspired spiral star-arm accretion disk:
 * 32k (desktop) / 15k (compact) luminous celestial stars arranged along sweeping
 * logarithmic spiral arms with wide dark cosmic inter-arm lanes, organic star-forming
 * cluster knots, a bold 4-tier bokeh size hierarchy, and astrophysical starlight colors
 * (pure diamond-white, celestial ice-blue, and sparse warm apricot-gold accents).
 */
export function createDiskParticles(
  lowPower: boolean,
  timeUniform: { value: number },
  pixelRatio: number,
): DiskParticlesHandle {
  const count = lowPower ? 11000 : 22000;

  let seed = 68317;
  const rand = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    return (seed >>> 0) / 4294967296;
  };
  const gauss = (): number => (rand() + rand() + rand() - 1.5) * 0.85;

  // Logarithmic spiral pitch (~1.55 full turns across r = 2.05..17.2) with crisp dark lanes between arms.
  const SPIRAL_PITCH = 4.65;
  const armAngleAt = (armIndex: number, r: number): number => {
    // 2 primary grand sweeping arms (0, PI) + 1 slender offset trailing sub-arm
    const baseOffset = armIndex === 0 ? 0.0 : armIndex === 1 ? Math.PI : Math.PI * 0.52;
    const pitch = armIndex === 2 ? SPIRAL_PITCH * 0.94 : SPIRAL_PITCH;
    return baseOffset + pitch * Math.log(Math.max(r, 1.8) / 2.0);
  };

  // Pre-seed 42 organic star-forming cluster knots along the spiral ridges so bright hero orbs
  // bead naturally into glittering constellations instead of uniform dust.
  const clusters: StarCluster[] = [];
  for (let c = 0; c < 42; c++) {
    const armIndex = c < 18 ? 0 : c < 36 ? 1 : 2;
    const t = (c % 18) / 18;
    const radius = 2.45 + Math.pow(t * 0.92 + rand() * 0.08, 1.24) * 14.2;
    const angle = armAngleAt(armIndex, radius) + gauss() * 0.11;
    clusters.push({
      radius,
      angle,
      spreadR: 0.30 + radius * 0.052,
      spreadA: 0.11 + radius * 0.009,
      warmBias: rand() < 0.30 ? 0.52 : 0.16,
    });
  }

  const positions = new Float32Array(count * 3);
  const orbitData = new Float32Array(count * 4); // x: radius, y: baseAngle, z: heightOffset, w: seed
  const metaData = new Float32Array(count * 3);  // x: size, y: layer (0=disk, 1=upperArch, 2=lowerArch), z: starTier (0..1)
  const colorData = new Float32Array(count * 3); // rgb per-star celestial tint
  const scatterData = new Float32Array(count * 4); // x: radialDisp, y: verticalDisp, z: angularDisp, w: role/phase

  // Astrophysical starlight palette matching GPT-Astra:
  // crisp diamond-white, luminous ice/sapphire-blue, and sparse delicate warm apricot-gold accents.
  const tmpColor = new THREE.Color();
  const whiteCool = new THREE.Color('#f7fbff');
  const iceBlue = new THREE.Color('#9ec8ff');
  const deepSkyBlue = new THREE.Color('#6ca8ff');
  const softApricot = new THREE.Color('#ffbe92');
  const warmAmberStar = new THREE.Color('#f09562');

  for (let i = 0; i < count; i++) {
    // Layer split: 82% main equatorial spiral galaxy, 12% upper lensed arch, 6% lower lensed arch
    const layerRoll = rand();
    const layer = layerRoll < 0.82 ? 0 : layerRoll < 0.94 ? 1 : 2;

    const placementRoll = rand();
    let radius: number;
    let baseAngle: number;
    let warmChance = 0.18;
    let onSpine = 1.0;

    if (layer > 0) {
      // Lensed arch stars stay concentrated closer to the inner/mid arms so they arch cleanly over the black hole.
      const armIndex = rand() < 0.5 ? 0 : 1;
      radius = 2.10 + Math.pow(rand(), 1.38) * 8.6;
      baseAngle = armAngleAt(armIndex, radius) + gauss() * (0.16 + radius * 0.012);
      onSpine = 0.85;
    } else if (placementRoll < 0.46) {
      // Cluster-knot star: forms glittering star clusters beaded along the spiral arm spines.
      const cluster = clusters[Math.floor(rand() * clusters.length)];
      radius = Math.max(2.06, cluster.radius + gauss() * cluster.spreadR);
      baseAngle = cluster.angle + gauss() * cluster.spreadA;
      warmChance = cluster.warmBias;
      onSpine = 1.0;
    } else if (placementRoll < 0.92) {
      // Tight continuous spiral ribbon stars defining sweeping braided arms with pure dark inter-arm lanes.
      const armRoll = rand();
      const armIndex = armRoll < 0.43 ? 0 : armRoll < 0.86 ? 1 : 2;
      const u = rand();
      // Gently denser near the inner/mid wraps with a long graceful trailing outer tail.
      radius = 2.06 + Math.pow(u, 1.36) * 15.6;
      const angularWidth = armIndex === 2
        ? 0.11 + radius * 0.011
        : 0.14 + radius * 0.015;
      baseAngle = armAngleAt(armIndex, radius) + gauss() * angularWidth;
      onSpine = armIndex === 2 ? 0.72 : 0.92;
    } else {
      // Sparse flanking cosmic stardust (only 8%) so dark inter-arm voids stay deep obsidian black.
      radius = 2.20 + Math.pow(rand(), 1.2) * 16.4;
      const armIndex = rand() < 0.5 ? 0 : 1;
      baseAngle = armAngleAt(armIndex, radius) + gauss() * (0.48 + radius * 0.032);
      onSpine = 0.35;
    }

    // Flared vertical thickness: razor-thin near horizon, gently dimensional in outer arms.
    const thickness = 0.055 + Math.pow(Math.max(0, radius - 1.9), 1.06) * 0.044;
    const heightOffset = gauss() * thickness;

    // Bold 4-tier GPT-Astra star size hierarchy:
    // Tier 1: Hero luminous orbs (big glowing bokeh stars!)
    // Tier 2: Bright medium cluster jewels
    // Tier 3: Crisp mid-sized arm stars
    // Tier 4: Fine sparkling stardust
    const tierRoll = rand();
    let size: number;
    let starTier: number;

    if (onSpine > 0.65 && tierRoll > 0.962) {
      // Tier 1 — Hero Luminous Orbs (~3.8% on spines): large glowing starlight pearls!
      size = 7.2 + Math.pow(rand(), 1.35) * 7.0; // 7.2 .. 14.2
      starTier = 1.0;
    } else if (onSpine > 0.5 && tierRoll > 0.82) {
      // Tier 2 — Bright Cluster Stars (~14%): crisp medium-large beads along the spiral ridges
      size = 3.5 + rand() * 3.1; // 3.5 .. 6.6
      starTier = 0.72;
    } else if (tierRoll > 0.35) {
      // Tier 3 — Crisp Mid Stars (~47%): fine luminous points defining the spiral streams
      size = 1.75 + rand() * 1.75; // 1.75 .. 3.5
      starTier = 0.42;
    } else {
      // Tier 4 — Fine Stardust (~35%): delicate micro-glints flanking the arms
      size = 0.95 + rand() * 0.85; // 0.95 .. 1.8
      starTier = 0.18;
    }

    // Lensed arch stars slightly softer/more delicate so they don't clutter the silhouette
    if (layer > 0) {
      size *= 0.82;
      starTier *= 0.85;
    }

    // Astrophysical star color selection:
    // ~46% crisp star-white, ~36% celestial ice/sapphire-blue, ~18% delicate warm apricot-gold accents
    const toneRoll = rand();
    if (toneRoll < warmChance) {
      // Sparse warm apricot / soft peach-copper jewel stars (never muddy yellow-orange fog!)
      tmpColor.copy(softApricot).lerp(warmAmberStar, rand() * 0.65);
    } else if (toneRoll < warmChance + 0.38) {
      // Celestial ice-blue / sapphire-white stars
      tmpColor.copy(iceBlue).lerp(deepSkyBlue, rand() * 0.65);
    } else {
      // Pure diamond star-white with whisper-cool sheen
      tmpColor.copy(whiteCool).lerp(iceBlue, rand() * 0.22);
    }

    // Brightness scales cleanly with tier & spine proximity
    const brightness = (0.45 + starTier * 0.85) * (0.65 + onSpine * 0.45);
    tmpColor.multiplyScalar(brightness);

    const pSeed = rand();

    // Per-particle 3D dispersion & re-gathering choreography vector:
    // ~30% (role < 0.30) act as continuous spiraling infall streams plunging into the horizon & respawning outward;
    // ~70% breathe dynamically between taut clustered spiral arms and dispersed 3D cosmic mist.
    const radialDisp = (rand() - 0.28) * 3.4;   // outward-biased 3D dispersion reach
    const verticalDisp = gauss() * 2.1;         // vertical 3D cloud billow during dispersion
    const angularDisp = gauss() * 1.15;         // azimuthal unbraiding during dispersion
    const roleSeed = rand();

    const o4 = i * 4;
    orbitData[o4] = radius;
    orbitData[o4 + 1] = baseAngle;
    orbitData[o4 + 2] = heightOffset;
    orbitData[o4 + 3] = pSeed;

    const s4 = i * 4;
    scatterData[s4] = radialDisp;
    scatterData[s4 + 1] = verticalDisp;
    scatterData[s4 + 2] = angularDisp;
    scatterData[s4 + 3] = roleSeed;

    const m3 = i * 3;
    metaData[m3] = size;
    metaData[m3 + 1] = layer;
    metaData[m3 + 2] = starTier;

    const c3 = i * 3;
    colorData[c3] = tmpColor.r;
    colorData[c3 + 1] = tmpColor.g;
    colorData[c3 + 2] = tmpColor.b;

    const p3 = i * 3;
    positions[p3] = Math.cos(baseAngle) * radius;
    positions[p3 + 1] = heightOffset;
    positions[p3 + 2] = Math.sin(baseAngle) * radius;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aOrbit', new THREE.BufferAttribute(orbitData, 4));
  geometry.setAttribute('aMeta', new THREE.BufferAttribute(metaData, 3));
  geometry.setAttribute('aColor', new THREE.BufferAttribute(colorData, 3));
  geometry.setAttribute('aScatter', new THREE.BufferAttribute(scatterData, 4));

  const material = new THREE.ShaderMaterial({
    vertexShader: DISK_PARTICLES_VERTEX_SHADER,
    fragmentShader: DISK_PARTICLES_FRAGMENT_SHADER,
    uniforms: {
      uTime: timeUniform,
      uPixelRatio: { value: pixelRatio },
      uHole: { value: new THREE.Vector3() },
      uEyeLocal: { value: new THREE.Vector3(0, 3, 18) },
      uCamRightLocal: { value: new THREE.Vector3(1, 0, 0) },
      uCamUpLocal: { value: new THREE.Vector3(0, 1, 0) },
      uCamForwardLocal: { value: new THREE.Vector3(0, 0, -1) },
      uHoleScreen: { value: new THREE.Vector2(0, 0) },
      uHoleRadiusNdc: { value: 0.14 },
      uAspect: { value: 1.6 },
      uPointer: { value: new THREE.Vector2(5, 5) },
      uPointerVel: { value: new THREE.Vector2(0, 0) },
      uPointerActive: { value: 0 },
      uClickPointer: { value: new THREE.Vector2(5, 5) },
      uClickAge: { value: 100 },
      uInteraction: { value: 1 },
      uPortalCharge: { value: 0 },
      uPortalDive: { value: 0 },
    },
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true,
  });

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = 1;

  return { points };
}
