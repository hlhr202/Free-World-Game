import { grp, num, ref, sel, sld, txt, vec, type DomainSectionMeta, type FieldMeta } from './types';

export const TERRAIN_RECIPE_SECTIONS_CN: readonly DomainSectionMeta[] = [
  {
    id: 'landform',
    title: '基础地貌与随机种子',
    description: '世界范围、随机种子、起伏高度与中央盆地轮廓',
  },
  { id: 'mountains', title: '山脉走向', description: '环绕盆地的山脊折线控制点、山体宽度与锋利度' },
  {
    id: 'erosion',
    title: '热力与流水侵蚀',
    description: '模拟自然风化崩塌与雨水冲刷沟壑的迭代参数',
  },
  {
    id: 'roads',
    title: '道路与场地平整',
    description: '道路路径点、平整平台半径、坡度过渡与目标海拔',
  },
];

const T_LF = '基础地貌与随机种子';
const T_MT = '山脉走向';
const T_ER = '热力与流水侵蚀';
const T_RD = '道路与场地平整';

const entries: ReadonlyArray<readonly [string, FieldMeta]> = [
  ['activeProfile', txt('当前地形规格', T_LF, '正在生效的地形网格规格名称')],
  ['activeRecipe', ref('当前地形配方', T_LF, '正在生效的地形生成配方', 'terrainRecipes')],
  [
    'profiles.*.sourceRecipe',
    ref('来源地形配方', T_LF, '该地形规格绑定的生成配方', 'terrainRecipes'),
  ],
  [
    'profiles.*.seed',
    num('规格随机种子', T_LF, '改变后重新排列局部地形起伏细节', 0, 4294967295, 1),
  ],
  [
    'profiles.*.worldSize',
    num('核心区域边长', T_LF, '高精度可玩区域的边长尺寸', 50, 4000, 10, 'm'),
  ],
  ['profiles.*.gridSize', num('网格细分精度', T_LF, '单块地形高度采样网格密度', 32, 1024, 32)],
  ['profiles.*.amplitude', num('基础高度倍率', T_LF, '局部地面起伏高度缩放系数', 0, 200, 0.5, 'm')],
  ['profiles.*.frequency', num('起伏噪声频率', T_LF, '数值越大地面起伏越密集', 0.1, 32, 0.1)],
  ['profiles.*.chunkCount', num('地形分块数量', T_LF, '沿单边切分的地形块数', 1, 32, 1)],
  [
    'profiles.*.carveTransition',
    num('场地边缘过渡宽度', T_RD, '平整区域与自然地形衔接的缓坡宽度', 0, 50, 0.5, 'm'),
  ],
  [
    'profiles.*.supportPad',
    num('边缘支撑外扩', T_RD, '建筑与道路下方的平地外扩宽度', 0, 20, 0.1, 'm'),
  ],
  [
    'recipes.*.rootSeed',
    num('地形随机种子', T_LF, '决定整张地图山脉与地貌形态的主随机种子', 0, 4294967295, 1),
  ],
  [
    'recipes.*.domain.originXzM',
    vec('世界起点坐标', T_LF, '整张地形左下角的世界 X/Z 起点', 'vec2', 10, 'm'),
  ],
  [
    'recipes.*.domain.extentM',
    vec('世界总尺寸', T_LF, '整张地形覆盖的世界宽度与长度', 'vec2', 50, 'm', 100, 8000),
  ],
  [
    'recipes.*.domain.resolution',
    vec('高度图采样分辨率', T_LF, '全局高度场横向与纵向采样点数', 'vec2', 1, undefined, 65, 2049),
  ],
  [
    'recipes.*.playableCore.originXzM',
    vec('可玩区起点坐标', T_LF, '玩家主要活动区域的左下角 X/Z 坐标', 'vec2', 10, 'm'),
  ],
  [
    'recipes.*.playableCore.extentM',
    vec('可玩区范围尺寸', T_LF, '玩家主要活动区域的宽度与长度', 'vec2', 10, 'm', 50, 4000),
  ],
  [
    'recipes.*.naturalBoundary.bandWidthM',
    num('边界缓降带宽', T_LF, '地图外缘高原自然下沉的过渡宽度', 10, 1000, 5, 'm'),
  ],
  [
    'recipes.*.naturalBoundary.dropM',
    num('边界下沉落差', T_LF, '地图外缘自然向下的高度落差', 0, 500, 5, 'm'),
  ],
  [
    'recipes.*.operators.*.config.baseHeightM',
    num('基准海拔高度', T_LF, '中央谷地的起始基准高度', -200, 500, 1, 'm'),
  ],
  [
    'recipes.*.operators.*.config.amplitudeM',
    num('地貌起伏幅度', T_LF, '当前地貌算子的最大高度跨度', 0, 500, 1, 'm'),
  ],
  [
    'recipes.*.operators.*.config.wavelengthM',
    num('噪声空间波长', T_LF, '地形扭曲或起伏的水平跨度', 10, 4000, 10, 'm'),
  ],
  [
    'recipes.*.operators.*.config.octaves.*.wavelengthM',
    num('分形层波长', T_LF, '单层噪声的水平尺寸跨度', 10, 4000, 5, 'm'),
  ],
  [
    'recipes.*.operators.*.config.octaves.*.amplitude',
    num('分形层权重', T_LF, '单层噪声叠加的高度比例', 0, 4, 0.02),
  ],
  [
    'recipes.*.operators.*.config.basinEnvelope.centerXzM',
    vec('盆地中心坐标', T_LF, '中央平坦盆地的世界 X/Z 中心点', 'vec2', 5, 'm'),
  ],
  [
    'recipes.*.operators.*.config.basinEnvelope.innerRadiiM',
    vec('盆地内圈半径', T_LF, '盆地底部平缓区域的椭圆半径', 'vec2', 5, 'm', 10, 2000),
  ],
  [
    'recipes.*.operators.*.config.basinEnvelope.shoulderWidthM',
    num('盆地坡肩宽度', T_LF, '从盆地底部过渡到外围山地斜坡的宽度', 10, 1000, 5, 'm'),
  ],
  [
    'recipes.*.operators.*.config.basinEnvelope.rimHeightM',
    num('盆地外缘抬升', T_LF, '盆地四周环形山麓的额外抬升高度', -100, 300, 1, 'm'),
  ],
  [
    'recipes.*.operators.*.config.smoothUnion',
    sld('山脉交汇平滑度', T_MT, '多条山脉相交处的柔和融合程度', 0, 2, 0.02),
  ],
  [
    'recipes.*.operators.*.config.chains.*.anchorsXzM',
    grp('山脊折线控制点', T_MT, '决定山脉走向的世界 X/Z 折线顶点序列'),
  ],
  [
    'recipes.*.operators.*.config.chains.*.widthM',
    num('山脊核心宽度', T_MT, '山脉主脊线顶部的宽度', 5, 500, 1, 'm'),
  ],
  [
    'recipes.*.operators.*.config.chains.*.falloffM',
    num('山坡延展宽度', T_MT, '山体向两侧平地自然放坡的距离', 10, 1500, 5, 'm'),
  ],
  [
    'recipes.*.operators.*.config.chains.*.strength',
    sld('山脉隆起强度', T_MT, '该条山脉的相对高度权重', 0, 2, 0.02),
  ],
  [
    'recipes.*.operators.*.config.bands.*.purpose',
    sel('山脊细节层级', T_MT, '区分主山体、次级山脊与峭壁岩峰', [
      { value: 'Massif', label: '主山脉体量' },
      { value: 'Secondary', label: '次级支脉' },
      { value: 'Crag', label: '陡峭岩峰' },
    ]),
  ],
  [
    'recipes.*.operators.*.config.bands.*.wavelengthM',
    num('山脊波纹跨度', T_MT, '山脊褶皱间距尺寸', 20, 2000, 5, 'm'),
  ],
  [
    'recipes.*.operators.*.config.bands.*.amplitudeWeight',
    num('山脊高度权重', T_MT, '该层山脊褶皱占总高度的比重', 0, 2, 0.02),
  ],
  [
    'recipes.*.operators.*.config.bands.*.sharpness',
    num('山脊锋利度', T_MT, '数值越大山峰脊线越险峻尖锐', 0.1, 5, 0.05),
  ],
  [
    'recipes.*.operators.*.config.iterations',
    num('侵蚀迭代轮数', T_ER, '模拟风化与雨水冲刷的计算轮数', 0, 128, 1, '轮'),
  ],
  [
    'recipes.*.operators.*.config.thermalRate',
    sld('热力崩塌速率', T_ER, '陡坡碎石向坡脚滑落堆积的强度', 0, 1, 0.01),
  ],
  [
    'recipes.*.operators.*.config.incisionRate',
    sld('流水下切速率', T_ER, '雨水汇流在山坡刻出沟壑的深度速率', 0, 1, 0.01),
  ],
  [
    'recipes.*.operators.*.config.haloSamples',
    num('邻域采样圈数', T_ER, '侵蚀平滑计算参考的相邻网格范围', 0, 8, 1),
  ],
  [
    'recipes.*.operators.*.config.moistureBias',
    sld('地表湿度偏移', T_ER, '整体调高或调低草地与潮湿区域占比', -1, 1, 0.02),
  ],
  [
    'recipes.*.operators.*.config.exposureBias',
    sld('坡面裸岩偏移', T_ER, '调高后陡坡更容易裸露岩石材质', -1, 1, 0.02),
  ],
  [
    'recipes.*.operators.*.config.smoothingM',
    num('场地雕刻平滑半径', T_RD, '道路与平整场地边缘的柔化半径', 0, 30, 0.2, 'm'),
  ],
  ['recipes.*.constraints.*.id', txt('路径标识', T_RD, '道路或平整区域的唯一编号')],
  [
    'recipes.*.constraints.*.kind',
    sel('地形约束类型', T_RD, '选择连续道路、建筑平台或平整场地', [
      { value: 'Road', label: '道路' },
      { value: 'Platform', label: '平台' },
      { value: 'Flatten', label: '平整区域' },
    ]),
  ],
  [
    'recipes.*.constraints.*.pointsXzM',
    grp('路径控制点坐标', T_RD, '可在 3D 视口直接拖拽的地面 X/Z 路径点序列'),
  ],
  [
    'recipes.*.constraints.*.radiusM',
    num('路面半宽', T_RD, '道路中心线向两侧平整的半宽距离', 0.5, 100, 0.5, 'm'),
  ],
  [
    'recipes.*.constraints.*.blendM',
    num('边坡过渡宽度', T_RD, '路肩与周围自然地形平滑衔接的坡宽', 0, 100, 0.5, 'm'),
  ],
  [
    'recipes.*.constraints.*.targetHeightM',
    num('目标海拔高度', T_RD, '路面或平整场地锁定的海拔高度', -100, 500, 0.2, 'm'),
  ],
  [
    'recipes.*.budgets.maxErosionIterations',
    num('最大侵蚀轮数上限', T_ER, '后台重生成允许的最大侵蚀计算轮数', 0, 256, 1, '轮'),
  ],
];

export const TERRAIN_RECIPE_FIELD_META: Record<string, FieldMeta> = Object.fromEntries(entries);
