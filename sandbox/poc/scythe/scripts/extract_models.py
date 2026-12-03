"""Extract Scythe 3D meshes and PBR textures from Unity into binary .glb models."""

from __future__ import annotations

import io
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import trimesh
from PIL import Image
from trimesh.visual.material import PBRMaterial
from trimesh.visual.texture import TextureVisuals


@dataclass(frozen=True)
class ModelSpec:
    key: str
    mesh_name: str
    preferred_go: str | None
    albedo_tex: str | None
    normal_tex: str | None
    target_height: float
    z_up_to_y_up: bool = False
    base_color: tuple[int, int, int, int] = (230, 224, 210, 255)
    metallic: float = 0.2
    roughness: float = 0.58


MODEL_SPECS: tuple[ModelSpec, ...] = (
    # 5 Base Characters
    ModelSpec("char_polania", "Polania_LP_Polania_LP", "CharacterPolania", "Anna_LP_Anna_AlbedoTransparency", "Anna_LP_Anna_Normal", 1.32, metallic=0.12, roughness=0.65),
    ModelSpec("char_saxony", "Saxony_LP_Saxony_LP", "CharacterSaxony", "Gunter_LP_Saxon_AlbedoTransparency", "Gunter_LP_Saxon_Normal", 1.34, metallic=0.22, roughness=0.58),
    ModelSpec("char_crimea", "Low_Poly_Crimean_Character_LP001_Low_Poly_Crimean_Character_LP001", "CharacterCrimean", "Zehra&Kar_LP_fixedrifle_Zehra & Kar_AlbedoTransparency", "Zehra&Kar_LP_fixedrifle_Zehra & Kar_Normal", 1.32, metallic=0.18, roughness=0.60),
    ModelSpec("char_rusviet", "Rusviet_LP_Rusviet_LP", "CharacterRusviet", "Rusviet_LP_Material.002_AlbedoTransparency", "Rusviet_LP_Material.002_Normal", 1.35, metallic=0.15, roughness=0.62),
    ModelSpec("char_nordic", "Bjorn_LP_Bjorn_LP", "CharacterNordic", "Bjorn_HP_newUV_Bjorn_AlbedoTransparency", "Bjorn_HP_newUV_Bjorn_Normal", 1.35, metallic=0.15, roughness=0.62),
    # 5 Base Mechs
    ModelSpec("mech_polania", "Polania_Mech", "MechPolania0", "Polania_Mech_DefaultMaterial_AlbedoTransparency2", "Polania_Mech_DefaultMaterial_Normal", 1.52, metallic=0.55, roughness=0.42),
    ModelSpec("mech_saxony", "Saxony_Mech", "MechSaxony0", "Saxony_Mech_DefaultMaterial_AlbedoTransparency", "Saxon_Mech_DefaultMaterial_Normal", 1.52, metallic=0.65, roughness=0.38),
    ModelSpec("mech_crimea", "Crimean_Mech", "MechCrimea0", "Crimean_Mech_DefaultMaterial_AlbedoTransparency2", "Crimean_Mech_DefaultMaterial_Normal", 1.50, metallic=0.50, roughness=0.45),
    ModelSpec("mech_rusviet", "Mech_Rusviet", "MechRusviet0", "Rusviet_Mech_DefaultMaterial_AlbedoTransparency2", "Rusviet_Mech_DefaultMaterial_Normal", 1.54, metallic=0.58, roughness=0.40),
    ModelSpec("mech_nordic", "Nordic_Mech", "MechNordic0", "Nordic_Mech_DefaultMaterial_AlbedoTransparency2", "Nordic_Mech_DefaultMaterial_Normal", 1.50, metallic=0.52, roughness=0.44),
    # 5 Base Workers (per-faction GO resolution since mesh m_Name is 'default')
    ModelSpec("worker_polania", "default", "WorkerPolania", "WorkerPolania_Albedo", "WorkerPolania_Normal", 0.68, metallic=0.10, roughness=0.72),
    ModelSpec("worker_saxony", "default", "WorkerSaxony", "WorkerSaxony_Albedo", "WorkerSaxony_Normal", 0.68, metallic=0.10, roughness=0.72),
    ModelSpec("worker_crimea", "default", "WorkerCrimea", "WorkerCrimea_Albedo", "WorkerCrimea_Normal", 0.68, metallic=0.10, roughness=0.72),
    ModelSpec("worker_rusviet", "default", "WorkerRusviet", "WorkerRusviet_Albedo", "WorkerRusviet_Normal", 0.68, metallic=0.10, roughness=0.72),
    ModelSpec("worker_nordic", "default", "WorkerNordic", "WorkerNordic_Albedo4", "WorkerNordic_Normal", 0.68, metallic=0.10, roughness=0.72),
    # 4 Structures
    ModelSpec("struct_mill", "Mill", "BuildingMill", None, None, 0.92, base_color=(188, 152, 108, 255), metallic=0.25, roughness=0.68),
    ModelSpec("struct_armory", "Armory", "BuildingArmory", None, None, 0.85, base_color=(158, 150, 140, 255), metallic=0.45, roughness=0.52),
    ModelSpec("struct_mine", "Cube", "BuildingMine", None, None, 0.72, z_up_to_y_up=True, base_color=(130, 128, 126, 255), metallic=0.28, roughness=0.70),
    ModelSpec("struct_monument", "Cube", "BuildingMonument", None, None, 0.95, z_up_to_y_up=True, base_color=(206, 178, 118, 255), metallic=0.35, roughness=0.48),
    # 4 Resources + 2 Tokens
    ModelSpec("res_oil", "Barrel", "Barrel", None, "Barrel_Normal", 0.40, base_color=(62, 66, 72, 255), metallic=0.65, roughness=0.45),
    ModelSpec("res_wood", "Wood.005", "Wood", "res_Wood", None, 0.36, metallic=0.05, roughness=0.80),
    ModelSpec("res_food", "untitled", "FoodPackScaled", "ZIARNO _DefaultMaterial_AlbedoTransparency", "ZIARNO _DefaultMaterial_Normal", 0.36, metallic=0.05, roughness=0.75),
    ModelSpec("res_metal", "Cube", "Iron", "ZELAZO_Material_AlbedoTransparency", "ZELAZO_Material_Normal", 0.30, metallic=0.82, roughness=0.35),
    ModelSpec("token_star", "Group25813.001", "Star", None, None, 0.48, base_color=(218, 174, 68, 255), metallic=0.82, roughness=0.28),
    ModelSpec("token_recruit", "Recruit", "Recruit 1", "recruit_color_v2", "Recruit_Recruit_Normal", 0.32, metallic=0.18, roughness=0.55),
)


def _index_textures(env: Any) -> dict[str, Any]:
    tex_map: dict[str, Any] = {}
    for obj in env.objects:
        if obj.type.name != "Texture2D":
            continue
        try:
            d = obj.read()
            name = str(getattr(d, "m_Name", ""))
            if name and name not in tex_map:
                tex_map[name] = d
        except Exception:
            continue
    return tex_map


def _find_mesh_via_go(env: Any, spec: ModelSpec) -> Any | None:
    if spec.preferred_go is not None:
        for obj in env.objects:
            if obj.type.name != "GameObject":
                continue
            try:
                go = obj.read()
            except Exception:
                continue
            if go.m_Name != spec.preferred_go:
                continue
            queue = [go]
            visited: set[int] = set()
            while queue:
                cur = queue.pop(0)
                if cur.object_reader and cur.object_reader.path_id in visited:
                    continue
                if cur.object_reader:
                    visited.add(cur.object_reader.path_id)
                for comp in cur.m_Components:
                    if comp.type.name in ("MeshFilter", "SkinnedMeshRenderer"):
                        try:
                            co = comp.read()
                            if co.m_Mesh.path_id:
                                m = co.m_Mesh.read()
                                if (
                                    m.m_Name == spec.mesh_name
                                    and m.m_Name not in ("GLOW", "INNER", "OUTER")
                                ):
                                    if getattr(m.m_VertexData, "m_VertexCount", 0) > 0 or len(m.export()) > 40:
                                        return m
                        except Exception:
                            pass
                for comp in cur.m_Components:
                    if comp.type.name == "Transform":
                        try:
                            tr = comp.read()
                            for ch in tr.m_Children:
                                cg = ch.read().m_GameObject.read()
                                if (
                                    cg.m_Name not in ("GLOW", "INNER", "OUTER", "Cylinder")
                                    and "shadow" not in cg.m_Name.lower()
                                    and "highlight" not in cg.m_Name.lower()
                                ):
                                    queue.append(cg)
                        except Exception:
                            pass

    # Direct mesh lookup fallback
    best_mesh = None
    best_verts = -1
    for obj in env.objects:
        if obj.type.name != "Mesh":
            continue
        try:
            m = obj.read()
            if m.m_Name == spec.mesh_name:
                vc = getattr(m.m_VertexData, "m_VertexCount", 0)
                if vc > best_verts:
                    best_verts = vc
                    best_mesh = m
        except Exception:
            continue
    return best_mesh


def _load_texture_image(
    tex_map: dict[str, Any],
    name: str | None,
    upscaled_dir: Path | None,
    max_dim: int = 1024,
) -> Image.Image | None:
    if name is None:
        return None
    if upscaled_dir is not None:
        up_candidate = upscaled_dir / f"{name}.png"
        if up_candidate.exists():
            with Image.open(up_candidate) as im:
                out = im.convert("RGBA")
                out.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
                return out
    d = tex_map.get(name)
    if d is None:
        return None
    img = d.image
    if img is None:
        return None
    out = img.convert("RGBA")
    if max(out.width, out.height) > max_dim:
        out.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
    return out


def _normalize_mesh(mesh: trimesh.Trimesh, spec: ModelSpec) -> trimesh.Trimesh:
    if spec.z_up_to_y_up:
        rot = trimesh.transformations.rotation_matrix(-np.pi / 2.0, [1.0, 0.0, 0.0])
        mesh.apply_transform(rot)

    bounds = mesh.bounds
    min_pt = bounds[0]
    max_pt = bounds[1]
    extent = max_pt - min_pt
    cur_h = float(extent[1]) if extent[1] > 1e-6 else float(np.max(extent))
    scale = spec.target_height / cur_h if cur_h > 1e-6 else 1.0

    # Center X/Z and rest bottom (min.y) flush at y = 0
    center_x = (min_pt[0] + max_pt[0]) * 0.5
    center_z = (min_pt[2] + max_pt[2]) * 0.5
    mesh.apply_translation([-center_x, -min_pt[1], -center_z])
    mesh.apply_scale(scale)
    return mesh


def dump_raw_model_albedos(env: Any, raw_dir: Path) -> list[tuple[str, Path]]:
    """Export < 2048px model albedos so the AI upscaler can sharpen them before GLB packing."""
    tex_map = _index_textures(env)
    exported: list[tuple[str, Path]] = []
    seen: set[str] = set()
    raw_dir.mkdir(parents=True, exist_ok=True)
    for spec in MODEL_SPECS:
        if spec.albedo_tex is None or spec.albedo_tex in seen:
            continue
        seen.add(spec.albedo_tex)
        d = tex_map.get(spec.albedo_tex)
        if d is None or d.image is None:
            continue
        img = d.image.convert("RGBA")
        if max(img.width, img.height) >= 1536:
            continue
        out_path = raw_dir / f"{spec.albedo_tex}.png"
        img.save(out_path, format="PNG")
        exported.append((spec.albedo_tex, out_path))
    return exported


def extract_all_models(
    env: Any,
    output_dir: Path,
    upscaled_tex_dir: Path | None = None,
) -> dict[str, dict[str, object]]:
    tex_map = _index_textures(env)
    models_manifest: dict[str, dict[str, object]] = {}
    models_dir = output_dir / "models"
    models_dir.mkdir(parents=True, exist_ok=True)

    for spec in MODEL_SPECS:
        unity_mesh = _find_mesh_via_go(env, spec)
        if unity_mesh is None:
            print(f"  WARN: could not find Unity mesh for {spec.key} ({spec.mesh_name})")
            continue
        obj_txt = unity_mesh.export()
        loaded = trimesh.load(io.StringIO(obj_txt), file_type="obj", force="mesh", process=False)
        if isinstance(loaded, trimesh.Scene):
            loaded = trimesh.util.concatenate(tuple(loaded.geometry.values()))
        mesh = _normalize_mesh(loaded, spec)

        albedo_img = _load_texture_image(tex_map, spec.albedo_tex, upscaled_tex_dir, max_dim=1024)
        normal_img = _load_texture_image(tex_map, spec.normal_tex, None, max_dim=1024)

        pbr_kwargs: dict[str, Any] = {
            "metallicFactor": spec.metallic,
            "roughnessFactor": spec.roughness,
        }
        if albedo_img is not None:
            pbr_kwargs["baseColorTexture"] = albedo_img
        else:
            pbr_kwargs["baseColorFactor"] = list(spec.base_color)
        if normal_img is not None:
            pbr_kwargs["normalTexture"] = normal_img

        material = PBRMaterial(**pbr_kwargs)
        uv = getattr(mesh.visual, "uv", None)
        if uv is not None and len(uv) == len(mesh.vertices):
            mesh.visual = TextureVisuals(uv=uv, material=material)
        else:
            mesh.visual = TextureVisuals(material=material)

        rel = f"models/{spec.key}.glb"
        out_path = output_dir / rel
        glb_bytes = mesh.export(file_type="glb")
        out_path.write_bytes(glb_bytes)
        models_manifest[spec.key] = {
            "url": f"/api/assets/{rel}",
            "path": rel,
            "sizeBytes": len(glb_bytes),
        }

    return models_manifest
