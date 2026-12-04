import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

// Three.js view shared by both pages. Z is up (matching Blender and the STL):
// drag rotates, scroll or pinch zooms, the model stays centred (no panning),
// and the whole underside can be inspected.
export function createViewer(container) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#0d1516');
  const camera = new THREE.PerspectiveCamera(42, container.clientWidth / Math.max(1, container.clientHeight), 0.1, 1500);
  // Three.js defaults to Y-up, so explicitly align OrbitControls to the model axes.
  camera.up.set(0, 0, 1);
  camera.position.set(340, -380, 300);
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(container.clientWidth, container.clientHeight);
  renderer.shadowMap.enabled = true;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  container.appendChild(renderer.domElement);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0, 40);
  controls.enableDamping = true;
  controls.enablePan = false;
  controls.minPolarAngle = 0;
  controls.maxPolarAngle = Math.PI;
  controls.rotateSpeed = 0.8;
  controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
  controls.mouseButtons.RIGHT = null;
  scene.add(new THREE.HemisphereLight('#cfe7db', '#152325', 0.75));
  const key = new THREE.DirectionalLight('#fff2d3', 3.8);
  key.position.set(-180, -220, 420);
  key.castShadow = true;
  scene.add(key);
  const fill = new THREE.DirectionalLight('#8ebec5', 1.15);
  fill.position.set(260, -80, 180);
  scene.add(fill);
  const rim = new THREE.DirectionalLight('#f0a66f', 2.1);
  rim.position.set(80, 260, 320);
  scene.add(rim);

  let model = new THREE.Group();
  scene.add(model);

  // Release every GPU resource of the current model (geometry, materials and
  // the label textures), then start a new, empty one to fill.
  function newModel() {
    while (model.children.length) {
      const child = model.children.pop();
      child.traverse((object) => {
        if (object.geometry) object.geometry.dispose();
        const materials = object.material ? (Array.isArray(object.material) ? object.material : [object.material]) : [];
        materials.forEach((material) => {
          if (material.map) material.map.dispose();
          material.dispose();
        });
      });
    }
    scene.remove(model);
    model = new THREE.Group();
    scene.add(model);
    return model;
  }

  const animate = () => {
    controls.update();
    renderer.render(scene, camera);
    animationFrame = requestAnimationFrame(animate);
  };
  let animationFrame = requestAnimationFrame(animate);

  const resize = () => {
    const width = container.clientWidth, height = container.clientHeight;
    if (!width || !height) return;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height);
  };
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  window.addEventListener('resize', resize);

  return {
    scene,
    camera,
    renderer,
    controls,
    newModel,
    dispose() {
      cancelAnimationFrame(animationFrame);
      observer.disconnect();
      window.removeEventListener('resize', resize);
      newModel();
      controls.dispose();
      renderer.dispose();
    },
  };
}

// Preview-only slope label for one facet; never part of the exported model.
function makeAngleSprite(angle) {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 64;
  const context = canvas.getContext('2d');
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#17221f';
  context.font = '700 32px Manrope, Arial, sans-serif';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(`${angle}°`, canvas.width / 2, canvas.height / 2);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  // Depth testing prevents labels on far/hidden facets from being visible
  // through the mountain.
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: true, depthWrite: false }));
  sprite.scale.set(13, 6.5, 1);
  sprite.renderOrder = 5;
  return sprite;
}

// Render the finished model, but measure slope on the undecorated facets.
export function makeTerrainMesh(geometry, name, slopePositions = geometry.getAttribute('position')) {
  // An explicit base colour is a reliable fallback across WebGL colour
  // management settings.
  const material = new THREE.MeshStandardMaterial({ color: '#b7d0bc', flatShading: true, roughness: 0.8, metalness: 0, side: THREE.DoubleSide });
  const terrain = new THREE.Mesh(geometry, material);
  terrain.name = name;
  terrain.renderOrder = 1;
  terrain.frustumCulled = false;
  if (!geometry.userData.contours?.levels.length) {
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 1), new THREE.LineBasicMaterial({ color: '#30463f', transparent: true, opacity: 0.82 }));
    edges.name = 'Low-poly facet edges';
    edges.renderOrder = 3;
    terrain.add(edges);
  }
  terrain.userData.slopePositions = slopePositions;
  return terrain;
}

export function setSlopeAnglesVisible(terrain, visible) {
  if (!terrain) return;
  const existing = terrain.getObjectByName('Slope angles');
  if (existing) { existing.visible = visible; return; }
  if (!visible) return;
  const labels = new THREE.Group();
  labels.name = 'Slope angles';
  const position = terrain.userData.slopePositions;
  terrain.geometry.userData.outerFaces.forEach(([ia, ib, ic]) => {
    const a = new THREE.Vector3().fromBufferAttribute(position, ia);
    const b = new THREE.Vector3().fromBufferAttribute(position, ib);
    const c = new THREE.Vector3().fromBufferAttribute(position, ic);
    const normal = new THREE.Triangle(a, b, c).getNormal(new THREE.Vector3());
    if (normal.z < 0) normal.negate();
    const angle = Math.round(THREE.MathUtils.radToDeg(Math.atan2(Math.hypot(normal.x, normal.y), Math.abs(normal.z))));
    const label = makeAngleSprite(angle);
    label.position.copy(a.add(b).add(c).multiplyScalar(1 / 3).addScaledVector(normal, 2.0));
    labels.add(label);
  });
  terrain.add(labels);
}
