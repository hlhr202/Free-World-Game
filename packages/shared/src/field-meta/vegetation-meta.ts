import { col, num, ref, sld, sw, type DomainSectionMeta, type FieldMeta } from './types';

export const VEGETATION_SECTIONS_CN: readonly DomainSectionMeta[] = [
  {
    id: 'wind-exclusion',
    title: '风场与道路避让',
    description: '全局风向风力，以及道路、平台与战斗区域的草木留白',
  },
  {
    id: 'grass-shrub',
    title: '草海与灌木密度',
    description: '近景草丛密度、草叶高度颜色与灌木野花分布',
  },
  {
    id: 'trees-rocks',
    title: '森林乔木与碎石',
    description: '树木每公顷密度、同屏预算、树干碰撞距离与碎石层',
  },
];

const V_WE = '风场与道路避让';
const V_GS = '草海与灌木密度';
const V_TR = '森林乔木与碎石';

export const VEGETATION_FIELD_META: Record<string, FieldMeta> = Object.fromEntries([
  [
    'activeProfile',
    ref('当前植被配置', V_WE, '正在生效的植被与树木分布配置', 'vegetationProfiles'),
  ],
  [
    'profiles.*.seed',
    num('植被随机种子', V_WE, '决定草丛、灌木与树木随机散布位置的种子', 0, 2147483647, 1),
  ],
  [
    'profiles.*.wind.directionDegrees',
    num('主风向角度', V_WE, '草木摇摆顺应的水平风向角', 0, 360, 1, '°'),
  ],
  [
    'profiles.*.wind.strength',
    sld('常驻风力强度', V_WE, '草叶与树冠的基础受风弯曲幅度', 0, 3, 0.02),
  ],
  [
    'profiles.*.wind.gustStrength',
    sld('阵风浪涌强度', V_WE, '草海随阵风起伏翻滚的波浪强度', 0, 3, 0.02),
  ],
  [
    'profiles.*.wind.frequencyHz',
    num('风摆往复频率', V_WE, '每秒钟风浪摆动的快慢节奏', 0, 5, 0.01),
  ],
  ['profiles.*.exclusion.excludePaths', sw('避开道路路面', V_WE, '自动清除道路上的草丛与树木')],
  ['profiles.*.exclusion.excludePlatform', sw('避开建筑平台', V_WE, '自动清除平台区域内的草木')],
  [
    'profiles.*.exclusion.excludeGameplayZones',
    sw('避开战斗核心区', V_WE, '防止高大树木阻挡战斗视线与走位'),
  ],
  [
    'profiles.*.exclusion.pathClearanceM',
    num('道路边缘留白宽度', V_WE, '路面两侧额外清空高大植被的安全边距', 0, 20, 0.1, 'm'),
  ],
  [
    'profiles.*.exclusion.platformClearanceM',
    num('平台外围留白宽度', V_WE, '平台边缘向外清空树木的缓冲宽度', 0, 20, 0.1, 'm'),
  ],
  [
    'profiles.*.exclusion.combatLaneThinning',
    sld('战斗区植被稀疏比例', V_WE, '战斗场地内降低草木密度的比例', 0, 1, 0.02),
  ],
  ['profiles.*.dense.enabled', sw('启用草地覆盖层', V_GS, '总开关：渲染高密度风吹草海')],
  [
    'profiles.*.dense.layers.*.value.densityPerSquareMeter',
    num('草丛每平米密度', V_GS, '每平方米地面生成的草簇数量', 0, 40, 0.5, '/m²'),
  ],
  [
    'profiles.*.dense.layers.*.value.bladeSizeScale',
    num('草叶整体缩放', V_GS, '草叶宽度与高度的统一放大倍率', 0.2, 4, 0.05),
  ],
  [
    'profiles.*.dense.layers.*.value.cullDistanceM',
    num('草海最远可见距离', V_GS, '超出此距离后平滑淡出草叶以节省显卡开销', 20, 500, 4, 'm'),
  ],
  [
    'profiles.*.dense.layers.*.value.castsShadows',
    sw('草海投射阴影', V_GS, '开启后草丛投射实时阴影（开销较高）'),
  ],
  [
    'profiles.*.dense.layers.*.value.blade.bendScale',
    num('草叶自然弯垂度', V_GS, '草叶从根部到草尖的自然弯曲弧度', 0, 3, 0.05),
  ],
  [
    'profiles.*.dense.layers.*.value.blade.heightMinM',
    num('草叶最小高度', V_GS, '随机草叶的最矮高度', 0.05, 3, 0.02, 'm'),
  ],
  [
    'profiles.*.dense.layers.*.value.blade.heightMaxM',
    num('草叶最大高度', V_GS, '随机草叶的最高高度', 0.05, 4, 0.02, 'm'),
  ],
  [
    'profiles.*.dense.layers.*.value.blade.colorFrom',
    col('草根暗部颜色', V_GS, '贴近泥土根部的草叶颜色'),
  ],
  [
    'profiles.*.dense.layers.*.value.blade.colorTo',
    col('草尖受光颜色', V_GS, '草叶顶部迎光处的鲜亮颜色'),
  ],
  [
    'profiles.*.dense.layers.*.value.blade.brightness',
    num('草叶明度倍率', V_GS, '整体提亮或压暗草海受光表现', 0, 3, 0.02),
  ],
  [
    'profiles.*.sparse.enabled',
    sw('启用灌木与野花层', V_GS, '总开关：在草地中穿插蕨类、低矮灌木与野花'),
  ],
  [
    'profiles.*.sparse.layers.*.value.density',
    num('灌木每平米密度', V_GS, '每平方米散布的灌木与蕨类株数', 0, 5, 0.02, '/m²'),
  ],
  [
    'profiles.*.wildflowers.enabled',
    sw('启用草甸野花层', V_GS, '总开关：在草甸聚落中散布高茎野花'),
  ],
  [
    'profiles.*.wildflowers.density',
    sld(
      '野花综合密度倍率',
      V_GS,
      '控制草甸野花的整体覆盖比例，默认 0.50 保持草地通透留白',
      0,
      2,
      0.02,
    ),
  ],
  [
    'profiles.*.wildflowers.colonyFloor',
    sld('非花丛区散花底率', V_GS, '花丛聚落外围草地上零星野花的最低存活概率', 0, 0.5, 0.005),
  ],
  ['profiles.*.tree.enabled', sw('启用森林乔木层', V_TR, '总开关：生成远近多级细节的森林树木')],
  [
    'profiles.*.tree.layers.*.value.residentBudget',
    num('同屏树木实例上限', V_TR, '驻留显存的最大树木总株数', 128, 32768, 128),
  ],
  [
    'profiles.*.tree.layers.*.value.collisionPolicy.maxDistanceM',
    num('树干碰撞激活半径', V_TR, '玩家周围生成树干物理碰撞体的最大距离', 5, 100, 1, 'm'),
  ],
  [
    'profiles.*.tree.layers.*.value.collisionPolicy.activeColliderCap',
    num('活跃树干碰撞体上限', V_TR, '同时参与物理碰撞的最近树木数量上限', 8, 512, 8),
  ],
  [
    'profiles.*.tree.layers.*.value.layers.*.densityPerHectare',
    num('每公顷树木株数', V_TR, '森林覆盖区域每公顷种植的乔木密度', 0, 1000, 5),
  ],
  [
    'profiles.*.structural.enabled',
    sw('启用地表青苔碎石层', V_TR, '总开关：在岩坡与林间散布自然青苔石块'),
  ],
  [
    'profiles.*.structural.layers.*.value.density',
    num('碎石每平米密度', V_TR, '每平方米散布的岩石装饰物密度', 0, 5, 0.05, '/m²'),
  ],
]);
