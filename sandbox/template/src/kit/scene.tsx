// Untl kit: a 3D scene on three.js. Scene3D owns the renderer, camera, lights, shadows and
// controls; build() adds meshes with plain three.js, onFrame() animates them.
import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { PointerLockControls } from "three/examples/jsm/controls/PointerLockControls.js";
import { cn } from "@/lib/utils";

export type Scene3DProps = {
  /** Called once with the scene: add meshes, ground, extra lights. */
  build: (scene: THREE.Scene, camera: THREE.PerspectiveCamera) => void;
  /** Called every frame before the render, for movement and animation. */
  onFrame?: (delta: number, elapsed: number, camera: THREE.PerspectiveCamera) => void;
  /** "orbit" drags and zooms around the target; "walk" locks the pointer and moves the camera. */
  controls?: "orbit" | "walk";
  camera?: [number, number, number];
  target?: [number, number, number];
  fov?: number;
  background?: string;
  /** Default lights: a sky light and a shadow-casting sun. Set false to add your own. */
  lights?: boolean;
  className?: string;
};

/**
 * A 3D canvas that fills its parent (give the parent a height, for example h-[70svh]).
 * Three.js is installed; import { ... } from "three" for geometry and materials.
 */
export function Scene3D({
  build,
  onFrame,
  controls = "orbit",
  camera = [8, 6, 10],
  target = [0, 0, 0],
  fov = 45,
  background = "#dfe9f3",
  lights = true,
  className,
}: Scene3DProps) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef({ build, onFrame, controls, camera, target, fov, background, lights });
  latest.current = { build, onFrame, controls, camera, target, fov, background, lights };

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const opts = latest.current;
    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.style.display = "block";
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(opts.background);
    const cam = new THREE.PerspectiveCamera(opts.fov, 1, 0.1, 500);
    cam.position.set(...opts.camera);

    if (opts.lights) {
      scene.add(new THREE.HemisphereLight(0xffffff, 0x6b7a5e, 0.9));
      const sun = new THREE.DirectionalLight(0xffffff, 2.2);
      sun.position.set(8, 14, 6);
      sun.castShadow = true;
      sun.shadow.mapSize.set(1024, 1024);
      sun.shadow.camera.left = -18;
      sun.shadow.camera.right = 18;
      sun.shadow.camera.top = 18;
      sun.shadow.camera.bottom = -18;
      scene.add(sun);
    }

    let orbit: OrbitControls | null = null;
    let walk: PointerLockControls | null = null;
    const onClick = () => walk?.lock();
    if (opts.controls === "walk") {
      walk = new PointerLockControls(cam, renderer.domElement);
      renderer.domElement.addEventListener("click", onClick);
    } else {
      orbit = new OrbitControls(cam, renderer.domElement);
      orbit.enableDamping = true;
      orbit.target.set(...opts.target);
      orbit.update();
    }

    opts.build(scene, cam);

    const resize = () => {
      const w = Math.max(1, el.clientWidth);
      const h = Math.max(1, el.clientHeight);
      renderer.setSize(w, h, false);
      renderer.domElement.style.width = "100%";
      renderer.domElement.style.height = "100%";
      cam.aspect = w / h;
      cam.updateProjectionMatrix();
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(el);

    let raf = 0;
    let last = performance.now();
    const started = last;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const delta = Math.min(0.1, (now - last) / 1000);
      last = now;
      latest.current.onFrame?.(delta, (now - started) / 1000, cam);
      orbit?.update();
      renderer.render(scene, cam);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      renderer.domElement.removeEventListener("click", onClick);
      orbit?.dispose();
      walk?.dispose();
      scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose();
        const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
        for (const m of mats) m.dispose();
      });
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  return <div ref={host} className={cn("h-full w-full touch-none", className)} />;
}
