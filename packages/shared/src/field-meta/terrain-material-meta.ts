import { col, grp, num, ref, sld, txt, vec, type DomainSectionMeta, type FieldMeta } from './types';

export const TERRAIN_MATERIAL_SECTIONS_CN: readonly DomainSectionMeta[] = [
  { id: 'textures', title: '贴图与平铺尺度', description: '地表贴图数组路径与每米纹理重复密度' },
  {
    id: 'channels',
    title: '草地 / 泥土 / 岩石材质层',
    description: '各材质层的颜色、粗糙度、反射率与清漆光泽',
  },
  {
    id: 'detail-lod',
    title: '远近细节与潮湿染色',
    description: '中近景法线凹凸强度与低洼潮湿区域染色',
  },
];

const M_TX = '贴图与平铺尺度';
const M_CH = '草地 / 泥土 / 岩石材质层';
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
    'materials.*.physicalTextureScalePerM',
    num('每米贴图平铺率', M_TX, '数值越大地面纹理细节越密集', 0.005, 2, 0.005),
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
  ['materials.*.macroSurface.damp', grp('潮湿低地层材质', M_CH, '水边与低洼潮湿地表的色彩与反光')],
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
