# 地形 PBR 纹理来源与授权记录

本目录存放主地形与河床/水岸沉积层 PBR 纹理的原始图源与离线压制产物。所有外部扫描纹理均采用 **CC0 1.0 Universal（公有领域）** 授权，允许无署名免费商用、修改与游戏内随包分发。

## 图源与许可证清单

| 纹理阵列              | 层序号与语义                                        | 资产编号               | 原始链接                                     | 源文件                                                                               | 许可证            | 法线约定                 |
| --------------------- | --------------------------------------------------- | ---------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------ | ----------------- | ------------------------ |
| 主地形（`2048² × 3`） | Layer 0：`grass`（草地）                            | `Grass003`             | https://ambientcg.com/view?id=Grass003       | `grass_color.jpg`, `grass_normal_gl.jpg`, `grass_roughness.jpg`                      | CC0 1.0 Universal | OpenGL / Y+ (`NormalGL`) |
| 主地形（`2048² × 3`） | Layer 1：`dirt_path`（土路）                        | `Ground048`            | https://ambientcg.com/view?id=Ground048      | `dirt_path_color.jpg`, `dirt_path_normal_gl.jpg`, `dirt_path_roughness.jpg`          | CC0 1.0 Universal | OpenGL / Y+ (`NormalGL`) |
| 主地形（`2048² × 3`） | Layer 2：`rock`（岩石）                             | `Rock028`              | https://ambientcg.com/view?id=Rock028        | `rock_color.jpg`, `rock_normal_gl.jpg`, `rock_roughness.jpg`                         | CC0 1.0 Universal | OpenGL / Y+ (`NormalGL`) |
| 沉积层（`1024² × 3`） | Layer 0：`coastal_sand`（滨海波纹细沙）             | `Ground093A`           | https://ambientcg.com/view?id=Ground093A     | `coastal_sand_color.jpg`, `coastal_sand_normal_gl.jpg`, `coastal_sand_roughness.jpg` | CC0 1.0 Universal | OpenGL / Y+ (`NormalGL`) |
| 沉积层（`1024² × 3`） | Layer 1：`river_pebble`（河床多粒径圆润卵石与沙缝） | `ganges_river_pebbles` | https://polyhaven.com/a/ganges_river_pebbles | `river_pebble_color.jpg`, `river_pebble_normal_gl.jpg`, `river_pebble_roughness.jpg` | CC0 1.0 Universal | OpenGL / Y+ (`NormalGL`) |
| 沉积层（`1024² × 3`） | Layer 2：`silt_mud`（河湖细密淤泥与有机底泥）       | `Ground051`            | https://ambientcg.com/view?id=Ground051      | `silt_mud_color.jpg`, `silt_mud_normal_gl.jpg`, `silt_mud_roughness.jpg`             | CC0 1.0 Universal | OpenGL / Y+ (`NormalGL`) |

## 压制与运行时绑定约定

- 主地形图源取自 ambientCG `2K-JPG` 纹理包，沉积层图源分别取自 ambientCG `1K-JPG` 与 PolyHaven `1k` 无缝扫描贴图；仅保留 `Color/Diffuse`、`NormalGL`（OpenGL Y+，无需翻转绿通道）与 `Roughness` 三张贴图。
- 所有 `.jpg` 仅作仓库离线图源保存，运行时禁止在线解码转码；生产环境通过 [convert_terrain_ktx2.sh](../../../tools/asset-pipeline/convert_terrain_ktx2.sh) 统一离线压制为 UASTC + Zstandard 超压缩的 `.ktx2` 2D 纹理阵列（校验清单见 [runtime-manifest.json](./runtime-manifest.json)）。
- 主地形运行时绑定 `terrain_albedo_array.ktx2` 与 `terrain_normal_roughness_array.ktx2`（`2048 × 2048 × 3`，12 级完整 Mip 链，层序 `grass`、`dirt_path`、`rock`）。
- 河床与水岸沉积层运行时绑定 `terrain_sediment_albedo_array.ktx2` 与 `terrain_sediment_normal_roughness_array.ktx2`（`1024 × 1024 × 3`，11 级完整 Mip 链，层序 `coastal_sand`、`river_pebble`、`silt_mud`；`256 px` 低分辨率预览前缀分别约 `217 KB` 与 `242 KB`，支持并行渐进流式加载）。
- 法线粗糙度阵列均以线性空间打包：RGB 通道保存原始 OpenGL Y+ 法线，Alpha 通道保存线性粗糙度。
