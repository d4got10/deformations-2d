/** Reproduce the stage 9/10 diagnostics: node --experimental-strip-types scripts/ale-topology-study.ts */
import {solveHybrid,type HybridProblem} from '../src/core/hybrid.ts';
import {RESEARCH_DEMO,TOPOLOGY_DEMO} from '../src/core/presets.ts';
import {normalize} from '../src/core/material.ts';
const d=RESEARCH_DEMO;
const base:HybridProblem={material:normalize(d.material),F0:d.F0,pulses:d.pulses,tEnd:d.tEnd,length:1,
  frames:601,cellsPerL:d.cellsPerL,fanStep:d.fanStep,semianalytic:true,interactionMode:'characteristic'};
const cases:{name:string;problem:HybridProblem}[]=[
  {name:'staircase_ui',problem:{...base,interactionMode:'dynamic'}},
  {name:'ale_ui',problem:base},
  {name:'shock_capture',problem:{...base,frames:61,tEnd:.23}},
  {name:'topology',problem:{...base,frames:61,tEnd:TOPOLOGY_DEMO.tEnd,pulses:TOPOLOGY_DEMO.pulses}},
  {name:'topology_control',problem:{...base,frames:61,tEnd:TOPOLOGY_DEMO.tEnd,pulses:TOPOLOGY_DEMO.pulses,disableTopology:true}},
  {name:'topology_ui',problem:{...base,tEnd:TOPOLOGY_DEMO.tEnd,pulses:TOPOLOGY_DEMO.pulses}},
];
const results=cases.map(({name,problem})=>{
  const r=solveHybrid(problem);
  return {name,problem,tEnd:r.tEnd,N:r.N,steps:r.steps,failure:r.failure?.reason??null,
    untracked:r.untracked,fronts:r.frames.at(-1)?.fronts.length,work:r.work,energyGain:r.energyGain,
    shockDissipation:r.shockDissipation,relativeEnergyResidual:Math.abs(r.work-r.energyGain-r.shockDissipation)/Math.max(1e-30,Math.abs(r.work)),
    kinematicError:r.kinematicError,shearKinematicError:r.shearKinematicError,
    windowChecks:r.windowChecks,movingChecks:r.movingChecks,topologyChecks:r.topologyChecks,
    finalWindow:r.interactionWindow?{start:r.interactionWindow.start,end:r.interactionWindow.end}:undefined};
});
console.log(JSON.stringify({description:'Stage 9 ALE cuts, stage 10 sparse constant-gap topology; cell updates are not wall clock timings.',results},null,2));
