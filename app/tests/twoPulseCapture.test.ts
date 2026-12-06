import { expect, it } from 'vitest';
import { solveHybrid } from '../src/core/hybrid.ts';
import { normalize } from '../src/core/material.ts';
import { SLOW_COMPOUND_DEMO as demo } from '../src/core/presets.ts';

it('доводит два импульса до T = 2 с регистрацией консервативной передачи составной волны', () => {
  const r = solveHybrid({ ...demo, material: normalize(demo.material), semianalytic: true,
    interactionMode: 'characteristic', frames: 601, length: 2.5, maxCells: 2400 });
  expect(r.failure).toBeUndefined();
  expect(r.frames.at(-1)!.t).toBe(demo.tEnd);
  const e = r.log.find(e => e.shearCapture && e.left!.F[1]*e.right!.F[1]<0)!;
  expect(e).toBeDefined();
  expect(e.waves!.some(w=>w.kind==='shock' && w.sonic && !w.tracked)).toBe(true);
  expect(e.shearCapture!.transferResidual).toBeLessThan(1e-14);
  expect(e.shearCapture!.dissipation).toBeGreaterThan(0);
  expect(e.shearCapture!.projectedWidth).toBeLessThan(e.shearCapture!.cellWidth/2);
  const fast = r.frames.at(-1)!.fronts.filter(f => f.fam === 'fast' && f.kind === 'shock');
  for (const x of [1.951, 2.162]) {
    expect(fast.some(front => Math.abs(front.x - x) < 0.003)).toBe(true);
  }
  expect(Math.max(Math.abs(r.kinematicError),Math.abs(r.shearKinematicError))).toBeLessThan(2e-8);
}, 90000);
