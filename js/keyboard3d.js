// The project as a mechanical keyboard: one keycap per file, coloured by person.
import * as THREE from "../vendor/three/three.module.js";
import { OrbitControls } from "../vendor/three/OrbitControls.js";
import { RoundedBoxGeometry } from "../vendor/three/RoundedBoxGeometry.js";
import { RoomEnvironment } from "../vendor/three/RoomEnvironment.js";
import { KIND, KINDS } from "./analyze.js";

export const MAX_KEYS = 56;
const GAP = 0.1;
const FILLER = "#6d7084";

// Bigger files get wider keys. Rows are packed in order of kind, then padded
// with blank keys so the block reads as a real keyboard.
export function layout(files, maxWidth = 16) {
  const shown = [...files].sort((a, b) => b.lines - a.lines).slice(0, MAX_KEYS)
    .sort((a, b) => KINDS.findIndex((k) => k.id === a.kind) - KINDS.findIndex((k) => k.id === b.kind) || b.lines - a.lines);
  const biggest = Math.max(1, ...shown.map((f) => f.lines));
  const keys = shown.map((f) => ({ file: f, w: [1.5, 1.75, 2, 2.25, 2.75][Math.min(4, Math.floor(Math.sqrt(f.lines / biggest) * 5))] }));
  const total = keys.reduce((a, k) => a + k.w, 0);
  const width = Math.min(maxWidth, Math.max(9, Math.min(16, Math.ceil(Math.sqrt(total * 3.1)))));
  const rows = [[]];
  let used = 0;
  for (const key of keys) {
    if (used + key.w > width + 0.001) { rows.push([]); used = 0; }
    rows.at(-1).push(key);
    used += key.w;
  }
  while (rows.length < 3) rows.push([]);
  for (const row of rows) {
    let left = width - row.reduce((a, k) => a + k.w, 0);
    if (left < 0.6 && row.length) {
      // Too narrow for a key of its own: widen the row's keys instead.
      for (const key of row) key.w += left / row.length;
      left = 0;
    }
    const blanks = left ? Math.max(1, Math.round(left / 1.2)) : 0;
    for (let i = 0; i < blanks; i++) row.push({ file: null, w: left / blanks });
  }
  return { rows, width, hidden: files.length - shown.length };
}

function legendTexture(file, w) {
  const px = 200;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * px);
  canvas.height = px;
  const g = canvas.getContext("2d");
  const name = file.path.split("/").pop();
  let size = 56;
  const font = () => `700 ${size}px "Space Grotesk", Inter, sans-serif`;
  g.font = font();
  while (g.measureText(name).width > canvas.width - 44 && size > 30) { size -= 2; g.font = font(); }
  let text = name;
  while (g.measureText(text).width > canvas.width - 44 && text.length > 4) text = text.slice(0, -2) + "…";
  g.fillStyle = "#fff";
  g.shadowColor = "#0008";
  g.shadowBlur = 6;
  g.textBaseline = "top";
  g.fillText(text, 18, 24);
  g.font = `600 34px Inter, sans-serif`;
  g.globalAlpha = 0.85;
  g.fillText(KIND[file.kind].label, 18, 126, canvas.width - 36);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

export function createKeyboard(host, { onSelect }) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.95;
  host.replaceChildren(renderer.domElement);
  renderer.domElement.setAttribute("aria-hidden", "true");

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.55;
  const sun = new THREE.DirectionalLight(0xfff2e0, 1.7);
  sun.position.set(-6, 12, 6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -14, right: 14, top: 12, bottom: -12 });
  sun.shadow.radius = 4;
  scene.add(sun);
  const rim = new THREE.DirectionalLight(0x8f9bff, 1.1);
  rim.position.set(8, 5, -7);
  scene.add(rim);

  const camera = new THREE.PerspectiveCamera(30, 2, 0.1, 200);
  const controls = new OrbitControls(camera, renderer.domElement);
  Object.assign(controls, { enableZoom: false, enablePan: false, minPolarAngle: 0.15, maxPolarAngle: 1.1, minAzimuthAngle: -0.55, maxAzimuthAngle: 0.55 });
  renderer.domElement.style.touchAction = "pan-y";

  const board = new THREE.Group();
  scene.add(board);
  let keys = [];
  let size = { w: 12, d: 4 };
  let frame = 0;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");

  const request = () => { frame ||= requestAnimationFrame(draw); };
  function draw(now) {
    frame = 0;
    let moving = false;
    for (const key of keys) {
      const a = key.anim;
      if (!a) { key.group.position.y = key.hover ? -0.12 : 0; continue; }
      const t = Math.min(1, Math.max(0, (now - a.start) / 650));
      // Lift, swap colour at the top of the arc, press back down with a spin.
      key.group.position.y = Math.sin(t * Math.PI) * 1.1;
      key.group.rotation.x = reduced.matches ? 0 : t * Math.PI * 2;
      if (t >= 0.5 && a.color) { key.cap.material.color.set(a.color); a.color = null; }
      if (t >= 1) { key.group.rotation.x = 0; key.anim = null; } else moving = true;
    }
    renderer.render(scene, camera);
    if (moving) request();
  }

  function fit() {
    const w = host.clientWidth || 800;
    const h = host.clientHeight || 400;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    const half = Math.tan((camera.fov * Math.PI) / 360);
    const distance = Math.max((size.w / 2 + 0.55) / (half * camera.aspect), (size.d / 2 + 0.7) / half) * 1.02;
    camera.position.set(0, distance * Math.cos(0.58), distance * Math.sin(0.58));
    camera.updateProjectionMatrix();
    controls.target.set(0, 0, 0.15);
    controls.update();
    request();
  }

  function clear() {
    board.traverse((o) => {
      o.geometry?.dispose();
      o.material?.map?.dispose();
      o.material?.dispose();
    });
    board.clear();
    keys = [];
  }

  let shownFiles = [];
  let shownColor = null;
  const narrow = () => host.clientWidth < 560;
  let wasNarrow = false;

  function set(files, colorOf) {
    clear();
    shownFiles = files;
    shownColor = colorOf;
    wasNarrow = narrow();
    // Fewer keys per row on a phone, so each one stays readable and tappable.
    const { rows, width, hidden } = layout(files, wasNarrow ? 6.5 : 16);
    const depth = 1.12;
    size = { w: width + 0.7, d: rows.length * depth + 0.7 };
    const base = new THREE.Mesh(
      new RoundedBoxGeometry(size.w, 0.55, size.d, 5, 0.26),
      new THREE.MeshStandardMaterial({ color: "#c4c7d4", metalness: 0.85, roughness: 0.34 }));
    base.position.y = -0.5;
    base.receiveShadow = base.castShadow = true;
    const plate = new THREE.Mesh(
      new RoundedBoxGeometry(width + 0.16, 0.12, rows.length * depth + 0.12, 3, 0.05),
      new THREE.MeshStandardMaterial({ color: "#15161e", metalness: 0.4, roughness: 0.6 }));
    plate.position.y = -0.2;
    plate.receiveShadow = true;
    board.add(base, plate);

    rows.forEach((row, r) => {
      let x = -width / 2;
      for (const { file, w } of row) {
        const group = new THREE.Group();
        const geometry = new RoundedBoxGeometry(w - GAP, 0.52, depth - GAP, 4, 0.13);
        // Taper the top so it looks like a sculpted keycap.
        const pos = geometry.attributes.position;
        for (let i = 0; i < pos.count; i++) {
          if (pos.getY(i) > 0) {
            const k = pos.getY(i) / 0.26;
            pos.setX(i, pos.getX(i) * (1 - (0.14 / (w - GAP)) * k));
            pos.setZ(i, pos.getZ(i) * (1 - (0.14 / (depth - GAP)) * k));
          }
        }
        geometry.computeVertexNormals();
        const cap = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: file ? colorOf(file) : FILLER, roughness: 0.62, metalness: 0.04 }));
        cap.castShadow = cap.receiveShadow = true;
        group.add(cap);
        if (file) {
          const label = new THREE.Mesh(
            new THREE.PlaneGeometry(w - GAP - 0.2, ((w - GAP - 0.2) / w)),
            new THREE.MeshBasicMaterial({ map: legendTexture(file, w), transparent: true, toneMapped: false, depthWrite: false }));
          label.rotation.x = -Math.PI / 2;
          label.position.y = 0.264;
          group.add(label);
        }
        const holder = new THREE.Group();
        holder.add(group);
        holder.position.set(x + w / 2, 0.12, (r - (rows.length - 1) / 2) * depth);
        board.add(holder);
        const key = { file, cap, group, color: file ? colorOf(file) : FILLER, anim: null, hover: false };
        cap.userData.key = key;
        if (file) keys.push(key);
        x += w;
      }
    });
    fit();
    return { hidden };
  }

  function recolor(colorOf) {
    shownColor = colorOf;
    let order = 0;
    for (const key of keys) {
      const color = colorOf(key.file);
      if (color === key.color) continue;
      key.color = color;
      if (reduced.matches) key.cap.material.color.set(color);
      else key.anim = { start: performance.now() + order++ * 110, color };
    }
    request();
  }

  const ray = new THREE.Raycaster();
  const pick = (event) => {
    const box = renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((event.clientX - box.left) / box.width) * 2 - 1, -((event.clientY - box.top) / box.height) * 2 + 1), camera);
    return ray.intersectObjects(keys.map((k) => k.cap))[0]?.object.userData.key || null;
  };
  let down = null;
  renderer.domElement.addEventListener("pointerdown", (e) => { down = [e.clientX, e.clientY]; });
  renderer.domElement.addEventListener("pointerup", (e) => {
    if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 6) {
      const key = pick(e);
      if (key) onSelect(key.file);
    }
    down = null;
  });
  renderer.domElement.addEventListener("pointermove", (e) => {
    const hit = pick(e);
    for (const key of keys) key.hover = key === hit;
    renderer.domElement.style.cursor = hit ? "pointer" : "grab";
    request();
  });
  controls.addEventListener("change", request);
  new ResizeObserver(() => {
    if (shownColor && narrow() !== wasNarrow) set(shownFiles, shownColor);
    else fit();
  }).observe(host);

  return { set, recolor };
}
