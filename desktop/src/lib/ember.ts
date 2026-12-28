/*
 * Embers: an agent's face is a coal with lit eyes, drawn from its stored seed.
 * The same seed always gives the same face. The first hash picks the body, and
 * the backend knows it too (`avatar_shape` in lgt/models.py), so it can give
 * new agents a body their teammates don't have. The rest is only drawn here.
 */

export interface EmberTraits {
  shape: number;
  eye: { width: number; height: number; radius: number };
  /** Distance of each eye from the middle, and the eyes' height, in the 64-unit box. */
  gap: number;
  y: number;
  flipped: boolean;
  /** Seconds into the blink cycle, so a sidebar of agents doesn't blink as one. */
  beat: number;
}

/** Rounded square of a given squareness, as a radius for each angle. */
const square = (angle: number, power: number) =>
  (Math.abs(Math.cos(angle)) ** power + Math.abs(Math.sin(angle)) ** power) ** (-1 / power);

const BODIES: ((angle: number) => number)[] = [
  (a) => square(a, 3.6) * 28,
  (a) => square(a, 2.5) * (28 + 2.4 * Math.cos(a - 2.4) - 2 * Math.cos(2 * a + 0.6)),
  (a) => square(a, 2.2) * (26.5 + 4 * Math.max(0, Math.cos(a + 1.25)) ** 7 + 1.5 * Math.sin(a)),
  (a) => square(a, 3) * (27 + 3.2 * Math.cos(2 * a)),
  (a) => 29 + 1.7 * Math.cos(4 * a + Math.PI) + 1.2 * Math.sin(a),
  (a) => square(a, 2.4) * (27 + 3 * Math.cos(3 * a + Math.PI / 2)),
  (a) => 28.6 + 1.5 * Math.cos(5 * a + Math.PI / 2),
  (a) => square(a, 2.6) * (27 - 3.4 * Math.cos(2 * a - 0.9)),
];

/** A smooth closed path through points around the body. */
function bodyPath(radius: (angle: number) => number): string {
  const count = 28;
  const points = Array.from({ length: count }, (_, index) => {
    const angle = (index / count) * 2 * Math.PI;
    const r = Math.min(radius(angle), 33);
    return [32 + r * Math.cos(angle), 32 + r * Math.sin(angle)];
  });
  const at = (index: number) => points[(index + count) % count];
  const n = (value: number) => value.toFixed(1);
  const curves = points.map((from, index) => {
    const before = at(index - 1);
    const to = at(index + 1);
    const after = at(index + 2);
    return `C${n(from[0] + (to[0] - before[0]) / 6)} ${n(from[1] + (to[1] - before[1]) / 6)} `
      + `${n(to[0] - (after[0] - from[0]) / 6)} ${n(to[1] - (after[1] - from[1]) / 6)} ${n(to[0])} ${n(to[1])}`;
  });
  return `M${n(points[0][0])} ${n(points[0][1])}${curves.join("")}Z`;
}

export const EMBER_SHAPES = BODIES.map(bodyPath);

/** FNV-1a over code points. */
function hash(seed: string): number {
  let value = 2166136261;
  for (const char of seed) value = Math.imul(value ^ char.codePointAt(0)!, 16777619);
  return value >>> 0;
}

export function shapeOf(seed: string): number {
  return hash(seed) % EMBER_SHAPES.length;
}

/** Mulberry32: a small seeded generator for the remaining traits. */
function generator(state: number): () => number {
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const EYES = [
  { width: 11, height: 11, radius: 5.5 },
  { width: 9, height: 15, radius: 4.4 },
  { width: 14, height: 9, radius: 4.4 },
  { width: 11, height: 13, radius: 3.4 },
  { width: 13, height: 13, radius: 6.5 },
];

export function emberTraits(seed: string): EmberTraits {
  const random = generator(hash(seed));
  const pick = <T,>(options: T[]) => options[Math.floor(random() * options.length)];
  return {
    shape: shapeOf(seed),
    eye: pick(EYES),
    gap: pick([9, 10.5, 12]),
    y: pick([28, 31, 34]),
    flipped: random() < 0.5,
    beat: Math.round(random() * 90) / 10,
  };
}

function randomSeed(): string {
  return Math.random().toString(36).slice(2, 10).padEnd(8, "0");
}

/** Random seeds whose bodies the fewest of the given agents, and of each other, have. */
export function freshSeeds(count: number, taken: string[]): string[] {
  const uses = EMBER_SHAPES.map((_, shape) => taken.filter((seed) => shapeOf(seed) === shape).length);
  return Array.from({ length: count }, () => {
    const fewest = Math.min(...uses);
    let seed = randomSeed();
    while (uses[shapeOf(seed)] !== fewest) seed = randomSeed();
    uses[shapeOf(seed)] += 1;
    return seed;
  });
}
