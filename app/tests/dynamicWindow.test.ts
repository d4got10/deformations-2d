import {describe,it,expect,beforeAll} from 'vitest';
import {solveHybrid,type HybridResult} from '../src/core/hybrid.ts';
import {RESEARCH_DEMO as d} from '../src/core/presets.ts';
import {normalize} from '../src/core/material.ts';
import {calculationRegions,numericPatchesAt,regionAt,regionSlice,frontPositions} from '../src/core/calculationRegions.ts';
import {recoverConstant} from '../src/core/analyticRecovery.ts';

const base={material:normalize(d.material),F0:d.F0,pulses:d.pulses,tEnd:d.tEnd,length:1,
  frames:61,cellsPerL:d.cellsPerL,fanStep:d.fanStep,semianalytic:true};
let dynamic:HybridResult,fixed:HybridResult,capture:HybridResult,multi:HybridResult,unified:HybridResult;
beforeAll(()=>{
  dynamic=solveHybrid(base);
  fixed=solveHybrid({...base,interactionMode:'fixed'});
  capture=solveHybrid({...base,tEnd:.23});
  const p={...base,pulses:[...d.pulses,{start:.185,duration:.004,d:.001}]};
  multi=solveHybrid(p);
  unified=solveHybrid({...p,disableMultipleWindows:true});
},90000);
const balance=(r:HybridResult)=>{
  expect(r.failure).toBeUndefined();
  expect(Math.abs(r.kinematicError)).toBeLessThan(2e-8);
  expect(Math.abs(r.shearKinematicError)).toBeLessThan(2e-8);
  expect(Math.abs((r.work-r.energyGain-r.shockDissipation)/r.work)).toBeLessThan(.02);
  expect(r.frames.every(f=>f.xs.every((x,j)=>j===0||x>=f.xs[j-1]-1e-12))).toBe(true);
  expect(r.segments.every(s=>s.kind==='shock'&&s.t1>=s.t0)).toBe(true);
};
describe('Растущие и независимые причинные области',()=>{
  it('сохраняет интегралы, часть веера и физические фронты при меньшем числе ячеек×шагов',()=>{
    balance(dynamic);balance(fixed);
    expect(dynamic.windowChecks!.cellUpdates).toBeLessThan(fixed.windowChecks!.cellUpdates*.8);
    expect(dynamic.windowChecks!.maxRemapResidual).toBeLessThan(1e-12);
    expect(dynamic.dynamicWindows!.length).toBeGreaterThan(1);
    const slabs=dynamic.dynamicWindows!;
    for(let i=1;i<slabs.length;i++){
      expect(slabs[i].window.start).toBeLessThanOrEqual(slabs[i-1].window.start);
      expect(slabs[i].window.end).toBeGreaterThanOrEqual(slabs[i-1].window.end);
      expect(slabs[i].t0).toBe(slabs[i-1].t1);
    }
    expect(dynamic.interactionWindow!.leftWaves.concat(dynamic.interactionWindow!.rightWaves).some(w=>w.kind==='fan')).toBe(true);
    expect(frontPositions(calculationRegions(dynamic)!,dynamic.tEnd).length).toBe(dynamic.frames.at(-1)!.fronts.length);
  });
  it('не теряет два внешних разрыва при расширении окна',()=>{
    balance(capture);
    expect(capture.windowChecks!.capturedFronts).toBe(2);
    expect(capture.windowChecks!.maxRemapResidual).toBeLessThan(1e-12);
    expect(capture.tEnd).toBeCloseTo(.23,12);
    expect(capture.untracked).toBe(0);
    expect(frontPositions(calculationRegions(capture)!,capture.tEnd).length).toBe(capture.frames.at(-1)!.fronts.length);
  });
  it('второе воздействие обрабатывается в отдельном конусе без численного заполнения промежутка',()=>{
    balance(multi);balance(unified);
    expect(multi.componentWindows).toHaveLength(2);
    expect(multi.multiAttempt?.failure).toBeUndefined();
    expect(multi.windowChecks!.cellUpdates).toBeLessThan(unified.windowChecks!.cellUpdates);
    expect(multi.work).toBeCloseTo(unified.work,10);
    expect(multi.kinematicError).toBeCloseTo(unified.kinematicError,8);
    const g=calculationRegions(multi)!,patches=numericPatchesAt(g,multi.tEnd);
    expect(patches).toHaveLength(2);
    expect(patches[0].x1).toBeLessThan(patches[1].x0);
    const x=(patches[0].x1+patches[1].x0)/2;
    expect(regionAt(g,multi.tEnd,x)).not.toBe('numeric');
    const width=regionSlice(g,multi.tEnd).filter(z=>z.kind==='numeric').reduce((a,z)=>a+z.x1-z.x0,0);
    expect(width).toBeCloseTo(patches.reduce((a,n)=>a+n.x1-n.x0,0),12);
    expect(frontPositions(g,g.end).length).toBe(multi.frames.at(-1)!.fronts.length);
  });
});
describe('Консервативное восстановление постоянного состояния',()=>{
  it('сохраняет среднее с неодинаковыми ширинами и отклоняет несовместимые следы и градиент',()=>{
    const xs=Float64Array.from([0,.2,1]),w:[number,number,number,number]=[.002,-.001,.003,0];
    const U=Float64Array.from([...w,...w]);
    const r=recoverConstant(xs,U,[w,w])!;
    expect(r).not.toBeNull();
    r.state.forEach((v,k)=>expect(v).toBeCloseTo(w[k],15));
    expect(recoverConstant(xs,U,[[0,0,0,0]])).toBeNull();
    U[4]+=.0001;
    expect(recoverConstant(xs,U,[w])).toBeNull();
  });
});
