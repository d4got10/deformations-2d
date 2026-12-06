/** Run from app: node scripts/fan-interaction-study.ts > ../docs/semianalytic-stages/results/fan-interaction.json */
import {readFileSync} from 'node:fs';
import {traction} from '../src/core/material1d.ts';
import {analyticAverage,analyticRH,planAnalytic,type SpatialNode,type WaveState} from '../src/core/semianalytic.ts';
import {buildFanInteraction,fanInteractionNodes} from '../src/core/fanInteraction.ts';
import {simulate} from '../src/core/fv1d.ts';
import {solveHybrid,type HybridProblem} from '../src/core/hybrid.ts';

const input=new URL('../../docs/semianalytic-stages/results/fan-interaction-case.json',import.meta.url);
const {problem}:{problem:HybridProblem}=JSON.parse(readFileSync(input,'utf8'));
const material=problem.material;
const plan=planAnalytic(problem,1);
const refinements=[16,32,64,128].map(resolution=>{
  const patch=buildFanInteraction(plan,material,problem.pulses,1,problem.tEnd,{resolution});
  if(!patch.checks.steps)throw Error(patch.checks.reason);
  return {resolution,checks:patch.checks,nodes:fanInteractionNodes(patch,plan.initial,patch.checks.end,1)};
});
const fine=refinements.at(-1)!,normal=refinements[1],T=fine.checks.end;
const x=fine.checks.x,radius=fine.checks.bound*(T-fine.checks.start);
function norms(errors:number[][],dx:number){
  const l1=[0,0,0,0],linf=[0,0,0,0];
  for(const e of errors)for(let k=0;k<4;k++){
    l1[k]+=Math.abs(e[k])*dx;linf[k]=Math.max(linf[k],Math.abs(e[k]));
  }
  return {l1,linf};
}
function comparison(nodes:SpatialNode[]){
  const dx=2*radius/512,errors=Array.from({length:512},(_,i)=>{
    const a=x-radius+i*dx,b=a+dx,u=analyticAverage(nodes,a,b),v=analyticAverage(fine.nodes,a,b);
    return u.map((q,k)=>q-v[k]);
  });
  return norms(errors,dx);
}
function flux(w:WaveState){
  const t=traction(material,[w[0],0,w[1]]);return [-w[2],-w[3],-t[0],-t[2]];
}
const globalBalance=analyticAverage(normal.nodes,0,1).map((q,k)=>q-plan.initial[k]);
const right=flux(plan.initial);
for(let i=0;i<plan.launches.length;i++){
  const l=plan.launches[i],dt=(plan.launches[i+1]?.t??T)-l.t,left=flux(l.after);
  globalBalance.forEach((_,k)=>globalBalance[k]+=dt*(right[k]-left[k]));
}
const finiteVolume=[400,800,1600].map(N=>{
  const ref=simulate({...problem,tEnd:T,N,frames:2}),frame=ref.frames.at(-1)!;
  const errors=Array.from({length:N},(_,i)=>{
    const w=analyticAverage(normal.nodes,i/N,(i+1)/N);
    return [0,2,3,5].map((channel,k)=>w[k]-frame.U[channel*N+i]);
  });
  const local=errors.filter((_,i)=>(i+.5)/N>=x-radius&&(i+.5)/N<=x+radius);
  return {cellsPerL:N,actualTime:frame.t,wholeDomain:norms(errors,1/N),cellsWithCentersInCone:local.length,
    nearInteraction:norms(local,1/N),steps:ref.steps};
});
const conditioning=[1,4.5,10,100].map(conditionLimit=>{
  const patch=buildFanInteraction(plan,material,problem.pulses,1,problem.tEnd,{conditionLimit});
  return {conditionLimit,acceptedSteps:patch.checks.steps,end:patch.checks.end,reason:patch.checks.reason};
});
const endToEnd=[false,true].map(meshlessFans=>{
  const r=solveHybrid({...problem,meshlessFans});
  if(r.failure||r.tEnd!==problem.tEnd)throw Error(r.failure?.reason??'Неполный расчёт');
  return {meshlessFans,tEnd:r.tEnd,finalFronts:r.frames.at(-1)!.fronts,gridSteps:r.steps,
    cellUpdates:r.windowChecks?.cellUpdates,meshless:r.meshless,kinematicError:r.kinematicError,
    shearKinematicError:r.shearKinematicError,relativeEnergyResidual:(r.work-r.shockDissipation-r.energyGain)/r.work,
    trackedJumpChecks:r.frontChecks};
});
const shocks=plan.diagnostics.waves.filter(w=>w.kind==='shock').map(w=>({family:w.fam,
  speed:w.lo,rh:analyticRH(material,w),dissipation:w.dissipation}));
console.log(JSON.stringify({stage:12,problem,comparisonTime:T,cone:[x-radius,x+radius],fields:['p','s','v1/c1','v3/c1'],
  definition:'L1 = integral of absolute differences of cell means; Linf = maximum absolute cell-mean difference per component.',
  refinement:refinements.map(({resolution,checks,nodes})=>({resolution,checks,versus128:comparison(nodes)})),
  fullDomainBalanceAtHandoff:globalBalance,physicalShocksBeforeHandoff:shocks,
  finiteVolume,conditioning,endToEnd},null,2));
