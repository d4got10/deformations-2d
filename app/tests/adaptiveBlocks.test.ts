import {describe,expect,it} from 'vitest';
import {packProfileMeans,unpackProfileMeans} from '../src/core/profileStorage.ts';
import {plateauFaces} from '../src/core/constantGaps.ts';
import {solveHybrid,hybridStateAt} from '../src/core/hybrid.ts';
import {CONTINUATION_DEMO,TOPOLOGY_DEMO} from '../src/core/presets.ts';
import {normalize} from '../src/core/material.ts';
import {timeFlux, simpleIntegral, type SimpleProfile} from '../src/core/simpleWaveRecovery.ts';
import {calculationRegions,recoveredBounds,regionAt} from '../src/core/calculationRegions.ts';

const material=normalize(CONTINUATION_DEMO.material);
describe('Характеристические границы и локальные сетки',()=>{
  it('вычисляет один ALE-поток при обоих направлениях движения и нулевом относительном переносе',()=>{
    for(const speed of [-1.2,1.2]){
      const p:SimpleProfile={family:speed>0?3:0,speedSpan:0,nodes:[{x:0,lambda:speed,w:[1,2,3,4]},{x:1,lambda:speed,w:[2,3,4,5]}]};
      const f=timeFlux(p,.2,.4,w=>w.map(v=>speed*v) as typeof w,0,.4+.2*speed)!;
      expect(Math.hypot(...f)).toBeLessThan(3e-15);
      const q0=simpleIntegral(p,0,.2,.6)!,q1=simpleIntegral(p,.2,.2+.2*speed,.6+.2*speed)!;
      expect(Math.hypot(...q0.map((v,k)=>v-q1[k]))).toBeLessThan(2e-15);
      const n=40,xs=Float64Array.from({length:n+1},(_,i)=>i/n);
      const U=Float64Array.from(Array.from({length:n},(_,i)=>simpleIntegral(p,0,xs[i],xs[i+1])!.map(v=>v/(xs[i+1]-xs[i]))).flat());
      U[27]+=.00002;U[0]=-0;
      const packed=packProfileMeans(xs,U,[{start:.1,end:.43,age:0,profile:p},{start:.6,end:.975,age:0,profile:p}])!;
      expect(packed.runs).toHaveLength(2);
      expect(packed.bytes).toBeLessThan(U.byteLength);
      expect(new Uint8Array(unpackProfileMeans(xs,packed).buffer)).toEqual(new Uint8Array(U.buffer));
    }
  });
  it('разворачивает плато до прихода возмущения и сохраняет защитные ячейки с обеих сторон',()=>{
    const xs=Float64Array.from({length:31},(_,i)=>i),U=new Float64Array(120);
    const faces=plateauFaces(xs,U,1,1,29)!;
    expect(faces).toEqual([1,2,3,27,28,29]);
    U[4*12]=1;
    const disturbed=plateauFaces(xs,U,1,1,29)!;
    for(let j=9;j<=16;j++)expect(disturbed).toContain(j);
  });
  it('согласует независимые часы двух причинных областей и сохраняет физические фронты',()=>{
    const p={...TOPOLOGY_DEMO,material,length:1,tEnd:.19,frames:61,semianalytic:true,interactionMode:'characteristic' as const};
    const sparse=solveHybrid({...p,adaptiveBlocks:true}),dense=solveHybrid(p);
    expect(sparse.failure).toBeUndefined();expect(sparse.multiAttempt?.failure).toBeUndefined();
    expect(sparse.componentClocks).toHaveLength(2);
    expect(sparse.componentClocks![0].steps).not.toBe(sparse.componentClocks![1].steps);
    expect(sparse.componentClocks!.every(c=>Math.abs(c.to-p.tEnd)<1e-12)).toBe(true);
    expect(sparse.meshStorage!.peakBytes).toBeLessThan(dense.meshStorage!.peakBytes);
    expect(sparse.movingChecks!.maxGCLResidual).toBeLessThan(1e-12);
    expect(sparse.frames.at(-1)!.fronts.length).toBe(dense.frames.at(-1)!.fronts.length);
    expect(sparse.dynamicWindows!.every(s=>s.component!==undefined)).toBe(true);
    expect(Math.max(Math.abs(sparse.kinematicError),Math.abs(sparse.shearKinematicError))).toBeLessThan(2e-8);
    const w=sparse.componentWindows!,mid=(w[0].window.end+w[1].window.start)/2;
    const q=hybridStateAt(sparse.frames.at(-1)!,p.F0,mid),control=hybridStateAt(dense.frames.at(-1)!,p.F0,mid);
    expect(Math.hypot(...q.F.map((v,k)=>v-control.F[k]),...q.v.map((v,k)=>v-control.v[k]))).toBeLessThan(1e-7);
  },60000);
  it('соединяет две отдельно рассчитанные сетки и продолжает решение после синхронизации',()=>{
    const p={...TOPOLOGY_DEMO,material,length:1,frames:601,semianalytic:true,interactionMode:'characteristic' as const};
    const r=solveHybrid({...p,adaptiveBlocks:true}),control=solveHybrid(p),join=r.joinedGrid!;
    expect(r.failure).toBeUndefined();expect(r.multiAttempt?.failure).toBeUndefined();
    expect(join.components).toBe(2);expect(join.time).toBeLessThan(r.tEnd);expect(r.tEnd).toBe(p.tEnd);
    expect(join.residual).toBeLessThan(1e-16);
    expect(r.componentClocks!.every(c=>c.to===join.time)).toBe(true);
    expect(r.dynamicWindows!.filter(s=>s.component===undefined)[0].t0).toBe(join.time);
    expect(r.frames.every((f,j)=>!j||f.t>r.frames[j-1].t)).toBe(true);
    expect(r.topologyChecks!.events.at(-1)?.after).toBe(1);
    expect(r.frames.at(-1)!.fronts).toHaveLength(control.frames.at(-1)!.fronts.length);
    expect(Math.abs(r.kinematicError)).toBeLessThan(2e-8);expect(Math.abs(r.shearKinematicError)).toBeLessThan(2e-8);
    expect(Math.abs((r.work-r.energyGain-r.shockDissipation)/r.work)).toBeLessThan(.015);
    const clock=r.componentClocks![0],map=calculationRegions(r)!;
    expect(map.numericPatches.some(q=>q.t1<=clock.to && q.component===0)).toBe(true);
    expect(map.numericPatches.some(q=>q.t0>=clock.to && q.component===undefined)).toBe(true);
  },90000);
  it('сопровождает один профиль через несколько прежних перезахватов и отображает принятую геометрию',()=>{
    const p={...CONTINUATION_DEMO,material,length:1,tEnd:.35,frames:601,semianalytic:true,
      interactionMode:'characteristic' as const,fanRecovery:true,fanContinuation:true};
    const a=solveHybrid(p),b=solveHybrid({...p,adaptiveBlocks:true});
    expect(b.failure).toBeUndefined();expect(b.tEnd).toBe(p.tEnd);
    const longest=(r:typeof a)=>Math.max(...r.waveLifetimes!.map(w=>w.end-w.born));
    expect(longest(b)).toBeGreaterThan(3*longest(a));
    expect(b.waveLifetimes!.length).toBeLessThan(a.waveLifetimes!.length);
    expect(b.meshStorage!.packedCellSteps).toBeGreaterThan(0);
    expect(b.meshStorage!.maxSavedBytes).toBeGreaterThan(0);
    const g=calculationRegions(b)!,patch=g.recovered.find(q=>Math.abs(q.startAtEnd!-q.start)>1e-8)!;
    const t=(patch.t0+patch.t1)/2,[l,r]=recoveredBounds(patch,t);
    expect(regionAt(g,t,(l+r)/2)).toBe('recovered');
    expect(regionAt(g,t,l-1e-9)).toBe('numeric');
    expect(regionAt(g,t,r+1e-9)).toBe('numeric');
    expect(Math.max(...b.waveLifetimes!.map(l=>l.maxConservationResidual))).toBeLessThan(1e-16);
    expect(Math.abs((b.work-b.energyGain-b.shockDissipation)/b.work)).toBeLessThan(.015);
  },60000);
});
