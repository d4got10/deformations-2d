import {describe,it,expect,beforeAll} from 'vitest';
import {characteristicCut,movingFlux} from '../src/core/movingCut.ts';
import {constantGaps} from '../src/core/constantGaps.ts';
import {solveHybrid,hybridStateAt,type HybridResult} from '../src/core/hybrid.ts';
import {RESEARCH_DEMO as d,TOPOLOGY_DEMO as td} from '../src/core/presets.ts';
import {normalize} from '../src/core/material.ts';
import {analyticPosition} from '../src/core/semianalytic.ts';
import {windowAt,slabAt,exteriorTrace} from '../src/core/interactionWindow.ts';
import {characteristicSpeeds} from '../src/core/shockBirth.ts';
import {calculationRegions,numericPatchesAt,regionAt,regionSlice,frontPositions} from '../src/core/calculationRegions.ts';

const base={material:normalize(d.material),F0:d.F0,pulses:d.pulses,tEnd:d.tEnd,length:1,
  frames:601,cellsPerL:d.cellsPerL,fanStep:d.fanStep,semianalytic:true,interactionMode:'characteristic' as const};
let demo:HybridResult,long:HybridResult,two:HybridResult,control:HybridResult;
beforeAll(()=>{
  demo=solveHybrid(base);
  long=solveHybrid({...base,tEnd:.23,frames:61});
  const p={...base,tEnd:td.tEnd,pulses:td.pulses,frames:61};
  two=solveHybrid(p);control=solveHybrid({...p,disableTopology:true});
},120000);
const balance=(r:HybridResult)=>{
  expect(r.failure).toBeUndefined();
  expect(Math.abs(r.kinematicError)).toBeLessThan(2e-8);
  expect(Math.abs(r.shearKinematicError)).toBeLessThan(2e-8);
  expect(Math.abs((r.work-r.energyGain-r.shockDissipation)/r.work)).toBeLessThan(.02);
  expect(r.frames.every(f=>f.xs.every((x,j)=>j===0||x>=f.xs[j-1]-1e-12))).toBe(true);
  expect(r.segments.every(s=>s.kind==='shock')).toBe(true);
  expect(frontPositions(calculationRegions(r)!,r.tEnd).length).toBe(r.frames.at(-1)!.fronts.length);
};
describe('Движущиеся характеристические срезы (ALE)',()=>{
  it('решает уравнение движения по середине шага со вторым порядком на гладкой скорости',()=>{
    const integrate=(n:number)=>{
      let x=0;
      for(let i=0;i<n;i++){
        const m=characteristicCut(x,i/n,1/n,3,(x)=>1+x,4,()=>true);
        expect(m).not.toBeNull();x=m!.x1;
      }
      return Math.abs(x-(Math.E-1));
    };
    // Fixed-point iteration is sufficient at these step sizes.
    expect(integrate(40)).toBeLessThan(integrate(20)/3.8);
    expect(characteristicCut(0,0,.1,3,()=>null,3,()=>true)).toBeNull();
    expect(characteristicCut(0,0,.1,3,()=>1,3,()=>false)).toBeNull();
  });
  it('геометрический закон сохранения на движущейся ячейке',()=>{
    const w:[number,number,number,number]=[.002,.003,.004,.005];
    const f=()=>[1,2,3,4] as typeof w,dt=.01,a=.2,b=.3,a1=.19,b1=.31;
    const l=movingFlux(dt,a,a1,()=>w,f),r=movingFlux(dt,b,b1,()=>w,f);
    for(let k=0;k<4;k++)expect(((b-a)*w[k]+dt*(l[k]-r[k]))/(b1-a1)).toBeCloseTo(w[k],14);
  });
  it('фактические края удовлетворяют локальным характеристическим скоростям и сохраняют балансы',()=>{
    balance(demo);
    expect(demo.N).toBe(20);
    expect(demo.movingChecks!.segments).toBeGreaterThan(20);
    expect(demo.movingChecks!.maxResidual).toBeLessThan(1e-8);
    expect(demo.movingChecks!.maxGCLResidual).toBeLessThan(1e-13);
    expect(demo.windowChecks!.maxRemapResidual).toBeLessThan(1e-12);
    for(const s of demo.dynamicWindows!){
      expect(s.endWindow).toBeDefined();
      const t=(s.t0+s.t1)/2,w=windowAt([s],undefined,t)!;
      for(const side of ['left','right'] as const){
        const key=side==='left'?'start':'end';
        const v=(s.endWindow![key]-s.window[key])/(s.t1-s.t0);
        if(Math.abs(v)<1e-10)continue;
        const trace=exteriorTrace(w,t,side)!;
        expect(Math.abs(v-characteristicSpeeds(base.material,trace)![side==='left'?0:3])).toBeLessThan(1e-7);
      }
      const g=calculationRegions(demo)!;
      const patches=numericPatchesAt(g,t);
      const width=patches.reduce((v,p)=>v+p.x1-p.x0,0);
      expect(width).toBeCloseTo(w.end-w.start-(s.gaps??[]).reduce((v,p)=>v+p.end-p.start,0),11);
    }
  });
  it('не пересекает внешние разрывы до следующего слоя и подхватывает их без потери',()=>{
    balance(long);expect(long.tEnd).toBeCloseTo(.23,12);
    expect(long.windowChecks!.capturedFronts).toBe(2);
    expect(long.movingChecks!.stationary).toBeGreaterThan(0);
    expect(long.untracked).toBe(0);
    for(const s of long.dynamicWindows!)for(const side of ['left','right'] as const){
      const key=side==='left'?'start':'end',waves=side==='left'?s.window.leftWaves:s.window.rightWaves;
      for(const w of waves.filter(w=>w.kind==='shock')){
        const x=analyticPosition(w,w.lo,s.t1);
        expect(side==='left'?s.endWindow![key]-x:x-s.endWindow![key]).toBeGreaterThan(-1e-10);
      }
    }
  });
});
describe('Динамическая топология активных блоков',()=>{
  it('постоянный промежуток имеет защитные ячейки, не выделяется из неоднородного состояния',()=>{
    const xs=Float64Array.from([0,1,2,3,4,5,6,7,8]),U=new Float64Array(32);
    U[0]=1;U[28]=2;
    const gaps=constantGaps(xs,U,.9);
    expect(gaps).toHaveLength(1);
    expect([gaps[0].first,gaps[0].last]).toEqual([2,5]);
    const U2=U.slice();for(let j=0;j<8;j++)U2[4*j]=j*.001;
    expect(constantGaps(xs,U2,.9)).toHaveLength(0);
    expect(constantGaps(xs,U,5)).toHaveLength(0);
  });
  it('после второго воздействия образуются раздельные блоки, затем сливаются',()=>{
    balance(two);balance(control);
    const tc=two.topologyChecks!;
    expect(tc.splits).toBeGreaterThanOrEqual(1);
    expect(tc.merges).toBeGreaterThanOrEqual(1);
    expect(tc.maxComponents).toBeGreaterThanOrEqual(2);
    expect(tc.events.some(e=>e.kind==='split'&&Math.abs(e.t-.185)<1e-12)).toBe(true);
    expect(tc.events.at(-1)?.after).toBe(1);
    expect(tc.skippedCellUpdates).toBeGreaterThan(200);
    expect(two.windowChecks!.cellUpdates+tc.skippedCellUpdates).toBe(control.windowChecks!.cellUpdates);
    expect(tc.maxConservationResidual).toBeLessThan(1e-15);
    // Same ALE algorithm with only the block optimization disabled: balances
    // and sampled solution must agree, rather than merely look alike.
    expect(two.work).toBeCloseTo(control.work,12);
    expect(two.energyGain).toBeCloseTo(control.energyGain,12);
    for(const t of [.186,.195,.21]){
      const f=two.frames.reduce((a,b)=>Math.abs(a.t-t)<Math.abs(b.t-t)?a:b);
      const g=control.frames.find(g=>Math.abs(g.t-f.t)<1e-12)!;
      expect(g.fronts.length).toBe(f.fronts.length);
      for(let j=0;j<g.fronts.length;j++)expect(g.fronts[j].x).toBeCloseTo(f.fronts[j].x,9);
      for(let j=0;j<100;j++){
        const x=j/500;
        const a=hybridStateAt(f,base.F0,x),b=hybridStateAt(g,base.F0,x);
        expect(Math.hypot(a.F[0]-b.F[0],a.F[1]-b.F[1],a.v[0]-b.v[0],a.v[1]-b.v[1])).toBeLessThan(1e-8);
      }
    }
    const geom=calculationRegions(two)!;
    const s=two.dynamicWindows!.find(s=>(s.gaps?.length??0)>0&&s.t0>=.185)!;
    const t=(s.t0+s.t1)/2,gap=s.gaps![0],w=windowAt(two.dynamicWindows,undefined,t)!;
    expect(slabAt(two.dynamicWindows,t)).toBe(s);
    expect(regionAt(geom,t,(gap.start+gap.end)/2)).toBe('constant');
    expect(numericPatchesAt(geom,t).length).toBeGreaterThan(1);
    const width=regionSlice(geom,t).filter(q=>q.kind==='numeric').reduce((a,q)=>a+q.x1-q.x0,0);
    expect(width).toBeCloseTo(w.end-w.start-s.gaps!.reduce((a,g)=>a+g.end-g.start,0),11);
  });
});
