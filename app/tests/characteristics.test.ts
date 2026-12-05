import { describe, expect, it } from 'vitest';
import { traceFace, type CharState } from '../src/core/characteristics.ts';
import { solveHybrid, hybridStateAt } from '../src/core/hybrid.ts';
import { solveImpact, profileAt } from '../src/core/impact.ts';
import { normalize } from '../src/core/material.ts';
import { MATERIAL_2 } from '../src/core/presets.ts';
import type { Vec3 } from '../src/core/material1d.ts';

const material = normalize(MATERIAL_2);

describe('Метод характеристик с выделением ударных фронтов', () => {
  it('линейная система: четыре соотношения совместности восстанавливают точное состояние', () => {
    // c1=1, c2=1/2. Продольная волна идёт вправо, поперечная — влево.
    const sample = (x: number): CharState => {
      const p = 1 + 0.2*x, s = 0.5-0.1*x;
      return [p, s, -p, 0.5*s];
    };
    const A: [number,number,number] = [1,0,0.25];
    const q = traceFace(A, 0.1, sample, sample, 1, 1, () => A)!;
    expect(q[0]).toBeCloseTo(sample(-0.1)[0], 13);
    expect(q[1]).toBeCloseTo(sample(0.05)[1], 13);
    expect(q[2]).toBeCloseTo(sample(-0.1)[2], 13);
    expect(q[3]).toBeCloseTo(sample(0.05)[3], 13);
    expect(traceFace(A, 2, sample, sample, 1, 1, () => A)).toBeNull();
  });
  it('автомодельный непрерывный веер воспроизводится без отслеживаемых слабых разрывов', () => {
    const F0: Vec3 = [-0.005, 0, 0.001];
    const d = -0.0045;
    const t = 0.5;
    const ex = solveImpact({ material, F0, bc: { type: 'velocity', d } })!;
    expect(ex.warnings).toEqual([]);
    expect(ex.waves.every(w => w.kind === 'fan')).toBe(true);
    const r = solveHybrid({ material, F0, pulses: [{ start: 0, duration: 1, d }], tEnd: t, length: 1, frames: 21, cellsPerL: 100, smoothMethod: 'characteristics' });
    expect(r.initialAnalyticUntil).toBeCloseTo(t, 12);
    expect(r.frames).toHaveLength(21);
    expect(r.segments).toHaveLength(0);
    expect(r.frames.every(f => f.fronts.length === 0)).toBe(true);
    const frame = r.frames.at(-1)!;
    for (const w of ex.waves) {
      const xi = (w.xiBack + w.xiFront)/2;
      const a = hybridStateAt(frame,F0,xi*t), b = profileAt(ex,xi);
      expect(a.F[0]).toBeCloseTo(b.F[0], 8);
      expect(a.F[1]).toBeCloseTo(b.F[2], 8);
    }
    expect(Math.abs(r.kinematicError)).toBeLessThan(1e-8);
    expect(Math.abs(r.shearKinematicError)).toBeLessThan(1e-8);
  });
  it('физические разрывы сохраняются при автомодельном ударе и переносе начального профиля', () => {
    const F0: Vec3 = [-0.005,0,0.001];
    const d=0.002, tEnd=0.8;
    const ex=solveImpact({material,F0,bc:{type:'velocity',d}})!;
    const r=solveHybrid({material,F0,pulses:[{start:0,duration:10,d}],tEnd,length:1.1,frames:5,cellsPerL:100,smoothMethod:'characteristics'});
    expect(r.initialAnalyticUntil).toBeCloseTo(tEnd,12);
    expect(r.frames.at(-1)!.fronts.map(f=>f.kind)).toEqual(['shock','shock']);
    expect(r.frames.at(-1)!.fronts[0].x).toBeCloseTo(ex.waves[1].xiFront*tEnd,10);
    expect(r.frames.at(-1)!.fronts[1].x).toBeCloseTo(ex.waves[0].xiFront*tEnd,10);
    expect(Math.abs(r.kinematicError)).toBeLessThan(1e-9);
  });
  it('три косых/нормальных импульса из ненапряжённого состояния: без лавины, сходимость энергетического остатка', () => {
    const F0: Vec3 = [0,0,0];
    const prob = { material,F0,pulses:[{start:0,duration:0.08,d:0.002,h:0.002},{start:0.25,duration:0.08,d:0.002},{start:0.5,duration:0.08,d:0.002}],tEnd:0.92,length:1.15,frames:601,smoothMethod:'characteristics' as const,untilQuiet:true };
    // untilQuiet намеренно true: характеристический режим не должен вызывать старый пробный расчёт.
    const coarse=solveHybrid({...prob,cellsPerL:200});
    const fine=solveHybrid({...prob,cellsPerL:400});
    for(const r of [coarse,fine]) {
      expect(r.tEnd).toBeCloseTo(prob.tEnd,12);
      expect(r.warnings).toEqual([]);
      expect(r.events).toBeLessThan(100);
      expect(r.characteristicFaces).toBeGreaterThan(0);
      expect(r.frames.every(f=>f.W.every(Number.isFinite))).toBe(true);
      expect(r.segments.every(s=>s.kind==='shock')).toBe(true);
      expect(Math.abs(r.kinematicError)).toBeLessThan(1e-9);
      expect(Math.abs(r.shearKinematicError)).toBeLessThan(1e-9);
      expect(r.frames.at(-1)!.ub3).toBeCloseTo(0.002*0.08,12);
    }
    const residual=(r:ReturnType<typeof solveHybrid>)=>Math.abs(r.work-r.energyGain-r.shockDissipation)/Math.abs(r.work);
    expect(residual(fine)).toBeLessThan(residual(coarse));
    expect(residual(fine)).toBeLessThan(0.05);
  },30000);
});
