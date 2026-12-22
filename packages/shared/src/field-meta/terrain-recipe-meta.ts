import {
  col,
  grp,
  num,
  ref,
  sel,
  sld,
  sw,
  txt,
  vec,
  type DomainSectionMeta,
  type FieldMeta,
} from './types';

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
  {
    id: 'water',
    title: '水文与海洋湖河',
    description: '环岛海洋海平面、空气墙边界与湖泊、河流、沙洲岛水体轮廓',
  },
];

const T_LF = '基础地貌与随机种子';
const T_MT = '山脉走向';
const T_ER = '热力与流水侵蚀';
const T_RD = '道路与场地平整';
const T_WT = '水文与海洋湖河';

const WATER_OPTICAL_PRESET_OPTIONS = [
  { value: 'AlpineClear', label: '高山清泉' },
  { value: 'MountainStream', label: '林间溪流' },
  { value: 'SiltyRiver', label: '冲积浑河' },
  { value: 'DeepOcean', label: '深邃外海' },
] as const;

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
    'recipes.*.constraints.*.nodes',
    grp('路径三维控制点', T_RD, '可在 3D 视口直接拖拽的坐标、高程与路面半宽节点序列'),
  ],
  [
    'recipes.*.constraints.*.nodes.*.xzM',
    vec('节点地面坐标', T_RD, '道路或场地控制点的世界 X/Z 坐标', 'vec2', 1, 'm'),
  ],
  [
    'recipes.*.constraints.*.nodes.*.elevationM',
    num('节点目标高程', T_RD, '该控制点处路面锁定的绝对海拔高度', -200, 600, 0.2, 'm'),
  ],
  [
    'recipes.*.constraints.*.nodes.*.halfWidthM',
    num('节点路面半宽', T_RD, '该控制点处中心线向两侧平整的半宽距离', 0.5, 120, 0.5, 'm'),
  ],
  [
    'recipes.*.constraints.*.blendM',
    num('路肩融合宽度', T_RD, '路肩材质与微高程衔接自然地形的过渡宽度', 0, 80, 0.5, 'm'),
  ],
  [
    'recipes.*.constraints.*.cutSlopeRatio',
    sld('挖方切坡坡比', T_RD, '道路切入山坡时的挖方安息角水平放坡比例', 0.5, 8, 0.1),
  ],
  [
    'recipes.*.constraints.*.fillSlopeRatio',
    sld('填方路堤坡比', T_RD, '道路高于地面时的填方路基放坡比例', 0.5, 8, 0.1),
  ],
  [
    'recipes.*.constraints.*.roundingM',
    sld('坡肩圆角宽度', T_RD, '柔化切坡坡顶与坡脚生硬折线的松弛宽度', 0, 40, 0.5, 'm'),
  ],
  [
    'recipes.*.budgets.maxErosionIterations',
    num('最大侵蚀轮数上限', T_ER, '后台重生成允许的最大侵蚀计算轮数', 0, 256, 1, '轮'),
  ],
  ['recipes.*.ocean', grp('环岛无尽海洋', T_WT, '控制地图外围海洋启用、海平面高度与海岸形态')],
  [
    'recipes.*.ocean.enabled',
    sw('启用环岛海洋', T_WT, '关闭后切换为纯内陆地图，隐藏外海裙边与海岸沙滩'),
  ],
  [
    'recipes.*.ocean.seaLevelM',
    sld('海平面高度', T_WT, '决定环岛海岸线进退与近海淹没深度的绝对高程', -120, 120, 0.5, 'm'),
  ],
  [
    'recipes.*.ocean.airWallHalfExtentM',
    sld('远海空气墙半宽', T_WT, '限制角色、敌人与投射物不越出高度场边界的半宽', 160, 1272, 4, 'm'),
  ],
  [
    'recipes.*.ocean.coastlinePointsXzM',
    grp('海岸线控制点', T_WT, '闭合环岛海岸线的世界 X/Z 控制点序列'),
  ],
  [
    'recipes.*.ocean.coastlineMicroPerturbM',
    sld('岸线自然微扰', T_WT, '叠加在海岸线样条上的自然微凹凸幅度', 0, 45, 0.5, 'm'),
  ],
  [
    'recipes.*.ocean.coastalLowlandWidthM',
    sld('滨海缓坡平原宽', T_WT, '山脉向海岸线平滑衰减形成的山前平原带宽', 40, 600, 5, 'm'),
  ],
  [
    'recipes.*.ocean.coastalBeachWidthM',
    sld('海岸沙滩带宽', T_WT, '缓坡海岸形成细沙浅滩的横向宽度', 0, 80, 1, 'm'),
  ],
  [
    'recipes.*.ocean.waveAmplitudeScale',
    sld('外海波浪振幅倍率', T_WT, '缩放开阔海域频谱涌浪与碎浪高度', 0, 3, 0.05),
  ],
  [
    'recipes.*.ocean.opticalPreset',
    sel('海洋水质预设', T_WT, '选择外海默认水体消光与散射色彩方案', WATER_OPTICAL_PRESET_OPTIONS),
  ],
  [
    'recipes.*.ocean.opticalOverride.extinctionRgbPerM',
    vec('水体消光系数', T_WT, '红绿蓝三波长每米水下光衰减率', 'vec3', 0.01, undefined, 0, 5, 3),
  ],
  [
    'recipes.*.ocean.opticalOverride.scatterAlbedoLinear',
    col('水体散射底色', T_WT, '水体悬浮微粒的线性散射颜色'),
  ],
  [
    'recipes.*.ocean.opticalOverride.foamIntensityScale',
    sld('泡沫强度倍率', T_WT, '缩放拍岸浪、急流白水与浪尖泡沫强度', 0, 3, 0.05),
  ],
  [
    'recipes.*.ocean.opticalOverride.causticsIntensityScale',
    sld('水底焦散强度倍率', T_WT, '缩放阳光穿透水面投射在水底的波纹光影强度', 0, 3, 0.05),
  ],
  [
    'recipes.*.waterBodies',
    grp('内陆湖泊河流与沙洲', T_WT, '地图内陆所有湖泊、河流与水中沙洲列表'),
  ],
  ['recipes.*.waterBodies.*.id', txt('水体标识', T_WT, '单个水体条目的唯一程序编号')],
  ['recipes.*.waterBodies.*.name', txt('水体名称', T_WT, '在工作台列表与视口标注显示的中文名称')],
  [
    'recipes.*.waterBodies.*.enabled',
    sw('启用该水体', T_WT, '临时隐藏或停用当前水体而不丢失控制点'),
  ],
  [
    'recipes.*.waterBodies.*.pointsXzM',
    grp('闭合轮廓控制点', T_WT, '围成湖泊或沙洲闭合岸线的世界 X/Z 控制点'),
  ],
  [
    'recipes.*.waterBodies.*.elevationMode',
    sel('水位计算方式', T_WT, '按周边地形低分位自动贴合洼地或手动指定绝对水位', [
      { value: 'AutoBasinFit', label: '自动贴合洼地' },
      { value: 'Manual', label: '手动指定水位' },
    ]),
  ],
  [
    'recipes.*.waterBodies.*.surfaceElevationM',
    sld('湖面绝对高度', T_WT, '手动模式下湖泊水面的世界海拔高程', -120, 200, 0.2, 'm'),
  ],
  [
    'recipes.*.waterBodies.*.maxDepthM',
    sld('湖盆最大水深', T_WT, '湖泊中心相对水面的最大下切深度', 0.2, 40, 0.2, 'm'),
  ],
  [
    'recipes.*.waterBodies.*.shelfWidthM',
    sld('浅滩岸架宽度', T_WT, '从湖岸向湖心平缓过渡到深水区的宽度', 0, 80, 0.5, 'm'),
  ],
  [
    'recipes.*.waterBodies.*.shelfProfile',
    sel('湖岸剖面类型', T_WT, '选择缓坡沙滩、陡岸冰斗湖或阶梯浅滩剖面', [
      { value: 'SandyBeach', label: '缓坡沙滩' },
      { value: 'AlpineTarn', label: '陡岸冰斗湖' },
      { value: 'TerracedFord', label: '阶梯浅滩' },
    ]),
  ],
  [
    'recipes.*.waterBodies.*.embankmentSlopeRatio',
    sld('湖岸削坡坡比', T_WT, '高于水面的天然山坡衔接湖岸时的下切坡宽比', 0.4, 6, 0.1),
  ],
  [
    'recipes.*.waterBodies.*.nodes',
    grp('河道节点序列', T_WT, '按上游源头到下游河口排列的河道中心线节点'),
  ],
  [
    'recipes.*.waterBodies.*.nodes.*.xzM',
    vec('节点地面坐标', T_WT, '河道中心线节点的世界 X/Z 坐标', 'vec2', 1, 'm'),
  ],
  [
    'recipes.*.waterBodies.*.nodes.*.halfWidthM',
    sld('河道半宽', T_WT, '该节点处从河中心到单侧水岸的宽度', 0.5, 60, 0.2, 'm'),
  ],
  [
    'recipes.*.waterBodies.*.nodes.*.depthM',
    sld('主槽水深', T_WT, '该节点处河道中心线相对水面的深度', 0.1, 15, 0.05, 'm'),
  ],
  [
    'recipes.*.waterBodies.*.nodes.*.elevationOffsetM',
    sld('节点水位微调', T_WT, '相对自然下切水面的局部高程偏移', -20, 20, 0.1, 'm'),
  ],
  [
    'recipes.*.waterBodies.*.minHydraulicSlope',
    sld('最小顺流水力坡降', T_WT, '保证河面沿流向单调下降的最小纵坡', 0, 0.05, 0.0005),
  ],
  [
    'recipes.*.waterBodies.*.incisionDepthM',
    sld('河床基础下切量', T_WT, '水面低于原地形表面的默认切入深度', 0, 12, 0.05, 'm'),
  ],
  [
    'recipes.*.waterBodies.*.bankBlendM',
    sld('河岸边坡过渡宽', T_WT, '河道外缘衔接两侧山坡的缓坡宽度', 0.5, 80, 0.5, 'm'),
  ],
  [
    'recipes.*.waterBodies.*.bankSlopeRatio',
    sld('河岸缓坡坡比', T_WT, '河道切坡衔接两侧山地的水平放坡比例', 1.2, 8, 0.1),
  ],
  [
    'recipes.*.waterBodies.*.alluvialFanScale',
    sld('入海冲积扇规模', T_WT, '河流汇入海洋或湖泊时扇形三角洲的淤积倍率', 0, 2.5, 0.05),
  ],
  [
    'recipes.*.waterBodies.*.flowSpeedScale',
    sld('水流速度倍率', T_WT, '整体缩放河道曼宁估算流速、水面流动与涉水推力', 0, 4, 0.05),
  ],
  [
    'recipes.*.waterBodies.*.crestAboveWaterM',
    sld('沙洲高出水面高度', T_WT, '沙洲岛顶峰高出周围水面的隆起高度', 0.1, 25, 0.1, 'm'),
  ],
  [
    'recipes.*.waterBodies.*.shoreFalloffM',
    sld('沙洲入水缓坡宽', T_WT, '沙洲岛边缘平滑落入水底的过渡宽度', 0.5, 40, 0.5, 'm'),
  ],
  [
    'recipes.*.waterBodies.*.opticalPreset',
    sel('水质预设', T_WT, '选择该水体的默认光学消光与散射方案', WATER_OPTICAL_PRESET_OPTIONS),
  ],
  [
    'recipes.*.waterBodies.*.opticalOverride.extinctionRgbPerM',
    vec('自定义消光系数', T_WT, '红绿蓝三波长每米水下光衰减率', 'vec3', 0.01, undefined, 0, 5, 3),
  ],
  [
    'recipes.*.waterBodies.*.opticalOverride.scatterAlbedoLinear',
    col('自定义散射底色', T_WT, '水体悬浮微粒的线性散射颜色'),
  ],
  [
    'recipes.*.waterBodies.*.opticalOverride.foamIntensityScale',
    sld('自定义泡沫倍率', T_WT, '覆盖默认预设的泡沫强度倍率', 0, 3, 0.05),
  ],
  [
    'recipes.*.waterBodies.*.opticalOverride.causticsIntensityScale',
    sld('自定义焦散倍率', T_WT, '覆盖默认预设的水底焦散强度倍率', 0, 3, 0.05),
  ],
];

export const TERRAIN_RECIPE_FIELD_META: Record<string, FieldMeta> = Object.fromEntries(entries);
