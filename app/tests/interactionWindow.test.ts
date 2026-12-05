import {describe,it,expect} from 'vitest';
import {solveHybrid,hybridStateAt} from '../src/core/hybrid.ts';
import {analyticPosition} from '../src/core/semianalytic.ts';
import {materialSpeedBound,exteriorNodes} from '../src/core/interactionWindow.ts';
import {normalize} from '../src/core/material.ts';
import {MATERIAL_2,MATERIAL_1} from '../src/core/presets.ts';
import {traction} from '../src/core/material1d.ts';
import type {Vec3} from '../src/core/material1d.ts';
const material=normalize(MATERIAL_2);
describe('Причинная локализация области взаимодействия',()=>{
  it('граница скорости превосходит секущую жёсткость на различных направлениях, включая ноль',()=>{
    for(const m of [material,normalize(MATERIAL_1)]){
      const C=materialSpeedBound(m);
      for(let i=0;i<64;i++)for(let j=0;j<16;j++){
        const a:Vec3=[.001*Math.cos(i*.1),0,.001*Math.sin(i*.1)];
        const b:Vec3=j===0?[0,0,0]:[.002*Math.cos(j*.4),0,.002*Math.sin(j*.4)];
        const A=traction(m,a),B=traction(m,b);
        expect(Math.hypot(A[0]-B[0],A[2]-B[2])).toBeLessThanOrEqual(C*C*Math.hypot(a[0]-b[0],a[2]-b[2])+1e-15);
      }
    }
  });
  it('разрыв и веер: дальний фронт остаётся автомодельным, консервативное окно меньше полного отрезка',()=>{
    const F0:Vec3=[-.005,0,.001];
    const p={material,F0,pulses:[{start:0,duration:.08,d:.002}],tEnd:.24,length:1.25,frames:61,cellsPerL:400,semianalytic:true,interactionMode:'fixed' as const};
    const a=solveHybrid(p),b=solveHybrid({...p,globalInteraction:true}),w=a.interactionWindow!;
    expect(a.analytic?.interactionType).toBe('shock-fan');
    expect(a.failure).toBeUndefined();expect(b.failure).toBeUndefined();
    expect(a.N).toBeLessThan(b.N/4);
    expect(w.rightWaves.some(w=>w.kind==='shock')).toBe(true);
    expect(w.start).toBeGreaterThan(0);expect(w.end).toBeLessThan(p.length);
    const f=a.frames.at(-1)!;
    for(const q of w.rightWaves.filter(w=>w.kind==='shock')){
      const x=analyticPosition(q,q.lo,p.tEnd);
      expect(f.fronts.some(f=>Math.abs(f.x-x)<1e-12&&f.G===q.lo)).toBe(true);
      expect(hybridStateAt(f,F0,x-1e-8).F[0]).toBeCloseTo(q.left[0],8);
      expect(hybridStateAt(f,F0,x+1e-8).F[0]).toBeCloseTo(q.right[0],8);
    }
    expect(exteriorNodes(w,[F0[0],F0[2],0,0],p.tEnd,p.length).right.length).toBeGreaterThan(2);
    expect(a.work).toBeCloseTo(b.work,12);
    expect(Math.abs(a.kinematicError)).toBeLessThan(1e-9);
    expect(Math.abs(a.shearKinematicError)).toBeLessThan(1e-9);
    expect(a.frontChecks!.maxRHResidual).toBeLessThan(1e-11);
  },30000);
});

describe('Взаимодействие непрерывных волн',()=>{
  it('два веера встречаются в локальной области, внешние волны остаются непрерывными/явными',()=>{
    const F0:Vec3=[0,0,0];
    const p={material,F0,pulses:[{start:0,duration:.08,d:.002,h:.002}],tEnd:.19,length:1.25,frames:61,cellsPerL:400,semianalytic:true,interactionMode:'fixed' as const};
    const r=solveHybrid(p),a=r.analytic!,w=r.interactionWindow!;
    expect(a.interactionType).toBe('fan-fan');
    expect(a.fans).toBe(2);
    expect(r.failure).toBeUndefined();
    expect(r.tEnd).toBeCloseTo(p.tEnd,12);
    expect(w.leftCut).toBeDefined();expect(w.rightCut).toBeDefined();
    expect(w.leftWaves.length+w.rightWaves.length).toBeGreaterThanOrEqual(2);
    expect(r.N).toBeLessThan(40);
    expect(r.frames.every(f=>f.xs.every((x,i)=>i===0||x>=f.xs[i-1]))).toBe(true);
    expect(r.segments.every(s=>s.kind==='shock')).toBe(true);
    const final=r.frames.at(-1)!;
    const ext=exteriorNodes(w,[0,0,0,0],p.tEnd,p.length);
    for(const nodes of [ext.left,ext.right])for(let i=1;i<nodes.length;i++){
      const a=nodes[i-1],b=nodes[i];
      if(b.x-a.x<1e-10)continue;
      const q=hybridStateAt(final,F0,(a.x+b.x)/2);
      expect(q.F[0]).toBeCloseTo((a.w[0]+b.w[0])/2,8);
      expect(q.F[1]).toBeCloseTo((a.w[1]+b.w[1])/2,8);
    }
    expect(Math.abs(r.kinematicError)).toBeLessThan(2e-8);
    expect(Math.abs(r.shearKinematicError)).toBeLessThan(2e-8);
    expect(r.frontChecks!.maxRHResidual).toBeLessThan(1e-11);
  },30000);
});
