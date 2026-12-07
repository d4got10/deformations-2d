import { describe, expect, it } from 'vitest';
import { compressionRamp } from '../scripts/compression-ramp.ts';
import { normalize } from '../src/core/material.ts';
import { MATERIAL_1, MATERIAL_2 } from '../src/core/presets.ts';
import { traceFace } from '../src/core/characteristics.ts';
import { jumpDiagnostics, planeSpectrum } from '../src/core/specialStates.ts';
import { boundaryProblem } from '../src/core/fronts.ts';
import { certifiedRiemannWaves, type WaveState } from '../src/core/semianalytic.ts';

describe('Допустимость в особых состояниях',()=>{
  it.each([MATERIAL_1,MATERIAL_2])('сохраняет односторонние скорости вплоть до малых деформаций',mat=>{
    const m=normalize(mat);
    expect(planeSpectrum(m,0,0).status).toBe('directional-origin');
    for(const [p,s] of [[1,0],[-1,0],[0,1],[1,-.5]])
      expect(planeSpectrum(m,p*1e-30,s*1e-30)).toEqual(planeSpectrum(m,p,s));
    expect(planeSpectrum(m,-1,0).speeds).not.toEqual(planeSpectrum(m,1,0).speeds);
  });
  it('отделяет квадратичный закон, кратные и неположительные собственные значения',()=>{
    const m={lambda:2,mu:1,nu:0,alpha:0,beta:0};
    expect(planeSpectrum(m,0,0).speeds).toEqual([-2,-1,1,2]);
    expect(planeSpectrum({...m,lambda:-1},0,0).status).toBe('coincident');
    expect(planeSpectrum({...m,mu:-1},1,0).status).toBe('nonhyperbolic');
    expect(planeSpectrum(m,NaN,1).status).toBe('invalid');
    const state=():WaveState=>[1,0,0,0];
    expect(traceFace([1,0,1],.01,state,state,1,1,()=>[1,0,1])).toBeNull();
  });
  it('проверяет узлы непрерывной волны и отбрасывает замену веера секущими',()=>{
    const m=normalize(MATERIAL_2),right={F:[-.005,.001] as [number,number],v:[0,0] as [number,number]};
    const q=boundaryProblem({m,continuousFans:true},right,-.0045,.0001)!;
    const a=q.fast.behind, empty={pieces:[],behind:a};
    const waves={LF:empty,LS:empty,RS:{pieces:[],behind:a},RF:q.fast};
    const l:WaveState=[...a.F,...a.v],r:WaveState=[...right.F,...right.v];
    expect(certifiedRiemannWaves(m,l,r,0,0,waves)?.map(w=>w.kind)).toEqual(['fan']);
    const changed=structuredClone(waves);
    changed.RF.pieces[0].fanXi=undefined;
    expect(certifiedRiemannWaves(m,l,r,0,0,changed)).toBeNull();
  });
  it('отрицательная диссипация при выполненных RH сохраняется со знаком',()=>{
    const q=jumpDiagnostics(normalize(MATERIAL_2),[-.001,0,0,0],[.001,0,-.002,0],1);
    const reverse=jumpDiagnostics(normalize(MATERIAL_2),[.001,0,-.002,0],[-.001,0,0,0],1);
    expect(q.dissipation).toBeCloseTo(-reverse.dissipation,18);
    expect(Math.min(q.dissipation,reverse.dissipation)).toBeLessThan(-q.dissipationTolerance);
    expect(q.rhNorm).toBeLessThan(1e-17);
  });
});

it('локализует потерю гладкости плавной нагрузки и оставляет разрежение гладким',()=>{
  const ramp=compressionRamp(), truth=ramp.reference;
  let previous=Infinity;
  for(const n of [32,64,128,256]){
    const p=ramp.forecast(n);
    expect(p.candidate).toBe(false);expect(p.family).toBe(3);
    const error=Math.hypot(p.time!-truth.time,p.x!-truth.x);
    expect(error).toBeLessThan(previous);previous=error;
  }
  expect(previous).toBeLessThan(2e-6);
  expect(ramp.forecast(128,true)).toMatchObject({candidate:false,compressionPairs:0});
});
