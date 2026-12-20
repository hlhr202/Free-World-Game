# Cloud Noise Asset Format

## Decision

The foundation renderer uses checked-in PNG 2D atlases instead of KTX2 3D textures. This keeps Bevy `=0.19.0` desktop loading, asset-root packaging, and WGSL `texture_2d` sampling on one proven path while avoiding an additional container/feature dependency.

The renderer reconstructs a 3D coordinate by arranging Z slices in row-major order. Atlas coordinates are `slice_x = z % columns` and `slice_y = z / columns`. Each logical slice has a one-pixel wrapped gutter on all four sides so hardware linear filtering remains continuous at X/Y boundaries; the shader blends the current and next wrapped Z slices. Volume, curl, and weather noise load as linear numeric data and use repeat addressing with linear filtering. Ranked blue noise is a discrete signal and is read with wrapped integer `textureLoad` coordinates so filtering cannot reintroduce low-frequency energy.

## Assets

| Asset   | Path                                                     | Stored dimensions | Logical dimensions                            | Channels       | Seed         | Semantics                                                                |
| ------- | -------------------------------------------------------- | ----------------- | --------------------------------------------- | -------------- | ------------ | ------------------------------------------------------------------------ |
| Shape   | `assets/textures/clouds/shape_noise_atlas_128_rgba8.png` | 2080x1040         | 128x128x128, 16x8 slices, 1px wrapped gutters | RGBA8          | `0x6d2b79f5` | R = broad value/Worley mass; G/B/A = progressively finer tileable fields |
| Detail  | `assets/textures/clouds/detail_noise_atlas_64_rgba8.png` | 528x528           | 64x64x64, 8x8 slices, 1px wrapped gutters     | RGBA8          | `0x6d2b79f5` | R/G/B/A = bounded high-frequency fBm/Worley erosion fields               |
| Curl    | `assets/textures/clouds/curl_noise_128_rg8.png`          | 128x128           | 128x128                                       | RGBA8, RG used | `0x6d2b79f5` | Coherent XY curl vector derived from a tileable scalar potential         |
| Blue    | `assets/textures/clouds/blue_noise_128_r8.png`           | 128x128           | 128x128                                       | RGBA8, R used  | `0x6d2b79f5` | Uniform ranked high-pass blue noise for spatial and ray-step jitter      |
| Weather | `assets/textures/clouds/weather_base_512_rgba8.png`      | 512x512           | 512x512                                       | RGBA8          | `0x6d2b79f5` | R = macro coverage; G = cloud type; B = broad variation                  |

## Provenance

These assets are deterministic, project-authored precomputed noise generated with `tools/generate_cloud_noise.rs` and the listed seed. No third-party source or license applies. The checked-in PNGs remain the runtime inputs; the dependency-free generator exists to make spectral/coherence regressions reproducible:

```text
rustc -O tools/generate_cloud_noise.rs -o /tmp/generate_cloud_noise
/tmp/generate_cloud_noise [optional-output-directory]
```
