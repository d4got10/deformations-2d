/** Reproduce stage 11: node --experimental-strip-types scripts/simple-recovery-study.ts */
import {solveHybrid,type HybridProblem} from '../src/core/hybrid.ts';
import {FAN_RECOVERY_DEMO as d,RESEARCH_DEMO} from '../src/core/presets.ts';
import {normalize} from '../src/core/material.ts';
import {planAnalytic,analyticNodes,analyticPosition,analyticAverage,type WaveState} from '../src/core/semianalytic.ts';
import {prepareRecoveredWaves} from '../src/core/simpleWaveRecovery.ts';
import {materialSpeedBound} from '../src/core/interactionWindow.ts';
import {traction} from '../src/core/material1d.ts';
const material=normalize(d.material),C=materialSpeedBound(material);
const flux=(w:WaveState):WaveState=>{const T=traction(material,[w[0],0,w[1]]);return [-w[2],-w[3],-T[0],-T[2]];};
const base:HybridProblem={material,F0:d.F0,pulses:d.pulses,tEnd:d.tEnd,length:1,frames:601,cellsPerL:d.cellsPerL,
  fanStep:d.fanStep,semianalytic:true,interactionMode:'characteristic'};
const cases:{name:string;problem:HybridProblem}[]=[
  {name:'control_ui',problem:{...base,fanRecovery:false}},
  {name:'recovered_ui',problem:{...base,fanRecovery:true}},
  {name:'dense_fan_fan',problem:{...base,F0:RESEARCH_DEMO.F0,pulses:RESEARCH_DEMO.pulses,tEnd:.23,frames:61,fanRecovery:true}}
];
const results=cases.map(({name,problem})=>{
  const r=solveHybrid(problem),steps=r.dynamicWindows??[],history=steps.filter(s=>s.recovered?.length).map(s=>({t0:s.t0,t1:s.t1,patches:s.recovered!.map(p=>({
    start:p.start,end:p.end,family:p.profile.family,centered:p.profile.centered??null,
    fitResidual:p.fitResidual,cellResidual:p.cellResidual,integralResidual:p.integralResidual,transportResidual:p.transportResidual,energyResidual:p.energyResidual
  }))}));
  return {name,problem,tEnd:r.tEnd,N:r.N,steps:r.steps,failure:r.failure?.reason??null,fronts:r.frames.at(-1)?.fronts.length,
    untracked:r.untracked,work:r.work,energyGain:r.energyGain,shockDissipation:r.shockDissipation,
    relativeEnergyResidual:Math.abs(r.work-r.energyGain-r.shockDissipation)/Math.max(1e-30,Math.abs(r.work)),
    kinematicError:r.kinematicError,shearKinematicError:r.shearKinematicError,
    cellUpdates:r.windowChecks?.cellUpdates,constantCellUpdates:r.topologyChecks?.skippedCellUpdates,
    recoveryChecks:r.recoveryChecks,recoveryHistory:history};
});
const t=.17,plan=planAnalytic({...RESEARCH_DEMO,material},1),nodes=analyticNodes(plan,t,1);
const known=plan.diagnostics.waves.filter(w=>w.kind==='fan').flatMap(w=>{
  const a=analyticPosition(w,w.lo,t),b=analyticPosition(w,w.hi,t);
  return [6,12,30].map(n=>{
    const xs=Float64Array.from({length:n+1},(_,j)=>a+.02*(b-a)+j*.96*(b-a)/n);
    const U=Float64Array.from(Array.from({length:n},(_,j)=>analyticAverage(nodes,xs[j],xs[j+1])).flat());
    const r=prepareRecoveredWaves(material,xs,U,.4*(xs[1]-xs[0])/C,C,flux);
    return {family:w.fam,n,accepted:r.waves.length,diagnostics:r.waves.map(({fluxes,profile,...q})=>({...q,centered:profile.centered}))};
  });
});
console.log(JSON.stringify({description:'Stage 11: recovered generalized simple waves; diagnostics count patches per accepted time step, not distinct waves.',known,results},null,2));
