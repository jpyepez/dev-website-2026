/*
This oracle owns `fbm3`, the elevation the home terrain draws: its octave
recipe, its default of three octaves, and the drift promises seen in the
summed picture, checked on the number `fbm3(x, y, z, octaves)` returns. It
owns `src/features/home/noise.ts#fbm3`.

```ts
fbm3(x, y, z, 1) // → 0.55 · noise3(x, y, z, 7)
fbm3(x, y, z, n) // → fbm3(x, y, z, n − 1) + 0.55·0.5ⁿ⁻¹ · noise3 at 2.03ⁿ⁻¹ × (x, y, z), seed 6 + n
fbm3(x, y, z) // → fbm3(x, y, z, 3)
spread of fbm3(·, ·, z) over the plane // → the spread at z = 0
fbm3(x + h, y, z) // → within 3.553·h of fbm3(x, y, z); the same along y and z
```

Why pin the recipe when `noise3` already holds the drift laws? Because a
flat terrain keeps them all. If the octave loop never runs, `fbm3` is 0
everywhere: its spread never changes with z, and it never jumps. Only the
recipe says how much relief each octave adds, and at what size.

Three parts make the picture. The octave: a layer of `noise3`, sampled
2.03 times finer than the one before, on its own seed. The weight: 0.55 for
the first octave, halved for each finer one. The default: three octaves.

The recipe: for every x, y, z in the drift domain and every n from 1 to 6, `fbm3(x, y, z, n)` is `fbm3(x, y, z, n − 1)` plus octave n, and
`fbm3(x, y, z, 1)` is octave 1 alone (`docs/home-design.md`, "Octaves";
decision by JP Yepez (GitHub jpyepez), 2026-12-06). Octave n is
0.55·0.5ⁿ⁻¹ · `noise3`(2.03ⁿ⁻¹ x, 2.03ⁿ⁻¹ y, 2.03ⁿ⁻¹ z, 6 + n). The
law holds over real numbers, not one rounding order: the check allows
1e-12 + 1e-13·max(|x|, |y|, |z|), so scaling the coordinates by 2.03 on each
loop instead of compounding the frequency still passes (decision by JP Yepez
(GitHub jpyepez), 2026-12-06). If it breaks, the terrain's look changes: flatter, busier, or a different size
of hill.

The default: for every x, y, z, `fbm3(x, y, z)` equals `fbm3(x, y, z, 3)`
("3 octaves of value noise", `docs/home-design.md:24`).

Contrast holds: for every z in the drift domain, the spread of `fbm3` over a
wide area is within 3% of its spread at z = 0, and its mean within 0.01 of
the mean at z = 0 ("variance-corrected so contrast doesn't dip between time
steps", `docs/home-design.md:32`). The edge is mid-step.

No jumps: for every step 0 < h ≤ 0.01 along x, y or z, `fbm3` changes by at
most (3/√2)·Σ 0.55·0.5ᵒ·2.03ᵒ over its three octaves, 3.553 per unit: each
octave's `noise3` bound, scaled by its weight and its frequency (decision by
JP Yepez (GitHub jpyepez), 2026-12-06). If it breaks, glyphs flicker.

No throw: for input in the drift domain, `fbm3` returns a finite number.

The model never calls `fbm3`. For the recipe, it gives each octave's weight
and its sampling point, and the driver reads that octave from `noise3`, the
same way the terrain would. Contrast compares `fbm3` with itself at z = 0
over 40,000 fixed points across ±2000. The bound comes from the recipe's
weights and frequencies. The histories mix everyday values with the drift
domain, and build octave 1, the default's top octave, and steps that cross
an integer or sit mid-step.

The drift domain is |x|, |y|, |z| ≤ 1e8 (decision by JP Yepez (GitHub
jpyepez), 2026-12-06); the terrain samples x and y below about 10. Beyond
it, an octave's frequency can overflow x or y to Infinity: `fbm3` returns NaN
from |x| ≈ 5e306 with six octaves, and from |x| ≈ 4.4e307 with three. Limits: NaN and the
infinities are not generated. The `octaves` argument is judged only for
whole numbers 1 to 6: 0, negative values and NaN give 0 (an empty sum), and
a fraction rounds up, but nothing decides those cases and the terrain always
uses the default. Contrast is judged over the fixed sample, not the whole
plane.
*/
import fc from "fast-check";
import { oracleProperty, pass, violation } from "@tanstack/oracles";
import type { Observation } from "@tanstack/oracles";
import { fbm3, noise3 } from "./noise";

const STEEPEST = 3 / Math.SQRT2;
const DEFAULT_OCTAVES = 3;
const RECIPE_DECISION =
  "Decision by JP Yepez (GitHub jpyepez), 2026-12-06: octave n (from 0) adds 0.55 × 0.5ⁿ of noise3 at 2.03ⁿ × (x, y, z), seed 7 + n; three octaves by default; the drift domain is |x|, |y|, |z| ≤ 1e8.";

// Octave n (from 1): weight 0.55 halved n − 1 times, frequency 2.03 multiplied in n − 1 times.
const octave = (n: number) => {
  let weight = 0.55, frequency = 1;
  for (let k = 1; k < n; k++) {
    weight *= 0.5;
    frequency *= 2.03;
  }
  return { weight, frequency, seed: 6 + n };
};
// The no-jumps bound: each default octave's noise3 bound, times its weight and frequency.
const BOUND_PER_UNIT = Array.from({ length: DEFAULT_OCTAVES }, (_, i) => octave(i + 1)).reduce(
  (sum, o) => sum + STEEPEST * o.weight * o.frequency,
  0,
);

// Everyday terrain coordinates most of the time, the rest of the drift domain (|x|, |y| ≤ 1e8) otherwise.
const coord = fc.oneof(
  { arbitrary: fc.double({ min: -1e4, max: 1e4, noNaN: true }), weight: 4 },
  { arbitrary: fc.double({ min: -1e8, max: 1e8, noNaN: true }), weight: 1 },
);
// The drift domain: |z| ≤ 1e8.
// fc.double draws by bit pattern, so most draws sit near 0. Everyday times are drawn on a
// grid of 2^-20 instead, so every fraction of a step is as likely as any other; far times
// are drawn per range, so each order of magnitude up to 1e8 is reached.
const everydayTime = fc
  .tuple(fc.integer({ min: -100, max: 1000 }), fc.integer({ min: 0, max: 2 ** 20 - 1 }))
  .map(
    ([k, i]) => k + i / 2 ** 20,
    (z) => {
      if (typeof z !== "number") throw new Error("not a time");
      const k = Math.floor(z), i = (z - k) * 2 ** 20;
      if (k < -100 || k > 1000 || !Number.isInteger(i)) throw new Error("not on the everyday grid");
      return [k, i] as [number, number];
    },
  );
const driftTime = fc.oneof(
  { arbitrary: everydayTime, weight: 3 },
  { arbitrary: fc.double({ min: 1e3, max: 1e5, noNaN: true }), weight: 1 },
  { arbitrary: fc.double({ min: 1e5, max: 1e8, noNaN: true }), weight: 2 },
  { arbitrary: fc.double({ min: -1e8, max: -1e3, noNaN: true }), weight: 1 },
);

const value = (trace: ReadonlyArray<Observation>, checkpoint: string) =>
  trace.find((o) => o.checkpoint === checkpoint)?.value as number;

const nudge = (checkpoint: string, by: (v: number) => number) =>
  (trace: ReadonlyArray<Observation>) =>
    trace.map((o) => (o.checkpoint === checkpoint ? { ...o, value: by(o.value as number) } : o));

// ---------------------------------------------------------------- the recipe

type RecipeHistory = { x: number; y: number; z: number; n: number };
type RecipePlan = RecipeHistory & { weight: number; frequency: number; seed: number; at: readonly [number, number, number] };

oracleProperty({
  id: "fbm3 recipe",
  owns: ["src/features/home/noise.ts#fbm3"],
  law: {
    statement:
      "For every x, y and z with |x|, |y|, |z| ≤ 1e8, and every n from 1 to 6, fbm3(x, y, z, n) is fbm3(x, y, z, n − 1) plus octave n (octave 1 alone when n = 1), where octave n is 0.55·0.5ⁿ⁻¹ · noise3(2.03ⁿ⁻¹·x, 2.03ⁿ⁻¹·y, 2.03ⁿ⁻¹·z, 6 + n), to 1e-12 + 1e-13·max(|x|, |y|, |z|), the rounding of 2.03ⁿ⁻¹ times a coordinate.",
    authority: 'docs/home-design.md, "Terrain values" ("3 octaves of value noise"; "Octaves"). ' + RECIPE_DECISION,
    limits: "Only whole octave counts 1 to 6. NaN and infinite inputs are not generated.",
  },
  histories: {
    arbitrary: fc.record({ x: coord, y: coord, z: driftTime, n: fc.integer({ min: 1, max: 6 }) }),
    runs: 150,
    fixedSeeds: [1],
    states: ["octave 1", "the default's top octave", "past the default"],
    constructed: [
      { name: "octave 1", enters: ["octave 1"], build: (b): RecipeHistory => ({ ...b, n: 1 }) },
      {
        name: "the default's top octave",
        enters: ["the default's top octave"],
        build: (b): RecipeHistory => ({ ...b, n: DEFAULT_OCTAVES }),
      },
      { name: "six octaves", enters: ["past the default"], build: (b): RecipeHistory => ({ ...b, n: 6 }) },
    ],
  },
  reached: (h: RecipePlan) =>
    h.n === 1 ? ["octave 1"] : h.n === DEFAULT_OCTAVES ? ["the default's top octave"] : h.n > DEFAULT_OCTAVES ? ["past the default"] : [],
  // The plan names the octave to read: where to sample noise3, on which seed, and its weight.
  resolve: (h: RecipeHistory): RecipePlan => {
    const o = octave(h.n);
    return { ...h, ...o, at: [h.x * o.frequency, h.y * o.frequency, h.z * o.frequency] as const };
  },
  // The tolerance covers rounding of 2.03ⁿ⁻¹ times a coordinate, in any order (decision, 2026-12-06).
  model: (plan) => ({
    weight: plan.weight,
    hasPrevious: plan.n > 1,
    tolerance: 1e-12 + 1e-13 * Math.max(Math.abs(plan.x), Math.abs(plan.y), Math.abs(plan.z)),
  }),
  driver: (plan, observe) => {
    observe("fbm3", fbm3(plan.x, plan.y, plan.z, plan.n));
    if (plan.n > 1) observe("previous", fbm3(plan.x, plan.y, plan.z, plan.n - 1));
    observe("octave noise", noise3(plan.at[0], plan.at[1], plan.at[2], plan.seed));
  },
  check: (plan, trace, expected) => {
    const actual = value(trace, "fbm3");
    const owed = (expected.hasPrevious ? value(trace, "previous") : 0) + expected.weight * value(trace, "octave noise");
    // Equal as values, or both NaN: the recipe and fbm3 agree. NaN itself is the finite-result law's to reject.
    return Math.abs(actual - owed) <= expected.tolerance || Object.is(actual, owed)
      ? pass
      : violation("fbm3", `fbm3 with ${plan.n} octaves is ${actual}, the recipe gives ${owed}`, "recipe", { actual, expected: owed });
  },
  calibrations: [
    {
      name: "octave 1 at full weight",
      law: "recipe",
      history: { constructed: "octave 1" },
      corrupt: (trace) => {
        const layer = value(trace, "octave noise");
        return nudge("fbm3", () => layer)(trace);
      },
    },
    {
      name: "one octave too many",
      law: "recipe",
      history: { constructed: "the default's top octave" },
      // fbm3 run with n + 1 octaves, as if the loop ran once more.
      driver: (plan, observe) => {
        observe("fbm3", fbm3(plan.x, plan.y, plan.z, plan.n + 1));
        observe("previous", fbm3(plan.x, plan.y, plan.z, plan.n - 1));
        observe("octave noise", noise3(plan.at[0], plan.at[1], plan.at[2], plan.seed));
      },
    },
  ],
});

// ---------------------------------------------------------------- the default

oracleProperty({
  id: "fbm3 default octaves",
  owns: ["src/features/home/noise.ts#fbm3"],
  law: {
    statement: "For every x, y and z with |x|, |y|, |z| ≤ 1e8, fbm3(x, y, z) equals fbm3(x, y, z, 3).",
    authority: 'docs/home-design.md:24 ("3 octaves of value noise"). ' + RECIPE_DECISION,
    limits: "NaN and infinite inputs are not generated.",
  },
  histories: {
    arbitrary: fc.record({ x: coord, y: coord, z: driftTime }),
    runs: 100,
    fixedSeeds: [1],
    fixed: [{ name: "the terrain's first cell", history: { x: 0, y: 0, z: 0 } }],
  },
  model: () => ({ octaves: DEFAULT_OCTAVES }),
  driver: (p, observe) => {
    observe("default", fbm3(p.x, p.y, p.z));
    observe("three octaves", fbm3(p.x, p.y, p.z, DEFAULT_OCTAVES));
  },
  check: (_p, trace, expected) => {
    const byDefault = value(trace, "default");
    const three = value(trace, "three octaves");
    return Object.is(byDefault, three)
      ? pass
      : violation("default", `fbm3 by default is ${byDefault}, with ${expected.octaves} octaves ${three}`, "default octaves", {
          actual: byDefault,
          expected: three,
        });
  },
  calibrations: [
    {
      name: "a default of four octaves",
      law: "default octaves",
      history: { fixed: "the terrain's first cell" },
      driver: (p, observe) => {
        observe("default", fbm3(p.x, p.y, p.z, DEFAULT_OCTAVES + 1));
        observe("three octaves", fbm3(p.x, p.y, p.z, DEFAULT_OCTAVES));
      },
    },
  ],
});

// ---------------------------------------------------------------- contrast holds

// 40,000 fixed points across ±2000, from a local mixer (not the production hash).
const POINTS = Array.from({ length: 40_000 }, (_, i) => {
  const mix = (n: number) => {
    let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  return [mix(2 * i) * 4000 - 2000, mix(2 * i + 1) * 4000 - 2000] as const;
});

const spread = (z: number) => {
  let sum = 0, squares = 0;
  for (const [x, y] of POINTS) {
    const v = fbm3(x, y, z);
    sum += v;
    squares += v * v;
  }
  const mean = sum / POINTS.length;
  return { mean, sd: Math.sqrt(Math.max(0, squares / POINTS.length - mean * mean)) };
};

const midStep = (z: number) => Math.abs(z - Math.floor(z) - 0.5) <= 0.1;

oracleProperty({
  id: "fbm3 contrast holds",
  owns: ["src/features/home/noise.ts#fbm3"],
  law: {
    statement:
      "For every z with |z| ≤ 1e8, the standard deviation of fbm3(·, ·, z) over the fixed points is within 3% of that at z = 0, and its mean is within 0.01 of the mean at z = 0.",
    authority:
      "docs/home-design.md:32 (\"variance-corrected so contrast doesn't dip between time steps\"). Decision by JP Yepez (GitHub jpyepez), 2026-12-06: 3% and 0.01, over the drift domain.",
    limits: "Judged over 40,000 fixed points across ±2000, not the whole plane.",
  },
  histories: {
    arbitrary: fc.record({ z: driftTime }),
    runs: 20,
    fixedSeeds: [1],
    states: ["mid-step", "every octave mid-step"],
    constructed: [
      { name: "mid-step", enters: ["mid-step"], build: (b): { z: number } => ({ z: Math.floor(Math.abs(b.z) % 1000) + 0.5 }) },
      // z, 2.03z and 4.1209z all sit within 0.006 of mid-step: every octave blends half and half.
      { name: "every octave mid-step", enters: ["every octave mid-step"], build: (): { z: number } => ({ z: 2783.495 }) },
    ],
  },
  reached: (p: { z: number }) => [
    ...(midStep(p.z) ? ["mid-step"] : []),
    ...([0, 1, 2].every((o) => midStep(p.z * 2.03 ** o)) ? ["every octave mid-step"] : []),
  ],
  model: () => ({ sdTolerance: 0.03, meanTolerance: 0.01 }),
  driver: (p, observe) => {
    observe("spread", spread(p.z));
    observe("still spread", spread(0));
  },
  check: (_p, trace, expected) => {
    const now = trace.find((o) => o.checkpoint === "spread")?.value as { mean: number; sd: number };
    const still = trace.find((o) => o.checkpoint === "still spread")?.value as { mean: number; sd: number };
    if (!(Math.abs(now.mean - still.mean) <= expected.meanTolerance))
      return violation("spread", `mean ${now.mean} is more than 0.01 from the still frame's ${still.mean}`, "contrast holds", {
        actual: now.mean,
        expected: still.mean,
      });
    if (!(Math.abs(now.sd - still.sd) <= expected.sdTolerance * still.sd))
      return violation("spread", `spread ${now.sd} is more than 3% from the still frame's ${still.sd}`, "contrast holds", {
        actual: now.sd,
        expected: still.sd,
      });
    return pass;
  },
  calibrations: [
    {
      name: "a plain blend's 21% dip",
      law: "contrast holds",
      history: { constructed: "mid-step" },
      corrupt: (trace) =>
        trace.map((o) => {
          if (o.checkpoint !== "spread") return o;
          const s = o.value as { mean: number; sd: number };
          return { ...o, value: { mean: s.mean, sd: s.sd * 0.79 } };
        }),
    },
  ],
});

// ---------------------------------------------------------------- no jumps

type Axis = "x" | "y" | "z";
type StepHistory = { x: number; y: number; z: number; h: number; axis: Axis };

// Frame-sized steps most of the time, steps far below a pixel otherwise.
const step = fc.oneof(
  { arbitrary: fc.double({ min: 1e-4, max: 0.01, noNaN: true }), weight: 3 },
  { arbitrary: fc.double({ min: 1e-12, max: 1e-4, noNaN: true }), weight: 1 },
);
const moved = (p: StepHistory) => ({ ...p, [p.axis]: p[p.axis] + p.h });
// A step of 2^-13 centred on an integer from 1 to 1000, so a z lands on the everyday-time grid.
const across = (b: StepHistory, axis: Axis): StepHistory => {
  const h = 2 ** -13;
  return { ...b, axis, h, [axis]: Math.max(1, Math.round(Math.abs(b[axis]) % 1000)) - h / 2 };
};

oracleProperty({
  id: "fbm3 no jumps",
  owns: ["src/features/home/noise.ts#fbm3"],
  law: {
    statement:
      "For every x, y and z with |x|, |y|, |z| ≤ 1e8, and every step 0 < h ≤ 0.01 along x, y or z, fbm3 changes by at most (3/√2)·Σ 0.55·0.5ᵒ·2.03ᵒ over three octaves (3.553) times h, where h is the step that coordinate really takes.",
    authority: 'docs/home-design.md:32 ("changes shape in place instead of sliding"). ' + RECIPE_DECISION + " The bound is 3.553 per unit.",
    limits: "NaN and infinite inputs are not generated. 1e-12 of slack covers rounding.",
  },
  histories: {
    arbitrary: fc.record({ x: coord, y: coord, z: driftTime, h: step, axis: fc.constantFrom<Axis>("x", "y", "z") }),
    runs: 150,
    fixedSeeds: [1],
    states: ["crosses an integer"],
    constructed: [
      { name: "across an integer z", enters: ["crosses an integer"], build: (b): StepHistory => across(b, "z") },
      { name: "across an integer x", enters: ["crosses an integer"], build: (b): StepHistory => across(b, "x") },
      { name: "across an integer y", enters: ["crosses an integer"], build: (b): StepHistory => across(b, "y") },
    ],
  },
  reached: (p: StepHistory) => (Math.floor(p[p.axis]) !== Math.floor(moved(p)[p.axis]) ? ["crosses an integer"] : []),
  model: (p) => ({ bound: BOUND_PER_UNIT * (moved(p)[p.axis] - p[p.axis]) + 1e-12 }),
  driver: (p, observe) => {
    const q = moved(p);
    observe("before", fbm3(p.x, p.y, p.z));
    observe("after", fbm3(q.x, q.y, q.z));
  },
  check: (p, trace, expected) => {
    const change = Math.abs(value(trace, "after") - value(trace, "before"));
    return change <= expected.bound
      ? pass
      : violation("after", `fbm3 moved ${change} over a step in ${p.axis}, more than ${expected.bound}`, "no jumps", {
          actual: change,
          expected: `≤ ${expected.bound}`,
        });
  },
  calibrations: [
    {
      name: "a jump of 0.5 at the step",
      law: "no jumps",
      history: { constructed: "across an integer z" },
      corrupt: nudge("after", (v) => v + 0.5),
    },
  ],
});

// ---------------------------------------------------------------- no throw, finite result

oracleProperty({
  id: "fbm3 finite result",
  owns: ["src/features/home/noise.ts#fbm3"],
  law: {
    statement: "For every x, y and z with |x|, |y|, |z| ≤ 1e8, fbm3(x, y, z) returns a finite number and does not throw.",
    authority: "Standard no-throw law: fbm3's contract returns a number. " + RECIPE_DECISION,
    limits: "NaN and infinite inputs are not generated.",
  },
  histories: {
    arbitrary: fc.record({ x: coord, y: coord, z: driftTime }),
    runs: 200,
    fixedSeeds: [1],
    fixed: [{ name: "the terrain's first cell", history: { x: 0, y: 0, z: 0 } }],
  },
  model: () => "a finite number",
  driver: (p, observe) => {
    try {
      observe("result", fbm3(p.x, p.y, p.z));
    } catch (error) {
      observe("thrown", String(error));
    }
  },
  check: (_p, trace) => {
    const thrown = trace.find((o) => o.checkpoint === "thrown");
    if (thrown) return violation("thrown", `fbm3 threw ${thrown.value}`, "finite result");
    const result = value(trace, "result");
    return Number.isFinite(result)
      ? pass
      : violation("result", `fbm3 returned ${result}`, "finite result", { actual: result, expected: "a finite number" });
  },
  calibrations: [
    { name: "a NaN result", law: "finite result", history: { fixed: "the terrain's first cell" }, corrupt: nudge("result", () => Number.NaN) },
  ],
});
