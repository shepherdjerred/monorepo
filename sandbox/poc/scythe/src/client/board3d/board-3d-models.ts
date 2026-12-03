import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { BASE_FACTION_IDS, FACTIONS } from "#engine/data/factions.ts";
import type { ResourceType } from "#engine/types/effects.ts";
import type {
  FactionId,
  StructureKind,
  UnitKind,
} from "#engine/types/state.ts";

const MODEL_SCALE = {
  character: 1.28,
  mech: 1.32,
  worker: 1.38,
  structure: 1.3,
  resource: 1.42,
} as const;

const RESOURCE_COLORS: Readonly<Record<ResourceType, string>> = {
  food: "#d97706",
  wood: "#854d27",
  metal: "#94a3b8",
  oil: "#2d333b",
};

const ALL_MODEL_KEYS: readonly string[] = [
  ...BASE_FACTION_IDS.flatMap((f) => [`char_${f}`, `mech_${f}`, `worker_${f}`]),
  "struct_mill",
  "struct_armory",
  "struct_mine",
  "struct_monument",
  "res_oil",
  "res_wood",
  "res_food",
  "res_metal",
  "token_star",
  "token_recruit",
];

export type ModelAssetLibrary = {
  readonly preload: (params: {
    readonly has3dModels: boolean;
    readonly getModelUrl: (key: string) => string | null;
    readonly getAssetUrl: (key: string) => string | null;
    readonly maxAnisotropy: number;
    readonly onAssetLoaded: () => void;
  }) => void;
  readonly createUnitObject: (params: {
    readonly kind: UnitKind;
    readonly faction: FactionId;
  }) => THREE.Group;
  readonly createStructureObject: (params: {
    readonly kind: StructureKind;
    readonly faction: FactionId;
  }) => THREE.Group;
  readonly createResourceObject: (type: ResourceType) => THREE.Group;
  readonly createEncounterObject: () => THREE.Group;
  readonly hasModelKey: (key: string) => boolean;
  readonly dispose: () => void;
};

function applyEmissiveFloor(
  mat: THREE.MeshStandardMaterial,
  floor = 0.1,
): void {
  if (mat.map !== null && mat.emissiveMap === null) {
    mat.emissiveMap = mat.map;
    mat.emissive.set("#ffffff");
    mat.emissiveIntensity = floor;
  } else {
    mat.emissive.copy(mat.color);
    mat.emissiveIntensity = floor;
  }
}

function configureMaterial(mat: unknown): void {
  if (!(mat instanceof THREE.MeshStandardMaterial)) return;
  if (mat.map !== null) {
    mat.map.colorSpace = THREE.SRGBColorSpace;
    mat.map.needsUpdate = true;
  }
  mat.metalness = THREE.MathUtils.clamp(mat.metalness, 0.05, 0.85);
  mat.roughness = THREE.MathUtils.clamp(mat.roughness, 0.22, 0.86);
  applyEmissiveFloor(mat, 0.1);
  mat.needsUpdate = true;
}

function normalizePrototype(scene: THREE.Group): THREE.Group {
  const wrapper = new THREE.Group();
  scene.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    child.castShadow = true;
    child.receiveShadow = true;
    const rawMat: unknown = child.material;
    for (const m of Array.isArray(rawMat) ? rawMat : [rawMat])
      configureMaterial(m);
  });
  const box = new THREE.Box3().setFromObject(scene);
  if (Number.isFinite(box.min.y)) scene.position.y -= box.min.y;
  wrapper.add(scene);
  return wrapper;
}

function tintClonedMaterial(
  mat: unknown,
  tintColor: THREE.Color,
  amount: number,
): THREE.Material | null {
  if (!(mat instanceof THREE.Material)) return null;
  const cloned = mat.clone();
  if (cloned instanceof THREE.MeshStandardMaterial) {
    cloned.color.lerp(tintColor, amount);
    cloned.roughness = THREE.MathUtils.clamp(cloned.roughness, 0.24, 0.84);
    applyEmissiveFloor(cloned, 0.11);
    cloned.needsUpdate = true;
  }
  return cloned;
}

function applyFactionTint(
  group: THREE.Group,
  faction: FactionId,
  amount: number,
): void {
  const tintColor = new THREE.Color(FACTIONS[faction].colorHex);
  group.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    child.castShadow = true;
    child.receiveShadow = true;
    const rawMat: unknown = child.material;
    if (Array.isArray(rawMat)) {
      const nextMats: THREE.Material[] = [];
      for (const item of rawMat) {
        const tinted = tintClonedMaterial(item, tintColor, amount);
        if (tinted !== null) nextMats.push(tinted);
      }
      child.material = nextMats;
      return;
    }
    const tinted = tintClonedMaterial(rawMat, tintColor, amount);
    if (tinted !== null) child.material = tinted;
  });
}

function createFactionCoaster(params: {
  readonly faction: FactionId;
  readonly radius: number;
  readonly coasterTex: THREE.Texture | undefined;
}): THREE.Group {
  const coaster = new THREE.Group();
  const factionHex = FACTIONS[params.faction].colorHex;
  const collarMat = new THREE.MeshStandardMaterial({
    color: factionHex,
    emissive: factionHex,
    emissiveIntensity: 0.12,
    metalness: 0.22,
    roughness: 0.48,
  });
  const collar = new THREE.Mesh(
    new THREE.CylinderGeometry(
      params.radius * 1.12,
      params.radius * 1.17,
      0.048,
      28,
    ),
    collarMat,
  );
  collar.position.y = 0.024;
  collar.castShadow = true;
  collar.receiveShadow = true;

  const rim = new THREE.Mesh(
    new THREE.CylinderGeometry(params.radius, params.radius * 1.04, 0.06, 24),
    new THREE.MeshStandardMaterial({
      color: "#c8a048",
      emissive: "#544118",
      emissiveIntensity: 0.1,
      metalness: 0.74,
      roughness: 0.32,
    }),
  );
  rim.position.y = 0.032;
  rim.castShadow = true;
  rim.receiveShadow = true;

  const discMat =
    params.coasterTex === undefined
      ? new THREE.MeshStandardMaterial({
          color: factionHex,
          emissive: factionHex,
          emissiveIntensity: 0.1,
          metalness: 0.14,
          roughness: 0.58,
        })
      : new THREE.MeshStandardMaterial({
          map: params.coasterTex,
          emissiveMap: params.coasterTex,
          emissive: "#ffffff",
          emissiveIntensity: 0.09,
          metalness: 0.08,
          roughness: 0.56,
        });
  const disc = new THREE.Mesh(
    new THREE.CylinderGeometry(
      params.radius * 0.9,
      params.radius * 0.9,
      0.068,
      24,
    ),
    discMat,
  );
  disc.position.y = 0.036;
  disc.receiveShadow = true;

  coaster.add(collar, rim, disc);
  return coaster;
}

function createWorkerBaseMesh(faction: FactionId): THREE.Group {
  const baseGroup = new THREE.Group();
  const factionHex = FACTIONS[faction].colorHex;
  const woodBase = new THREE.Mesh(
    new THREE.CylinderGeometry(0.18, 0.215, 0.056, 18),
    new THREE.MeshStandardMaterial({
      color: factionHex,
      emissive: factionHex,
      emissiveIntensity: 0.11,
      roughness: 0.56,
      metalness: 0.14,
    }),
  );
  woodBase.position.y = 0.028;
  woodBase.castShadow = true;
  woodBase.receiveShadow = true;

  const collar = new THREE.Mesh(
    new THREE.CylinderGeometry(0.155, 0.175, 0.024, 18),
    new THREE.MeshStandardMaterial({
      color: "#e8dcc2",
      emissive: "#6b614e",
      emissiveIntensity: 0.09,
      roughness: 0.42,
      metalness: 0.38,
    }),
  );
  collar.position.y = 0.066;
  collar.receiveShadow = true;
  baseGroup.add(woodBase, collar);
  return baseGroup;
}

function createStructureFoundationPad(faction: FactionId): THREE.Group {
  const pad = new THREE.Group();
  const padColor = new THREE.Color("#524a42").lerp(
    new THREE.Color(FACTIONS[faction].colorHex),
    0.55,
  );
  const plinth = new THREE.Mesh(
    new THREE.CylinderGeometry(0.42, 0.48, 0.11, 8),
    new THREE.MeshStandardMaterial({
      color: padColor,
      emissive: padColor,
      emissiveIntensity: 0.09,
      roughness: 0.68,
      metalness: 0.18,
    }),
  );
  plinth.position.y = 0.055;
  plinth.castShadow = true;
  plinth.receiveShadow = true;

  const brassTrim = new THREE.Mesh(
    new THREE.CylinderGeometry(0.435, 0.445, 0.026, 8),
    new THREE.MeshStandardMaterial({
      color: "#d4a84f",
      emissive: "#6a511e",
      emissiveIntensity: 0.1,
      roughness: 0.35,
      metalness: 0.7,
    }),
  );
  brassTrim.position.y = 0.098;
  pad.add(plinth, brassTrim);
  return pad;
}

function createResourceTray(): THREE.Group {
  const tray = new THREE.Group();
  const oak = new THREE.Mesh(
    new THREE.CylinderGeometry(0.22, 0.25, 0.042, 16),
    new THREE.MeshStandardMaterial({
      color: "#2b1d13",
      emissive: "#1a110b",
      emissiveIntensity: 0.08,
      roughness: 0.72,
      metalness: 0.12,
    }),
  );
  oak.position.y = 0.021;
  oak.castShadow = true;
  oak.receiveShadow = true;
  const trim = new THREE.Mesh(
    new THREE.TorusGeometry(0.225, 0.014, 6, 18),
    new THREE.MeshStandardMaterial({
      color: "#9a7b3e",
      emissive: "#4d3c1a",
      emissiveIntensity: 0.09,
      roughness: 0.38,
      metalness: 0.66,
    }),
  );
  trim.rotation.x = Math.PI / 2;
  trim.position.y = 0.038;
  tray.add(oak, trim);
  return tray;
}

function createProceduralUnitMesh(
  kind: UnitKind,
  faction: FactionId,
): THREE.Group {
  const group = new THREE.Group();
  const color = FACTIONS[faction].colorHex;
  const mat = new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: 0.11,
    metalness: kind === "mech" ? 0.52 : 0.16,
    roughness: kind === "mech" ? 0.4 : 0.58,
  });
  if (kind === "character") {
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14, 0.22, 0.78, 12),
      mat,
    );
    body.position.y = 0.39;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 10), mat);
    head.position.y = 0.88;
    const crown = new THREE.Mesh(
      new THREE.TorusGeometry(0.14, 0.028, 8, 16),
      new THREE.MeshStandardMaterial({
        color: "#f4c45c",
        emissive: "#6b5218",
        emissiveIntensity: 0.1,
        metalness: 0.8,
        roughness: 0.25,
      }),
    );
    crown.rotation.x = Math.PI / 2;
    crown.position.y = 0.98;
    group.add(body, head, crown);
  } else if (kind === "mech") {
    const legs = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.46, 0.28), mat);
    legs.position.y = 0.23;
    const torso = new THREE.Mesh(
      new THREE.CylinderGeometry(0.24, 0.2, 0.48, 8),
      mat,
    );
    torso.position.y = 0.68;
    const turret = new THREE.Mesh(
      new THREE.BoxGeometry(0.32, 0.22, 0.34),
      new THREE.MeshStandardMaterial({
        color: "#57534e",
        emissive: "#292524",
        emissiveIntensity: 0.1,
        metalness: 0.65,
        roughness: 0.38,
      }),
    );
    turret.position.y = 0.96;
    group.add(legs, torso, turret);
  } else {
    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(0.12, 0.16, 0.36, 10),
      mat,
    );
    base.position.y = 0.18;
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 8), mat);
    cap.position.y = 0.42;
    group.add(base, cap);
  }
  group.traverse((c) => {
    if (c instanceof THREE.Mesh) {
      c.castShadow = true;
      c.receiveShadow = true;
    }
  });
  return group;
}

function createProceduralStructureMesh(
  kind: StructureKind,
  faction: FactionId,
): THREE.Group {
  const group = new THREE.Group();
  const baseColor = new THREE.Color("#d6c8b2").lerp(
    new THREE.Color(FACTIONS[faction].colorHex),
    0.48,
  );
  const mat = new THREE.MeshStandardMaterial({
    color: baseColor,
    emissive: baseColor,
    emissiveIntensity: 0.1,
    metalness: 0.28,
    roughness: 0.56,
  });
  switch (kind) {
    case "monument": {
      const plinth = new THREE.Mesh(
        new THREE.BoxGeometry(0.38, 0.16, 0.38),
        mat,
      );
      plinth.position.y = 0.08;
      const spire = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.68, 4), mat);
      spire.rotation.y = Math.PI / 4;
      spire.position.y = 0.5;
      group.add(plinth, spire);
      break;
    }
    case "mill": {
      const tower = new THREE.Mesh(
        new THREE.CylinderGeometry(0.15, 0.22, 0.58, 8),
        mat,
      );
      tower.position.y = 0.29;
      const roof = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.24, 8), mat);
      roof.position.y = 0.7;
      group.add(tower, roof);
      break;
    }
    case "armory": {
      const keep = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.42, 0.34), mat);
      keep.position.y = 0.21;
      const roof = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.1, 0.38), mat);
      roof.position.y = 0.46;
      group.add(keep, roof);
      break;
    }
    case "mine": {
      const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(0.24, 0), mat);
      rock.position.y = 0.2;
      group.add(rock);
      break;
    }
  }
  group.traverse((c) => {
    if (c instanceof THREE.Mesh) {
      c.castShadow = true;
      c.receiveShadow = true;
    }
  });
  return group;
}

function createProceduralResourceMesh(type: ResourceType): THREE.Group {
  const group = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({
    color: RESOURCE_COLORS[type],
    emissive: RESOURCE_COLORS[type],
    emissiveIntensity: 0.1,
    metalness: type === "metal" ? 0.75 : type === "oil" ? 0.48 : 0.1,
    roughness: type === "metal" ? 0.32 : 0.64,
  });
  const mesh =
    type === "oil"
      ? new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.26, 12), mat)
      : type === "wood"
        ? new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.28, 8), mat)
        : type === "metal"
          ? new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.14, 0.16), mat)
          : new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), mat);
  mesh.position.y = type === "metal" ? 0.07 : 0.13;
  if (type === "wood") {
    mesh.rotation.z = Math.PI / 2;
    mesh.position.y = 0.08;
  }
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return group;
}

export function createModelAssetLibrary(): ModelAssetLibrary {
  const gltfLoader = new GLTFLoader();
  const texLoader = new THREE.TextureLoader();
  const prototypes = new Map<string, THREE.Group>();
  const coasters = new Map<FactionId, THREE.Texture>();
  const startedKeys = new Set<string>();
  let encounterTokenTex: THREE.Texture | null = null;
  let disposed = false;

  const preload: ModelAssetLibrary["preload"] = ({
    has3dModels,
    getModelUrl,
    getAssetUrl,
    maxAnisotropy,
    onAssetLoaded,
  }) => {
    for (const faction of BASE_FACTION_IDS) {
      const coasterKey = `coasters/${faction}`;
      const coasterUrl = getAssetUrl(coasterKey);
      if (coasterUrl !== null && !startedKeys.has(coasterKey)) {
        startedKeys.add(coasterKey);
        texLoader.load(coasterUrl, (tex) => {
          if (disposed) {
            tex.dispose();
            return;
          }
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.anisotropy = maxAnisotropy;
          coasters.set(faction, tex);
          onAssetLoaded();
        });
      }
    }
    const encounterKey = "icons/encounter_token";
    const encounterUrl = getAssetUrl(encounterKey);
    if (encounterUrl !== null && !startedKeys.has(encounterKey)) {
      startedKeys.add(encounterKey);
      texLoader.load(encounterUrl, (tex) => {
        if (disposed) {
          tex.dispose();
          return;
        }
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = maxAnisotropy;
        encounterTokenTex?.dispose();
        encounterTokenTex = tex;
        onAssetLoaded();
      });
    }
    if (!has3dModels) return;
    for (const key of ALL_MODEL_KEYS) {
      if (startedKeys.has(key)) continue;
      startedKeys.add(key);
      gltfLoader.load(
        getModelUrl(key) ?? `/api/assets/models/${key}.glb`,
        (gltf) => {
          if (disposed) return;
          prototypes.set(key, normalizePrototype(gltf.scene));
          onAssetLoaded();
        },
        undefined,
        () => {
          /* optional model fallback */
        },
      );
    }
  };

  const createUnitObject: ModelAssetLibrary["createUnitObject"] = ({
    kind,
    faction,
  }) => {
    const wrapper = new THREE.Group();
    const prefix =
      kind === "character" ? "char" : kind === "mech" ? "mech" : "worker";
    const proto = prototypes.get(`${prefix}_${faction}`);
    const body =
      proto === undefined
        ? createProceduralUnitMesh(kind, faction)
        : proto.clone(true);
    body.scale.setScalar(MODEL_SCALE[kind]);

    if (kind === "worker") {
      applyFactionTint(body, faction, 0.52);
      wrapper.add(createWorkerBaseMesh(faction));
      body.position.y += 0.075;
    } else {
      wrapper.add(
        createFactionCoaster({
          faction,
          radius: kind === "mech" ? 0.44 : 0.38,
          coasterTex: coasters.get(faction),
        }),
      );
      body.position.y += 0.068;
    }
    wrapper.add(body);
    return wrapper;
  };

  const createStructureObject: ModelAssetLibrary["createStructureObject"] = ({
    kind,
    faction,
  }) => {
    const wrapper = new THREE.Group();
    wrapper.add(createStructureFoundationPad(faction));
    const proto = prototypes.get(`struct_${kind}`);
    const model =
      proto === undefined
        ? createProceduralStructureMesh(kind, faction)
        : proto.clone(true);
    if (proto !== undefined) applyFactionTint(model, faction, 0.44);
    model.scale.setScalar(MODEL_SCALE.structure);
    model.position.y += 0.11;
    wrapper.add(model);
    return wrapper;
  };

  const createResourceObject: ModelAssetLibrary["createResourceObject"] = (
    type,
  ) => {
    const wrapper = new THREE.Group();
    wrapper.add(createResourceTray());
    const proto = prototypes.get(`res_${type}`);
    const model =
      proto === undefined
        ? createProceduralResourceMesh(type)
        : proto.clone(true);
    model.scale.setScalar(MODEL_SCALE.resource);
    model.position.y += 0.04;
    wrapper.add(model);
    return wrapper;
  };

  const createEncounterObject: ModelAssetLibrary["createEncounterObject"] =
    () => {
      const group = new THREE.Group();
      const shadowDisc = new THREE.Mesh(
        new THREE.CircleGeometry(0.39, 32),
        new THREE.MeshBasicMaterial({
          color: "#0a0806",
          transparent: true,
          opacity: 0.35,
          depthWrite: false,
        }),
      );
      shadowDisc.rotation.x = -Math.PI / 2;
      shadowDisc.position.y = 0.003;

      const edgeMat = new THREE.MeshStandardMaterial({
        color: "#d2cabe",
        roughness: 0.82,
        metalness: 0.04,
      });
      const topMat =
        encounterTokenTex === null
          ? new THREE.MeshStandardMaterial({
              color: "#15803d",
              emissive: "#166534",
              emissiveIntensity: 0.12,
              roughness: 0.48,
              metalness: 0.08,
            })
          : new THREE.MeshStandardMaterial({
              map: encounterTokenTex,
              emissiveMap: encounterTokenTex,
              emissive: "#ffffff",
              emissiveIntensity: 0.14,
              roughness: 0.38,
              metalness: 0.08,
            });
      const bottomMat = new THREE.MeshStandardMaterial({
        color: "#991b1b",
        roughness: 0.7,
        metalness: 0.04,
      });

      const tokenCylinder = new THREE.Mesh(
        new THREE.CylinderGeometry(0.355, 0.365, 0.088, 36),
        [edgeMat, topMat, bottomMat],
      );
      tokenCylinder.position.y = 0.046;
      tokenCylinder.castShadow = true;
      tokenCylinder.receiveShadow = true;
      group.add(shadowDisc, tokenCylinder);
      return group;
    };

  const dispose = (): void => {
    disposed = true;
    for (const tex of coasters.values()) tex.dispose();
    coasters.clear();
    encounterTokenTex?.dispose();
    encounterTokenTex = null;
    prototypes.clear();
  };

  return {
    preload,
    createUnitObject,
    createStructureObject,
    createResourceObject,
    createEncounterObject,
    hasModelKey: (key) => prototypes.has(key),
    dispose,
  };
}
