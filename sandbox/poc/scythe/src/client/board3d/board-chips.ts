import * as THREE from "three";

export function createBoardChips(anisotropy: number) {
  const textures = new Map<HTMLCanvasElement, THREE.CanvasTexture>();
  function create(face: HTMLCanvasElement, radius: number) {
    let texture = textures.get(face);
    if (!texture) {
      texture = new THREE.CanvasTexture(face);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = anisotropy;
      textures.set(face, texture);
    }
    const geometry = new THREE.PlaneGeometry(radius * 2, radius * 2);
    geometry.rotateX(-Math.PI / 2);
    const chip = new THREE.Mesh(
      geometry,
      new THREE.MeshBasicMaterial({
        map: texture,
        transparent: true,
        alphaTest: 0.1,
      }),
    );
    chip.position.y = 0.045;
    const group = new THREE.Group();
    group.add(chip);
    return group;
  }
  return {
    create,
    dispose: () => {
      for (const texture of textures.values()) texture.dispose();
      textures.clear();
    },
  };
}
