import * as THREE from './vendor/three.module.js';
import { OrbitControls } from './vendor/OrbitControls.js';
import { STLLoader } from './vendor/STLLoader.js';
import { GLTFLoader } from './vendor/GLTFLoader.js';
import { isTap } from './tap.js';
import { pickPinByRay } from './pin_pick.js';

export function createModelScene(host, { onTap, onPin, onError }) {
  const scene = new THREE.Scene();
  const BACKGROUND = { dark: '#1a1e25', light: '#e9edf1' };
  scene.background = new THREE.Color(BACKGROUND.dark);
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100000);
  camera.up.set(0, 0, 1);
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.domElement.setAttribute('aria-label', '3D model. Drag to rotate, pinch to zoom.');
  renderer.domElement.setAttribute('role', 'img');
  host.appendChild(renderer.domElement);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = false;
  controls.screenSpacePanning = true;
  scene.add(new THREE.HemisphereLight('#ffffff', '#8c99a6', 2));
  const light = new THREE.DirectionalLight('#ffffff', 2.1);
  light.position.set(100, -150, 300);
  scene.add(light);
  const parts = new THREE.Group();
  const markers = new THREE.Group();
  scene.add(parts, markers);
  let radius = 100, disposed = false, currentPins = [], mode = 'orbit';
  // GLB animation: one mixer for the loaded file, one clip active at a time.
  let mixer = null, clips = [], action = null;
  let renderFrame = null;
  const render = () => {
    if (disposed || renderFrame !== null) return;
    renderFrame = requestAnimationFrame(() => { renderFrame = null; renderer.render(scene, camera); });
  };
  const resize = () => {
    const { width, height } = host.getBoundingClientRect();
    if (!width || !height || disposed) return;
    renderer.setSize(width, height);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    render();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(host);
  controls.addEventListener('change', render);
  const cameraView = () => ({ position: camera.position.toArray(), target: controls.target.toArray() });
  const restore = (view) => {
    camera.position.fromArray(view.position);
    controls.target.fromArray(view.target);
    controls.update();
    render();
  };
  const fit = (direction = 'iso') => {
    // Skinned meshes are measured in their current pose, which needs bone matrices from before the first render.
    parts.updateMatrixWorld(true);
    parts.traverse((o) => { if (o.isSkinnedMesh) { o.skeleton.update(); o.computeBoundingBox(); o.computeBoundingSphere(); } });
    const bounds = new THREE.Box3().setFromObject(parts);
    if (bounds.isEmpty()) return;
    const center = bounds.getCenter(new THREE.Vector3());
    radius = Math.max(bounds.getBoundingSphere(new THREE.Sphere()).radius, 1);
    const vectors = { iso: [1, -1.4, 1.1], top: [0, -0.001, 1], front: [0, -1, 0.15], side: [0, -1, 0] };
    const directionVector = new THREE.Vector3(...vectors[direction]).normalize();
    const right = new THREE.Vector3().crossVectors(camera.up, directionVector).normalize();
    const upVector = new THREE.Vector3().crossVectors(directionVector, right).normalize();
    const tangent = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    let distance = 0;
    for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) {
      const offset = new THREE.Vector3(x, y, z).sub(center);
      const depth = offset.dot(directionVector);
      distance = Math.max(distance, Math.abs(offset.dot(right)) / (tangent * camera.aspect) + depth,
        Math.abs(offset.dot(upVector)) / tangent + depth);
    }
    distance *= 1.12;
    controls.target.copy(center);
    camera.position.copy(center).add(directionVector.multiplyScalar(distance));
    camera.near = radius / 1000;
    camera.far = distance + radius * 100;
    camera.updateProjectionMatrix();
    controls.minDistance = radius * 0.1;
    controls.maxDistance = radius * 30;
    controls.update();
    render();
  };
  const clearGroup = (group) => {
    for (const child of [...group.children]) {
      child.traverse((obj) => {
        obj.geometry?.dispose();
        for (const material of [obj.material].flat().filter(Boolean)) {
          for (const value of Object.values(material)) if (value?.isTexture) value.dispose();
          material.dispose();
        }
      });
      group.remove(child);
    }
  };
  const partOf = (object) => {
    for (let o = object; o; o = o.parent) if (o.userData.partId) return o.userData.partId;
    return undefined;
  };
  const setClip = (name) => {
    action?.stop();
    const clip = clips.find((c) => c.name === name);
    action = clip ? mixer.clipAction(clip) : null;
    if (action) { action.play(); action.paused = true; action.time = 0; }
    mixer?.update(0);
    render();
    return clip?.duration ?? 0;
  };
  const setTime = (time) => {
    if (!action) return 0;
    action.time = Math.max(0, Math.min(time, action.getClip().duration));
    mixer.update(0);
    render();
    return action.time;
  };
  const drawPins = (pins, selected) => {
    currentPins = pins;
    clearGroup(markers);
    currentPins.forEach((pin, index) => {
      const pos = new THREE.Vector3(...pin.position);
      const color = pin.resolved ? '#357d59' : pin.id === selected ? '#113fbc' : '#ad284b';
      const material = new THREE.MeshBasicMaterial({ color, depthTest: false });
      const dot = new THREE.Mesh(new THREE.SphereGeometry(radius * 0.013, 12, 8), material);
      dot.position.copy(pos);
      dot.renderOrder = 10;
      markers.add(dot);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = color; ctx.beginPath(); ctx.arc(32, 32, 29, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#ffffff'; ctx.font = 'bold 36px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(index + 1, 32, 34);
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), depthTest: false }));
      sprite.position.copy(pos).add(new THREE.Vector3(...pin.normal).normalize().multiplyScalar(radius * 0.055));
      sprite.scale.setScalar(radius * 0.07);
      sprite.renderOrder = 11;
      markers.add(sprite);
    });
    render();
  };
  const raycaster = new THREE.Raycaster();
  const activePointers = new Set();
  let gesture = null;
  const down = (e) => {
    activePointers.add(e.pointerId);
    if (activePointers.size === 1) gesture = { x: e.clientX, y: e.clientY, maxPointers: 1, distance: 0, pointerType: e.pointerType };
    if (gesture) gesture.maxPointers = Math.max(gesture.maxPointers, activePointers.size);
  };
  const move = (e) => {
    if (gesture) gesture.distance = Math.max(gesture.distance, Math.hypot(e.clientX - gesture.x, e.clientY - gesture.y));
  };
  const up = (e) => {
    activePointers.delete(e.pointerId);
    if (!gesture || activePointers.size) return;
    const tap = gesture;
    gesture = null;
    if (!isTap({ dx: tap.distance, dy: 0, pointerType: tap.pointerType, maxPointers: tap.maxPointers })) return;
    const rect = renderer.domElement.getBoundingClientRect();
    raycaster.setFromCamera(new THREE.Vector2((e.clientX - rect.left) / rect.width * 2 - 1, -(e.clientY - rect.top) / rect.height * 2 + 1), camera);
    const id = pickPinByRay(raycaster.ray, currentPins.map((p) => ({ annId: p.id,
      pos: markers.localToWorld(new THREE.Vector3(...p.position)), r: radius * 0.022 })));
    if (id) { onPin(id); return; }
    if (mode !== 'pin') return;
    const hit = raycaster.intersectObjects(parts.children, true).find((h) => h.face);
    if (!hit) return;
    const inverseFrame = parts.matrixWorld.clone().invert();
    const pin = { partId: partOf(hit.object), position: hit.point.clone().applyMatrix4(inverseFrame).toArray(),
      normal: hit.face.normal.clone().transformDirection(hit.object.matrixWorld).transformDirection(inverseFrame).normalize().toArray(), camera: cameraView() };
    if (action) pin.animation = { clip: action.getClip().name, time: action.time };
    onTap(pin);
  };
  const cancel = () => { activePointers.clear(); gesture = null; };
  renderer.domElement.addEventListener('pointerdown', down, true);
  renderer.domElement.addEventListener('pointermove', move, true);
  renderer.domElement.addEventListener('pointerup', up, true);
  renderer.domElement.addEventListener('pointercancel', cancel, true);
  renderer.domElement.addEventListener('webglcontextlost', (e) => { e.preventDefault(); if (!disposed) onError('The 3D view lost its graphics context. Reload the model to continue.'); });
  resize();
  return {
    async load(model, base, signal) {
      clearGroup(parts);
      mixer = null; clips = []; action = null;
      for (const group of [parts, markers]) {
        group.matrixAutoUpdate = false;
        if (model.displayTransform) group.matrix.set(...model.displayTransform);
        else group.matrix.identity();
        group.updateMatrixWorld(true);
      }
      // Sequential fetches limit memory spikes on older tablets.
      for (const part of model.parts) {
        if (model.format === 'glb') {
          const res = await fetch(`${base}/parts/${part.id}`, { signal });
          if (!res.ok) throw new Error(`Could not load ${part.name} (${res.status})`);
          const buffer = await res.arrayBuffer();
          if (disposed || signal.aborted) return;
          const gltf = await new GLTFLoader().parseAsync(buffer, '');
          if (disposed || signal.aborted) return;
          gltf.scene.userData.partId = part.id;
          parts.add(gltf.scene);
          if (gltf.animations.length) { mixer = new THREE.AnimationMixer(gltf.scene); clips = gltf.animations; setClip(clips[0].name); }
          continue;
        }
        const res = await fetch(`${base}/parts/${part.id}`, { signal });
        if (!res.ok) throw new Error(`Could not load ${part.name} (${res.status})`);
        const buffer = await res.arrayBuffer();
        if (disposed || signal.aborted) return;
        const geometry = new STLLoader().parse(buffer);
        const positions = geometry.getAttribute('position');
        if (!positions?.count || !positions.array.every(Number.isFinite)) {
          geometry.dispose(); throw new Error(`${part.name} has invalid geometry`);
        }
        geometry.computeVertexNormals();
        const mesh = new THREE.Mesh(geometry, new THREE.MeshPhongMaterial({ color: part.color, shininess: 35, side: THREE.DoubleSide }));
        mesh.userData.partId = part.id;
        parts.add(mesh);
      }
      fit();
    },
    setMode(value) { mode = value; },
    setTheme(theme) { scene.background.set(BACKGROUND[theme] ?? BACKGROUND.dark); render(); },
    drawPins, restore, fit, setClip, setTime,
    /** Clip names and lengths in seconds; empty for STL and still GLBs. */
    clips() { return clips.map((c) => ({ name: c.name, duration: c.duration })); },
    /** Plays the active clip forward by seconds, looping. Returns the new time. */
    advance(seconds) {
      if (!action) return 0;
      const duration = action.getClip().duration;
      action.time = duration > 0 ? (action.time + seconds) % duration : 0;
      mixer.update(0);
      render();
      return action.time;
    },
    capture() { renderer.render(scene, camera); return renderer.domElement.toDataURL('image/png'); },
    dispose() {
      disposed = true;
      if (renderFrame !== null) cancelAnimationFrame(renderFrame);
      observer.disconnect(); controls.dispose(); clearGroup(parts); clearGroup(markers);
      renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove();
    },
  };
}
