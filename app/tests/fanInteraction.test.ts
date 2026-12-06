import {describe, expect, it} from 'vitest';
import {buildFanInteraction, orderedCharacteristics, solveFanCone} from '../src/core/fanInteraction.ts';
import {solveHybrid} from '../src/core/hybrid.ts';
import {planAnalytic, type WaveState} from '../src/core/semianalytic.ts';
import {calculationRegions, regionAt, regionSlice} from '../src/core/calculationRegions.ts';
import {RESEARCH_DEMO as demo} from '../src/core/presets.ts';
import {normalize} from '../src/core/material.ts';

const linear={lambda:.5,mu:.25,nu:0,alpha:0,beta:0},C=1.5;
const initial:WaveState=[-.01,.002,0,0];
const prob={...demo,material:normalize(demo.material),frames:61,semianalytic:true,interactionMode:'characteristic' as const};
describe('Характеристическое взаимодействие регулярных вееров',()=>{
  it.each([0,.02])('воспроизводит точный перенос в линейном пределе, амплитуда второго семейства %s',b=>{
    const exact=(x:number,t:number):WaveState=>{
      const f=.01*Math.min(0,x-t),s=b*Math.max(0,x-.5*t);
      return [initial[0]+f,initial[1]+s,-f,-.5*s];
    };
    const p=solveFanCone(linear,0,0,C,.01,initial,(side,t)=>exact(side*C*t,t));
    expect(p.checks.end).toBe(.01);
    for(const layer of p.layers)for(const node of layer.nodes){
      const ref=exact(node.x,layer.t);
      expect(Math.max(...node.w.map((v,k)=>Math.abs(v-ref[k])))).toBeLessThan(1e-10);
    }
    expect(p.checks.maxBalance).toBeLessThan(1e-16);
  });
  it('отклоняет особое состояние, неоднозначные собственные направления и несовместимые следы',()=>{
    const solve=(m:typeof linear,w:WaveState,b:WaveState)=>solveFanCone(m,0,0,C,.01,w,()=>b).checks;
    expect(solve(linear,[0,0,0,0],[0,0,0,0]).steps).toBe(0);
    expect(solve({...linear,lambda:-.25},initial,initial).steps).toBe(0);
    expect(solve(linear,initial,[-.02,0,0,0]).reason).toContain('Несовместимые');
  });
  it('обнаруживает пересечение характеристик сжатия и особый нуль между точками',()=>{
    const a:WaveState=[-.001,0,0,0],b:WaveState=[.001,.002,0,0];
    const nodes=[{x:0,w:a},{x:.001,w:b}];
    expect(orderedCharacteristics(prob.material,nodes,0)).toBe(true);
    expect(orderedCharacteristics(prob.material,nodes,1)).toBe(false);
    expect(orderedCharacteristics(prob.material,[nodes[0],{x:.001,w:[.001,0,0,0]}],0)).toBe(false);
  });
  it('принимает причинный интервал, затем передаёт консервативный профиль в ALE',()=>{
    const r=solveHybrid({...prob,meshlessFans:true}),p=r.meshless!,g=calculationRegions(r)!;
    expect(r.failure).toBeUndefined();expect(r.tEnd).toBe(.19);
    expect(p.start).toBeCloseTo(.1784201593,9);expect(p.end).toBeCloseTo(.1794835849,9);
    expect(p.maxBalance).toBeLessThan(1e-18);expect(p.maxWeakDefect).toBeLessThan(.005);
    expect(p.handoffResidual).toBeLessThan(1e-16);
    expect(r.dynamicWindows![0].t0).toBe(p.end);
    const gridFrame=r.frames.find(f=>f.t===p.end)!;
    expect(gridFrame.fronts).toHaveLength(3);
    expect(r.frames.at(-1)!.fronts).toHaveLength(3);
    expect(r.frames.every((f,i)=>!i||f.t>r.frames[i-1].t)).toBe(true);
    expect(r.frames.every(f=>f.xs.every((x,i)=>!i||x>=f.xs[i-1]-1e-13))).toBe(true);
    const t=(p.start+p.end)/2;
    expect(regionAt(g,t,p.x)).toBe('meshless');
    expect(regionSlice(g,t).filter(q=>q.kind==='numeric')).toHaveLength(0);
    expect(Math.abs(r.work-r.energyGain-r.shockDissipation)/r.work).toBeLessThan(.01);
    expect(Math.max(Math.abs(r.kinematicError),Math.abs(r.shearKinematicError))).toBeLessThan(3e-8);
  },40000);
  it('разрешает короткий горизонт целиком и сохраняет контрольный режим при отказе',()=>{
    const short={...prob,tEnd:.179,frames:11};
    const r=solveHybrid({...short,meshlessFans:true});
    expect(r.steps).toBe(0);expect(r.meshless?.end).toBe(short.tEnd);expect(r.frames.at(-1)!.t).toBe(short.tEnd);
    expect(calculationRegions(r)!.numeric).toBeNull();
    const p=planAnalytic(short,1);
    const bad=buildFanInteraction(p,short.material,short.pulses,1,short.tEnd,{conditionLimit:1});
    expect(bad.checks.steps).toBe(0);expect(bad.checks.reason).toContain('обусловленности');
    const fallback=solveHybrid({...short,meshlessFans:true,meshlessOptions:{conditionLimit:1}});
    const baseline=solveHybrid(short);
    expect(fallback.frames.at(-1)!.W).toEqual(baseline.frames.at(-1)!.W);
    expect(fallback.work).toBe(baseline.work);expect(fallback.steps).toBe(baseline.steps);
  },60000);
});
