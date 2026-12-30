import * as THREE from 'three';
import { OrbitControls } from '../vendor/OrbitControls.js';

const DEFAULT_LAYERS = {
  prime_movers: { color: '#ff2d55', emissive: '#8a0f2e' },
  stabilizers: { color: '#00c2ff', emissive: '#00557a' },
  tight_restricting: { color: '#ff7b00', emissive: '#7c3200' },
  joints_tendons: { color: '#f4ebd9', emissive: '#6b5d47' },
};

const DEG2RAD = Math.PI / 180;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Generates procedural longitudinal striated muscle-fiber diffuse and bump textures
 * once per scene instance (<5ms, zero external network assets).
 */
function createMuscleFiberTextures() {
  const size = 256;

  // Diffuse Map: high-value off-white base with fine longitudinal fascicle striations
  // so MeshPhysicalMaterial.color tints cleanly to vivid crimson / cyan / amber.
  const diffCanvas = document.createElement('canvas');
  diffCanvas.width = size;
  diffCanvas.height = size;
  const dCtx = diffCanvas.getContext('2d');

  dCtx.fillStyle = '#ece6e6';
  dCtx.fillRect(0, 0, size, size);

  // Longitudinal fascicles along V (canvas Y)
  for (let x = 0; x < size; x += 2) {
    const wave = Math.sin(x * 0.24) * 0.5 + Math.sin(x * 0.62) * 0.35 + Math.cos(x * 0.11) * 0.15;
    const isSeam = x % 16 === 0 || x % 16 === 1;
    if (isSeam) {
      dCtx.fillStyle = 'rgba(130, 110, 118, 0.38)';
    } else {
      const shade = Math.round(212 + wave * 34);
      dCtx.fillStyle = `rgb(${shade}, ${shade - 4}, ${shade - 4})`;
    }
    dCtx.fillRect(x, 0, 2, size);
  }

  // Subtle organic transverse cross-striations & aponeurosis feathering near ends
  for (let y = 0; y < size; y += 4) {
    const alpha = 0.04 + 0.03 * Math.sin(y * 0.35);
    dCtx.fillStyle = `rgba(180, 165, 170, ${alpha.toFixed(3)})`;
    dCtx.fillRect(0, y, size, 2);
  }

  // Soft pearly tendon blend at origin/insertion ends (v near 0 and 1)
  const topGrad = dCtx.createLinearGradient(0, 0, 0, size * 0.14);
  topGrad.addColorStop(0, 'rgba(248, 244, 236, 0.72)');
  topGrad.addColorStop(1, 'rgba(248, 244, 236, 0)');
  dCtx.fillStyle = topGrad;
  dCtx.fillRect(0, 0, size, size * 0.14);

  const botGrad = dCtx.createLinearGradient(0, size * 0.86, 0, size);
  botGrad.addColorStop(0, 'rgba(248, 244, 236, 0)');
  botGrad.addColorStop(1, 'rgba(248, 244, 236, 0.72)');
  dCtx.fillStyle = botGrad;
  dCtx.fillRect(0, size * 0.86, size, size * 0.14);

  // Bump Map: grayscale fascicle ridge height map
  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d');

  for (let x = 0; x < size; x++) {
    const primary = Math.sin((x / 16) * Math.PI * 2);
    const fine = Math.sin((x / 4) * Math.PI * 2) * 0.35;
    const h = clamp(Math.round(135 + primary * 72 + fine * 35), 20, 245);
    bCtx.fillStyle = `rgb(${h},${h},${h})`;
    bCtx.fillRect(x, 0, 1, size);
  }

  const diffuseMap = new THREE.CanvasTexture(diffCanvas);
  diffuseMap.colorSpace = THREE.SRGBColorSpace;
  diffuseMap.wrapS = THREE.RepeatWrapping;
  diffuseMap.wrapT = THREE.ClampToEdgeWrapping;
  diffuseMap.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.ClampToEdgeWrapping;
  bumpMap.needsUpdate = true;

  return { diffuseMap, bumpMap };
}

/**
 * Creates a tapered anatomical tube geometry whose vertices can be updated
 * in-place along 3 control points without allocating memory per frame.
 */
function createDynamicMuscleGeometry(tubularSegments = 18, radialSegments = 12, bulgeFactor = 1.0) {
  const ringVerts = radialSegments + 1;
  const vertCount = (tubularSegments + 1) * ringVerts;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices = [];

  for (let i = 0; i <= tubularSegments; i++) {
    const v = i / tubularSegments;
    for (let j = 0; j <= radialSegments; j++) {
      const u = j / radialSegments;
      const idx = i * ringVerts + j;
      uvs[idx * 2] = u * 2.0; // double wrap circumference for crisp fascicle density
      uvs[idx * 2 + 1] = v;
    }
  }

  for (let i = 0; i < tubularSegments; i++) {
    for (let j = 0; j < radialSegments; j++) {
      const a = i * ringVerts + j;
      const b = (i + 1) * ringVerts + j;
      const c = (i + 1) * ringVerts + (j + 1);
      const d = i * ringVerts + (j + 1);
      indices.push(a, b, d);
      indices.push(b, c, d);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.userData = { tubularSegments, radialSegments, bulgeFactor };
  return geom;
}

// Pre-allocated scratch math objects to prevent GC churn during animation
const _p0 = new THREE.Vector3();
const _p1 = new THREE.Vector3();
const _p2 = new THREE.Vector3();
const _pt = new THREE.Vector3();
const _tan = new THREE.Vector3();
const _norm = new THREE.Vector3();
const _binorm = new THREE.Vector3();
const _upRef = new THREE.Vector3(0, 1, 0);
const _altRef = new THREE.Vector3(0, 0, 1);
const _projVec = new THREE.Vector3();
const _scratchDir = new THREE.Vector3();
const _scratchForearmDir = new THREE.Vector3();
const _scratchY = new THREE.Vector3();
const _scratchZ = new THREE.Vector3();
const _scratchX = new THREE.Vector3();
const _scratchMat4 = new THREE.Matrix4();
const _scratchQuat = new THREE.Quaternion();
const _parentQuat = new THREE.Quaternion();
const _irQuat = new THREE.Quaternion();
const _yAxis = new THREE.Vector3(0, 1, 0);

function updateDynamicMuscleGeometry(geom, p0, pMid, p1, baseRadius, flattenY = 1.0) {
  const { tubularSegments, radialSegments, bulgeFactor } = geom.userData;
  const posAttr = geom.getAttribute('position');
  const normAttr = geom.getAttribute('normal');
  const posArr = posAttr.array;
  const normArr = normAttr.array;
  const ringVerts = radialSegments + 1;

  for (let i = 0; i <= tubularSegments; i++) {
    const t = i / tubularSegments;
    const omt = 1 - t;
    _pt.set(
      omt * omt * p0.x + 2 * omt * t * pMid.x + t * t * p1.x,
      omt * omt * p0.y + 2 * omt * t * pMid.y + t * t * p1.y,
      omt * omt * p0.z + 2 * omt * t * pMid.z + t * t * p1.z
    );

    _tan.set(
      2 * omt * (pMid.x - p0.x) + 2 * t * (p1.x - pMid.x),
      2 * omt * (pMid.y - p0.y) + 2 * t * (p1.y - pMid.y),
      2 * omt * (pMid.z - p0.z) + 2 * t * (p1.z - pMid.z)
    );
    if (_tan.lengthSq() < 1e-8) _tan.set(0, 1, 0);
    _tan.normalize();

    const ref = Math.abs(_tan.dot(_upRef)) > 0.92 ? _altRef : _upRef;
    _norm.crossVectors(_tan, ref).normalize();
    _binorm.crossVectors(_tan, _norm).normalize();

    // Anatomical spindle taper (narrow tendon ends, fuller muscular belly)
    const belly = Math.pow(Math.sin(Math.PI * clamp(t, 0.03, 0.97)), 0.58);
    const r = baseRadius * (0.32 + 0.68 * bulgeFactor * belly);

    for (let j = 0; j <= radialSegments; j++) {
      const phi = (j / radialSegments) * Math.PI * 2;
      const cosP = Math.cos(phi);
      const sinP = Math.sin(phi) * flattenY;
      const nx = _norm.x * cosP + _binorm.x * sinP;
      const ny = _norm.y * cosP + _binorm.y * sinP;
      const nz = _norm.z * cosP + _binorm.z * sinP;

      const idx = (i * ringVerts + j) * 3;
      posArr[idx] = _pt.x + nx * r;
      posArr[idx + 1] = _pt.y + ny * r;
      posArr[idx + 2] = _pt.z + nz * r;

      const nLen = Math.hypot(nx, ny, nz) || 1;
      normArr[idx] = nx / nLen;
      normArr[idx + 1] = ny / nLen;
      normArr[idx + 2] = nz / nLen;
    }
  }

  posAttr.needsUpdate = true;
  normAttr.needsUpdate = true;
  geom.computeBoundingSphere();
}

export class ShoulderScene3D {
  constructor(containerEl, structuresMeta = [], layersMeta = [], options = {}) {
    this.containerEl = containerEl;
    this.structuresMeta = structuresMeta;
    this.options = options;

    this.movementMode = 'overhead';
    this._maxSliderValue = 180;

    this.layerPalette = { ...DEFAULT_LAYERS };
    for (const l of layersMeta || []) {
      if (l && l.id) {
        this.layerPalette[l.id] = {
          color: l.color || DEFAULT_LAYERS[l.id]?.color || '#f4ebd9',
          emissive: l.emissive || DEFAULT_LAYERS[l.id]?.emissive || '#6b5d47',
        };
      }
    }

    this.state = {
      angle: 90,
      isPlaying: false,
      isSlowMo: false,
      selectedId: null,
      highlightedIds: [],
      hiddenLayers: [],
      presetId: 'case_1a',
      movementMode: 'overhead',
      silhouetteVisible: true,
      labelsVisible: true,
      cameraView: 'hero',
    };

    this.compensation = {
      forwardDriftDeg: 4,
      internalRotationDeg: 12,
      thoracicKyphosis: 0.2,
      subacromialAlert: true,
      // Bench press kinematic parameters
      elbowAbductionDeg: 88,
      scapularProtraction: 0.78,
      anteriorGlideMm: 8,
      shrugElevation: 0.65,
      anteriorCapsuleAlert: true,
    };

    this._rhythm = {
      stDeg: 24,
      ghDeg: 66,
      displayedDeg: 90,
      mode: 'overhead',
      phaseLabelZh: '疼痛弧 60°–120°',
    };

    this._hiddenSet = new Set();
    this._highlightedSet = new Set();
    this._activeStructureIds = new Set(
      (structuresMeta || []).length > 0 ? structuresMeta.map((s) => s.id) : []
    );
    this._structureMeshes = new Map();
    this._pickables = [];
    this._dynamicStrands = [];
    this._tendonCaps = [];
    this._vertebrae = [];
    this._cervicalVertebrae = [];
    this._hoveredId = null;
    this._playDirection = 1;
    this._clock = new THREE.Clock();
    this._pulseTime = 0;
    this._disposed = false;
    this._rafId = null;
    this._silhouetteVisible = true;
    this._labelsVisible = true;
    this._lastLabelsSignature = '';
    this._labelTextMap = new Map();
    this._stressState = {
      subacromial_space: 0,
      anterior_capsule: 0,
      ac_joint: 0,
      biceps_long_head: 0,
    };

    this._raycaster = new THREE.Raycaster();
    this._pointer = new THREE.Vector2();
    this._pointerDownPos = { x: 0, y: 0 };

    const { diffuseMap, bumpMap } = createMuscleFiberTextures();
    this._muscleDiffuseMap = diffuseMap;
    this._muscleBumpMap = bumpMap;

    this._initRendererAndScene();
    this._buildStudioEnvironment();
    this._buildSkeletonRig();
    this._buildGhostSilhouette();
    this._buildBenchPressCues();
    this._buildAnatomicalStructures();

    if ((structuresMeta || []).length > 0) {
      this.updateDataMappings(structuresMeta, layersMeta);
    }

    this._applyKinematics();
    this._refreshVisualStates();
    this._bindEvents();
    this._animate();
  }

  _initRendererAndScene() {
    const width = Math.max(200, this.containerEl.clientWidth || 640);
    const height = Math.max(200, this.containerEl.clientHeight || 430);

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x060a14, 0.045);

    this.camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 45);
    this._heroCamPos = new THREE.Vector3(-2.38, 1.12, 2.34);
    this._heroTarget = new THREE.Vector3(-0.32, 0.64, 0.0);
    this.camera.position.copy(this._heroCamPos);

    this._cameraPresets = {
      hero: { pos: new THREE.Vector3(-2.38, 1.12, 2.34), target: new THREE.Vector3(-0.32, 0.64, 0.0) },
      front: { pos: new THREE.Vector3(-0.32, 0.68, 2.82), target: new THREE.Vector3(-0.30, 0.56, 0.0) },
      side: { pos: new THREE.Vector3(-2.76, 0.68, 0.10), target: new THREE.Vector3(-0.24, 0.58, 0.04) },
      back: { pos: new THREE.Vector3(-0.28, 0.72, -2.76), target: new THREE.Vector3(-0.28, 0.58, -0.05) },
      top: { pos: new THREE.Vector3(-0.34, 2.95, 0.44), target: new THREE.Vector3(-0.32, 0.52, 0.12) },
    };

    try {
      this.renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
      });
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.setSize(width, height, false);
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.22;
      this.containerEl.innerHTML = '';
      this.containerEl.appendChild(this.renderer.domElement);
    } catch (err) {
      console.error('WebGL initialization failed:', err);
      this.renderer = null;
      return;
    }

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.copy(this._heroTarget);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.minDistance = 1.35;
    this.controls.maxDistance = 6.5;
    this.controls.maxPolarAngle = Math.PI * 0.85;
    this.controls.update();
    this.resize();
  }

  _buildStudioEnvironment() {
    // 3-point clinical lighting + cool cyan rim + warm under-fill
    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x090d1a, 0.90);
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff7ed, 2.15);
    keyLight.position.set(-2.6, 3.4, 3.1);
    this.scene.add(keyLight);

    const coolRim = new THREE.DirectionalLight(0x38bdf8, 1.55);
    coolRim.position.set(2.8, 2.3, -3.2);
    this.scene.add(coolRim);

    const warmFill = new THREE.DirectionalLight(0xfbbf24, 0.55);
    warmFill.position.set(-2.8, -1.5, 1.8);
    this.scene.add(warmFill);

    // Subtle anatomical studio floor grid & dual concentric halo rings
    const floorGroup = new THREE.Group();
    floorGroup.position.set(-0.34, -0.82, 0);

    const grid = new THREE.GridHelper(3.8, 18, 0x334155, 0x162033);
    grid.material.transparent = true;
    grid.material.opacity = 0.34;
    floorGroup.add(grid);

    const ringGeom = new THREE.RingGeometry(0.95, 1.0, 64);
    ringGeom.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.24,
      side: THREE.DoubleSide,
    });
    floorGroup.add(new THREE.Mesh(ringGeom, ringMat));
    this.scene.add(floorGroup);

    // Dynamic muscle layer container in world space for cross-bone curved bands
    this.muscleWorldGroup = new THREE.Group();
    this.scene.add(this.muscleWorldGroup);

    // Selection halo ring
    const selRingGeom = new THREE.TorusGeometry(0.105, 0.011, 12, 32);
    const selRingMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.92,
    });
    this._selectionRing = new THREE.Mesh(selRingGeom, selRingMat);
    this._selectionRing.visible = false;
    this.scene.add(this._selectionRing);
  }

  _createBoneMaterial(isReferenceOnly = false) {
    if (isReferenceOnly) {
      return new THREE.MeshStandardMaterial({
        color: 0x9aa6b8,
        roughness: 0.68,
        metalness: 0.04,
        transparent: true,
        opacity: 0.30,
      });
    }
    return new THREE.MeshStandardMaterial({
      color: 0xf4ebd9,
      roughness: 0.54,
      metalness: 0.04,
      emissive: 0x1c1710,
      emissiveIntensity: 0.14,
      transparent: true,
      opacity: 0.95,
      depthWrite: true,
    });
  }

  _createCartilageMaterial() {
    return new THREE.MeshStandardMaterial({
      color: 0xd6dce5,
      roughness: 0.44,
      metalness: 0.04,
      emissive: 0x0f172a,
      emissiveIntensity: 0.12,
      transparent: true,
      opacity: 0.88,
      depthWrite: true,
    });
  }

  _createTendonMaterial() {
    return new THREE.MeshPhysicalMaterial({
      color: 0xf3ede2,
      emissive: 0x3f372a,
      emissiveIntensity: 0.14,
      roughness: 0.25,
      metalness: 0.04,
      clearcoat: 0.65,
      clearcoatRoughness: 0.20,
      transparent: true,
      opacity: 0.88,
      depthWrite: true,
    });
  }

  _buildSkeletonRig() {
    this.rootRig = new THREE.Group();
    this.scene.add(this.rootRig);

    const boneMat = this._createBoneMaterial(false);
    this._boneMat = boneMat;
    const refBoneMat = this._createBoneMaterial(true);
    this._refBoneMat = refBoneMat;
    const cartilageMat = this._createCartilageMaterial();
    this._cartilageMat = cartilageMat;
    const tendonMat = this._createTendonMaterial();
    this._tendonMat = tendonMat;

    // 1. Thoracic Spine (T12 at bottom up to T1 at top) - articulated dynamically
    this.thoraxGroup = new THREE.Group();
    this.thoraxGroup.position.set(0, -0.32, 0);
    this.rootRig.add(this.thoraxGroup);

    this.spinePickGroup = new THREE.Group();
    this.thoraxGroup.add(this.spinePickGroup);

    const spineMat = new THREE.MeshStandardMaterial({
      color: 0xf4ebd9,
      roughness: 0.54,
      metalness: 0.04,
      emissive: 0x1c1710,
      emissiveIntensity: 0.16,
      transparent: true,
      opacity: 0.94,
    });
    this._spineMat = spineMat;

    const vertBodyGeom = new THREE.CylinderGeometry(0.052, 0.056, 0.052, 16);
    const discGeom = new THREE.CylinderGeometry(0.049, 0.049, 0.015, 14);
    const discMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.48,
      transparent: true,
      opacity: 0.82,
    });
    const spinousGeom = new THREE.BoxGeometry(0.018, 0.022, 0.078);
    const transverseGeom = new THREE.BoxGeometry(0.145, 0.017, 0.020);

    for (let i = 0; i < 12; i++) {
      // i=0 is T12 (bottom), i=11 is T1 (top)
      const vGroup = new THREE.Group();
      const s = 1 - i * 0.022;
      const body = new THREE.Mesh(vertBodyGeom, spineMat);
      body.scale.set(s * 1.06, 1, s * 0.94);
      vGroup.add(body);

      const disc = new THREE.Mesh(discGeom, discMat);
      disc.position.y = 0.034;
      disc.scale.set(s * 1.04, 1, s * 0.92);
      vGroup.add(disc);

      const spinous = new THREE.Mesh(spinousGeom, spineMat);
      spinous.position.set(0, -0.016, -0.056);
      spinous.rotation.x = 0.50;
      spinous.scale.setScalar(s);
      vGroup.add(spinous);

      const trans = new THREE.Mesh(transverseGeom, spineMat);
      trans.position.set(0, 0.005, -0.026);
      trans.scale.setScalar(s);
      vGroup.add(trans);

      this.spinePickGroup.add(vGroup);
      this._vertebrae.push(vGroup);
    }

    // Upper thorax / ribcage container
    this.upperThoraxGroup = new THREE.Group();
    this.upperThoraxGroup.position.set(0, 0.35, 0);
    this.thoraxGroup.add(this.upperThoraxGroup);

    // Sculpted Sternum: Manubrium (with jugular & clavicular notches) + Body + Xiphoid
    const manubShape = new THREE.Shape();
    manubShape.moveTo(-0.072, 0.048);  // left clavicular notch outer
    manubShape.lineTo(-0.034, 0.052);
    manubShape.quadraticCurveTo(0, 0.024, 0.034, 0.052); // jugular notch dip
    manubShape.lineTo(0.072, 0.048);   // right clavicular notch outer
    manubShape.lineTo(0.046, -0.055);
    manubShape.lineTo(-0.046, -0.055);
    manubShape.closePath();

    const manubGeom = new THREE.ExtrudeGeometry(manubShape, {
      depth: 0.024,
      bevelEnabled: true,
      bevelSegments: 3,
      steps: 1,
      bevelSize: 0.007,
      bevelThickness: 0.007,
    });
    const manubrium = new THREE.Mesh(manubGeom, boneMat);
    manubrium.position.set(0, 0.515, 0.268);
    manubrium.rotation.x = -0.24;
    this.upperThoraxGroup.add(manubrium);

    const bodyShape = new THREE.Shape();
    bodyShape.moveTo(-0.040, 0.21);
    bodyShape.lineTo(0.040, 0.21);
    bodyShape.lineTo(0.046, -0.06);
    bodyShape.lineTo(0.028, -0.21);
    bodyShape.lineTo(-0.028, -0.21);
    bodyShape.lineTo(-0.046, -0.06);
    bodyShape.closePath();

    const bodyGeom = new THREE.ExtrudeGeometry(bodyShape, {
      depth: 0.020,
      bevelEnabled: true,
      bevelSegments: 2,
      steps: 1,
      bevelSize: 0.006,
      bevelThickness: 0.006,
    });
    const sternalBody = new THREE.Mesh(bodyGeom, boneMat);
    sternalBody.position.set(0, 0.26, 0.305);
    sternalBody.rotation.x = -0.14;
    this.upperThoraxGroup.add(sternalBody);

    const xiphoid = new THREE.Mesh(new THREE.ConeGeometry(0.022, 0.075, 8), cartilageMat);
    xiphoid.rotation.x = Math.PI - 0.14;
    xiphoid.position.set(0, 0.015, 0.325);
    this.upperThoraxGroup.add(xiphoid);

    // 9 Pairs of Sculpted Curved Ribs + Anterior Costal Cartilage Bridges
    for (let r = 0; r < 9; r++) {
      const t = r / 8; // 0 top, 1 bottom
      const yTop = 0.52 - t * 0.66;
      const rx = 0.245 + Math.sin(t * Math.PI * 0.85) * 0.185;
      const rzFront = 0.25 + Math.sin(t * Math.PI * 0.78) * 0.11;
      const rzBack = -0.22;
      const ySternumDrop = r >= 6 ? -0.02 : -0.06;

      // Right osseous rib (-X) -> costochondral junction
      const rightRibCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-0.04, yTop + 0.03, rzBack),
        new THREE.Vector3(-rx * 0.84, yTop + 0.01, -0.08),
        new THREE.Vector3(-rx, yTop - 0.02, 0.08),
        new THREE.Vector3(-rx * 0.72, yTop - 0.05, rzFront),
      ]);
      this.upperThoraxGroup.add(
        new THREE.Mesh(new THREE.TubeGeometry(rightRibCurve, 18, 0.0115, 8, false), boneMat)
      );

      // Right costal cartilage bridge (#d6dce5) -> sternum / costal arch
      const rightCartCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-rx * 0.72, yTop - 0.05, rzFront),
        new THREE.Vector3(-rx * 0.36, yTop + ySternumDrop * 0.9, rzFront + 0.025),
        new THREE.Vector3(-0.042, yTop + (r >= 6 ? 0.04 : ySternumDrop), rzFront + 0.03),
      ]);
      this.upperThoraxGroup.add(
        new THREE.Mesh(new THREE.TubeGeometry(rightCartCurve, 10, 0.0105, 8, false), cartilageMat)
      );

      // Left osseous rib (+X) subtle reference
      const leftRibCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0.04, yTop + 0.03, rzBack),
        new THREE.Vector3(rx * 0.84, yTop + 0.01, -0.08),
        new THREE.Vector3(rx, yTop - 0.02, 0.08),
        new THREE.Vector3(rx * 0.72, yTop - 0.05, rzFront),
      ]);
      this.upperThoraxGroup.add(
        new THREE.Mesh(new THREE.TubeGeometry(leftRibCurve, 16, 0.010, 7, false), refBoneMat)
      );

      const leftCartCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(rx * 0.72, yTop - 0.05, rzFront),
        new THREE.Vector3(rx * 0.36, yTop + ySternumDrop * 0.9, rzFront + 0.025),
        new THREE.Vector3(0.042, yTop + (r >= 6 ? 0.04 : ySternumDrop), rzFront + 0.03),
      ]);
      this.upperThoraxGroup.add(
        new THREE.Mesh(new THREE.TubeGeometry(leftCartCurve, 8, 0.009, 7, false), refBoneMat)
      );
    }

    // Articulated Cervical Stack (C7 -> C4) + Subtle Skull Reference bridged from T1
    this.headRefGroup = new THREE.Group();
    this.headRefGroup.position.set(0, 0.56, -0.15);
    this.upperThoraxGroup.add(this.headRefGroup);

    const cervBodyGeom = new THREE.CylinderGeometry(0.034, 0.037, 0.040, 12);
    const cervSpinGeom = new THREE.BoxGeometry(0.014, 0.016, 0.052);
    const cervTransGeom = new THREE.BoxGeometry(0.105, 0.013, 0.016);
    for (let c = 0; c < 4; c++) {
      const cGroup = new THREE.Group();
      cGroup.position.set(0, 0.01 + c * 0.052, -0.02 + c * 0.012);
      cGroup.rotation.x = 0.06 - c * 0.04;
      cGroup.add(new THREE.Mesh(cervBodyGeom, boneMat));

      const cDisc = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.012, 10), discMat);
      cDisc.position.y = 0.026;
      cGroup.add(cDisc);

      const cSpin = new THREE.Mesh(cervSpinGeom, boneMat);
      cSpin.position.set(0, -0.008, -0.040);
      cSpin.rotation.x = 0.35;
      cGroup.add(cSpin);

      const cTrans = new THREE.Mesh(cervTransGeom, boneMat);
      cTrans.position.set(0, 0.004, -0.016);
      cGroup.add(cTrans);

      this.headRefGroup.add(cGroup);
      this._cervicalVertebrae.push(cGroup);
    }

    const headSphere = new THREE.Mesh(new THREE.SphereGeometry(0.135, 20, 16), refBoneMat);
    headSphere.scale.set(0.82, 1.08, 0.94);
    headSphere.position.set(0, 0.41, 0.07);
    this.headRefGroup.add(headSphere);

    const earMarker = new THREE.Mesh(
      new THREE.CylinderGeometry(0.016, 0.016, 0.032, 10),
      new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.65, transparent: true, opacity: 0.48 })
    );
    earMarker.position.set(-0.118, 0.38, 0.04);
    this.headRefGroup.add(earMarker);

    // World-vertical 180° overhead target plumb line anchored to rootRig
    const plumbGeom = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-0.60, 0.34, -0.12),
      new THREE.Vector3(-0.60, 1.82, -0.12),
    ]);
    const plumbMat = new THREE.LineDashedMaterial({
      color: 0x38bdf8,
      dashSize: 0.06,
      gapSize: 0.04,
      transparent: true,
      opacity: 0.50,
    });
    this._plumbLine = new THREE.Line(plumbGeom, plumbMat);
    this._plumbLine.computeLineDistances();
    this.rootRig.add(this._plumbLine);

    // 2. Right Clavicle (S-curved Sternoclavicular -> Acromioclavicular)
    this.claviclePivot = new THREE.Group();
    this.claviclePivot.position.set(-0.07, 0.56, 0.25);
    this.upperThoraxGroup.add(this.claviclePivot);

    const clavCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(-0.15, 0.022, 0.045),
      new THREE.Vector3(-0.33, 0.032, -0.075),
      new THREE.Vector3(-0.48, 0.042, -0.22),
    ]);
    this.claviclePivot.add(new THREE.Mesh(new THREE.TubeGeometry(clavCurve, 22, 0.021, 10, false), boneMat));

    const sternalEnd = new THREE.Mesh(new THREE.SphereGeometry(0.028, 12, 10), boneMat);
    this.claviclePivot.add(sternalEnd);

    const acromialEnd = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.024, 0.044), boneMat);
    acromialEnd.position.set(-0.475, 0.042, -0.218);
    acromialEnd.rotation.y = 0.45;
    this.claviclePivot.add(acromialEnd);

    this.acAnchor = new THREE.Object3D();
    this.acAnchor.position.set(-0.48, 0.042, -0.22);
    this.claviclePivot.add(this.acAnchor);

    // 3. Sculpted Right Scapula (Triangular blade + curved spine + broadened acromion + hooked coracoid + concave glenoid cup)
    this.scapulaPivot = new THREE.Group();
    this.scapulaPivot.position.set(-0.38, 0.36, -0.26);
    this.upperThoraxGroup.add(this.scapulaPivot);

    const scapShape = new THREE.Shape();
    scapShape.moveTo(0.115, 0.145);  // Superior angle
    scapShape.quadraticCurveTo(0.0, 0.11, -0.17, 0.082); // Suprascapular notch -> glenoid neck
    scapShape.lineTo(-0.145, -0.05);
    scapShape.lineTo(-0.085, -0.19); // Axillary lateral border
    scapShape.quadraticCurveTo(-0.02, -0.34, 0.052, -0.355); // Inferior angle
    scapShape.lineTo(0.122, -0.13);  // Medial border
    scapShape.closePath();

    const scapExtrude = new THREE.ExtrudeGeometry(scapShape, {
      depth: 0.020,
      bevelEnabled: true,
      bevelSegments: 3,
      steps: 1,
      bevelSize: 0.008,
      bevelThickness: 0.008,
    });
    // Subtle dorsal curvature on scapula vertices so blade hugs ribcage
    const sPos = scapExtrude.attributes.position;
    for (let i = 0; i < sPos.count; i++) {
      const sx = sPos.getX(i);
      const sy = sPos.getY(i);
      const dorsalBend = (sx * sx) * 0.45 - Math.max(0, -sy) * 0.04;
      sPos.setZ(i, sPos.getZ(i) + dorsalBend);
    }
    scapExtrude.computeVertexNormals();
    const scapBlade = new THREE.Mesh(scapExtrude, boneMat);
    scapBlade.position.set(0, 0, -0.011);
    this.scapulaPivot.add(scapBlade);

    // Prominent curved Scapular Spine -> broadened overhanging Acromion
    const spineAcromionCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.118, 0.048, -0.022),
      new THREE.Vector3(-0.015, 0.078, -0.046),
      new THREE.Vector3(-0.155, 0.118, -0.036),
      new THREE.Vector3(-0.225, 0.138, 0.052),
    ]);
    this.scapulaPivot.add(
      new THREE.Mesh(new THREE.TubeGeometry(spineAcromionCurve, 22, 0.021, 10, false), boneMat)
    );

    const acromionShape = new THREE.Shape();
    acromionShape.moveTo(-0.045, -0.055);
    acromionShape.quadraticCurveTo(0.05, -0.06, 0.052, 0.0);
    acromionShape.quadraticCurveTo(0.048, 0.06, -0.042, 0.055);
    acromionShape.closePath();
    const acromionGeom = new THREE.ExtrudeGeometry(acromionShape, {
      depth: 0.016,
      bevelEnabled: true,
      bevelSegments: 2,
      bevelSize: 0.006,
      bevelThickness: 0.006,
    });
    acromionGeom.rotateX(Math.PI / 2);
    const acromionPlate = new THREE.Mesh(acromionGeom, boneMat);
    acromionPlate.position.set(-0.205, 0.145, 0.045);
    acromionPlate.rotation.z = 0.12;
    this.scapulaPivot.add(acromionPlate);

    // Hooked Coracoid Process
    const coracoidCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.13, 0.09, 0.01),
      new THREE.Vector3(-0.135, 0.082, 0.112),
      new THREE.Vector3(-0.098, 0.052, 0.156),
    ]);
    this.scapulaPivot.add(new THREE.Mesh(new THREE.TubeGeometry(coracoidCurve, 14, 0.016, 8, false), boneMat));

    // Concave Glenoid Cup (rim torus + recessed fossa disc)
    const glenoidRim = new THREE.Mesh(new THREE.TorusGeometry(0.048, 0.014, 10, 20), boneMat);
    glenoidRim.rotation.y = Math.PI / 2;
    glenoidRim.position.set(-0.188, 0.025, 0.032);
    this.scapulaPivot.add(glenoidRim);

    const glenoidFossa = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.048, 0.022, 16), boneMat);
    glenoidFossa.rotation.z = Math.PI / 2;
    glenoidFossa.position.set(-0.178, 0.025, 0.032);
    this.scapulaPivot.add(glenoidFossa);

    // 4. Glenohumeral Joint & Sculpted Humerus + Forearm + Hand
    this.ghPivot = new THREE.Group();
    this.ghPivot.position.set(-0.23, 0.02, 0.04);
    this.scapulaPivot.add(this.ghPivot);

    this.humerusGroup = new THREE.Group();
    this.ghPivot.add(this.humerusGroup);

    // Humeral Head + Anatomical Neck Collar
    const humHead = new THREE.Mesh(new THREE.SphereGeometry(0.070, 22, 18), boneMat);
    this.humerusGroup.add(humHead);

    const anatNeck = new THREE.Mesh(new THREE.CylinderGeometry(0.050, 0.044, 0.036, 16), boneMat);
    anatNeck.position.set(-0.012, -0.044, 0.0);
    anatNeck.rotation.z = -0.25;
    this.humerusGroup.add(anatNeck);

    // Distinct Greater Tubercle (-X lateral) & Lesser Tubercle (+Z anterior) creating Bicipital Groove
    const greaterTub = new THREE.Mesh(new THREE.SphereGeometry(0.036, 14, 12), boneMat);
    greaterTub.scale.set(0.95, 1.18, 1.05);
    greaterTub.position.set(-0.054, 0.012, 0.004);
    this.humerusGroup.add(greaterTub);

    const lesserTub = new THREE.Mesh(new THREE.SphereGeometry(0.029, 14, 12), boneMat);
    lesserTub.scale.set(0.92, 1.15, 0.95);
    lesserTub.position.set(-0.008, -0.006, 0.058);
    this.humerusGroup.add(lesserTub);

    // Contoured Humeral Shaft + Deltoid Tuberosity ridge
    const humShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.028, 0.56, 16), boneMat);
    humShaft.position.set(0, -0.30, 0);
    this.humerusGroup.add(humShaft);

    const deltoidTuberosity = new THREE.Mesh(new THREE.SphereGeometry(0.022, 10, 10), boneMat);
    deltoidTuberosity.scale.set(0.65, 2.6, 0.85);
    deltoidTuberosity.position.set(-0.026, -0.22, 0.008);
    this.humerusGroup.add(deltoidTuberosity);

    // Flared Distal Medial & Lateral Epicondyles + Trochlea/Capitellum
    const epicondyleBar = new THREE.Mesh(new THREE.CylinderGeometry(0.033, 0.033, 0.118, 16), boneMat);
    epicondyleBar.rotation.z = Math.PI / 2;
    epicondyleBar.position.set(0, -0.578, 0);
    this.humerusGroup.add(epicondyleBar);

    const latEpi = new THREE.Mesh(new THREE.SphereGeometry(0.024, 10, 10), boneMat);
    latEpi.position.set(-0.058, -0.568, 0);
    this.humerusGroup.add(latEpi);

    const medEpi = new THREE.Mesh(new THREE.SphereGeometry(0.026, 10, 10), boneMat);
    medEpi.position.set(0.058, -0.568, 0);
    this.humerusGroup.add(medEpi);

    // Forearm (Radius + Ulna + Olecranon + Sculpted Hand & Thumb)
    this.forearmGroup = new THREE.Group();
    this.forearmGroup.position.set(0, -0.58, 0);
    this.forearmGroup.rotation.x = -0.26;
    this.humerusGroup.add(this.forearmGroup);

    const olecranon = new THREE.Mesh(new THREE.SphereGeometry(0.026, 12, 10), boneMat);
    olecranon.position.set(0.015, 0.015, -0.028);
    this.forearmGroup.add(olecranon);

    const radiusBone = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.022, 0.44, 12), boneMat);
    radiusBone.position.set(-0.024, -0.22, 0.005);
    this.forearmGroup.add(radiusBone);

    const ulnaBone = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.015, 0.44, 12), boneMat);
    ulnaBone.position.set(0.022, -0.22, -0.005);
    this.forearmGroup.add(ulnaBone);

    const handMarker = new THREE.Mesh(new THREE.BoxGeometry(0.078, 0.125, 0.024), boneMat);
    handMarker.position.set(0, -0.49, 0.01);
    this.forearmGroup.add(handMarker);

    this._handGripAnchor = this._makeAnchor(this.forearmGroup, 0, -0.49, 0.01);

    const thumbMarker = new THREE.Mesh(
      new THREE.CylinderGeometry(0.011, 0.011, 0.068, 10),
      new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0369a1, emissiveIntensity: 0.4, transparent: true, opacity: 0.85 })
    );
    thumbMarker.position.set(-0.048, -0.46, 0.032);
    thumbMarker.rotation.z = 0.48;
    this.forearmGroup.add(thumbMarker);
  }

  /**
   * Translucent dark-glass upper torso, shoulder caps, neck, and head profile
   * (with subtle nose & ear landmarks) so front/back & ear-to-arm alignment are obvious.
   */
  _buildGhostSilhouette() {
    this.ghostMat = new THREE.MeshPhysicalMaterial({
      color: 0x3b82f6,
      emissive: 0x0b162c,
      emissiveIntensity: 0.25,
      roughness: 0.2,
      metalness: 0.05,
      clearcoat: 0.8,
      transparent: true,
      opacity: 0.10,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    this.ghostTorsoGroup = new THREE.Group();
    this.upperThoraxGroup.add(this.ghostTorsoGroup);

    // Sculpted upper torso shell (Lathe profile scaled into elliptical chest/back cross-section)
    const torsoPts = [
      new THREE.Vector2(0.01, -0.22),
      new THREE.Vector2(0.36, -0.20),
      new THREE.Vector2(0.42, 0.06),
      new THREE.Vector2(0.48, 0.34),
      new THREE.Vector2(0.46, 0.50),
      new THREE.Vector2(0.24, 0.58),
      new THREE.Vector2(0.11, 0.62),
    ];
    const torsoGeom = new THREE.LatheGeometry(torsoPts, 28);
    const torsoMesh = new THREE.Mesh(torsoGeom, this.ghostMat);
    torsoMesh.scale.set(1.06, 1.0, 0.68);
    torsoMesh.position.set(0, 0.0, 0.03);
    this.ghostTorsoGroup.add(torsoMesh);

    // Subtle right & left shoulder silhouette caps
    const capGeom = new THREE.SphereGeometry(0.145, 18, 14);
    const rightCap = new THREE.Mesh(capGeom, this.ghostMat);
    rightCap.scale.set(0.95, 1.05, 0.92);
    rightCap.position.set(-0.54, 0.42, -0.02);
    this.ghostTorsoGroup.add(rightCap);

    const leftCap = new THREE.Mesh(capGeom, this.ghostMat);
    leftCap.scale.set(0.95, 1.05, 0.92);
    leftCap.position.set(0.54, 0.42, -0.02);
    this.ghostTorsoGroup.add(leftCap);

    // Neck & Head silhouette attached to headRefGroup so head tracks cervical posture
    this.ghostHeadGroup = new THREE.Group();
    this.headRefGroup.add(this.ghostHeadGroup);

    const neckShell = new THREE.Mesh(new THREE.CylinderGeometry(0.088, 0.115, 0.24, 18), this.ghostMat);
    neckShell.position.set(0, 0.14, 0.02);
    this.ghostHeadGroup.add(neckShell);

    const craniumShell = new THREE.Mesh(new THREE.SphereGeometry(0.178, 22, 18), this.ghostMat);
    craniumShell.scale.set(0.84, 1.15, 1.02);
    craniumShell.position.set(0, 0.40, 0.07);
    this.ghostHeadGroup.add(craniumShell);

    // Subtle nose bridge (+Z anterior orientation landmark)
    const noseBridge = new THREE.Mesh(new THREE.ConeGeometry(0.024, 0.068, 8), this.ghostMat);
    noseBridge.rotation.x = Math.PI * 0.44;
    noseBridge.position.set(0, 0.39, 0.255);
    this.ghostHeadGroup.add(noseBridge);

    // Subtle jaw contour (+Z/-Y)
    const jawShell = new THREE.Mesh(new THREE.SphereGeometry(0.098, 14, 12), this.ghostMat);
    jawShell.scale.set(0.92, 0.85, 1.12);
    jawShell.position.set(0, 0.29, 0.115);
    this.ghostHeadGroup.add(jawShell);

    // Subtle ear contours (-X and +X lateral ear-to-arm alignment landmark)
    const earShellGeom = new THREE.TorusGeometry(0.024, 0.008, 8, 16);
    const rightEarShell = new THREE.Mesh(earShellGeom, this.ghostMat);
    rightEarShell.rotation.y = Math.PI / 2;
    rightEarShell.position.set(-0.146, 0.38, 0.045);
    this.ghostHeadGroup.add(rightEarShell);

    const leftEarShell = new THREE.Mesh(earShellGeom, this.ghostMat);
    leftEarShell.rotation.y = Math.PI / 2;
    leftEarShell.position.set(0.146, 0.38, 0.045);
    this.ghostHeadGroup.add(leftEarShell);
  }

  /**
   * Subtle translucent bench pad (-Z behind scapulae) & barbell shaft guide (+Z)
   * shown only in 'bench_press' mode so upright anatomical axes stay 100% consistent.
   */
  _buildBenchPressCues() {
    this.benchCueGroup = new THREE.Group();
    this.benchCueGroup.visible = false;
    this.rootRig.add(this.benchCueGroup);

    const benchMat = new THREE.MeshPhysicalMaterial({
      color: 0x1e293b,
      emissive: 0x0f172a,
      emissiveIntensity: 0.35,
      roughness: 0.25,
      clearcoat: 0.6,
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
    });
    const benchPad = new THREE.Mesh(new THREE.BoxGeometry(0.46, 1.05, 0.07), benchMat);
    benchPad.position.set(0, 0.14, -0.34);
    this.benchCueGroup.add(benchPad);

    const benchEdgeMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.38,
    });
    const benchEdges = new THREE.LineSegments(new THREE.EdgesGeometry(benchPad.geometry), benchEdgeMat);
    benchEdges.position.copy(benchPad.position);
    this.benchCueGroup.add(benchEdges);

    // Translucent barbell shaft guide aligned horizontally along X-axis
    const barMat = new THREE.MeshPhysicalMaterial({
      color: 0x94a3b8,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.25,
      roughness: 0.25,
      metalness: 0.6,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });
    this._barbellMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 1.75, 16), barMat);
    this._barbellMesh.rotation.z = Math.PI / 2;
    this._barbellMesh.position.set(-0.08, 0.22, 0.85);
    this.benchCueGroup.add(this._barbellMesh);

    const sleeveGeom = new THREE.CylinderGeometry(0.030, 0.030, 0.16, 14);
    const rightSleeve = new THREE.Mesh(sleeveGeom, barMat);
    rightSleeve.rotation.z = 0;
    rightSleeve.position.set(0, -0.92, 0);
    this._barbellMesh.add(rightSleeve);

    const leftSleeve = new THREE.Mesh(sleeveGeom, barMat);
    leftSleeve.rotation.z = 0;
    leftSleeve.position.set(0, 0.92, 0);
    this._barbellMesh.add(leftSleeve);
  }

  _makeAnchor(parent, x, y, z) {
    const obj = new THREE.Object3D();
    obj.position.set(x, y, z);
    parent.add(obj);
    return obj;
  }

  _registerStructure(id, layerId, group, material, opts = {}) {
    const meshes = [];
    group.traverse((child) => {
      if (child.isMesh && !child.userData.isTendonCap) {
        child.userData.structureId = id;
        child.userData.layerId = layerId;
        meshes.push(child);
        this._pickables.push(child);
      } else if (child.isMesh && child.userData.isTendonCap) {
        child.userData.structureId = id;
        this._pickables.push(child);
      }
    });
    this._structureMeshes.set(id, {
      id,
      layerId,
      group,
      meshes,
      material,
      baseOpacity: opts.baseOpacity ?? 0.72,
      isJointOverlay: !!opts.isJointOverlay,
      labelAnchor: opts.labelAnchor || null,
    });
  }

  _createLayerMaterial(layerId, baseOpacity = 0.72, isJoint = false) {
    const pal = this.layerPalette[layerId] || DEFAULT_LAYERS.joints_tendons;
    if (isJoint) {
      return new THREE.MeshPhysicalMaterial({
        color: new THREE.Color(pal.color),
        emissive: new THREE.Color(pal.emissive),
        emissiveIntensity: 0.34,
        roughness: 0.25,
        metalness: 0.05,
        clearcoat: 0.65,
        clearcoatRoughness: 0.20,
        transparent: true,
        opacity: baseOpacity,
        depthWrite: false,
      });
    }
    return new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(pal.color),
      emissive: new THREE.Color(pal.emissive),
      emissiveIntensity: 0.36,
      map: this._muscleDiffuseMap,
      bumpMap: this._muscleBumpMap,
      bumpScale: 0.030,
      roughness: 0.34,
      metalness: 0.06,
      clearcoat: 0.52,
      clearcoatRoughness: 0.24,
      transparent: true,
      opacity: baseOpacity,
      depthWrite: false,
    });
  }

  _addDynamicBand(group, material, a0, aMid, a1, radius, bulgeFactor = 1.0, flattenY = 0.8) {
    const geom = createDynamicMuscleGeometry(18, 12, bulgeFactor);
    const mesh = new THREE.Mesh(geom, material);
    group.add(mesh);
    this._dynamicStrands.push({
      mesh,
      geom,
      a0,
      aMid,
      a1,
      radius,
      flattenY,
    });
    return mesh;
  }

  _addTendonCap(group, anchor, radius = 0.022, scale = [1.2, 0.7, 1.0]) {
    const cap = new THREE.Mesh(new THREE.SphereGeometry(radius, 12, 10), this._tendonMat);
    cap.scale.set(scale[0], scale[1], scale[2]);
    cap.userData.isTendonCap = true;
    group.add(cap);
    this._tendonCaps.push({ mesh: cap, anchor });
    return cap;
  }

  _buildAnatomicalStructures() {
    const T = this.upperThoraxGroup;
    const S = this.scapulaPivot;
    const H = this.humerusGroup;
    const C = this.claviclePivot;

    // --- 1. PRIME MOVERS (#ff2d55) ---
    // anterior_deltoid (3 fascicle bands + deltoid tuberosity tendon cap)
    {
      const g = new THREE.Group();
      this.muscleWorldGroup.add(g);
      const mat = this._createLayerMaterial('prime_movers', 0.74);
      const hIns = this._makeAnchor(H, -0.036, -0.22, 0.024);
      const midAnchor = this._makeAnchor(H, -0.055, -0.055, 0.088);
      this._addDynamicBand(g, mat, this._makeAnchor(C, -0.31, 0.025, -0.035), this._makeAnchor(H, -0.045, -0.06, 0.096), hIns, 0.032, 1.16);
      this._addDynamicBand(g, mat, this._makeAnchor(C, -0.39, 0.032, -0.105), midAnchor, hIns, 0.034, 1.18);
      this._addDynamicBand(g, mat, this._makeAnchor(C, -0.45, 0.038, -0.175), this._makeAnchor(H, -0.075, -0.05, 0.068), hIns, 0.030, 1.10);
      this._addTendonCap(g, hIns, 0.020, [0.9, 1.6, 0.9]);
      this._registerStructure('anterior_deltoid', 'prime_movers', g, mat, { labelAnchor: midAnchor });
    }

    // middle_deltoid (multipennate acromial fan + tuberosity tendon)
    {
      const g = new THREE.Group();
      this.muscleWorldGroup.add(g);
      const mat = this._createLayerMaterial('prime_movers', 0.72);
      const hIns = this._makeAnchor(H, -0.042, -0.23, 0.0);
      const midAnchor = this._makeAnchor(H, -0.098, -0.03, 0.0);
      this._addDynamicBand(g, mat, this._makeAnchor(S, -0.20, 0.138, 0.06), this._makeAnchor(H, -0.094, -0.03, 0.028), hIns, 0.034, 1.18);
      this._addDynamicBand(g, mat, this._makeAnchor(S, -0.21, 0.140, 0.02), midAnchor, hIns, 0.036, 1.22);
      this._addDynamicBand(g, mat, this._makeAnchor(S, -0.20, 0.132, -0.02), this._makeAnchor(H, -0.094, -0.03, -0.026), hIns, 0.032, 1.14);
      this._addTendonCap(g, hIns, 0.021, [0.85, 1.7, 0.9]);
      this._registerStructure('middle_deltoid', 'prime_movers', g, mat, { labelAnchor: midAnchor });
    }

    // upper_trapezius
    {
      const g = new THREE.Group();
      this.muscleWorldGroup.add(g);
      const mat = this._createLayerMaterial('prime_movers', 0.70);
      const midAnchor = this._makeAnchor(T, -0.19, 0.61, -0.14);
      this._addDynamicBand(
        g, mat,
        this._makeAnchor(this.headRefGroup, -0.02, 0.25, -0.07),
        this._makeAnchor(T, -0.15, 0.64, -0.12),
        this._makeAnchor(C, -0.39, 0.045, -0.14),
        0.036, 1.12, 0.62
      );
      this._addDynamicBand(
        g, mat,
        this._makeAnchor(this.headRefGroup, -0.02, 0.10, -0.08),
        midAnchor,
        this._makeAnchor(S, -0.16, 0.135, -0.02),
        0.035, 1.08, 0.62
      );
      this._registerStructure('upper_trapezius', 'prime_movers', g, mat, { labelAnchor: midAnchor });
    }

    // --- 2. STABILIZERS (#00c2ff) ---
    // serratus_anterior (4 iconic digitations wrapping lateral ribs -> medial scapular border)
    {
      const g = new THREE.Group();
      this.muscleWorldGroup.add(g);
      const mat = this._createLayerMaterial('stabilizers', 0.74);
      const ribAnchors = [
        [-0.31, 0.36, 0.16, -0.38, 0.36, -0.09, 0.09, 0.07, 0.02],
        [-0.35, 0.26, 0.18, -0.41, 0.26, -0.09, 0.10, -0.06, 0.02],
        [-0.37, 0.16, 0.18, -0.42, 0.16, -0.10, 0.08, -0.20, 0.02],
        [-0.36, 0.06, 0.16, -0.41, 0.06, -0.11, 0.05, -0.33, 0.02],
      ];
      let labelAnchor = null;
      for (let i = 0; i < ribAnchors.length; i++) {
        const [rx, ry, rz, mx, my, mz, sx, sy, sz] = ribAnchors[i];
        const mid = this._makeAnchor(T, mx, my, mz);
        if (i === 1) labelAnchor = mid;
        this._addDynamicBand(
          g, mat,
          this._makeAnchor(T, rx, ry, rz),
          mid,
          this._makeAnchor(S, sx, sy, sz),
          0.023, 0.98, 0.58
        );
      }
      this._registerStructure('serratus_anterior', 'stabilizers', g, mat, { labelAnchor });
    }

    // lower_trapezius (T6-T11 spinous processes -> medial scapular spine)
    {
      const g = new THREE.Group();
      this.muscleWorldGroup.add(g);
      const mat = this._createLayerMaterial('stabilizers', 0.72);
      const midAnchor = this._makeAnchor(T, -0.13, 0.21, -0.28);
      this._addDynamicBand(
        g, mat,
        this._makeAnchor(T, -0.015, 0.10, -0.26),
        midAnchor,
        this._makeAnchor(S, 0.09, 0.05, -0.03),
        0.031, 1.08, 0.54
      );
      this._addDynamicBand(
        g, mat,
        this._makeAnchor(T, -0.015, -0.06, -0.25),
        this._makeAnchor(T, -0.14, 0.14, -0.28),
        this._makeAnchor(S, 0.05, 0.06, -0.035),
        0.029, 1.02, 0.54
      );
      this._registerStructure('lower_trapezius', 'stabilizers', g, mat, { labelAnchor: midAnchor });
    }

    // NEW V2: mid_trapezius (T1-T5 spinous processes -> acromion & lateral scapular spine)
    {
      const g = new THREE.Group();
      this.muscleWorldGroup.add(g);
      const mat = this._createLayerMaterial('stabilizers', 0.72);
      const midAnchor = this._makeAnchor(T, -0.18, 0.42, -0.27);
      this._addDynamicBand(
        g, mat,
        this._makeAnchor(T, -0.015, 0.47, -0.25),
        midAnchor,
        this._makeAnchor(S, -0.13, 0.125, -0.032),
        0.032, 1.08, 0.52
      );
      this._addDynamicBand(
        g, mat,
        this._makeAnchor(T, -0.015, 0.34, -0.26),
        this._makeAnchor(T, -0.16, 0.36, -0.28),
        this._makeAnchor(S, -0.03, 0.085, -0.042),
        0.030, 1.04, 0.52
      );
      this._registerStructure('mid_trapezius', 'stabilizers', g, mat, { labelAnchor: midAnchor });
    }

    // NEW V2: rhomboids (C7-T5 spinous processes -> medial scapular border)
    {
      const g = new THREE.Group();
      this.muscleWorldGroup.add(g);
      const mat = this._createLayerMaterial('stabilizers', 0.72);
      const midAnchor = this._makeAnchor(T, -0.15, 0.30, -0.26);
      this._addDynamicBand(
        g, mat,
        this._makeAnchor(T, -0.018, 0.49, -0.23),
        this._makeAnchor(T, -0.14, 0.44, -0.25),
        this._makeAnchor(S, 0.11, 0.07, -0.016),
        0.025, 1.02, 0.52
      );
      this._addDynamicBand(
        g, mat,
        this._makeAnchor(T, -0.018, 0.35, -0.24),
        midAnchor,
        this._makeAnchor(S, 0.10, -0.08, -0.016),
        0.030, 1.06, 0.52
      );
      this._addDynamicBand(
        g, mat,
        this._makeAnchor(T, -0.018, 0.22, -0.24),
        this._makeAnchor(T, -0.16, 0.16, -0.26),
        this._makeAnchor(S, 0.07, -0.24, -0.015),
        0.028, 1.02, 0.52
      );
      this._registerStructure('rhomboids', 'stabilizers', g, mat, { labelAnchor: midAnchor });
    }

    // supraspinatus (supraspinous fossa -> under acromion -> greater tubercle + pearly tendon cap)
    {
      const g = new THREE.Group();
      this.muscleWorldGroup.add(g);
      const mat = this._createLayerMaterial('stabilizers', 0.78);
      const midAnchor = this._makeAnchor(S, -0.12, 0.088, 0.015);
      const insAnchor = this._makeAnchor(H, -0.050, 0.044, 0.01);
      this._addDynamicBand(
        g, mat,
        this._makeAnchor(S, 0.06, 0.10, -0.01),
        midAnchor,
        insAnchor,
        0.027, 1.08, 0.68
      );
      this._addTendonCap(g, insAnchor, 0.022, [1.2, 0.65, 1.0]);
      this._registerStructure('supraspinatus', 'stabilizers', g, mat, { labelAnchor: midAnchor });
    }

    // infraspinatus_teres_minor (infraspinous fossa / lateral border -> posterior greater tubercle)
    {
      const g = new THREE.Group();
      this.muscleWorldGroup.add(g);
      const mat = this._createLayerMaterial('stabilizers', 0.74);
      const midAnchor = this._makeAnchor(S, -0.09, 0.01, -0.048);
      const insInfra = this._makeAnchor(H, -0.050, 0.01, -0.045);
      this._addDynamicBand(
        g, mat,
        this._makeAnchor(S, 0.06, -0.05, -0.025),
        midAnchor,
        insInfra,
        0.034, 1.12, 0.62
      );
      this._addDynamicBand(
        g, mat,
        this._makeAnchor(S, -0.02, -0.18, -0.025),
        this._makeAnchor(S, -0.14, -0.04, -0.042),
        this._makeAnchor(H, -0.046, -0.016, -0.052),
        0.025, 1.04, 0.72
      );
      this._addTendonCap(g, insInfra, 0.020, [1.1, 0.9, 0.8]);
      this._registerStructure('infraspinatus_teres_minor', 'stabilizers', g, mat, { labelAnchor: midAnchor });
    }

    // subscapularis (anterior scapular fossa -> lesser tubercle)
    {
      const g = new THREE.Group();
      this.muscleWorldGroup.add(g);
      const mat = this._createLayerMaterial('stabilizers', 0.68);
      const midAnchor = this._makeAnchor(S, -0.09, 0.01, 0.055);
      const insSub = this._makeAnchor(H, -0.01, -0.008, 0.062);
      this._addDynamicBand(
        g, mat,
        this._makeAnchor(S, 0.05, -0.02, 0.025),
        midAnchor,
        insSub,
        0.033, 1.08, 0.62
      );
      this._addTendonCap(g, insSub, 0.019, [1.1, 0.85, 0.75]);
      this._registerStructure('subscapularis', 'stabilizers', g, mat, { labelAnchor: midAnchor });
    }

    // --- 3. TIGHT / RESTRICTING (#ff7b00) ---
    // pectoralis_minor (anterior ribs 3-5 -> coracoid process)
    {
      const g = new THREE.Group();
      this.muscleWorldGroup.add(g);
      const mat = this._createLayerMaterial('tight_restricting', 0.76);
      const coracoid = this._makeAnchor(S, -0.10, 0.055, 0.145);
      const midAnchor = this._makeAnchor(T, -0.24, 0.33, 0.27);
      this._addDynamicBand(g, mat, this._makeAnchor(T, -0.16, 0.30, 0.32), this._makeAnchor(T, -0.22, 0.37, 0.27), coracoid, 0.021, 1.04, 0.62);
      this._addDynamicBand(g, mat, this._makeAnchor(T, -0.19, 0.21, 0.34), midAnchor, coracoid, 0.021, 1.04, 0.62);
      this._addDynamicBand(g, mat, this._makeAnchor(T, -0.22, 0.12, 0.34), this._makeAnchor(T, -0.26, 0.29, 0.26), coracoid, 0.020, 1.02, 0.62);
      this._addTendonCap(g, coracoid, 0.016, [1.0, 0.9, 1.2]);
      this._registerStructure('pectoralis_minor', 'tight_restricting', g, mat, { labelAnchor: midAnchor });
    }

    // pectoralis_major (clavicular + sternocostal fan -> humerus crest + tendon cap)
    {
      const g = new THREE.Group();
      this.muscleWorldGroup.add(g);
      const mat = this._createLayerMaterial('tight_restricting', 0.66);
      const humCrest = this._makeAnchor(H, -0.02, -0.13, 0.042);
      const midAnchor = this._makeAnchor(T, -0.26, 0.35, 0.28);
      this._addDynamicBand(g, mat, this._makeAnchor(C, -0.14, -0.01, 0.02), this._makeAnchor(T, -0.27, 0.46, 0.26), humCrest, 0.036, 1.15, 0.54);
      this._addDynamicBand(g, mat, this._makeAnchor(T, -0.04, 0.28, 0.34), midAnchor, humCrest, 0.042, 1.18, 0.54);
      this._addDynamicBand(g, mat, this._makeAnchor(T, -0.05, 0.14, 0.33), this._makeAnchor(T, -0.27, 0.24, 0.28), humCrest, 0.036, 1.12, 0.54);
      this._addTendonCap(g, humCrest, 0.021, [0.9, 1.6, 0.7]);
      this._registerStructure('pectoralis_major', 'tight_restricting', g, mat, { labelAnchor: midAnchor });
    }

    // latissimus_dorsi (lower thoracic/lateral ribs -> twists to intertubercular groove)
    {
      const g = new THREE.Group();
      this.muscleWorldGroup.add(g);
      const mat = this._createLayerMaterial('tight_restricting', 0.74);
      const latIns = this._makeAnchor(H, 0.008, -0.11, 0.028);
      const midAnchor = this._makeAnchor(T, -0.39, 0.06, -0.10);
      this._addDynamicBand(g, mat, this._makeAnchor(T, -0.04, -0.14, -0.24), this._makeAnchor(T, -0.34, 0.08, -0.18), latIns, 0.036, 1.12, 0.54);
      this._addDynamicBand(g, mat, this._makeAnchor(T, -0.14, -0.24, -0.18), midAnchor, latIns, 0.035, 1.10, 0.54);
      this._addDynamicBand(g, mat, this._makeAnchor(T, -0.24, -0.20, -0.08), this._makeAnchor(T, -0.42, 0.06, 0.02), latIns, 0.031, 1.04, 0.58);
      this._addTendonCap(g, latIns, 0.018, [0.85, 1.5, 0.7]);
      this._registerStructure('latissimus_dorsi', 'tight_restricting', g, mat, { labelAnchor: midAnchor });
    }

    // teres_major (inferior scapular angle -> medial lip of intertubercular groove)
    {
      const g = new THREE.Group();
      this.muscleWorldGroup.add(g);
      const mat = this._createLayerMaterial('tight_restricting', 0.78);
      const midAnchor = this._makeAnchor(S, -0.12, -0.16, 0.01);
      this._addDynamicBand(
        g, mat,
        this._makeAnchor(S, 0.04, -0.31, -0.015),
        midAnchor,
        this._makeAnchor(H, 0.014, -0.10, 0.024),
        0.033, 1.20, 0.82
      );
      this._registerStructure('teres_major', 'tight_restricting', g, mat, { labelAnchor: midAnchor });
    }

    // levator_scapulae (C1-C4 -> superior angle of scapula)
    {
      const g = new THREE.Group();
      this.muscleWorldGroup.add(g);
      const mat = this._createLayerMaterial('tight_restricting', 0.74);
      const midAnchor = this._makeAnchor(T, -0.12, 0.64, -0.14);
      this._addDynamicBand(
        g, mat,
        this._makeAnchor(this.headRefGroup, -0.04, 0.22, -0.04),
        midAnchor,
        this._makeAnchor(S, 0.10, 0.135, -0.01),
        0.025, 1.08, 0.78
      );
      this._registerStructure('levator_scapulae', 'tight_restricting', g, mat, { labelAnchor: midAnchor });
    }

    // --- 4. JOINTS / TENDONS / LIGAMENTS (#f4ebd9) ---
    // gh_joint
    {
      const g = new THREE.Group();
      this.ghPivot.add(g);
      const mat = this._createLayerMaterial('joints_tendons', 0.50, true);
      const cap = new THREE.Mesh(new THREE.SphereGeometry(0.086, 20, 16), mat);
      g.add(cap);
      const labrum = new THREE.Mesh(new THREE.TorusGeometry(0.068, 0.013, 10, 24), mat);
      labrum.rotation.y = Math.PI / 2;
      labrum.position.set(0.036, 0, -0.006);
      g.add(labrum);
      const labelAnchor = this._makeAnchor(g, 0, 0, 0.04);
      this._registerStructure('gh_joint', 'joints_tendons', g, mat, { baseOpacity: 0.50, isJointOverlay: true, labelAnchor });
    }

    // st_joint
    {
      const g = new THREE.Group();
      this.scapulaPivot.add(g);
      const mat = this._createLayerMaterial('joints_tendons', 0.42, true);
      const glidePlate = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.018, 24, 1, false, -0.6, 1.2), mat);
      glidePlate.rotation.z = Math.PI / 2;
      glidePlate.rotation.y = 0.2;
      glidePlate.position.set(0.02, -0.08, 0.045);
      g.add(glidePlate);
      const labelAnchor = this._makeAnchor(g, 0.02, -0.08, 0.0);
      this._registerStructure('st_joint', 'joints_tendons', g, mat, { baseOpacity: 0.42, isJointOverlay: true, labelAnchor });
    }

    // thoracic_spine (shared skeleton reference mesh)
    {
      const spineCenter = this._vertebrae[6] || this.spinePickGroup;
      this._registerStructure('thoracic_spine', 'joints_tendons', this.spinePickGroup, this._spineMat, {
        baseOpacity: 0.94,
        isJointOverlay: true,
        labelAnchor: spineCenter,
      });
    }

    // ac_joint
    {
      const g = new THREE.Group();
      this.muscleWorldGroup.add(g);
      const mat = this._createLayerMaterial('joints_tendons', 0.72, true);
      const acCap = new THREE.Mesh(new THREE.SphereGeometry(0.045, 14, 12), mat);
      this.acCapAnchor = this._makeAnchor(S, -0.195, 0.138, 0.035);
      g.add(acCap);
      this._acCapMesh = acCap;
      this._acJointMat = mat;
      this._addDynamicBand(
        g, mat,
        this._makeAnchor(S, -0.12, 0.075, 0.07),
        this._makeAnchor(S, -0.14, 0.11, 0.04),
        this.acAnchor,
        0.014, 0.75
      );
      this._registerStructure('ac_joint', 'joints_tendons', g, mat, {
        baseOpacity: 0.72,
        isJointOverlay: true,
        labelAnchor: this.acCapAnchor,
      });
    }

    // subacromial_space
    {
      const g = new THREE.Group();
      this.scapulaPivot.add(g);
      this._subacromialMat = new THREE.MeshPhysicalMaterial({
        color: 0xf4ebd9,
        emissive: 0x38bdf8,
        emissiveIntensity: 0.50,
        roughness: 0.24,
        clearcoat: 0.65,
        transparent: true,
        opacity: 0.68,
        depthWrite: false,
      });
      this._subacromialMesh = new THREE.Mesh(new THREE.SphereGeometry(0.062, 18, 14), this._subacromialMat);
      this._subacromialMesh.scale.set(1.25, 0.48, 1.15);
      this._subacromialMesh.position.set(-0.205, 0.092, 0.04);
      g.add(this._subacromialMesh);
      const labelAnchor = this._makeAnchor(g, -0.205, 0.092, 0.04);
      this._registerStructure('subacromial_space', 'joints_tendons', g, this._subacromialMat, {
        baseOpacity: 0.68,
        isJointOverlay: true,
        labelAnchor,
      });
    }

    // biceps_long_head
    {
      const g = new THREE.Group();
      this.muscleWorldGroup.add(g);
      const mat = this._createLayerMaterial('joints_tendons', 0.78, true);
      const midAnchor = this._makeAnchor(H, -0.024, 0.02, 0.066);
      this._addDynamicBand(
        g, mat,
        this._makeAnchor(H, -0.024, -0.24, 0.036),
        midAnchor,
        this._makeAnchor(S, -0.185, 0.078, 0.03),
        0.016, 0.78
      );
      this._registerStructure('biceps_long_head', 'joints_tendons', g, mat, {
        baseOpacity: 0.78,
        isJointOverlay: true,
        labelAnchor: midAnchor,
      });
    }

    // posterior_capsule
    {
      const g = new THREE.Group();
      this.muscleWorldGroup.add(g);
      const mat = this._createLayerMaterial('joints_tendons', 0.68, true);
      const midAnchor = this._makeAnchor(H, -0.02, -0.005, -0.078);
      this._addDynamicBand(
        g, mat,
        this._makeAnchor(S, -0.165, 0.03, -0.038),
        this._makeAnchor(H, -0.02, 0.01, -0.078),
        this._makeAnchor(H, -0.042, -0.025, -0.048),
        0.024, 0.95, 0.65
      );
      this._addDynamicBand(
        g, mat,
        this._makeAnchor(S, -0.17, -0.02, -0.035),
        midAnchor,
        this._makeAnchor(H, -0.038, -0.055, -0.042),
        0.022, 0.90, 0.65
      );
      this._registerStructure('posterior_capsule', 'joints_tendons', g, mat, {
        baseOpacity: 0.68,
        isJointOverlay: true,
        labelAnchor: midAnchor,
      });
    }

    // NEW V2: anterior_capsule (anterior glenoid rim/labrum -> anterior humeral neck)
    {
      const g = new THREE.Group();
      this.muscleWorldGroup.add(g);
      this._anteriorCapsuleMat = new THREE.MeshPhysicalMaterial({
        color: 0xf4ebd9,
        emissive: 0x6b5d47,
        emissiveIntensity: 0.38,
        roughness: 0.24,
        clearcoat: 0.65,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
      });
      const midAnchor = this._makeAnchor(H, -0.015, 0.0, 0.082);
      this._addDynamicBand(
        g, this._anteriorCapsuleMat,
        this._makeAnchor(S, -0.165, 0.035, 0.068),
        this._makeAnchor(H, -0.015, 0.022, 0.082),
        this._makeAnchor(H, -0.026, -0.018, 0.065),
        0.023, 0.95, 0.62
      );
      this._addDynamicBand(
        g, this._anteriorCapsuleMat,
        this._makeAnchor(S, -0.168, -0.015, 0.066),
        midAnchor,
        this._makeAnchor(H, -0.022, -0.048, 0.058),
        0.023, 0.95, 0.62
      );
      this._registerStructure('anterior_capsule', 'joints_tendons', g, this._anteriorCapsuleMat, {
        baseOpacity: 0.72,
        isJointOverlay: true,
        labelAnchor: midAnchor,
      });
    }
  }

  _applyKinematics() {
    if (this.movementMode === 'bench_press') {
      this._applyBenchPressKinematics();
    } else {
      this._applyOverheadKinematics();
    }

    // Update all dynamic curved muscle geometries & tendon caps in world space
    this.rootRig.updateMatrixWorld(true);
    for (const s of this._dynamicStrands) {
      s.a0.getWorldPosition(_p0);
      s.aMid.getWorldPosition(_p1);
      s.a1.getWorldPosition(_p2);
      updateDynamicMuscleGeometry(s.geom, _p0, _p1, _p2, s.radius, s.flattenY);
    }

    for (const tc of this._tendonCaps) {
      tc.anchor.getWorldPosition(_p0);
      tc.mesh.position.copy(_p0);
    }

    if (this._acCapMesh && this.acCapAnchor) {
      this.acCapAnchor.getWorldPosition(_p0);
      this._acCapMesh.position.copy(_p0);
    }
  }

  _applyOverheadKinematics() {
    const theta = clamp(this.state.angle, 0, 180);
    const { forwardDriftDeg, internalRotationDeg, thoracicKyphosis, subacromialAlert } = this.compensation;

    // Reset GH anterior glide & forearm neutral overhead angle/scale
    this.ghPivot.position.set(-0.23, 0.02, 0.04);
    this.forearmGroup.rotation.set(-0.26, 0, 0);
    this.forearmGroup.scale.set(1, 1, 1);

    // 1. Thoracic Spine T12 -> T1 curvature
    const healthyExt = smoothstep(75, 180, theta) * 0.24;
    const kyphosisRad = 0.26 + thoracicKyphosis * 0.34 - healthyExt * (1 - thoracicKyphosis * 0.72);

    let y = 0;
    let z = -0.22;
    for (let i = 0; i < 12; i++) {
      const frac = i / 11;
      const segPitch = (frac - 0.38) * kyphosisRad * 1.15;
      const v = this._vertebrae[i];
      v.position.set(0, y, z);
      v.rotation.set(segPitch, 0, 0);
      const step = 0.058;
      y += Math.cos(segPitch) * step;
      z += Math.sin(segPitch) * step;
    }

    const thoraxTilt = clamp(kyphosisRad * 0.38 - 0.08, -0.1, 0.26);
    this.upperThoraxGroup.rotation.x = thoraxTilt;
    this.upperThoraxGroup.position.set(0, 0.32, Math.sin(thoraxTilt) * 0.14);

    // 2. Scapulohumeral Rhythm (~1:2 ST:GH)
    const settingPhase = smoothstep(0, 30, theta) * 4;
    const activePhase = Math.max(0, theta - 30) * (54 / 150);
    const rhythmPenalty = clamp(thoracicKyphosis * 11 + (subacromialAlert ? 5 : 0), 0, 14);
    const stUpwardDeg = clamp(settingPhase + activePhase - rhythmPenalty * smoothstep(45, 160, theta), 0, 62);

    const driftFactor = smoothstep(115, 180, theta);
    const effectiveFlexDeg = clamp(theta - forwardDriftDeg * 0.45 * driftFactor, 0, 180);
    const ghDeg = Math.max(0, effectiveFlexDeg - stUpwardDeg);

    let phaseLabelZh = '起步區 0°–60°';
    if (theta >= 60 && theta <= 120) phaseLabelZh = '疼痛弧 60°–120°';
    else if (theta >= 150) phaseLabelZh = forwardDriftDeg >= 10 ? '末端前傾卡區' : '末端高舉區 150°–180°';
    else if (theta > 120) phaseLabelZh = '過渡上旋區 120°–150°';

    this._rhythm = {
      stDeg: Math.round(stUpwardDeg),
      ghDeg: Math.round(ghDeg),
      displayedDeg: Math.round(effectiveFlexDeg),
      mode: 'overhead',
      phaseLabelZh,
    };

    const stRad = stUpwardDeg * DEG2RAD;
    const postTiltDeg = smoothstep(60, 180, theta) * 18 - thoracicKyphosis * 14 - (subacromialAlert ? 5 : 0);
    const scapExtRotDeg = smoothstep(50, 175, theta) * 14 - thoracicKyphosis * 8;

    this.scapulaPivot.rotation.set(-postTiltDeg * DEG2RAD, -scapExtRotDeg * DEG2RAD, -stRad);
    this.scapulaPivot.position.set(
      -0.38 - smoothstep(30, 170, theta) * 0.045,
      0.36 + smoothstep(40, 180, theta) * 0.055,
      -0.255 + thoracicKyphosis * 0.03
    );

    const clavElev = smoothstep(10, 175, theta) * 0.30;
    this.claviclePivot.rotation.set(0, -smoothstep(60, 180, theta) * 0.14, -clavElev);

    // 3. Humerus orientation in world-clear overhead flexion
    this.rootRig.updateMatrixWorld(true);
    this.ghPivot.getWorldQuaternion(_parentQuat);

    const flexRad = effectiveFlexDeg * DEG2RAD;
    const scaptionAbdRad = Math.sin(flexRad) * (14 * DEG2RAD);
    const irRad = internalRotationDeg * smoothstep(20, 160, theta) * DEG2RAD;

    const eulerWorld = new THREE.Euler(-flexRad, 0, -scaptionAbdRad, 'ZXY');
    _scratchQuat.setFromEuler(eulerWorld);
    _irQuat.setFromAxisAngle(_yAxis, irRad);
    _scratchQuat.multiply(_irQuat);

    this.humerusGroup.quaternion.copy(_parentQuat).invert().multiply(_scratchQuat);

    // 4. Dynamic Subacromial Space Indicator (#ffd60a golden glow on compression)
    const inPainArc = smoothstep(45, 75, theta) * (1 - smoothstep(115, 145, theta));
    const compression = inPainArc * (subacromialAlert ? 1.0 : 0.45);
    this._updateStressGlows(compression, 0, 0);
  }

  _applyBenchPressKinematics() {
    const pct = clamp(this.state.angle, 0, 100);
    const phase = Math.sin(Math.PI * (pct / 100)); // 0 at 0%/100% lockout, 1 at 50% bottom touch

    const elbowAbductionDeg = Number(this.compensation.elbowAbductionDeg ?? 88);
    const scapProtraction = clamp(Number(this.compensation.scapularProtraction ?? 0.78), -1, 1);
    const anteriorGlideMm = clamp(Number(this.compensation.anteriorGlideMm ?? 8), 0, 12);
    const shrugElev = clamp(Number(this.compensation.shrugElevation ?? 0.65), 0, 1);
    const anteriorAlert = Boolean(this.compensation.anteriorCapsuleAlert);
    const subacromialAlert = Boolean(this.compensation.subacromialAlert);

    // 1. Neutral upright thorax pressed against bench pad (-Z)
    let y = 0;
    let z = -0.22;
    for (let i = 0; i < 12; i++) {
      const frac = i / 11;
      const segPitch = (frac - 0.40) * 0.16;
      const v = this._vertebrae[i];
      v.position.set(0, y, z);
      v.rotation.set(segPitch, 0, 0);
      const step = 0.058;
      y += Math.cos(segPitch) * step;
      z += Math.sin(segPitch) * step;
    }
    this.upperThoraxGroup.rotation.x = scapProtraction < 0 ? -0.06 : 0.05;
    this.upperThoraxGroup.position.set(0, 0.32, 0.0);

    // 2. Scapula kinematics: Retracted onto bench (-Z, medially) vs Flared Protracted + Anterior Tilt + Shrug
    const isFlared = scapProtraction > 0;
    const scapShiftX = isFlared ? -0.045 * scapProtraction * (0.45 + 0.55 * phase) : 0.032 * Math.abs(scapProtraction);
    const scapShiftY = shrugElev * 0.065 * (0.35 + 0.65 * phase) - (isFlared ? 0 : 0.025);
    const scapShiftZ = scapProtraction * 0.045 * (0.4 + 0.6 * phase);

    const antTiltRad = (scapProtraction > 0 ? scapProtraction * 16 * (0.4 + 0.6 * phase) : -8) * DEG2RAD;
    const protYawRad = (scapProtraction * 15 * (0.4 + 0.6 * phase)) * DEG2RAD;
    const shrugRollRad = (-shrugElev * 10 * phase + (isFlared ? 0 : 5)) * DEG2RAD;

    this.scapulaPivot.position.set(-0.38 + scapShiftX, 0.36 + scapShiftY, -0.255 + scapShiftZ);
    this.scapulaPivot.rotation.set(antTiltRad, protYawRad, shrugRollRad);

    // Clavicle tracks protraction & shrug
    this.claviclePivot.rotation.set(0, scapProtraction * 0.14, -shrugElev * 0.22 * (0.4 + 0.6 * phase));

    // Anterior humeral head glide along +Z in 30%-70% bottom touch zone
    const bottomZone = smoothstep(20, 48, pct) * (1 - smoothstep(52, 80, pct));
    const glideZ = anteriorGlideMm * 0.0045 * phase;
    this.ghPivot.position.set(-0.23, 0.02, 0.04 + glideZ);

    // 3. Humerus & Forearm exact barbell-tracking kinematics (constant elbow hinge plane, zero lockout gimbal flip)
    const abdRad = elbowAbductionDeg * DEG2RAD;
    const postExtZ = isFlared ? -0.11 : -0.06;
    // Bottom touch humeral vector: out to -X by sin(abd), down -Y by cos(abd), slightly behind shoulder line -Z
    _p0.set(-Math.sin(abdRad), -Math.cos(abdRad), postExtZ).normalize();
    // Top lockout humeral vector: anterior +Z with slight natural abduction along the same tuck plane (~5.7 deg)
    _p1.set(-0.10 * Math.sin(abdRad), -0.10 * Math.cos(abdRad), 0.995).normalize();

    _scratchDir.copy(_p1).lerp(_p0, phase).normalize();

    // Forearm points straight anteriorly (+Z) toward the barbell throughout the press
    _scratchForearmDir.set(0, 0, 1);

    // Build orthonormal right-handed basis using the constant anatomical elbow hinge axis:
    // localY = -humDir; localX (medial epicondyle) = (cos(abd), -sin(abd), 0), strictly orthogonal to humDir & +Z;
    // localZ (elbow crease / flexion plane) = localX x localY — zero axial twist or singularity at lockout.
    _scratchY.copy(_scratchDir).negate();
    _p2.set(Math.cos(abdRad), -Math.sin(abdRad), 0).normalize();
    _scratchX.copy(_p2).addScaledVector(_scratchY, -_p2.dot(_scratchY)).normalize();
    _scratchZ.crossVectors(_scratchX, _scratchY).normalize();

    _scratchMat4.makeBasis(_scratchX, _scratchY, _scratchZ);
    _scratchQuat.setFromRotationMatrix(_scratchMat4);

    this.rootRig.updateMatrixWorld(true);
    this.ghPivot.getWorldQuaternion(_parentQuat);
    this.humerusGroup.quaternion.copy(_parentQuat).invert().multiply(_scratchQuat);

    // Elbow flexion keeps forearm strictly along +Z; pronation (PI - abdRad) keeps palm facing feet & thumb medial on bar
    const dotVal = clamp(_scratchDir.dot(_scratchForearmDir), -0.98, 0.998);
    const elbowFlexRad = Math.acos(dotVal);
    const forearmPronationRad = Math.PI - abdRad;
    this.forearmGroup.rotation.set(-Math.max(0.06, elbowFlexRad), forearmPronationRad, 0);
    this.forearmGroup.scale.set(1, 1.46, 1);

    // Sync translucent barbell guide to exact hand grip position in world space (always clearing anterior chest >= 0.42)
    if (this._barbellMesh && this._handGripAnchor) {
      this.rootRig.updateMatrixWorld(true);
      this._handGripAnchor.getWorldPosition(_p0);
      this._barbellMesh.position.set(-0.08, _p0.y, Math.max(0.42, _p0.z));
    }

    // Telemetry readout
    let phaseLabelZh = '頂端鎖定';
    if (pct >= 35 && pct <= 65) phaseLabelZh = '觸胸底點 50%';
    else if (pct > 0 && pct < 35) phaseLabelZh = '離心下降';
    else if (pct > 65 && pct < 100) phaseLabelZh = '向心推起';

    const stDeg = Math.round(scapProtraction * 14 * (0.4 + 0.6 * phase));
    const ghHorizDeg = Math.round(phase * (isFlared ? 102 : 88));

    this._rhythm = {
      stDeg,
      ghDeg: ghHorizDeg,
      displayedDeg: Math.round(pct),
      mode: 'bench_press',
      cyclePct: Math.round(pct),
      elbowAbductionDeg: Math.round(elbowAbductionDeg),
      phaseLabelZh,
    };

    // 4. Golden stress glow on anterior_capsule, ac_joint, and subacromial_space
    const glideStress = anteriorAlert ? clamp((anteriorGlideMm / 8) * bottomZone, 0, 1) : 0;
    const subStress = subacromialAlert ? bottomZone * 0.72 : 0;
    const acStress = (anteriorAlert || isFlared) ? bottomZone * 0.80 : 0;
    this._updateStressGlows(subStress, glideStress, acStress);
  }

  _updateStressGlows(subCompression, anteriorStress, acStress) {
    this._stressState.subacromial_space = clamp(subCompression, 0, 1);
    this._stressState.anterior_capsule = clamp(anteriorStress, 0, 1);
    this._stressState.ac_joint = clamp(acStress, 0, 1);
    this._stressState.biceps_long_head = clamp(Math.max(anteriorStress * 0.92, acStress * 0.55), 0, 1);

    if (this._subacromialMesh) {
      this._subacromialMesh.scale.set(
        1.25 + subCompression * 0.25,
        clamp(0.56 - subCompression * 0.30, 0.22, 0.65),
        1.15 + subCompression * 0.20
      );
    }
    this._applyStressGlows();
  }

  _applyStressGlows() {
    const cNormal = new THREE.Color(0xf4ebd9);
    const cAlert = new THREE.Color(0xffd60a);

    for (const [id, stress] of Object.entries(this._stressState)) {
      const entry = this._structureMeshes.get(id);
      if (!entry || !entry.group.visible) continue;
      if (this.state.selectedId === id) continue;

      if (stress > 0.22) {
        entry.material.color.copy(cNormal).lerp(cAlert, Math.min(1, stress * 1.15));
        entry.material.emissive.setHex(0xffb703);
        entry.material.emissiveIntensity = 0.85 + stress * 1.25;
        entry.material.opacity = Math.max(entry.baseOpacity, 0.78 + stress * 0.20);
        for (const m of entry.meshes) m.renderOrder = 3;
      } else if (id === 'subacromial_space' && !this._highlightedSet.has(id)) {
        entry.material.color.copy(cNormal);
        entry.material.emissive.setHex(0x38bdf8);
        entry.material.emissiveIntensity = 0.42;
      }
    }
  }

  _refreshVisualStates() {
    const hasHighlights = this._highlightedSet.size > 0 || this.state.selectedId !== null;
    if (this._boneMat) {
      this._boneMat.opacity = hasHighlights ? 0.80 : 0.95;
    }

    for (const [id, entry] of this._structureMeshes.entries()) {
      const isActiveInMovement =
        this._activeStructureIds.size === 0 || this._activeStructureIds.has(id);

      // Cross-movement isolation: hide structures absent from active movement,
      // except thoracic_spine base skeleton mesh remains visible as neutral anatomical reference.
      if (!isActiveInMovement) {
        if (id === 'thoracic_spine') {
          entry.group.visible = true;
          this._spineMat.color.setHex(0xf4ebd9);
          this._spineMat.emissive.setHex(0x1c1710);
          this._spineMat.emissiveIntensity = 0.14;
          this._spineMat.opacity = hasHighlights ? 0.80 : 0.94;
        } else {
          entry.group.visible = false;
        }
        continue;
      }

      const layerHidden = this._hiddenSet.has(entry.layerId);
      entry.group.visible = !layerHidden;

      const isSelected = this.state.selectedId === id;
      const isHighlighted = this._highlightedSet.has(id);
      const isHovered = this._hoveredId === id;

      if (
        (id === 'subacromial_space' || id === 'anterior_capsule' || id === 'ac_joint') &&
        !isSelected &&
        !isHighlighted &&
        !isHovered
      ) {
        entry.material.color.set(this.layerPalette[entry.layerId]?.color || '#f4ebd9');
        entry.material.emissive.set(this.layerPalette[entry.layerId]?.emissive || '#6b5d47');
        entry.material.emissiveIntensity = 0.34;
        entry.material.opacity = hasHighlights ? Math.max(0.45, entry.baseOpacity * 0.72) : entry.baseOpacity;
        continue;
      }

      const pal = this.layerPalette[entry.layerId] || DEFAULT_LAYERS.joints_tendons;
      if (isSelected) {
        entry.material.color.set(pal.color);
        entry.material.emissive.set(0x38bdf8);
        entry.material.emissiveIntensity = 1.45;
        entry.material.opacity = 0.98;
        for (const m of entry.meshes) m.renderOrder = 3;
      } else if (isHighlighted || isHovered) {
        entry.material.color.set(pal.color);
        entry.material.emissive.set(pal.color);
        entry.material.emissiveIntensity = 1.25;
        entry.material.opacity = 0.96;
        for (const m of entry.meshes) m.renderOrder = 2;
      } else {
        entry.material.color.set(pal.color);
        entry.material.emissive.set(pal.emissive);
        entry.material.emissiveIntensity = hasHighlights ? 0.14 : 0.36;
        entry.material.opacity = hasHighlights ? Math.max(0.22, entry.baseOpacity * 0.38) : entry.baseOpacity;
        for (const m of entry.meshes) m.renderOrder = 0;
      }
    }

    // Apply golden stress/impingement glow LAST so stressed targets glow #ffd60a even when highlighted
    this._applyStressGlows();

    // Update selection ring position
    if (this.state.selectedId && this._structureMeshes.has(this.state.selectedId)) {
      const entry = this._structureMeshes.get(this.state.selectedId);
      const isActive = this._activeStructureIds.size === 0 || this._activeStructureIds.has(this.state.selectedId);
      if (isActive && entry.group.visible && entry.meshes.length > 0) {
        if (entry.labelAnchor) {
          entry.labelAnchor.getWorldPosition(this._selectionRing.position);
        } else {
          const box = new THREE.Box3().setFromObject(entry.group);
          box.getCenter(this._selectionRing.position);
        }
        this._selectionRing.visible = true;
      } else {
        this._selectionRing.visible = false;
      }
    } else {
      this._selectionRing.visible = false;
    }
  }

  _bindEvents() {
    if (!this.renderer) return;
    const dom = this.renderer.domElement;

    this._onPointerDown = (e) => {
      this._pointerDownPos = { x: e.clientX, y: e.clientY };
    };

    this._onPointerMove = (e) => {
      const rect = dom.getBoundingClientRect();
      this._pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this._pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

      const hitId = this._pickStructureAtPointer();
      if (hitId !== this._hoveredId) {
        this._hoveredId = hitId;
        dom.style.cursor = hitId ? 'pointer' : 'grab';
        this._refreshVisualStates();
        if (typeof this.options.onHoverStructure === 'function') {
          this.options.onHoverStructure(hitId);
        }
      }
    };

    this._onPointerUp = (e) => {
      const dist = Math.hypot(e.clientX - this._pointerDownPos.x, e.clientY - this._pointerDownPos.y);
      if (dist > 6) return;

      const rect = dom.getBoundingClientRect();
      this._pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this._pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

      const hitId = this._pickStructureAtPointer();
      if (hitId) {
        this.selectStructure(hitId);
        if (typeof this.options.onSelectStructure === 'function') {
          this.options.onSelectStructure(hitId);
        }
      }
    };

    this._onResize = () => this.resize();

    dom.addEventListener('pointerdown', this._onPointerDown);
    dom.addEventListener('pointermove', this._onPointerMove);
    dom.addEventListener('pointerup', this._onPointerUp);
    window.addEventListener('resize', this._onResize);

    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(() => this.resize());
      this._resizeObserver.observe(this.containerEl);
    }
  }

  _pickStructureAtPointer() {
    if (!this.camera) return null;
    this._raycaster.setFromCamera(this._pointer, this.camera);
    const visiblePickables = this._pickables.filter((m) => {
      const sid = m.userData.structureId;
      if (this._activeStructureIds.size > 0 && !this._activeStructureIds.has(sid)) return false;
      const entry = this._structureMeshes.get(sid);
      return entry && entry.group.visible;
    });
    const hits = this._raycaster.intersectObjects(visiblePickables, false);
    if (hits.length > 0) {
      return hits[0].object.userData.structureId || null;
    }
    return null;
  }

  _animate() {
    if (this._disposed || !this.renderer) return;
    this._rafId = requestAnimationFrame(() => this._animate());

    const dt = Math.min(this._clock.getDelta(), 0.08);
    this._pulseTime += dt;

    if (this.state.isPlaying) {
      const baseSpeed = this.movementMode === 'bench_press' ? 24 : 32;
      const slowSpeed = this.movementMode === 'bench_press' ? 9 : 11;
      const speed = this.state.isSlowMo ? slowSpeed : baseSpeed;

      let next = this.state.angle + speed * dt * this._playDirection;
      if (next >= this._maxSliderValue) {
        next = this._maxSliderValue;
        this._playDirection = -1;
      } else if (next <= 0) {
        next = 0;
        this._playDirection = 1;
      }
      this.state.angle = next;
      this._applyKinematics();
      if (typeof this.options.onAngleChange === 'function') {
        this.options.onAngleChange(Math.round(this.state.angle), this._rhythm);
      }
    }

    // Subtle emissive pulse on highlighted / stressed structures
    if (this._highlightedSet.size > 0) {
      const pulse = 1.05 + Math.sin(this._pulseTime * 4.2) * 0.25;
      for (const id of this._highlightedSet) {
        if (id === this.state.selectedId) continue;
        if (this._activeStructureIds.size > 0 && !this._activeStructureIds.has(id)) continue;
        const entry = this._structureMeshes.get(id);
        if (entry && entry.group.visible) {
          const stress = this._stressState[id] || 0;
          entry.material.emissiveIntensity = stress > 0.22
            ? 0.95 + stress * 1.15 + Math.sin(this._pulseTime * 4.2) * 0.25
            : pulse;
        }
      }
    }

    if (this._selectionRing && this._selectionRing.visible) {
      this._selectionRing.lookAt(this.camera.position);
      const s = 1 + Math.sin(this._pulseTime * 5) * 0.08;
      this._selectionRing.scale.setScalar(s);
    }

    if (this.controls) this.controls.update();
    this.renderer.render(this.scene, this.camera);

    // Emit floating 3D callout pin coordinates when changed
    if (typeof this.options.onLabelsUpdate === 'function') {
      const pins = this.getProjectedLabels();
      const sig = pins.map((p) => `${p.id}:${Math.round(p.x)}:${Math.round(p.y)}:${p.isSelected ? 1 : 0}`).join('|');
      if (sig !== this._lastLabelsSignature) {
        this._lastLabelsSignature = sig;
        this.options.onLabelsUpdate(pins);
      }
    }
  }

  // ---- PUBLIC API (SPEC.md §4.4) ----

  updateDataMappings(structuresMeta = [], layersMeta = []) {
    this.structuresMeta = structuresMeta;
    for (const l of layersMeta || []) {
      if (l && l.id) {
        this.layerPalette[l.id] = {
          color: l.color || DEFAULT_LAYERS[l.id]?.color || '#f4ebd9',
          emissive: l.emissive || DEFAULT_LAYERS[l.id]?.emissive || '#6b5d47',
        };
      }
    }

    this._activeStructureIds = new Set(
      (structuresMeta || []).length > 0 ? structuresMeta.map((s) => s.id) : []
    );

    this._labelTextMap.clear();
    for (const s of structuresMeta || []) {
      const shortName = (s.nameZh || s.id || '').replace(/（.*?）/g, '').trim();
      this._labelTextMap.set(s.id, shortName);
      const entry = this._structureMeshes.get(s.id);
      if (entry && s.layer) {
        entry.layerId = s.layer;
        for (const m of entry.meshes) {
          m.userData.layerId = s.layer;
        }
      }
    }

    if (this.state.selectedId && this._activeStructureIds.size > 0 && !this._activeStructureIds.has(this.state.selectedId)) {
      this.state.selectedId = null;
    }

    this._refreshVisualStates();
    this._lastLabelsSignature = '';
  }

  setMovementMode(mode, structuresMeta = [], layersMeta = []) {
    this.movementMode = mode === 'bench_press' ? 'bench_press' : 'overhead';
    this.state.movementMode = this.movementMode;
    this._maxSliderValue = this.movementMode === 'bench_press' ? 100 : 180;

    if (this.benchCueGroup) {
      this.benchCueGroup.visible = this.movementMode === 'bench_press';
    }
    if (this._plumbLine) {
      this._plumbLine.visible = this.movementMode === 'overhead';
    }

    if ((structuresMeta || []).length > 0 || (layersMeta || []).length > 0) {
      this.updateDataMappings(structuresMeta, layersMeta);
    }

    this.state.angle = clamp(this.state.angle, 0, this._maxSliderValue);
    this._applyKinematics();
    this._refreshVisualStates();
    if (typeof this.options.onAngleChange === 'function') {
      this.options.onAngleChange(Math.round(this.state.angle), this._rhythm);
    }
  }

  setCameraView(viewId = 'hero') {
    if (!this.camera || !this.controls) return;
    const preset = this._cameraPresets[viewId] || this._cameraPresets.hero;
    this.state.cameraView = viewId;
    this.camera.position.copy(preset.pos);
    this.controls.target.copy(preset.target);
    this.controls.update();
    this._lastLabelsSignature = '';
  }

  setSilhouetteVisible(isVisible) {
    this._silhouetteVisible = Boolean(isVisible);
    this.state.silhouetteVisible = this._silhouetteVisible;
    if (this.ghostTorsoGroup) this.ghostTorsoGroup.visible = this._silhouetteVisible;
    if (this.ghostHeadGroup) this.ghostHeadGroup.visible = this._silhouetteVisible;
  }

  setLabelsVisible(isVisible) {
    this._labelsVisible = Boolean(isVisible);
    this.state.labelsVisible = this._labelsVisible;
    this._lastLabelsSignature = '';
    if (typeof this.options.onLabelsUpdate === 'function') {
      this.options.onLabelsUpdate(this.getProjectedLabels());
    }
  }

  getProjectedLabels() {
    if (!this._labelsVisible || !this.camera || !this.containerEl) return [];
    const width = this.containerEl.clientWidth || 0;
    const height = this.containerEl.clientHeight || 0;
    if (width < 120 || height < 120) return [];

    const isCompact = width < 440 || height < 280;
    const maxPins = isCompact ? 3 : 5;

    // Candidate priority: selectedId + top highlightedIds (capped at 3 on mobile, 5 on desktop/iPad)
    const candidateIds = [];
    if (this.state.selectedId) candidateIds.push(this.state.selectedId);
    for (const id of this._highlightedSet) {
      if (candidateIds.length >= maxPins) break;
      if (!candidateIds.includes(id)) candidateIds.push(id);
    }

    const minY = Math.min(58, Math.round(height * 0.24));
    const maxY = Math.max(minY + 12, height - 54);
    const centerRefX = width * 0.48;
    const centerRefY = height * 0.50;
    const radialNudge = isCompact ? Math.min(34, width * 0.085) : Math.min(28, width * 0.045);
    const minH = 28;

    const pins = [];
    this.camera.updateMatrixWorld();

    for (const id of candidateIds) {
      if (this._activeStructureIds.size > 0 && !this._activeStructureIds.has(id)) continue;
      const entry = this._structureMeshes.get(id);
      if (!entry || !entry.group.visible) continue;

      if (entry.labelAnchor) {
        entry.labelAnchor.getWorldPosition(_projVec);
      } else if (entry.meshes.length > 0) {
        const box = new THREE.Box3().setFromObject(entry.group);
        box.getCenter(_projVec);
      } else {
        continue;
      }

      _projVec.project(this.camera);
      // Behind camera / outside depth frustum culling
      if (_projVec.z < -1 || _projVec.z > 1) continue;

      const rawX = (_projVec.x * 0.5 + 0.5) * width;
      const rawY = (-_projVec.y * 0.5 + 0.5) * height;
      if (rawX < -24 || rawX > width + 24 || rawY < -24 || rawY > height + 24) continue;

      const labelText = this._labelTextMap.get(id) || id;
      const estW = Math.max(76, labelText.length * 11 + 26);
      const pinMinX = estW * 0.5 + 8;
      const pinMaxX = Math.max(pinMinX + 4, width - estW * 0.5 - 8);

      // Gentle radial outward nudge so pins frame the core shoulder anatomy cleanly
      const vx = rawX - centerRefX;
      const vy = rawY - centerRefY;
      const vLen = Math.hypot(vx, vy) || 1;
      const nudgedX = rawX + (vx / vLen) * radialNudge;
      const nudgedY = rawY + (vy / vLen) * (radialNudge * 0.55);

      pins.push({
        id,
        x: clamp(nudgedX, pinMinX, pinMaxX),
        y: clamp(nudgedY, minY, maxY),
        w: estW,
        minX: pinMinX,
        maxX: pinMaxX,
        isSelected: id === this.state.selectedId,
      });
    }

    // 5-pass AABB screen-space collision separation using estimated pin width & minH = 28
    for (let pass = 0; pass < 5; pass++) {
      for (let i = 0; i < pins.length; i++) {
        for (let j = i + 1; j < pins.length; j++) {
          const a = pins[i];
          const b = pins[j];
          const overlapX = (a.w + b.w) * 0.5 + 8 - Math.abs(a.x - b.x);
          const overlapY = minH - Math.abs(a.y - b.y);
          if (overlapX > 0 && overlapY > 0) {
            if (overlapY <= overlapX * 0.65) {
              const dirY = a.y <= b.y ? -1 : 1;
              const shift = overlapY * 0.55 + 1;
              a.y += dirY * shift;
              b.y -= dirY * shift;
            } else {
              const dirX = a.x <= b.x ? -1 : 1;
              const shiftX = overlapX * 0.38;
              const shiftY = overlapY * 0.45 + 1;
              a.x += dirX * shiftX;
              b.x -= dirX * shiftX;
              const dirY = a.y <= b.y ? -1 : 1;
              a.y += dirY * shiftY;
              b.y -= dirY * shiftY;
            }
            a.x = clamp(a.x, a.minX, a.maxX);
            b.x = clamp(b.x, b.minX, b.maxX);
            a.y = clamp(a.y, minY, maxY);
            b.y = clamp(b.y, minY, maxY);
          }
        }
      }
    }

    // Post-clamp resolve pass: spread vertically inward or push horizontally if clamped near minY/maxY
    pins.sort((a, b) => a.y - b.y);
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i < pins.length; i++) {
        for (let j = i + 1; j < pins.length; j++) {
          const a = pins[i];
          const b = pins[j];
          const reqX = (a.w + b.w) * 0.5 + 8;
          const overlapX = reqX - Math.abs(a.x - b.x);
          const overlapY = minH - Math.abs(a.y - b.y);
          if (overlapX > 0 && overlapY > 0) {
            // Try vertical inward spread first when one pin is against top/bottom border
            if (a.y <= minY + 3 && b.y + overlapY + 1 <= maxY) {
              b.y = clamp(b.y + overlapY + 1, minY, maxY);
            } else if (b.y >= maxY - 3 && a.y - (overlapY + 1) >= minY) {
              a.y = clamp(a.y - (overlapY + 1), minY, maxY);
            } else if (b.y + (overlapY + 1) * 0.5 <= maxY && a.y - (overlapY + 1) * 0.5 >= minY) {
              a.y = clamp(a.y - (overlapY + 1) * 0.5, minY, maxY);
              b.y = clamp(b.y + (overlapY + 1) * 0.5, minY, maxY);
            } else {
              // Fallback: nudge horizontally toward side with more space
              const dir = a.x <= b.x ? -1 : 1;
              a.x = clamp(a.x + dir * (overlapX * 0.5 + 2), a.minX, a.maxX);
              b.x = clamp(b.x - dir * (overlapX * 0.5 + 2), b.minX, b.maxX);
              if (reqX - Math.abs(a.x - b.x) > 0) {
                const altDir = -dir;
                b.x = clamp(a.x + altDir * reqX, b.minX, b.maxX);
              }
            }
          }
        }
      }
    }

    return pins.map(({ id, x, y, isSelected }) => ({ id, x, y, isSelected }));
  }

  setAngle(val) {
    this.state.angle = clamp(Number(val) || 0, 0, this._maxSliderValue);
    this._applyKinematics();
    if (typeof this.options.onAngleChange === 'function') {
      this.options.onAngleChange(Math.round(this.state.angle), this._rhythm);
    }
  }

  setPreset(presetConfig) {
    if (!presetConfig) return;
    this.state.presetId = presetConfig.id || null;
    this.compensation = {
      ...this.compensation,
      forwardDriftDeg: Number(presetConfig.forwardDriftDeg ?? 0),
      internalRotationDeg: Number(presetConfig.internalRotationDeg ?? 0),
      thoracicKyphosis: Number(presetConfig.thoracicKyphosis ?? 0),
      subacromialAlert: Boolean(presetConfig.subacromialAlert),
      elbowAbductionDeg: Number(presetConfig.elbowAbductionDeg ?? this.compensation.elbowAbductionDeg),
      scapularProtraction: Number(presetConfig.scapularProtraction ?? 0),
      anteriorGlideMm: Number(presetConfig.anteriorGlideMm ?? 0),
      shrugElevation: Number(presetConfig.shrugElevation ?? 0),
      anteriorCapsuleAlert: Boolean(presetConfig.anteriorCapsuleAlert),
    };
    if (presetConfig.defaultAngle !== undefined) {
      this.state.angle = clamp(Number(presetConfig.defaultAngle), 0, this._maxSliderValue);
    }
    if (Array.isArray(presetConfig.highlightStructures)) {
      this._highlightedSet = new Set(presetConfig.highlightStructures);
      this.state.highlightedIds = [...this._highlightedSet];
    }
    this._applyKinematics();
    this._refreshVisualStates();
    this._lastLabelsSignature = '';
    if (typeof this.options.onAngleChange === 'function') {
      this.options.onAngleChange(Math.round(this.state.angle), this._rhythm);
    }
  }

  setCompensation(comp = {}) {
    this.compensation = {
      ...this.compensation,
      ...comp,
    };
    this._applyKinematics();
    this._refreshVisualStates();
  }

  setLayerVisibility(layerId, isVisible) {
    if (isVisible) {
      this._hiddenSet.delete(layerId);
    } else {
      this._hiddenSet.add(layerId);
    }
    this.state.hiddenLayers = [...this._hiddenSet];
    this._refreshVisualStates();
    this._lastLabelsSignature = '';
  }

  highlightStructures(structureIds = []) {
    this._highlightedSet = new Set(Array.isArray(structureIds) ? structureIds : []);
    this.state.highlightedIds = [...this._highlightedSet];
    this._refreshVisualStates();
    this._lastLabelsSignature = '';
  }

  selectStructure(structureId) {
    this.state.selectedId = structureId || null;
    this._refreshVisualStates();
    this._lastLabelsSignature = '';
  }

  play() {
    if (this.state.angle >= this._maxSliderValue - 1) this._playDirection = -1;
    if (this.state.angle <= 1) this._playDirection = 1;
    this.state.isPlaying = true;
  }

  pause() {
    this.state.isPlaying = false;
  }

  setSlowMo(isSlowMo) {
    this.state.isSlowMo = Boolean(isSlowMo);
  }

  resetView() {
    this.setCameraView('hero');
  }

  resize() {
    if (this._disposed || !this.renderer || !this.camera || !this.containerEl) return;
    const width = Math.max(200, this.containerEl.clientWidth);
    const height = Math.max(200, this.containerEl.clientHeight);
    const aspect = width / height;
    this.camera.aspect = aspect;
    this.camera.fov = aspect < 1.0 ? Math.min(48, 42 / Math.max(aspect, 0.84)) : 42;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
    this._lastLabelsSignature = '';
  }

  getRhythm() {
    return { ...this._rhythm };
  }

  getCompensation() {
    return { ...this.compensation };
  }

  getState() {
    return {
      angle: Math.round(this.state.angle),
      isPlaying: this.state.isPlaying,
      isSlowMo: this.state.isSlowMo,
      selectedId: this.state.selectedId,
      highlightedIds: [...this.state.highlightedIds],
      hiddenLayers: [...this.state.hiddenLayers],
      presetId: this.state.presetId,
      movementMode: this.movementMode,
      silhouetteVisible: this._silhouetteVisible,
      labelsVisible: this._labelsVisible,
      cameraView: this.state.cameraView,
    };
  }

  dispose() {
    this._disposed = true;
    if (this._rafId) cancelAnimationFrame(this._rafId);
    if (this._resizeObserver) this._resizeObserver.disconnect();
    window.removeEventListener('resize', this._onResize);
    if (this.controls) {
      this.controls.dispose();
    }
    if (this.renderer && this.renderer.domElement) {
      const dom = this.renderer.domElement;
      dom.removeEventListener('pointerdown', this._onPointerDown);
      dom.removeEventListener('pointermove', this._onPointerMove);
      dom.removeEventListener('pointerup', this._onPointerUp);
      this.renderer.dispose();
    }
    if (this._muscleDiffuseMap) this._muscleDiffuseMap.dispose();
    if (this._muscleBumpMap) this._muscleBumpMap.dispose();
    this.scene.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material.dispose();
      }
    });
  }
}
