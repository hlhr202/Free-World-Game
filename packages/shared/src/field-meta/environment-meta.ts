import { col, num, ref, sld, sw, vec, type DomainSectionMeta, type FieldMeta } from './types';

export const ENVIRONMENT_SECTIONS_CN: readonly DomainSectionMeta[] = [
  {
    id: 'time-sun',
    title: '昼夜时间与太阳光照',
    description: '时间流逝开关、太阳月亮角度与正午基准照度',
  },
  {
    id: 'exposure-grade',
    title: '相机曝光与画面调色',
    description: '自动曝光、环境反射、远景雾气、辉光与色温饱和度',
  },
  {
    id: 'atmosphere',
    title: '天空大气散射',
    description: '瑞利蓝天散射、米氏薄雾霞光与太阳圆盘亮度',
  },
  {
    id: 'clouds',
    title: '体积云与天气风速',
    description: '云量覆盖率、云底云顶高度、高空风速与地面云影',
  },
];

const E_TS = '昼夜时间与太阳光照';
const E_EG = '相机曝光与画面调色';
const E_AT = '天空大气散射';
const E_CL = '体积云与天气风速';

export const ENVIRONMENT_FIELD_META: Record<string, FieldMeta> = Object.fromEntries([
  [
    'activeBundle',
    ref('当前环境预设组合', E_TS, '正在生效的天空、昼夜与云层组合', 'environmentBundles'),
  ],
  ['environmentBundles.*.skyProfile', ref('天空大气预设', E_AT, '组合绑定的天空散射参数表', 'sky')],
  [
    'environmentBundles.*.timeOfDayProfile',
    ref('昼夜时间预设', E_TS, '组合绑定的昼夜光照关键帧表', 'timeOfDay'),
  ],
  [
    'environmentBundles.*.cloudProfile',
    ref('体积云预设', E_CL, '组合绑定的云层天气参数表', 'clouds'),
  ],
  [
    'timeOfDay.*.startNormalizedTime',
    sld('初始时间位置', E_TS, '0 为午夜，0.25 为正午，0.72 为黄昏', 0, 1, 0.01),
  ],
  ['timeOfDay.*.cycleEnabled', sw('开启昼夜自动流逝', E_TS, '开启后太阳与月光按周期自动推进')],
  [
    'timeOfDay.*.cycleDurationSeconds',
    num('单日循环时长', E_TS, '游戏内走完一整天所需的现实秒数', 10, 7200, 10, 's'),
  ],
  [
    'timeOfDay.*.baseIlluminanceLux',
    num('正午基准照度', E_TS, '晴朗正午太阳直射地面的基准物理照度', 0, 200000, 1000, 'lux'),
  ],
  ['timeOfDay.*.ambientFallbackColor', col('环境补光颜色', E_TS, '阴影背光区域的基础天空补光色调')],
  [
    'timeOfDay.*.ambientFallbackBrightness',
    num('环境补光亮度', E_TS, '阴影背光区域的基础补光强度', 0, 200, 1),
  ],
  [
    'timeOfDay.*.keyframes.*.normalizedTime',
    num('关键帧时间进度', E_TS, '该组光照采样点在一天中的位置 (0~1)', 0, 1, 0.01),
  ],
  [
    'timeOfDay.*.keyframes.*.sample.sunElevationDeg',
    num('太阳仰角', E_TS, '太阳相对地平线的高度角（负值为日落后）', -90, 90, 0.5, '°'),
  ],
  [
    'timeOfDay.*.keyframes.*.sample.sunAzimuthDeg',
    num('太阳水平方位角', E_TS, '太阳在水平面上的照射方向角度', 0, 360, 1, '°'),
  ],
  [
    'timeOfDay.*.keyframes.*.sample.illuminanceMultiplier',
    sld('太阳照度倍率', E_TS, '当前时刻太阳光相对于正午基准照度的比例', 0, 3, 0.02),
  ],
  ['timeOfDay.*.keyframes.*.sample.solarTint', col('太阳光色', E_TS, '直射阳光的冷暖色彩过滤')],
  [
    'timeOfDay.*.keyframes.*.sample.moon.elevationDeg',
    num('月亮仰角', E_TS, '夜间月亮相对地平线的高度角', -90, 90, 0.5, '°'),
  ],
  [
    'timeOfDay.*.keyframes.*.sample.moon.azimuthDeg',
    num('月亮方位角', E_TS, '夜间月亮水平照射方向角度', 0, 360, 1, '°'),
  ],
  [
    'timeOfDay.*.keyframes.*.sample.moon.illuminanceLux',
    num('月光照度', E_TS, '夜晚月光投射到地面的微光照度', 0, 10, 0.05, 'lux'),
  ],
  ['timeOfDay.*.keyframes.*.sample.moon.tint', col('月光颜色', E_TS, '夜间月光的冷蓝色调')],
  [
    'timeOfDay.*.keyframes.*.sample.exposureEv100',
    num('相机曝光值 (EV100)', E_EG, '数值越小画面越明亮，正午通常为 12~14', -4, 20, 0.1),
  ],
  [
    'timeOfDay.*.keyframes.*.sample.iblIntensity',
    sld('天空环境反射强度', E_EG, '金属与水面反射天空环境的亮度倍率', 0, 3, 0.02),
  ],
  [
    'timeOfDay.*.keyframes.*.sample.ambientIntensity',
    sld('漫反射环境光强度', E_EG, '暗部阴影受天空漫反射照亮的程度', 0, 3, 0.02),
  ],
  [
    'timeOfDay.*.keyframes.*.sample.fogDensity',
    num(
      '远景空气雾浓度',
      E_EG,
      '远处山脉与森林的空间薄雾衰减系数',
      0,
      0.01,
      0.00001,
      undefined,
      'number',
      5,
    ),
  ],
  [
    'timeOfDay.*.keyframes.*.sample.farBoundaryTransmittance',
    sld('远山透射清晰度', E_EG, '数值越高远景山脉轮廓越通透清晰', 0, 1, 0.02),
  ],
  [
    'timeOfDay.*.keyframes.*.sample.bloomIntensity',
    sld('高光辉光强度', E_EG, '明亮光源与金属高光溢出的柔和光晕强度', 0, 2, 0.01),
  ],
  [
    'timeOfDay.*.keyframes.*.sample.gradingTemperature',
    sld('画面色温偏移', E_EG, '负值偏清冷蓝调，正值偏温暖夕阳金调', -1, 1, 0.02),
  ],
  [
    'timeOfDay.*.keyframes.*.sample.gradingTint',
    sld('画面色调偏移', E_EG, '微调画面青绿与洋红平衡', -1, 1, 0.01),
  ],
  [
    'timeOfDay.*.keyframes.*.sample.gradingSaturation',
    sld('画面色彩饱和度', E_EG, '1 为自然原色，高于 1 色彩更鲜艳浓郁', 0, 2, 0.02),
  ],
  ['sky.*.groundAlbedo', sld('地面反照率', E_AT, '地表向天空弹射散射光线的反射比例', 0, 1, 0.02)],
  [
    'sky.*.mediumDensityMultiplier',
    num('大气密度倍率', E_AT, '整体空气分子与气溶胶浓密程度', 0, 4, 0.02),
  ],
  [
    'sky.*.rayleighMultiplier',
    num('瑞利散射倍率', E_AT, '决定晴空蔚蓝程度与日落红霞强度', 0, 5, 0.02),
  ],
  [
    'sky.*.mieMultiplier',
    num(
      '米氏散射倍率',
      E_AT,
      '决定太阳周围雾霭光晕与空气浑浊感',
      0,
      1,
      0.005,
      undefined,
      'number',
      3,
    ),
  ],
  [
    'sky.*.sunDiskAngularSize',
    num(
      '太阳圆盘视直径',
      E_AT,
      '天空中太阳光盘的视觉大小',
      0.001,
      0.1,
      0.0005,
      undefined,
      'number',
      4,
    ),
  ],
  [
    'sky.*.sunDiskIntensity',
    num('太阳圆盘亮度', E_AT, '直视太阳圆盘时的表面发光强度', 0, 10, 0.05),
  ],
  [
    'clouds.*.coverage',
    sld('云量覆盖率', E_CL, '0 为万里无云，0.5 为晴间多云，0.9 为阴天密云', 0, 1, 0.01),
  ],
  ['clouds.*.density', sld('云体浓密度', E_CL, '单朵积云内部的厚重吸光程度', 0, 3, 0.02)],
  [
    'clouds.*.cloudTypeMix',
    num('云层形态混合', E_CL, '从低空扁平层云过渡到高耸浓积云的比例', 0, 3, 0.02),
  ],
  [
    'clouds.*.baseHeightM',
    num('云底海拔高度', E_CL, '云层底部距离地面的起始高度', 200, 10000, 50, 'm'),
  ],
  [
    'clouds.*.topHeightM',
    num('云顶海拔高度', E_CL, '积云顶部向上隆起的最大高度', 500, 15000, 50, 'm'),
  ],
  [
    'clouds.*.weatherWindMps',
    vec('高空天气移动风速', E_CL, '整片云系在天空飘移的水平速度', 'vec2', 0.5, 'm/s'),
  ],
  [
    'clouds.*.shapeWindMps',
    vec('主云团翻滚风速', E_CL, '云朵主体形态随风移动的速度', 'vec2', 0.5, 'm/s'),
  ],
  [
    'clouds.*.detailWindMps',
    vec('云缘碎云风速', E_CL, '云朵边缘丝缕细节飘散的速度', 'vec2', 0.5, 'm/s'),
  ],
  [
    'clouds.*.selfShadowStrength',
    num('云体立体阴影强度', E_CL, '云层背光面暗部体积感强度', 0, 5, 0.05),
  ],
  ['clouds.*.colorTint', col('云层整体染色', E_CL, '叠加在云层散射光上的色彩倾向')],
  ['clouds.*.brightness', num('云层受光亮度', E_CL, '云朵迎光面的白亮程度', 0, 10, 0.05)],
  ['clouds.*.contrast', num('云层明暗对比度', E_CL, '云朵亮部与云底暗部的反差强度', 0, 5, 0.05)],
  [
    'clouds.*.groundShadowStrength',
    num('云影投地强度', E_CL, '云朵遮挡阳光在大地上投下云影的浓淡', 0, 20, 0.05),
  ],
  [
    'clouds.*.transitionDurationSeconds',
    num('天气过渡时长', E_CL, '切换到此云层预设时的平滑渐变秒数', 0, 300, 1, 's'),
  ],
  [
    'cloudNoise.seed',
    num('云形噪声种子', E_CL, '控制三维体积云团簇与宏观云街随机形态的确定性种子', 0, 4294967295, 1),
  ],
  [
    'cloudNoise.shapePerlinWeight',
    sld('连续与团簇混合', E_CL, '偏低更显圆润花椰菜状积云团簇，偏高更显舒展连绵层积云', 0, 1, 0.02),
  ],
  [
    'cloudNoise.billowContrast',
    sld('积云轮廓饱满度', E_CL, '控制主云朵顶部隆起与边缘过渡的立体反差强度', 0.5, 2.5, 0.02),
  ],
  [
    'cloudNoise.detailCrispness',
    sld('云缘侵蚀精细度', E_CL, '控制云朵外缘三维碎云丝缕的雕琢锐度', 0.4, 2.2, 0.02),
  ],
  [
    'cloudNoise.weatherCellFrequency',
    sld('天穹云团分布密度', E_CL, '控制整片天空中宏观云带与晴空留白的空间周期', 2, 8, 1),
  ],
  [
    'cloudNoise.curlTurbulence',
    sld('高空涡旋气流强度', E_CL, '控制高空无散度旋度风场对云团边缘的卷曲扰动幅度', 0, 2.5, 0.05),
  ],
]);
