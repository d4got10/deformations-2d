import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { solveHybrid, type HybridProblem } from '../src/core/hybrid.ts';

const fixture = new URL('../../docs/semianalytic-stages/results/difficult-case.json', import.meta.url);
const { input, diagnostics } = JSON.parse(readFileSync(fixture, 'utf8'));
const problem: HybridProblem = input.problem;

it('завершает архивный случай и проверяет переход конечного скачка в четыре веера', () => {
  const r = solveHybrid(problem);
  expect(diagnostics.failure.t).toBeCloseTo(.341377514974, 10);
  expect(r.failure).toBeUndefined();
  expect(r.tEnd).toBe(problem.tEnd);
  expect(r.frames.at(-1)!.t).toBe(problem.tEnd);
  expect(r.log.some(e => e.type === 'failed')).toBe(false);
  expect(r.untracked).toBe(0);
  const e = r.log.find(e => e.conversion === 'shock-to-fan');
  expect(e?.t).toBeCloseTo(.49166666667, 8);
  expect(e?.incoming?.[0]).toMatchObject({ kind: 'shock', fam: 'slow', dir: -1 });
  const q = e!.fanConvergence!;
  expect(q.refinements).toBeGreaterThan(1);
  expect(q.edges.map(w => [w.family, Math.sign(w.lo)])).toEqual([
    ['fast', -1], ['slow', -1], ['slow', 1], ['fast', 1],
  ]);
  expect(q.maxEdgeDifference).toBeLessThanOrEqual(2e-6);
  expect(q.maxStateDifference).toBeLessThanOrEqual(1e-4 * e!.incoming![0].strength);
  expect(q.transferResidual).toBeLessThan(1e-16);
  expect(r.frames.at(-1)!.fronts.map(f => f.fam)).toEqual(['slow','slow','fast','fast','fast']);
  expect(r.frontChecks!.maxRHResidual).toBeLessThan(1e-11);
  expect(r.frontChecks!.maxSonicResidual).toBeLessThan(2e-8);
  expect(r.frontChecks!.minDissipationMargin).toBeGreaterThanOrEqual(0);
  expect(Math.max(Math.abs(r.kinematicError), Math.abs(r.shearKinematicError))).toBeLessThan(2e-8);
  expect(Math.abs((r.work-r.energyGain-r.shockDissipation)/r.work)).toBeLessThan(.07);
}, 120_000);

it('сопровождает слабый быстрый фронт на удвоенной сетке до его затухания', () => {
  const r = solveHybrid({...problem, cellsPerL:200});
  expect(r.failure).toBeUndefined();
  expect(r.tEnd).toBe(problem.tEnd);
  const losses = r.log.filter(e => e.type === 'untrack');
  expect(losses).toHaveLength(1);
  const weak = losses[0];
  expect(weak.t).toBeGreaterThan(.34);
  expect(weak.incoming?.[0]).toMatchObject({fam:'fast', kind:'shock', dir:1});
  expect(weak.incoming![0].strength).toBeLessThanOrEqual(2e-9);
  expect(r.frontChecks!.maxRHResidual).toBeLessThan(1e-11);
  expect(r.frontChecks!.minDissipationMargin).toBeGreaterThanOrEqual(0);
}, 120_000);
