/** Run from app with node scripts/two-pulse-study.ts. */
import { readFileSync, writeFileSync } from 'node:fs';
import { simulate } from '../src/core/fv1d.ts';
import { analyticAverage, type SpatialNode, type WaveState } from '../src/core/semianalytic.ts';
import { solveHybrid, type HybridProblem, type HybridResult } from '../src/core/hybrid.ts';
import { SOLVER_REVISION } from '../src/core/caseReport.ts';

const results = new URL('../../docs/semianalytic-stages/results/', import.meta.url);
const file = (name: string) => new URL(name, results);
const { problem }: { problem: HybridProblem } = JSON.parse(readFileSync(file('two-pulse-stop-case.json'), 'utf8'));
const length = problem.length!;

const fields = [
  { name: 'p', index: 0 }, { name: 's', index: 2 },
  { name: 'v1', index: 3 }, { name: 'v3', index: 5 },
];
const runs = [400, 800, 1600].map(cellsPerL => {
  const N = Math.round(cellsPerL * length);
  const { frames, ...diagnostics } = simulate({ ...problem, N, frames: 2 });
  const last = frames.at(-1)!;
  if (Math.abs(last.t - problem.tEnd) > 1e-12 || !last.U.every(Number.isFinite)) {
    throw new Error('Неполный сеточный расчёт');
  }
  return { cellsPerL, last, ...diagnostics };
});

const fine = runs.at(-1)!;
const profile = Array.from({ length: fine.N }, (_, j) => [
  (j + 0.5) * fine.dx, ...fields.map(field => fine.last.U[field.index * fine.N + j]),
].join(','));
writeFileSync(file('two-pulse-profile.csv'), ['x,' + fields.map(f => f.name).join(','), ...profile, ''].join('\n'));

const comparison = runs.slice(1).map((high, i) => {
  const low = runs[i];
  const l1 = fields.map(({ index }) => {
    let error = 0;
    for (let j = 0; j < low.N; j++) {
      const k = index * high.N + 2 * j;
      const restricted = 0.5 * (high.last.U[k] + high.last.U[k + 1]);
      error += low.dx * Math.abs(low.last.U[index * low.N + j] - restricted);
    }
    return error;
  });
  return { cells: [low.N, high.N], l1: Object.fromEntries(fields.map((f, k) => [f.name, l1[k]])) };
});
// Integrate each displayed piecewise-linear profile over the coarse reference cells.
const models = [400, 800].map(cellsPerL => solveHybrid({ ...problem, cellsPerL }));
const bins = runs[0].N;
const dx = length / bins;
const profiles = models.map(result => {
  const last = result.frames.at(-1)!;
  if (result.failure || Math.abs(last.t - problem.tEnd) > 1e-12) {
    throw new Error(result.failure?.reason ?? 'Неполный полуаналитический расчёт');
  }
  const nodes: SpatialNode[] = Array.from(last.xs, (x, j) => {
    const w = Array.from(last.W.subarray(4 * j, 4 * j + 4)) as WaveState;
    w[0] += problem.F0[0];
    w[1] += problem.F0[2];
    return { x, w };
  });
  return Array.from({ length: bins }, (_, j) => analyticAverage(nodes, j * dx, (j + 1) * dx));
});

const ratio = fine.N / bins;
const fv = Array.from({ length: bins }, (_, j) => fields.map(({ index }) => {
  let sum = 0;
  for (let k = 0; k < ratio; k++) sum += fine.last.U[index * fine.N + j * ratio + k];
  return sum / ratio;
}));
const methods = [...models.map(r => 'hybrid' + r.cellsPerL), 'fv' + fine.cellsPerL];
const header = ['x', ...methods.flatMap(method => fields.map(f => method + '_' + f.name))];
const rows = fv.map((w, j) => [(j + 0.5) * dx, ...profiles[0][j], ...profiles[1][j], ...w].join(','));
writeFileSync(file('two-pulse-comparison.csv'), [header.join(','), ...rows, ''].join('\n'));

function describe(r: HybridResult) {
  return {
    cellsPerL: r.cellsPerL, end: r.tEnd, steps: r.steps, events: r.events, frontChecks: r.frontChecks,
    finalFronts: r.frames.at(-1)!.fronts,
    kinematicError: r.kinematicError, shearKinematicError: r.shearKinematicError,
    relativeEnergyResidual: (r.work - r.energyGain - r.shockDissipation) / r.work,
    captures: r.log.filter(e => e.shearCapture).map(e => ({
      t: e.t, x: e.x, left: e.left, right: e.right, waves: e.waves, ...e.shearCapture,
    })),
    failure: r.failure && { kind: r.failure.kind, t: r.failure.t, x: r.failure.x, reason: r.failure.reason },
  };
}

const strict = solveHybrid({ ...problem, captureShearFan: false });
const varied = solveHybrid({
  ...problem, pulses: problem.pulses.map((pulse, k) => k === 1 ? { ...pulse, d: pulse.d * 1.01 } : pulse),
});
const summary = {
  revision: SOLVER_REVISION, targetTime: problem.tEnd, length,
  semianalytic: models.map((r, i) => ({
    ...describe(r),
    l1AgainstFv1600: Object.fromEntries(fields.map((f, k) => [
      f.name, profiles[i].reduce((total, w, j) => total + dx * Math.abs(w[k] - fv[j][k]), 0),
    ])),
  })),
  strict: describe(strict), secondNormalPulsePlusOnePercent: describe(varied),
  finiteVolume: runs.map(({ last, ...r }) => ({ ...r, time: last.t, ub: last.ub, ub3: last.ub3 })),
  comparison,
};
writeFileSync(file('two-pulse-verification.json'), JSON.stringify(summary, null, 2) + '\n');
