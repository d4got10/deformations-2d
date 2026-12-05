import { describe, expect, it } from 'vitest';
import { boundaryMotion, cell, simulate } from '../src/core/fv1d.ts';
import { boundaryProblem, stateAt, trackFronts } from '../src/core/fronts.ts';
import { hybridStateAt, linearBoundaryState, solveHybrid } from '../src/core/hybrid.ts';
import { profileAt, solveImpact } from '../src/core/impact.ts';
import { normalize } from '../src/core/material.ts';
import { MATERIAL_1, MATERIAL_2 } from '../src/core/presets.ts';
import type { Vec3 } from '../src/core/material1d.ts';

const material = normalize(MATERIAL_1);
const F0: Vec3 = [-0.00005, 0, 0.001];

describe('Касательная скорость границы h = v3/c1', () => {
  it('активные скоростные импульсы суммируются, отсутствующее h равно 0', () => {
    const pulses = [{ start: 0, duration: 0.2, d: 0.001, h: -0.002 }, { start: 0.1, duration: 0.2, d: -0.001, h: 0.003 }, { start: 0, duration: 1, d: 0 }];
    expect(boundaryMotion(pulses, 0.05)).toEqual([0.001, -0.002]);
    expect(boundaryMotion(pulses, 0.15)).toEqual([0, 0.001]);
    expect(boundaryMotion(pulses, 0.2)).toEqual([-0.001, 0.003]);
    expect(boundaryMotion(pulses, 0.4)).toEqual([0, 0]);
  });

  it('линейное граничное состояние задаёт обе скорости и согласует деформации', () => {
    const w = linearBoundaryState([1, 0, 0.25], [0, 0, 0, 0], 0.002, -0.001);
    expect(w).toEqual([-0.002, 0.002, 0.002, -0.001]);
  });

  it('автомодельное решение удовлетворяет обеим компонентам скорости', () => {
    const m = normalize(MATERIAL_2);
    const F: Vec3 = [-0.0005, 0, 0.001];
    const sol = solveImpact({ material: m, F0: F, bc: { type: 'velocity', d: 0.002, h: 0.001 } })!;
    expect(sol.warnings).toEqual([]);
    expect(profileAt(sol, 0).v[0]).toBeCloseTo(0.002, 11);
    expect(profileAt(sol, 0).v[2]).toBeCloseTo(0.001, 11);
    const bp = boundaryProblem({ m }, { F: [F[0], F[2]], v: [0, 0] }, 0.002, 2.5e-4, 0.001)!;
    expect(bp.slow.behind.F[0]).toBeCloseTo(profileAt(sol, 0).F[0], 6);
    expect(bp.slow.behind.F[1]).toBeCloseTo(profileAt(sol, 0).F[2], 6);
  });

  it('ненапряжённое состояние: знаки чисто касательной скорости симметричны', () => {
    const a = { F: [0, 0] as [number, number], v: [0, 0] as [number, number] };
    const pos = boundaryProblem({ m: material }, a, 0, 2.5e-4, 0.001)!;
    const neg = boundaryProblem({ m: material }, a, 0, 2.5e-4, -0.001)!;
    expect(pos.slow.behind.v[1]).toBeCloseTo(0.001, 12);
    expect(neg.slow.behind.v[1]).toBeCloseTo(-0.001, 12);
    expect(neg.slow.behind.F[1]).toBeCloseTo(-pos.slow.behind.F[1], 12);
    expect(neg.slow.behind.F[0]).toBeCloseTo(pos.slow.behind.F[0], 12);
  });

  for (const [d, h] of [[0.002, 0.001], [0, 0.001], [0, -0.001]]) {
    it(`серия d=${d}, h=${h}: три метода учитывают сдвиг и его работу`, () => {
      // До выключения импульса известна заданная скорость, после — интегральные балансы.
      const prob = { material, F0, pulses: [{ start: 0, duration: 0.08, d, h }], tEnd: 0.16, frames: 9 };
      const fr = trackFronts(prob);
      const hy = solveHybrid({ ...prob, cellsPerL: 150 });
      const fv = simulate({ ...prob, N: 400 });
      expect(fr.warnings).toEqual([]);
      expect(hy.warnings).toEqual([]);
      expect(stateAt(fr.frames[2], 0).v[1]).toBeCloseTo(h, 8);
      // Вблизи границы, но вне разрывов: численные решения совпадают с заданной скоростью.
      expect(hybridStateAt(hy.frames[2], F0, 0.005).v[1]).toBeCloseTo(h, 4);
      expect(cell(fv.frames[2], fv.N, 0).v[2]).toBeCloseTo(h, 4);
      for (const r of [fr, hy, fv]) {
        expect(r.frames.at(-1)!.ub3).toBeCloseTo(h * 0.08, 12);
        expect(Math.abs(r.kinematicError)).toBeLessThan(1e-7);
        expect(Math.abs(r.shearKinematicError)).toBeLessThan(1e-7);
        expect(r.work).toBeGreaterThan(0);
        expect(Number.isFinite(r.energyGain)).toBe(true);
      }
      expect(Math.abs(hy.work - fr.work)).toBeLessThan(Math.abs(fr.work) * 0.03);
      expect(Math.abs(fv.work - fr.work)).toBeLessThan(Math.abs(fr.work) * 0.03);
      expect(Math.abs(fr.work - fr.energyGain - fr.dissipation)).toBeLessThan(Math.abs(fr.work) * 1e-3);
    }, 30000);
  }
});
