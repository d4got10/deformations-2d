import {describe,it,expect,beforeAll} from 'vitest';
import {prepareRecoveredWaves,simpleWaveAt,simpleIntegral} from '../src/core/simpleWaveRecovery.ts';
import {planAnalytic,analyticNodes,analyticAverage,analyticPosition,type WaveState} from '../src/core/semianalytic.ts';
import {materialSpeedBound} from '../src/core/interactionWindow.ts';
import {traction} from '../src/core/material1d.ts';
import {normalize} from '../src/core/material.ts';
import {RESEARCH_DEMO,FAN_RECOVERY_DEMO as d} from '../src/core/presets.ts';
import {solveHybrid,hybridStateAt,type HybridResult} from '../src/core/hybrid.ts';
import {calculationRegions,regionAt,regionSlice,frontPositions} from '../src/core/calculationRegions.ts';
import {caseReport,serializeCase} from '../src/core/caseReport.ts';
const m=normalize(d.material),C=materialSpeedBound(m);
const flux=(w:WaveState):WaveState=>{const T=traction(m,[w[0],0,w[1]]);return [-w[2],-w[3],-T[0],-T[2]];};
const base={material:m,F0:d.F0,pulses:d.pulses,tEnd:d.tEnd,length:1,frames:601,cellsPerL:d.cellsPerL,
  fanStep:d.fanStep,semianalytic:true,interactionMode:'characteristic' as const};
let restored:HybridResult,control:HybridResult,known:{xs:Float64Array;U:Float64Array;dt:number;family:number}[];
beforeAll(()=>{
  const p=planAnalytic({...RESEARCH_DEMO,material:m},1),t=.17,nodes=analyticNodes(p,t,1);
  known=p.diagnostics.waves.filter(w=>w.kind==='fan').map(w=>{
    const a=analyticPosition(w,w.lo,t),b=analyticPosition(w,w.hi,t),n=30;
    const xs=Float64Array.from({length:n+1},(_,j)=>a+.02*(b-a)+j*.96*(b-a)/n);
    const U=Float64Array.from(Array.from({length:n},(_,j)=>analyticAverage(nodes,xs[j],xs[j+1])).flat());
    return {xs,U,dt:.4*(xs[1]-xs[0])/C,family:w.fam==='fast'?3:2};
  });
  restored=solveHybrid({...base,fanRecovery:true});control=solveHybrid({...base,fanRecovery:false});
},40000);
describe('Восстановление регулярных простых волн',()=>{
  it('распознаёт известные непрерывные автомодельные кривые обоих семейств',()=>{
    expect(known).toHaveLength(2);
    for(const p of known){
      const q=prepareRecoveredWaves(m,p.xs,p.U,p.dt,C,flux);
      expect(q.waves).toHaveLength(1);
      const w=q.waves[0];
      expect(w.profile.family).toBe(p.family);expect(w.profile.centered).toBeDefined();
      expect(w.fitResidual).toBeLessThan(.002);
      expect(w.cellResidual).toBeLessThan(.002);
      expect(w.integralResidual).toBeLessThan(.001);
      expect(w.transportResidual).toBeLessThan(2e-4);
      expect(w.energyResidual).toBeLessThan(2e-4);
      expect(w.last-w.first+1).toBeGreaterThan(20);
      const original=p.U.slice();
      for(let j=w.first;j<=w.last;j++){
        const a=p.xs[j],b=p.xs[j+1],dt=p.dt;
        const Q0=simpleIntegral(w.profile,0,a,b)!,Q1=simpleIntegral(w.profile,dt,a,b)!;
        const k=j-w.first;
        const err=Math.hypot(...Q1.map((v,i)=>v-Q0[i]+dt*(w.fluxes[k+1][i]-w.fluxes[k][i])));
        expect(err).toBeLessThan(2e-11);
        expect(simpleWaveAt(w.profile,dt,(a+b)/2)).not.toBeNull();
      }
      expect(p.U).toEqual(original); // fitting never mutates conservative input
    }
  });
  it('отклоняет сжатие, смешение семейств, нуль и скачок',()=>{
    const p=known[0],n=p.xs.length-1;
    const reverse=Float64Array.from(Array.from({length:n},(_,j)=>Array.from(p.U.slice(4*(n-j-1),4*(n-j)))).flat());
    expect(prepareRecoveredWaves(m,p.xs,reverse,p.dt,C,flux).waves).toHaveLength(0);
    const mixed=p.U.slice();for(let j=0;j<n;j++)mixed[4*j+2]+=.0003*Math.sin(2*j);
    expect(prepareRecoveredWaves(m,p.xs,mixed,p.dt,C,flux).waves).toHaveLength(0);
    expect(prepareRecoveredWaves(m,p.xs,new Float64Array(4*n),p.dt,C,flux).waves).toHaveLength(0);
    const jump=Float64Array.from(Array.from({length:n},(_,j)=>Array.from(p.U.slice(j<n/2?0:4*(n-1),j<n/2?4:4*n))).flat());
    expect(prepareRecoveredWaves(m,p.xs,jump,p.dt,C,flux).waves).toHaveLength(0);
    expect(prepareRecoveredWaves(m,p.xs,p.U,p.dt,C,flux,()=>true).waves).toHaveLength(0);
  });
  it('не требует общей вершины для обобщённой простой волны',()=>{
    const p=known[0],n=p.xs.length-1;
    // Retain the same integral curve but deform monotonic spatial coordinates.
    const a=p.xs[0],L=p.xs[n]-a;
    const xs=Float64Array.from(p.xs,x=>{const u=(x-a)/L;return a+L*(.35*u+.65*u*u);});
    const r=prepareRecoveredWaves(m,xs,p.U,.1*(xs[1]-xs[0])/C,C,flux);
    expect(r.waves.length).toBeGreaterThan(0);
    expect(r.waves.every(w=>!w.profile.centered)).toBe(true);
  });
  it('после реального взаимодействия восстанавливает волну, сохраняет балансы и фронты',()=>{
    const r=restored,c=control,rc=r.recoveryChecks!;
    expect(r.failure).toBeUndefined();expect(c.failure).toBeUndefined();
    expect(r.tEnd).toBeCloseTo(d.tEnd,12);
    expect(r.analytic?.interactionType).toBe('shock-fan');
    expect(rc.accepted).toBeGreaterThan(10);
    expect(rc.families[3]).toBe(rc.accepted);expect(rc.recoveredCellUpdates).toBeGreaterThan(100);
    expect(rc.maxFitResidual).toBeLessThan(.012);expect(rc.maxCellResidual).toBeLessThan(.015);
    expect(rc.maxIntegralResidual).toBeLessThan(.008);expect(rc.maxTransportResidual).toBeLessThan(2e-4);
    expect(rc.maxEnergyResidual).toBeLessThan(2e-4);
    expect(r.windowChecks!.cellUpdates).toBeLessThan(c.windowChecks!.cellUpdates);
    expect(Math.abs(r.kinematicError)).toBeLessThan(1e-8);expect(Math.abs(r.shearKinematicError)).toBeLessThan(1e-8);
    expect(r.work).toBeCloseTo(c.work,11);
    const e=(r:HybridResult)=>Math.abs(r.work-r.energyGain-r.shockDissipation)/Math.abs(r.work);
    expect(e(r)).toBeLessThan(.01);expect(e(r)).toBeLessThan(e(c)*1.1);
    const a=r.frames.at(-1)!,b=c.frames.at(-1)!;
    expect(a.fronts.length).toBe(b.fronts.length);
    expect(r.untracked).toBe(c.untracked);
    for(let i=0;i<a.fronts.length;i++)expect(Math.abs(a.fronts[i].x-b.fronts[i].x)).toBeLessThan(.002);
    for(let i=0;i<100;i++){
      const x=i*.003,A=hybridStateAt(a,d.F0,x),B=hybridStateAt(b,d.F0,x);
      expect(Math.hypot(A.F[0]-B.F[0],A.F[1]-B.F[1],A.v[0]-B.v[0],A.v[1]-B.v[1])).toBeLessThan(5e-4);
    }
    const g=calculationRegions(r)!;
    expect(g.recovered.length).toBe(rc.accepted);
    // A failed reconstruction in a later step really resumes numerical
    // propagation instead of keeping an obsolete analytic patch alive.
    const history=r.dynamicWindows!;
    const stop=history.findIndex((s,i)=>i>0&&!!history[i-1].recovered?.length&&!s.recovered?.length);
    expect(stop).toBeGreaterThan(0);
    const old=history[stop-1].recovered![0],now=history[stop],t=(now.t0+now.t1)/2;
    expect(regionAt(g,t,(old.start+old.end)/2)).toBe('numeric');
    expect(frontPositions(g,g.end).length).toBe(a.fronts.length);
    for(const p of g.recovered){
      const t=(p.t0+p.t1)/2,x=(p.start+p.end)/2;
      expect(regionAt(g,t,x)).toBe('recovered');
      expect(regionSlice(g,t).some(q=>q.kind==='recovered'&&q.x0<=x&&q.x1>=x)).toBe(true);
    }
    const report=JSON.parse(serializeCase(caseReport({method:'semianalytic',problem:{...base,fanRecovery:true},materialInput:d.material},r,0)));
    expect(report.diagnostics.recoveryChecks.accepted).toBe(rc.accepted);
    expect(report.diagnostics.dynamicWindows.some((s:{recovered?:unknown[]})=>s.recovered?.length)).toBe(true);
  });
});
