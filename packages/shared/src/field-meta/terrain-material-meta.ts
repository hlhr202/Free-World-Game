import { col, grp, num, ref, sld, txt, vec, type DomainSectionMeta, type FieldMeta } from './types';

export const TERRAIN_MATERIAL_SECTIONS_CN: readonly DomainSectionMeta[] = [
  { id: 'textures', title: '贴图与平铺尺度', description: '地表贴图数组路径与每米纹理重复密度' },
  {
    id: 'channels',
    title: '7 类地表与水岸沉积材质',
    description: '草地、泥土、岩石、丰水草甸及细沙、鹅卵石、淤泥的颜色与光泽',
  },
  {
    id: 'shore-wetness',
    title: '水岸孔隙湿润带',
    description: '跨水线漫反射暗化、低粗糙度与薄水膜高光控制',
  },
  {
    id: 'detail-lod',
    title: '远近细节与潮湿染色',
    description: '中近景法线凹凸强度与低洼潮湿区域染色',
  },
];

const M_TX = '贴图与平铺尺度';
const M_CH = '7 类地表与水岸沉积材质';
const M_SW = '水岸孔隙湿润带';
const M_DL = '远近细节与潮湿染色';

export const TERRAIN_MATERIAL_FIELD_META: Record<string, FieldMeta> = Object.fromEntries([
  ['activeMaterial', ref('当前地表材质', M_TX, '正在生效的地表材质配置', 'terrainMaterials')],
  [
    'materials.*.textures.albedoArrayPath',
    txt('地表颜色贴图路径', M_TX, 'KTX2 地表反照率纹理数组文件路径'),
  ],
  [
    'materials.*.textures.normalRoughnessArrayPath',
    txt('法线粗糙度贴图路径', M_TX, 'KTX2 地表法线与粗糙度纹理数组文件路径'),
  ],
  [
    'materials.*.textures.sedimentAlbedoArrayPath',
    txt('沉积层颜色贴图路径', M_TX, 'KTX2 沙滩、鹅卵石与淤泥反照率纹理数组路径'),
  ],
  [
    'materials.*.textures.sedimentNormalRoughnessArrayPath',
    txt('沉积层法线粗糙度路径', M_TX, 'KTX2 沉积层法线与粗糙度纹理数组路径'),
  ],
  [
    'materials.*.physicalTextureScalePerM',
    num('每米贴图平铺率', M_TX, '数值越大地面纹理细节越密集', 0.005, 2, 0.005),
  ],
  [
    'materials.*.physicalSedimentScalePerM',
    num('沉积层每米平铺率', M_TX, '河床与沙滩沉积纹理每米重复密度', 0.02, 4, 0.01),
  ],
  ['materials.*.macroSurface.grass', grp('草地层材质', M_CH, '平缓草地区域的宏观色彩与粗糙度')],
  [
    'materials.*.macroSurface.dirt',
    grp('泥土道路层材质', M_CH, '道路与裸土区域的宏观色彩与粗糙度'),
  ],
  [
    'materials.*.macroSurface.rock',
    grp('陡坡岩石层材质', M_CH, '悬崖与山脊岩石区域的宏观色彩与粗糙度'),
  ],
  ['materials.*.macroSurface.damp', grp('河岸丰水草甸层', M_CH, '水边与低洼潮湿地表的色彩与反光')],
  [
    'materials.*.macroSurface.coastalSand',
    grp('海岸与湖滩细沙层', M_CH, '低坡海滩与湖畔浅滩的石英细沙外观'),
  ],
  [
    'materials.*.macroSurface.riverPebble',
    grp('溪流鹅卵石层', M_CH, '河床主槽与浅滩渡口的分选卵石外观'),
  ],
  [
    'materials.*.macroSurface.siltMud',
    grp('深湖底淤泥层', M_CH, '静水湖盆深处与河湾回流区的橄榄褐淤泥外观'),
  ],
  [
    'materials.*.shoreWetness',
    grp('跨水线孔隙湿润参数', M_SW, '控制岸边湿沙湿石的毛细湿润带宽、暗化与水膜反光'),
  ],
  [
    'materials.*.shoreWetness.wetBandHeightM',
    sld('毛细湿润带高度', M_SW, '水线以上因毛细吸湿与拍岸浪形成的潮湿高度范围', 0, 3, 0.05, 'm'),
  ],
  [
    'materials.*.shoreWetness.porosityDarkeningScale',
    sld('孔隙湿润暗化倍率', M_SW, '按地表孔隙率压暗湿润漫反射颜色的整体强度', 0, 1.5, 0.05),
  ],
  [
    'materials.*.shoreWetness.wetClearcoatStrength',
    sld('潮湿水膜清漆强度', M_SW, '岸边湿沙与出水礁石表面镜面水膜的高光强度', 0, 1, 0.02),
  ],
  [
    'materials.*.macroSurface.*.colorLinear',
    col('材质基础颜色', M_CH, '该地表层的线性空间基础色调'),
  ],
  [
    'materials.*.macroSurface.*.roughness',
    sld('表面粗糙度', M_CH, '数值越低地面越湿润反光', 0, 1, 0.01),
  ],
  [
    'materials.*.macroSurface.*.reflectance',
    sld('镜面反射率', M_CH, '地表掠射角高光反射强度', 0, 1, 0.01),
  ],
  [
    'materials.*.macroSurface.*.clearcoat',
    sld('水膜清漆强度', M_CH, '模拟潮湿地表薄水膜的高光强度', 0, 1, 0.01),
  ],
  [
    'materials.*.macroSurface.*.clearcoatRoughness',
    sld('水膜粗糙度', M_CH, '表面水膜高光的扩散程度', 0, 1, 0.01),
  ],
  ['materials.*.detailLod.dampTintLinear', col('潮湿区域染色', M_DL, '低洼潮湿地面叠加的深色染色')],
  [
    'materials.*.detailLod.dampStrength',
    sld('潮湿染色强度', M_DL, '潮湿区域颜色加深程度', 0, 1, 0.01),
  ],
  [
    'materials.*.detailLod.mesoFadeMPerPixel',
    vec('中景细节淡出范围', M_DL, '中距离宏观纹理过渡区间', 'vec2', 0.05, 'm'),
  ],
  [
    'materials.*.detailLod.microFadeMPerPixel',
    vec('近景微细节淡出范围', M_DL, '脚下高精度纹理淡出距离区间', 'vec2', 0.02, 'm'),
  ],
  [
    'materials.*.detailLod.mesoDetailWeight',
    sld('中景细节权重', M_DL, '中距离地表起伏纹理混合强度', 0, 2, 0.02),
  ],
  [
    'materials.*.detailLod.microNormalStrength',
    sld('近景法线凹凸强度', M_DL, '近处泥土碎石与草皮的立体凹凸感', 0, 3, 0.02),
  ],
]);
