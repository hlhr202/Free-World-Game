# Terrain Texture Sources

Terrain Visual v2 uses 2K JPG PBR maps from ambientCG. ambientCG documents its downloadable asset files as Creative Commons CC0 1.0 Universal, including permission to copy, modify, distribute, and include raw files in a video game.

## Authoring Sources

| Layer     | Source Asset | Source URL                              | Runtime Files                                                               | License           | Normal Convention        |
| --------- | ------------ | --------------------------------------- | --------------------------------------------------------------------------- | ----------------- | ------------------------ |
| Grass     | Grass003     | https://ambientcg.com/view?id=Grass003  | `grass_color.jpg`, `grass_normal_gl.jpg`, `grass_roughness.jpg`             | CC0 1.0 Universal | OpenGL / Y+ (`NormalGL`) |
| Dirt/path | Ground048    | https://ambientcg.com/view?id=Ground048 | `dirt_path_color.jpg`, `dirt_path_normal_gl.jpg`, `dirt_path_roughness.jpg` | CC0 1.0 Universal | OpenGL / Y+ (`NormalGL`) |
| Rock      | Rock028      | https://ambientcg.com/view?id=Rock028   | `rock_color.jpg`, `rock_normal_gl.jpg`, `rock_roughness.jpg`                | CC0 1.0 Universal | OpenGL / Y+ (`NormalGL`) |

## Download Notes

- Downloaded bundle format: `2K-JPG .zip`.
- Retained maps per layer: color, OpenGL normal, roughness.
- Discarded maps: DirectX normals, ambient occlusion, displacement, preview images, and authoring/helper files.
- No green-channel flip is required because the retained normal maps use the OpenGL/Y+ convention.
- JPG files are checked-in authoring sources only. Production materials bind the
  generated `.ktx2` files described by `runtime-manifest.json`; runtime
  conversion is forbidden.
- Unified terrain binds `terrain_albedo_array.ktx2` and
  `terrain_normal_roughness_array.ktx2`. Both use layer order grass,
  dirt/path, rock and contain complete 2048-to-1 mip chains. The second array
  packs unchanged OpenGL/Y+ normal RGB with linear roughness in alpha.
