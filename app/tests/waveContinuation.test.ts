import { expect, it } from 'vitest';
import { CONTINUATION_DEMO as demo, RESEARCH_DEMO } from '../src/core/presets.ts';
import { normalize } from '../src/core/material.ts';
import { traction } from '../src/core/material1d.ts';
import { analyticAverage, analyticNodes, analyticPosition, planAnalytic, type WaveState } from '../src/core/semianalytic.ts';
import { materialSpeedBound } from '../src/core/interactionWindow.ts';
import { WaveContinuation, advanceProfile } from '../src/core/waveContinuation.ts';
import { solveHybrid } from '../src/core/hybrid.ts';
import { calculationRegions, recoveredAt } from '../src/core/calculationRegions.ts';

const material=normalize(demo.material), bound=materialSpeedBound(material);
const flux=(w:WaveState):WaveState=>{
  const T=traction(material,[w[0],0,w[1]]); return [-w[2],-w[3],-T[0],-T[2]];
};
it('ведёт оба известных веера по одной кривой и сохраняет четыре интеграла при смене представления',()=>{
  const t=.17, plan=planAnalytic({...RESEARCH_DEMO,material},1);
  const fans=plan.diagnostics.waves.filter(w=>w.kind==='fan');
  expect(fans.map(q=>q.fam).sort()).toEqual(['fast','slow']);
  for (const fan of fans) {
    const x0=analyticPosition(fan,fan.lo,t), x1=analyticPosition(fan,fan.hi,t);
    const n=32,xs=Float64Array.from({length:n+1},(_,i)=>x0+(.02+.96*i/n)*(x1-x0));
    const sample=(time:number)=>{
      const nodes=analyticNodes(plan,time,1);
      return Float64Array.from(Array.from({length:n},(_,i)=>analyticAverage(nodes,xs[i],xs[i+1])).flat());
    };
    const mesh={n,passive:false,xs,U:sample(t)};
    const dt=.3*(xs[1]-xs[0])/bound, owner=new WaveContinuation();
    const first=owner.advance(material,[mesh],t,dt,bound,flux,()=>false).waves[0][0];
    expect(first).toBeDefined();
    const track=owner.active[0], curve=track.patch.profile;
    const moving=advanceProfile(material,mesh,track,t,dt,bound,flux,()=>false,true);
    if(typeof moving==='string')throw Error(moving);
    const disturbed={...mesh,U:mesh.U.slice()};
    disturbed.U[4*(moving.first-1)+2]+=.02;
    expect(advanceProfile(material,disturbed,track,t,dt,bound,flux,()=>false,true)).toBe('trace');
    expect(advanceProfile(material,mesh,track,t,dt,bound,flux,j=>j===moving.last+1,true)).toBe('neighbour');
    let step=first;
    const initialAmplitude=Math.hypot(...curve.nodes[0].w.map((v,k)=>v-curve.nodes.at(-1)!.w[k]));
    for(let i=0;i<9;i++){
      const now=t+i*dt;
      if(i){
        const next=advanceProfile(material,mesh,track,now,dt,bound,flux,()=>false);
        if(typeof next==='string') throw Error(next);
        step=next;
      }
      expect(step.patch.profile).toBe(curve);
      const ref=sample(now+dt);
      const residual=[0,0,0,0];
      let maxError=0;
      for(let j=step.first;j<=step.last;j++){
        const dx=xs[j+1]-xs[j],off=4*(j-step.first);
        for(let k=0;k<4;k++) residual[k]+=dx*(step.means[off+k]-mesh.U[4*j+k]);
        maxError=Math.max(maxError,Math.hypot(...step.means.subarray(off,off+4).map((v,k)=>v-ref[4*j+k])));
      }
      expect(Math.hypot(...residual.map((v,k)=>v+dt*(step.rightFlux[k]-step.leftFlux[k])))).toBeLessThan(1e-17);
      expect(maxError/initialAmplitude).toBeLessThan(.012);
      track.patch=step.patch;
      mesh.U.set(ref); mesh.U.set(step.means,4*step.first);
    }
    const before=mesh.U.slice();
    expect(advanceProfile(material,mesh,track,t+9*dt,dt,bound,flux,()=>true)).toBe('neighbour');
    expect(mesh.U).toEqual(before);
    for(let j=0;j<n;j++) mesh.U[4*j+2]+=.01;
    expect(advanceProfile(material,mesh,track,t+9*dt,dt,bound,flux,()=>false)).toBe('trace');
  }
},40000);

it('показывает реальный срок жизни, фронты и консервативный возврат после взаимодействия',()=>{
  const base={...demo,material,length:1,frames:601,semianalytic:true,interactionMode:'characteristic' as const,fanRecovery:true};
  const r=solveHybrid({...base,fanContinuation:true}), off=solveHybrid({...base,fanContinuation:false});
  expect(off.waveLifetimes).toBeUndefined();
  expect(r.failure).toBeUndefined();
  expect(r.tEnd).toBe(demo.tEnd);
  expect(r.frames.at(-1)!.fronts).toHaveLength(off.frames.at(-1)!.fronts.length);
  for(const [j,f] of r.frames.at(-1)!.fronts.entries()) expect(Math.abs(f.x-off.frames.at(-1)!.fronts[j].x)).toBeLessThan(.0025);
  expect(Math.max(Math.abs(r.kinematicError),Math.abs(r.shearKinematicError))).toBeLessThan(1e-8);
  expect(Math.abs((r.work-r.energyGain-r.shockDissipation)/r.work)).toBeLessThan(.015);
  const life=r.waveLifetimes!.find(q=>q.steps>=5 && q.reason==='causal-boundary')!;
  expect(life).toBeDefined();
  const map=calculationRegions(r)!;
  const slabs=map.recovered.filter(p=>p.continuation?.id===life.id);
  expect(slabs).toHaveLength(life.steps);
  for(const [i,p] of slabs.entries()) {
    expect(p.continuation!.step).toBe(i+1);
    expect(p.continuation!.conservationResidual).toBeLessThan(1e-17);
    expect(p.profile).toBe(slabs[0].profile);
    const x=(p.start+p.end)/2;
    expect(recoveredAt(map,(p.t0+p.t1)/2,x)?.continuation?.id).toBe(life.id);
  }
  expect(slabs.at(-1)!.t1).toBe(life.end);
},60000);
