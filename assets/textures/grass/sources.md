# Grass Card Texture Sources

The qualified vegetation baker retains this immutable alpha-masked blade atlas
as an audited source input. Production runtime loads only promoted family/world
artifacts; terrain maps under `assets/textures/terrain/` are not blade albedo.

## Retained Baker Input

| Asset             | Path              | Purpose                                                       | License                                            |
| ----------------- | ----------------- | ------------------------------------------------------------- | -------------------------------------------------- |
| Grass cards atlas | `cards_alpha.png` | Vertical blade strips + alpha used by qualified family baking | CC0-style procedural derivative (project-authored) |

## Authoring Notes

- The retired runtime-atlas generator is intentionally absent. The checked-in
  bytes are retained because promoted family inputs still bind this exact atlas.
- Format: 1024x1024 RGBA PNG. Leaf interiors use continuous alpha edges and
  clear midrib highlights; exterior alpha is 0 so `AlphaMode::Mask` can cut
  blade silhouettes.
- Transparent texels keep nearby grass RGB instead of black, reducing dark
  filtering halos around masked edges.
- Color is intentionally muted and moderately bright so mesh vertex colors
  (`grass.blade.color_from` / `color_to`) can tint root/tip variation without
  pushing the final material into over-saturated greens.
- Do not reuse `textures/terrain/grass_color.jpg` for grass cards: it is an
  opaque terrain PBR layer and produces rectangular card artifacts under mask.
