/*
This oracle owns the drift promises of `noise3`, the time axis of the home
terrain: the still frame, smooth motion, steady contrast, and repeatable
values, checked on the number `noise3(x, y, z, seed)` returns. It owns
`src/features/home/noise.ts#noise3`.

```ts
noise3(x, y, 0, seed) // → noise(x, y, seed): the still frame
noise3(x + h, y, z, seed) // → within (3/√2)·h of noise3(x, y, z, seed); the same along y and z
noise3(·, ·, z, seed) over the plane // → the spread of noise(·, ·, seed), mean 0.5
noise3(x, y, z, seed), called again // → the same number
noise3(x, y, z, seed) // → a finite number, when |z| ≤ 1e8 and seed is a 32-bit integer
```

Why does contrast need its own law? At z = 3.5, `noise3` blends two
unrelated patches half and half. A plain blend of two independent values has
a smaller spread than either, so the picture goes about 30% flatter halfway
between steps, then sharpens again. The unit test looks only at z = 0, where
the blend has no effect, so it passes with or without the correction.

Three parts make the drift. The patch: each integer z reads the 2D noise on
its own seed, the seed mixed with z as 32-bit integers (z = 0 keeps the seed
itself). The blend: between two integer z values,
`noise3` eases from one patch to the next. The correction: the blend is
rescaled around 0.5, so its spread stays the spread of one patch.

The drift domain: |z| ≤ 1e8 and seed a 32-bit integer. The terrain's top
octave reaches z ≈ 224,000 after a week on the page, and `fbm3` uses seeds
7 to 9. Decision by JP Yepez (GitHub jpyepez), 2026-12-06: the drift laws
hold over this domain, and precision loss beyond it is a limit.

The still frame: for every finite x and y, every seed, and z = 0 or -0,
`noise3` equals `noise` to 1e-12 ("noise3's z = 0 slice equals noise, so the
resting frame doesn't change when drift starts", `noise.ts:1-2`). If it
breaks, the terrain jumps the moment drift starts.

No jumps: for every finite x and y, every z and seed in the drift domain,
and every step 0 < h ≤ 0.01 along x, y or z, `noise3` changes by at most
(3/√2)·h ("the terrain changes shape in place instead of sliding",
`docs/home-design.md:32`; "value noise", `docs/home-design.md:24`). That is
the steepest the corrected blend of value noise can go: the 2D noise moves at
most 1.5 per unit, and the correction scales by at most √2. The edges are an
integer z, where the patch changes, and an integer x or y, where the grid
cell changes. If it breaks, glyphs flicker between frames, or the terrain
shows a seam along a cell edge.

Contrast holds: for every seed and z in the drift domain, the spread of `noise3` over a
wide area is within 3% of the spread of `noise`, and its mean is within 0.01
of 0.5 ("variance-corrected so contrast doesn't dip between time steps",
`docs/home-design.md:32`). The edge is mid-step, where a plain blend dips most.

Same input, same output, and no throw: `noise3` is a pure function of its
four numbers, and for finite x and y in the drift domain it returns a
finite number.

The model needs no copy of `noise3`. The still frame compares with the
driver's own call to `noise`, which this oracle does not own. The bound for a
step is (3/√2) times the step that z + h really takes in floating point. The
spread compares with `noise` over the same fixed 40,000 points, spread across
±2000, so sampling error stays near 0.5%. The histories mix everyday values
with the whole drift domain (and, for x and y, the whole finite double
range), and build steps that cross an integer z and that sit mid-step.

Limits: NaN and the infinities are not generated; `noise3` returns NaN for
them. Seeds past 32-bit integers are outside the drift domain: the hash loses
its low bits there, and contrast fades from seeds near 2^36. The 40,000 points are fixed, so contrast is judged over that
sample, not over the whole plane. `noise3` may return values outside 0..1
(about −0.21 to 1.21): decision by JP Yepez (GitHub jpyepez), 2026-12-06,
since `terrain.ts` scales and clamps elevation. The no-jumps bound is the
steepest any corrected blend can go, so a steeper easing between patches than
the current one can still pass: the easing curve itself is not a law
(decision by JP Yepez (GitHub jpyepez), 2026-12-06). Nothing here checks
that two neighbouring patches are unrelated, or that `noise` keeps its own
promises.
*/
import fc from "fast-check";
import { oracleProperty, pass, violation } from "@tanstack/oracles";
import type { Observation } from "@tanstack/oracles";
import { noise, noise3 } from "./noise";

const STEEPEST = 3 / Math.SQRT2;

// Everyday values most of the time, the whole finite double range otherwise.
const anyFinite = fc.double({ noNaN: true, noDefaultInfinity: true });
const coord = fc.oneof(
  { arbitrary: fc.double({ min: -1e4, max: 1e4, noNaN: true }), weight: 4 },
  { arbitrary: anyFinite, weight: 1 },
);
const time = fc.oneof(
  { arbitrary: fc.double({ min: -100, max: 1e6, noNaN: true }), weight: 4 },
  { arbitrary: anyFinite, weight: 1 },
);
const seed = fc.oneof(
  { arbitrary: fc.integer({ min: 0, max: 100 }), weight: 3 },
  { arbitrary: fc.integer(), weight: 1 },
  { arbitrary: anyFinite, weight: 1 },
);
// The drift domain: |z| ≤ 1e8 and 32-bit integer seeds (decision, 2026-12-06).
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
const driftSeed = fc.oneof(
  { arbitrary: fc.integer({ min: 0, max: 100 }), weight: 3 },
  { arbitrary: fc.integer(), weight: 1 },
);
const DOMAIN_DECISION =
  "Decision by JP Yepez (GitHub jpyepez), 2026-12-06: the drift laws hold for |z| ≤ 1e8 and 32-bit integer seeds.";

const value = (trace: ReadonlyArray<Observation>, checkpoint: string) =>
  trace.find((o) => o.checkpoint === checkpoint)?.value as number;

const nudge = (checkpoint: string, by: (v: number) => number) =>
  (trace: ReadonlyArray<Observation>) =>
    trace.map((o) => (o.checkpoint === checkpoint ? { ...o, value: by(o.value as number) } : o));

// ---------------------------------------------------------------- still frame

type StillHistory = { x: number; y: number; seed: number; zero: number };

oracleProperty({
  id: "noise3 still frame",
  owns: ["src/features/home/noise.ts#noise3"],
  law: {
    statement:
      "For every finite x and y, every seed, and z = 0 or -0, noise3(x, y, z, seed) equals noise(x, y, seed) to 1e-12.",
    authority: "src/features/home/noise.ts:1-2; src/features/home/noise.test.ts:9",
    limits: "NaN and infinite inputs are not generated.",
  },
  histories: {
    arbitrary: fc.record({ x: coord, y: coord, seed, zero: fc.constantFrom(0, -0) }),
    runs: 100,
    fixedSeeds: [1],
    states: ["z is -0"],
    measured: ["far from the origin"],
    constructed: [
      { name: "the -0 slice", enters: ["z is -0"], build: (b): StillHistory => ({ ...b, zero: -0 }) },
    ],
  },
  reached: (h: StillHistory) => [
    ...(Object.is(h.zero, -0) ? ["z is -0"] : []),
    ...(Math.abs(h.x) > 1e4 || Math.abs(h.y) > 1e4 ? ["far from the origin"] : []),
  ],
  // The 2D noise is the reference, read by the driver: the model only owes the tolerance.
  model: () => ({ tolerance: 1e-12 }),
  driver: (h, observe) => {
    observe("still frame", noise3(h.x, h.y, h.zero, h.seed));
    observe("2D noise", noise(h.x, h.y, h.seed));
  },
  check: (_h, trace, expected) => {
    const still = value(trace, "still frame");
    const flat = value(trace, "2D noise");
    return Math.abs(still - flat) <= expected.tolerance
      ? pass
      : violation("still frame", `noise3 at z = 0 is ${still}, noise is ${flat}`, "still frame", { actual: still, expected: flat });
  },
  calibrations: [
    {
      name: "still frame off by 1e-6",
      law: "still frame",
      history: { constructed: "the -0 slice" },
      corrupt: nudge("still frame", (v) => v + 1e-6),
    },
  ],
});

// ---------------------------------------------------------------- no jumps

type Axis = "x" | "y" | "z";
type StepHistory = { x: number; y: number; seed: number; z: number; h: number; axis: Axis };

// Frame-sized steps most of the time, steps far below a pixel otherwise.
const step = fc.oneof(
  { arbitrary: fc.double({ min: 1e-4, max: 0.01, noNaN: true }), weight: 3 },
  { arbitrary: fc.double({ min: 1e-12, max: 1e-4, noNaN: true }), weight: 1 },
);
const moved = (p: StepHistory) => ({ ...p, [p.axis]: p[p.axis] + p.h });
const crosses = (p: StepHistory) => Math.floor(p[p.axis]) !== Math.floor(moved(p)[p.axis]);
const midStep = (z: number) => Math.abs(z - Math.floor(z) - 0.5) <= 0.1;
// Lands the step across the integer nearest v, an edge of a grid cell (x, y) or a patch (z).
// A step of 2^-13 centred on an integer from 1 to 1000, so a z lands on the everyday-time grid.
const across = (b: StepHistory, axis: Axis): StepHistory => {
  const h = 2 ** -13;
  return { ...b, axis, h, [axis]: Math.max(1, Math.round(Math.abs(b[axis]) % 1000)) - h / 2 };
};

oracleProperty({
  id: "noise3 no jumps",
  owns: ["src/features/home/noise.ts#noise3"],
  law: {
    statement:
      "For every finite x and y, every z with |z| ≤ 1e8, every 32-bit integer seed, and every step 0 < h ≤ 0.01 along x, y or z, noise3 changes by at most (3/√2)·h, where h is the step that coordinate really takes.",
    authority:
      "docs/home-design.md:32 (\"changes shape in place instead of sliding\") and docs/home-design.md:24 (\"value noise\"). Decision by JP Yepez (GitHub jpyepez), 2026-12-06: the bound is 3/√2 per unit, along x, y and z. " + DOMAIN_DECISION,
    limits: "NaN and infinite inputs are not generated. 1e-12 of slack covers rounding.",
  },
  histories: {
    arbitrary: fc.record({ x: coord, y: coord, seed: driftSeed, z: driftTime, h: step, axis: fc.constantFrom<Axis>("x", "y", "z") }),
    runs: 150,
    fixedSeeds: [1],
    states: ["crosses a patch edge", "crosses a cell edge in x", "crosses a cell edge in y", "mid-step", "far z"],
    // A step in y at z = 3e7 that moved noise3 1254 times the bound (review, 2026-12-06).
    fixed: [{ name: "far z, a step along y", history: { x: 9.59, y: 9.190000534, z: 30000000.5, h: 1e-9, axis: "y", seed: 7 } }],
    constructed: [
      { name: "across an integer z", enters: ["crosses a patch edge"], build: (b): StepHistory => across(b, "z") },
      {
        name: "mid-step",
        enters: ["mid-step"],
        build: (b): StepHistory => {
          const h = 2 ** -13;
          return { ...b, axis: "z", h, z: Math.floor(Math.abs(b.z) % 1000) + 0.5 - h / 2 };
        },
      },
      { name: "across a cell edge in x", enters: ["crosses a cell edge in x"], build: (b): StepHistory => across(b, "x") },
      { name: "across a cell edge in y", enters: ["crosses a cell edge in y"], build: (b): StepHistory => across(b, "y") },
      {
        name: "far z, a step along y",
        enters: ["far z"],
        build: (b): StepHistory => ({ ...b, axis: "y", h: 1e-9, z: 3e7 + Math.floor(Math.abs(b.z) % 1000) + 0.5 }),
      },
    ],
  },
  reached: (p: StepHistory) => [
    ...(crosses(p) ? [p.axis === "z" ? "crosses a patch edge" : `crosses a cell edge in ${p.axis}`] : []),
    ...(p.axis === "z" && midStep(p.z) ? ["mid-step"] : []),
    ...(Math.abs(p.z) >= 1e5 ? ["far z"] : []),
  ],
  // The steepest change a corrected blend of value noise allows, over the step the coordinate really takes.
  model: (p) => ({ bound: STEEPEST * (moved(p)[p.axis] - p[p.axis]) + 1e-12 }),
  driver: (p, observe) => {
    const q = moved(p);
    observe("before", noise3(p.x, p.y, p.z, p.seed));
    observe("after", noise3(q.x, q.y, q.z, q.seed));
  },
  check: (p, trace, expected) => {
    const change = Math.abs(value(trace, "after") - value(trace, "before"));
    return change <= expected.bound
      ? pass
      : violation("after", `noise3 moved ${change} over a step in ${p.axis}, more than ${expected.bound}`, "no jumps", {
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
    {
      name: "a jump of 0.5 at a cell edge",
      law: "no jumps",
      history: { constructed: "across a cell edge in x" },
      corrupt: nudge("after", (v) => v + 0.5),
    },
  ],
});

// ---------------------------------------------------------------- contrast holds

type ContrastHistory = { seed: number; z: number };

// 40,000 fixed points across ±2000, from a local mixer (not the production hash).
const POINTS = Array.from({ length: 40_000 }, (_, i) => {
  const mix = (n: number) => {
    let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  return [mix(2 * i) * 4000 - 2000, mix(2 * i + 1) * 4000 - 2000] as const;
});

const spread = (f: (x: number, y: number) => number) => {
  let sum = 0, squares = 0;
  for (const [x, y] of POINTS) {
    const v = f(x, y);
    sum += v;
    squares += v * v;
  }
  const mean = sum / POINTS.length;
  return { mean, sd: Math.sqrt(Math.max(0, squares / POINTS.length - mean * mean)) };
};

oracleProperty({
  id: "noise3 contrast holds",
  owns: ["src/features/home/noise.ts#noise3"],
  law: {
    statement:
      "For every 32-bit integer seed and every z with |z| ≤ 1e8, the standard deviation of noise3(·, ·, z, seed) over the fixed points is within 3% of that of noise(·, ·, seed), and its mean is within 0.01 of 0.5.",
    authority:
      "docs/home-design.md:32 (\"variance-corrected so contrast doesn't dip between time steps\"); src/features/home/noise.ts:25-26. Decision by JP Yepez (GitHub jpyepez), 2026-12-06: 3% and 0.01. " + DOMAIN_DECISION,
    limits: "Judged over 40,000 fixed points across ±2000, not the whole plane. Contrast fades for seeds near 2^36, outside the drift domain, where the hash loses its low bits.",
  },
  histories: {
    arbitrary: fc.record({ seed: driftSeed, z: driftTime }),
    runs: 25,
    fixedSeeds: [1],
    states: ["mid-step"],
    constructed: [
      {
        name: "mid-step",
        enters: ["mid-step"],
        build: (b): ContrastHistory => ({ ...b, z: Math.floor(Math.abs(b.z) % 1000) + 0.5 }),
      },
    ],
  },
  reached: (p: ContrastHistory) => (midStep(p.z) ? ["mid-step"] : []),
  model: () => ({ mean: 0.5, meanTolerance: 0.01, sdTolerance: 0.03 }),
  driver: (p, observe) => {
    observe("drift spread", spread((x, y) => noise3(x, y, p.z, p.seed)));
    observe("2D spread", spread((x, y) => noise(x, y, p.seed)).sd);
  },
  check: (_p, trace, expected) => {
    const drift = trace.find((o) => o.checkpoint === "drift spread")?.value as { mean: number; sd: number };
    const reference = value(trace, "2D spread");
    if (!(Math.abs(drift.mean - expected.mean) <= expected.meanTolerance))
      return violation("drift spread", `mean ${drift.mean} is more than 0.01 from 0.5`, "contrast holds", {
        actual: drift.mean,
        expected: expected.mean,
      });
    if (!(Math.abs(drift.sd - reference) <= expected.sdTolerance * reference))
      return violation("drift spread", `spread ${drift.sd} is more than 3% from the 2D spread ${reference}`, "contrast holds", {
        actual: drift.sd,
        expected: reference,
      });
    return pass;
  },
  calibrations: [
    {
      name: "a plain blend's 30% dip",
      law: "contrast holds",
      history: { constructed: "mid-step" },
      corrupt: (trace) =>
        trace.map((o) => {
          if (o.checkpoint !== "drift spread") return o;
          const s = o.value as { mean: number; sd: number };
          return { ...o, value: { mean: s.mean, sd: s.sd * 0.7 } };
        }),
    },
  ],
});

// ---------------------------------------------------------------- same input, same output

type Call = { x: number; y: number; z: number; seed: number };
type RepeatHistory = { calls: Call[]; repeat: number };

const sameCall = (a: Call, b: Call) =>
  Object.is(a.x, b.x) && Object.is(a.y, b.y) && Object.is(a.z, b.z) && Object.is(a.seed, b.seed);

oracleProperty({
  id: "noise3 same input same output",
  owns: ["src/features/home/noise.ts#noise3"],
  law: {
    statement:
      "For every sequence of calls, a call to noise3 returns the same number as every earlier call with the same four inputs.",
    authority: "Standard law for a pure function; terrain.ts recomputes frames from (x, y, t) alone.",
    limits: "NaN and infinite inputs are not generated.",
  },
  histories: {
    arbitrary: fc.record({
      calls: fc.array(fc.record({ x: coord, y: coord, z: time, seed }), { minLength: 1, maxLength: 6 }),
      repeat: fc.nat(),
    }),
    runs: 100,
    fixedSeeds: [1],
    fixed: [
      { name: "two calls, first repeated", history: { calls: [{ x: 1.5, y: 2.5, z: 3.5, seed: 7 }, { x: 2, y: 3, z: 4, seed: 8 }], repeat: 0 } },
    ],
  },
  // The plan replays one earlier call at the end, after the others ran.
  resolve: (h: RepeatHistory): Call[] => [...h.calls, h.calls[h.repeat % h.calls.length]],
  // For each call, the first earlier call with the same inputs, which it must match.
  model: (plan) => plan.map((call, i) => plan.findIndex((other, j) => j <= i && sameCall(call, other))),
  driver: (plan, observe) => {
    for (const c of plan) observe("value", noise3(c.x, c.y, c.z, c.seed));
  },
  check: (_plan, trace, expected) => {
    const values = trace.map((o) => o.value as number);
    for (let i = 0; i < expected.length; i++) {
      if (!Object.is(values[i], values[expected[i]]))
        return violation("value", `call ${i} returned ${values[i]}, the same call earlier returned ${values[expected[i]]}`, "same input same output", {
          actual: values[i],
          expected: values[expected[i]],
        });
    }
    return pass;
  },
  calibrations: [
    {
      name: "the repeated call drifts",
      law: "same input same output",
      history: { fixed: "two calls, first repeated" },
      corrupt: (trace) =>
        trace.map((o, i) =>
          i === trace.length - 1 ? { ...o, value: (o.value as number) === 0.25 ? 0.75 : 0.25 } : o,
        ),
    },
  ],
});

// ---------------------------------------------------------------- no throw, finite result

type PointHistory = { x: number; y: number; z: number; seed: number };

oracleProperty({
  id: "noise3 finite result",
  owns: ["src/features/home/noise.ts#noise3"],
  law: {
    statement:
      "For every finite x and y, every z with |z| ≤ 1e8, and every 32-bit integer seed, noise3(x, y, z, seed) returns a finite number and does not throw.",
    authority: "Standard no-throw law: noise3's contract returns a number. " + DOMAIN_DECISION,
    limits: "NaN and infinite inputs are not generated; noise3 returns NaN for them.",
  },
  histories: {
    arbitrary: fc.record({ x: coord, y: coord, z: driftTime, seed: driftSeed }),
    runs: 200,
    fixedSeeds: [1],
    measured: ["beyond 1e300"],
    fixed: [{ name: "the terrain's first cell", history: { x: 0, y: 0, z: 0, seed: 7 } }],
  },
  reached: (p: PointHistory) =>
    [p.x, p.y].some((v) => Math.abs(v) > 1e300) ? ["beyond 1e300"] : [],
  model: () => "a finite number",
  driver: (p, observe) => {
    try {
      observe("result", noise3(p.x, p.y, p.z, p.seed));
    } catch (error) {
      observe("thrown", String(error));
    }
  },
  check: (_p, trace) => {
    const thrown = trace.find((o) => o.checkpoint === "thrown");
    if (thrown) return violation("thrown", `noise3 threw ${thrown.value}`, "finite result");
    const result = value(trace, "result");
    return Number.isFinite(result)
      ? pass
      : violation("result", `noise3 returned ${result}`, "finite result", { actual: result, expected: "a finite number" });
  },
  calibrations: [
    { name: "a NaN result", law: "finite result", history: { fixed: "the terrain's first cell" }, corrupt: nudge("result", () => Number.NaN) },
  ],
});
