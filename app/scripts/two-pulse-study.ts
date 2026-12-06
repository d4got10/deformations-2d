/** Run from app with node scripts/two-pulse-study.ts. */
import { readFileSync, writeFileSync } from 'node:fs';
import { simulate } from '../src/core/fv1d.ts';
import { solveHybrid, type HybridProblem } from '../src/core/hybrid.ts';
import { SOLVER_REVISION } from '../src/core/caseReport.ts';

const results = new URL('../../docs/semianalytic-stages/results/', import.meta.url);
const file = (name: string) => new URL(name, results);
const { problem }: { problem: HybridProblem } = JSON.parse(readFileSync(file('two-pulse-stop-case.json'), 'utf8'));
const length = problem.length!;
const hybrid = solveHybrid(problem);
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
const failure = hybrid.failure;
const summary = {
  revision: SOLVER_REVISION, targetTime: problem.tEnd, length,
  semianalytic: {
    end: hybrid.tEnd, steps: hybrid.steps, events: hybrid.events, frontChecks: hybrid.frontChecks,
    failure: failure && { kind: failure.kind, t: failure.t, x: failure.x, reason: failure.reason },
  },
  finiteVolume: runs.map(({ last, ...r }) => ({ ...r, time: last.t, ub: last.ub, ub3: last.ub3 })),
  comparison,
};
writeFileSync(file('two-pulse-verification.json'), JSON.stringify(summary, null, 2) + '\n');
