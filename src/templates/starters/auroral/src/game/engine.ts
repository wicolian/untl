import * as THREE from "three";
import { BY_ID, HALF, SEA, SIZE, key, unkey, type Grid } from "@/game/terrain";

export type Engine = {
  render: (dt: number, camPos: THREE.Vector3, camYaw: number, camPitch: number, night: number, time: number) => void;
  resize: () => void;
  setBlock: (x: number, y: number, z: number, b: string) => void;
  target: (
    origin: THREE.Vector3,
    dir: THREE.Vector3,
  ) => { x: number; y: number; z: number; nx: number; ny: number; nz: number } | null;
  outline: THREE.Object3D;
  outlineGlow: THREE.Object3D;
  burst: (x: number, y: number, z: number, color: number) => void;
  dispose: () => void;
};

const FACE_NORMALS: [number, number, number][] = [
  [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
];

export function createEngine(canvas: HTMLCanvasElement, grid: Grid): Engine {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const fogDay = new THREE.Color(0xf3d5c4);
  const fogNight = new THREE.Color(0x0b1226);
  scene.fog = new THREE.Fog(fogDay.getHex(), 30, 104);

  const camera = new THREE.PerspectiveCamera(72, 1, 0.1, 300);

  const hemi = new THREE.HemisphereLight(0xdff2ff, 0x5a7a45, 1.2);
  scene.add(hemi);
  const ambient = new THREE.AmbientLight(0xffffff, 0.34);
  scene.add(ambient);
  const sun = new THREE.DirectionalLight(0xffe6bd, 2.1);
  sun.position.set(-34, 52, 22);
  scene.add(sun);
  scene.add(sun.target);

  // Sky dome.
  const skyGeo = new THREE.SphereGeometry(200, 24, 16);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTop: { value: new THREE.Color(0x2f7fd0) },
      uMid: { value: new THREE.Color(0x9ad0ef) },
      uBot: { value: new THREE.Color(0xffdcc0) },
    },
    vertexShader: `varying float h; void main(){ h = normalize(position).y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `uniform vec3 uTop; uniform vec3 uMid; uniform vec3 uBot; varying float h;
      void main(){ float t = clamp(h, -0.2, 1.0);
        vec3 c = mix(uBot, uMid, smoothstep(-0.05, 0.28, t));
        c = mix(c, uTop, smoothstep(0.25, 0.95, t));
        gl_FragColor = vec4(c, 1.0); }`,
  });
  scene.add(new THREE.Mesh(skyGeo, skyMat));

  // Stars.
  const starCount = 700;
  const starPos = new Float32Array(starCount * 3);
  for (let i = 0; i < starCount; i++) {
    const a = i * 2.399963;
    const r = 150;
    const y = 20 + ((i * 37) % 130);
    starPos[i * 3] = Math.cos(a) * Math.sqrt(Math.max(0, r * r - y * y)) * (i % 2 ? 1 : -1);
    starPos[i * 3 + 1] = y;
    starPos[i * 3 + 2] = Math.sin(a) * Math.sqrt(Math.max(0, r * r - y * y));
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
  const starMat = new THREE.PointsMaterial({ color: 0xffffff, size: 1.4, transparent: true, opacity: 0, fog: false, depthWrite: false });
  const stars = new THREE.Points(starGeo, starMat);
  scene.add(stars);

  // Sun and moon discs orbit slowly for the day cycle.
  const sunDisc = new THREE.Mesh(new THREE.SphereGeometry(6.5, 18, 14), new THREE.MeshBasicMaterial({ color: 0xffc27a, fog: false }));
  scene.add(sunDisc);
  const sunGlow = new THREE.Mesh(
    new THREE.SphereGeometry(13, 18, 14),
    new THREE.MeshBasicMaterial({ color: 0xffb066, transparent: true, opacity: 0.24, fog: false, depthWrite: false }),
  );
  scene.add(sunGlow);
  const moon = new THREE.Mesh(new THREE.SphereGeometry(3.4, 16, 12), new THREE.MeshBasicMaterial({ color: 0xdce6ff, fog: false }));
  scene.add(moon);

  const clouds: THREE.Mesh[] = [];
  const cloudMat = new THREE.MeshBasicMaterial({ color: 0xfdfbf3, fog: false, transparent: true, opacity: 0.9 });
  for (let i = 0; i < 14; i++) {
    const c = new THREE.Mesh(new THREE.BoxGeometry(11 + (i % 4) * 5, 1.6, 6 + (i % 3) * 3), cloudMat);
    c.position.set(-80 + ((i * 37) % 160), 42 + (i % 5) * 4, -90 + ((i * 53) % 130));
    scene.add(c);
    clouds.push(c);
  }

  // Luminous turquoise lake with animated ripples.
  const waterMat = new THREE.ShaderMaterial({
    transparent: true,
    uniforms: {
      uTime: { value: 0 },
      uNight: { value: 0 },
      uDeep: { value: new THREE.Color(0x1e8fb8) },
      uShallow: { value: new THREE.Color(0x6ff0e0) },
      uFog: { value: new THREE.Color(0xf3d5c4) },
    },
    vertexShader: `uniform float uTime; varying vec2 vUv; varying float vW;
      void main(){ vUv = uv;
        vec3 p = position;
        float w = sin(p.x * 0.6 + uTime * 1.3) * 0.09 + sin(p.y * 0.5 - uTime * 1.05) * 0.09;
        vW = w; p.z += w;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }`,
    fragmentShader: `uniform float uTime; uniform float uNight; uniform vec3 uDeep; uniform vec3 uShallow; uniform vec3 uFog;
      varying vec2 vUv; varying float vW;
      void main(){
        float rip = sin(vUv.x * 90.0 + uTime * 2.0) * 0.5 + sin(vUv.y * 70.0 - uTime * 1.7) * 0.5;
        float band = smoothstep(0.55, 0.95, rip * 0.5 + 0.5);
        float glow = smoothstep(-0.2, 0.9, vW * 5.0);
        vec3 base = mix(uDeep, uShallow, glow * 0.75 + 0.15);
        base += vec3(0.35, 0.5, 0.5) * band * 0.5;
        float d = length(vUv - 0.5) * 1.6;
        base = mix(base, uFog, clamp(d * 0.85, 0.0, 0.85));
        base *= mix(1.0, 0.42, uNight);
        gl_FragColor = vec4(base, 0.9); }`,
  });
  const water = new THREE.Mesh(new THREE.PlaneGeometry(SIZE * 1.7, SIZE * 1.7, 90, 90), waterMat);
  water.rotation.x = -Math.PI / 2;
  water.position.y = SEA;
  scene.add(water);

  // Instanced exposed cubes.
  const MAX = 60000;
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const mat = new THREE.MeshLambertMaterial({ vertexColors: false });
  const mesh = new THREE.InstancedMesh(geo, mat, MAX);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
  mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.count = 0;
  scene.add(mesh);

  // High contrast outline: a dark shell plus a bright edge, drawn on top of the block faces.
  const outline = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(1.004, 1.004, 1.004)),
    new THREE.LineBasicMaterial({ color: 0x0a1018, linewidth: 2, transparent: true, opacity: 1, depthTest: false }),
  );
  outline.renderOrder = 20;
  outline.visible = false;
  const outlineGlow = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(1.03, 1.03, 1.03)),
    new THREE.LineBasicMaterial({ color: 0xfdfdff, transparent: true, opacity: 0.95, depthTest: false }),
  );
  outlineGlow.renderOrder = 19;
  outlineGlow.visible = false;
  const outlineGroup = new THREE.Group();
  scene.add(outlineGroup);
  outlineGroup.add(outline);
  outlineGroup.add(outlineGlow);

  // Mining particles.
  const P_MAX = 160;
  const pGeo = new THREE.BoxGeometry(0.14, 0.14, 0.14);
  const pMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.95, fog: false });
  const particles = new THREE.InstancedMesh(pGeo, pMat, P_MAX);
  particles.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(P_MAX * 3), 3);
  particles.frustumCulled = false;
  particles.count = P_MAX;
  scene.add(particles);
  const pData: { x: number; y: number; z: number; vx: number; vy: number; vz: number; life: number }[] = [];
  for (let i = 0; i < P_MAX; i++) pData.push({ x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0, life: 0 });
  const hidden = new THREE.Matrix4().makeTranslation(0, -999, 0);
  for (let i = 0; i < P_MAX; i++) particles.setMatrixAt(i, hidden);
  const m4 = new THREE.Matrix4();
  const pCol = new THREE.Color();
  let pCursor = 0;

  const burst = (x: number, y: number, z: number, color: number) => {
    pCol.setHex(color);
    for (let i = 0; i < 12; i++) {
      const p = pData[pCursor];
      p.x = x + 0.5 + (Math.random() - 0.5) * 0.8;
      p.y = y + 0.5 + (Math.random() - 0.5) * 0.8;
      p.z = z + 0.5 + (Math.random() - 0.5) * 0.8;
      p.vx = (Math.random() - 0.5) * 3.4;
      p.vy = 1.4 + Math.random() * 3.2;
      p.vz = (Math.random() - 0.5) * 3.4;
      p.life = 0.55 + Math.random() * 0.35;
      particles.setColorAt(pCursor, pCol);
      pCursor = (pCursor + 1) % P_MAX;
    }
    if (particles.instanceColor) particles.instanceColor.needsUpdate = true;
  };

  const col = new THREE.Color();
  const tint = new THREE.Color();
  const lampLights: THREE.PointLight[] = [];
  const lampMeshes: THREE.Mesh[] = [];
  const lampGeo = new THREE.BoxGeometry(0.82, 0.82, 0.82);
  const lampMat = new THREE.MeshBasicMaterial({ color: 0xfff3d8, fog: false });
  const haloGeo = new THREE.BoxGeometry(1.5, 1.5, 1.5);
  const haloMat = new THREE.MeshBasicMaterial({
    color: 0xffbe6e,
    transparent: true,
    opacity: 0.2,
    depthWrite: false,
    fog: false,
  });

  const exposed = (x: number, y: number, z: number) => {
    if (y <= 0) return true;
    for (const [nx, ny, nz] of FACE_NORMALS) if (!grid.has(key(x + nx, y + ny, z + nz))) return true;
    return false;
  };

  const rebuild = () => {
    for (const l of lampLights) {
      scene.remove(l);
      l.dispose();
    }
    lampLights.length = 0;
    for (const m of lampMeshes) scene.remove(m);
    lampMeshes.length = 0;
    let i = 0;
    grid.forEach((b, k) => {
      const [x, y, z] = unkey(k);
      if (b === "water") return;
      if (b === "lamp") {
        // Warm ivory glowing lamp body plus a soft amber glow, not a neon yellow block.
        const lm = new THREE.Mesh(lampGeo, lampMat);
        lm.position.set(x + 0.5, y + 0.5, z + 0.5);
        scene.add(lm);
        lampMeshes.push(lm);
        const halo = new THREE.Mesh(haloGeo, haloMat);
        halo.position.set(x + 0.5, y + 0.5, z + 0.5);
        scene.add(halo);
        lampMeshes.push(halo);
        const pl = new THREE.PointLight(0xffc078, 6, 13, 2);
        pl.position.set(x + 0.5, y + 0.7, z + 0.5);
        scene.add(pl);
        lampLights.push(pl);
        return;
      }
      if (i >= MAX) return;
      if (!exposed(x, y, z)) return;
      m4.makeTranslation(x + 0.5, y + 0.5, z + 0.5);
      mesh.setMatrixAt(i, m4);
      const def = BY_ID[b] ?? BY_ID.stone;
      col.set(def.color);
      tint.set(def.top);
      col.lerp(tint, 0.35);
      const v = (((x * 37 + y * 17 + z * 71) % 9) / 60 - 0.06) * 0.5;
      col.offsetHSL(0, 0, v);
      mesh.setColorAt(i, col);
      i++;
    });
    mesh.count = i;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  };
  rebuild();

  const setBlock = (x: number, y: number, z: number, b: string) => {
    if (b === "air") grid.delete(key(x, y, z));
    else grid.set(key(x, y, z), b);
    rebuild();
  };

  /**
   * Walk the ray cell by cell. The normal is the previous distinct empty cell minus the hit
   * cell, so a hit on a top face gives +Y (place above) and a side hit sticks outward.
   */
  const target = (origin: THREE.Vector3, dir: THREE.Vector3) => {
    const step = 0.03;
    let emptyX = Math.floor(origin.x);
    let emptyY = Math.floor(origin.y);
    let emptyZ = Math.floor(origin.z);
    for (let t = step; t < 7; t += step) {
      const px = Math.floor(origin.x + dir.x * t);
      const py = Math.floor(origin.y + dir.y * t);
      const pz = Math.floor(origin.z + dir.z * t);
      if (px === emptyX && py === emptyY && pz === emptyZ) continue;
      const b = grid.get(key(px, py, pz));
      if (b && b !== "water") {
        return { x: px, y: py, z: pz, nx: emptyX - px, ny: emptyY - py, nz: emptyZ - pz };
      }
      // Only remember this cell as the approach cell when it is really open.
      emptyX = px;
      emptyY = py;
      emptyZ = pz;
    }
    return null;
  };

  const resize = () => {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  resize();

  const render = (dt: number, camPos: THREE.Vector3, camYaw: number, camPitch: number, night: number, time: number) => {
    camera.position.set(camPos.x, camPos.y, camPos.z);
    camera.rotation.set(camPitch, camYaw, 0, "YXZ");

    for (const c of clouds) {
      c.position.x += dt * 1.1;
      if (c.position.x > 90) c.position.x = -90;
    }

    // Day cycle: sun arcs across the sky, moon opposite it.
    const ang = (time / 220) % 1;
    const a = ang * Math.PI * 2 - Math.PI * 0.5;
    const sx = Math.cos(a) * 96;
    const sy = Math.sin(a) * 70 + 18;
    sunDisc.position.set(sx, sy, -120);
    sunGlow.position.set(sx, sy, -120);
    moon.position.set(-sx, -Math.sin(a) * 60 + 30, -120);
    sun.position.set(sx * 0.4, Math.max(12, sy), -40);

    const n = Math.max(0, Math.min(1, night));
    hemi.intensity = 1.2 * (1 - n * 0.82);
    ambient.intensity = 0.34 * (1 - n * 0.7);
    sun.intensity = 2.1 * (1 - n * 0.86);
    sun.color.setHex(n > 0.5 ? 0x9fb6ff : 0xffe6bd);
    skyMat.uniforms.uTop.value.setHex(n > 0.5 ? 0x081026 : 0x2f7fd0);
    skyMat.uniforms.uMid.value.setHex(n > 0.5 ? 0x152344 : 0x9ad0ef);
    skyMat.uniforms.uBot.value.setHex(n > 0.5 ? 0x1d2c50 : 0xffdcc0);
    starMat.opacity = n;
    sunDisc.visible = sy > 4;
    sunGlow.visible = sy > 4;
    moon.visible = n > 0.25;
    (scene.fog as THREE.Fog).color.copy(fogDay).lerp(fogNight, n);
    (scene.fog as THREE.Fog).near = 30 - n * 9;
    (scene.fog as THREE.Fog).far = 104 - n * 30;
    waterMat.uniforms.uTime.value = time;
    waterMat.uniforms.uNight.value = n;
    waterMat.uniforms.uFog.value.copy(fogDay).lerp(fogNight, n);
    for (const l of lampLights) l.intensity = 5 + n * 10;
    haloMat.opacity = 0.18 + n * 0.22;
    cloudMat.opacity = 0.9 - n * 0.45;

    // Particles.
    for (let i = 0; i < P_MAX; i++) {
      const p = pData[i];
      if (p.life <= 0) continue;
      p.life -= dt;
      p.vy -= 11 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      if (p.life <= 0) particles.setMatrixAt(i, hidden);
      else {
        const s = Math.max(0.2, p.life * 1.6);
        m4.makeScale(s, s, s).setPosition(p.x, p.y, p.z);
        particles.setMatrixAt(i, m4);
      }
    }
    particles.instanceMatrix.needsUpdate = true;

    renderer.render(scene, camera);
  };

  return {
    render,
    resize,
    setBlock,
    target,
    outline: outlineGroup,
    outlineGlow,
    burst,
    dispose: () => {
      renderer.dispose();
      geo.dispose();
      mat.dispose();
      skyGeo.dispose();
      skyMat.dispose();
      waterMat.dispose();
      starGeo.dispose();
      starMat.dispose();
      pGeo.dispose();
      pMat.dispose();
      lampGeo.dispose();
      lampMat.dispose();
      haloGeo.dispose();
      haloMat.dispose();
      for (const l of lampLights) l.dispose();
    },
  };
}
