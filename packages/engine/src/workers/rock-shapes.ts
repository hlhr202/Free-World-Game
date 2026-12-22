export const INLAND_ROCK_SHAPES = [
  { scan: 0, halfSizeM: [1.12, 0.74, 1.69], form: 'scan' },
  { scan: 1, halfSizeM: [1.33, 0.64, 1.63], form: 'scan' },
  { scan: 2, halfSizeM: [1.06, 0.55, 1.04], form: 'scan' },
  { scan: 3, halfSizeM: [1.07, 0.89, 0.99], form: 'scan' },
  { scan: 4, halfSizeM: [0.91, 0.6, 1.5], form: 'scan' },
  { scan: 5, halfSizeM: [1.07, 0.63, 1.38], form: 'scan' },
  { scan: 2, halfSizeM: [0.87, 0.38, 1.92], form: 'slab' },
  { scan: 5, halfSizeM: [1.08, 1.05, 1.57], form: 'ridge' },
  { scan: 3, halfSizeM: [1.14, 1.46, 1.18], form: 'block' },
] as const;

export const SHORE_ROCK_SHAPES = [
  { form: 'rounded', halfSizeM: [1.12, 0.65, 1.36], taper: 0.19, tilt: 0.14 },
  { form: 'rounded', halfSizeM: [0.98, 0.44, 1.57], taper: -0.13, tilt: -0.21 },
  { form: 'rounded', halfSizeM: [1.18, 0.82, 1.1], taper: 0.08, tilt: -0.11 },
] as const;

export const ROCK_SHAPES = [...INLAND_ROCK_SHAPES, ...SHORE_ROCK_SHAPES] as const;

export function rockShape(index: number) {
  const shape = ROCK_SHAPES[index];
  if (!shape) throw new Error(`岩石形状编号无效：${index}`);
  return shape;
}
