/** Run from app with node scripts/wave-continuation-study.ts. */
import { readFileSync, writeFileSync } from 'node:fs';
import { normalize } from '../src/core/material.ts';
import { traction } from '../src/core/material1d.ts';
import { materialSpeedBound } from '../src/core/interactionWindow.ts';
import { CONTINUATION_DEMO as demo, RESEARCH_DEMO } from '../src/core/presets.ts';
import { analyticAverage, analyticNodes, analyticPosition, planAnalytic, type WaveState } from '../src/core/semianalytic.ts';
import { prepareRecoveredWaves } from '../src/core/simpleWaveRecovery.ts';
import { advanceProfile, type Lifetime } from '../src/core/waveContinuation.ts';
import { solveHybrid, type HybridProblem, type HybridResult } from '../src/core/hybrid.ts';
import { SOLVER_REVISION } from '../src/core/caseReport.ts';

const destination = new URL('../../docs/semianalytic-stages/results/',import.meta.url);
const material=normalize(demo.material), bound=materialSpeedBound(material);
const flux=(w:WaveState):WaveState=>{
  const stress=traction(material,[w[0],0,w[1]]);
  return [-w[2],-w[3],-stress[0],-stress[2]];
};
const born=.17, plan=planAnalytic({...RESEARCH_DEMO,material},1);
const initial=analyticNodes(plan,born,1);

const fanStudies=plan.diagnostics.waves.filter(w=>w.kind==='fan').flatMap(w=>{
  const lo=analyticPosition(w,w.lo,born), hi=analyticPosition(w,w.hi,born);
  const sampling=[{n:12,cfl:.35},{n:24,cfl:.35},{n:48,cfl:.35},{n:24,cfl:.175},{n:24,cfl:.7}];
  return sampling.map(({n,cfl})=>{
    const xs=Float64Array.from({length:n+1},(_,i)=>lo+(.02+.96*i/n)*(hi-lo));
    const sample=(time:number)=>{
      const nodes=time===born?initial:analyticNodes(plan,time,1);
      return Float64Array.from(Array.from({length:n},(_,i)=>analyticAverage(nodes,xs[i],xs[i+1])).flat());
    };
    const mesh={xs,U:sample(born),n,passive:false};
    const baseDt=cfl*(xs[1]-xs[0])/bound;
    const atAge=.12*(xs[n]-xs[0])/bound;
    const [fit]=prepareRecoveredWaves(material,xs,mesh.U,baseDt,bound,flux).waves;
    if(!fit) throw Error('Не восстановлен эталон '+w.fam);
    const life:Lifetime={id:'reference',family:fit.profile.family,born,end:born,steps:0,cells:0,reason:'',maxCorrection:0,
      maxEnergyResidual:0,maxTraceResidual:0,maxConservationResidual:0};
    const track={patch:{...fit},life};
    const history=[];
    let t=born;
    for(let i=0;i<4*n;i++){
      const dt=Math.min(baseDt,t<born+atAge-1e-14?born+atAge-t:baseDt);
      if(t+dt>=plan.diagnostics.until) {life.reason='interaction';break;}
      const step=advanceProfile(material,mesh,track,t,dt,bound,flux,()=>false);
      if(typeof step==='string'){life.reason=step;break;}
      const reference=sample(t+dt);
      let error=0;
      for(let j=step.first;j<=step.last;j++){
        const off=4*(j-step.first);
        error+=(xs[j+1]-xs[j])*Math.hypot(...step.means.subarray(off,off+4).map((v,k)=>v-reference[4*j+k]));
      }
      mesh.U.set(reference); mesh.U.set(step.means,4*step.first);
      Object.assign(track.patch,step.patch);
      life.steps++; t+=dt;
      history.push({age:t-born,meanError:error/(step.patch.end-step.patch.start),first:step.first,last:step.last,
        conservation:step.patch.continuation!.conservationResidual,energy:step.patch.energyResidual});
    }
    const comparison=history.find(p=>Math.abs(p.age-atAge)<1e-13);
    if(!comparison) throw Error('Сравниваемый возраст не достигнут '+w.fam+' '+n+' '+life.reason);
    return {family:w.fam,n,cfl,atAge,errorAtAge:comparison.meanError,reason:life.reason,history};
  });
});

const known=fanStudies.filter(p=>p.cfl===.35).map(({cfl,...result})=>result);
const temporal=fanStudies.filter(p=>p.n===24).map(p=>({
  family:p.family,cfl:p.cfl,age:p.atAge,meanError:p.errorAtAge,steps:p.history.length,exit:p.reason,
  maxConservation:Math.max(...p.history.map(q=>q.conservation)),maxEnergy:Math.max(...p.history.map(q=>q.energy)),
}));
writeFileSync(new URL('wave-continuation-timestep.json',destination),JSON.stringify(temporal,null,2)+'\n');

function energyResidual(r:HybridResult){return (r.work-r.energyGain-r.shockDissipation)/r.work;}
function describe(r:HybridResult){
  const lifetimes=r.waveLifetimes??[];
  return {time:r.tEnd,failure:r.failure?.reason??null,steps:r.steps,lifetimes,energyResidual:energyResidual(r),
    kin:r.kinematicError,shear:r.shearKinematicError,fronts:r.frames.at(-1)!.fronts,
    numericUpdates:r.windowChecks?.cellUpdates,analyticUpdates:r.recoveryChecks?.recoveredCellUpdates??0,
    areas:(r.dynamicWindows??[]).flatMap(s=>(s.recovered??[]).filter(p=>p.continuation).map(p=>({
      t0:s.t0,t1:s.t1,x0:p.start,x1:p.end,id:p.continuation!.id,step:p.continuation!.step,
    })))};
}
const base:HybridProblem={...demo,material,length:1,frames:601,semianalytic:true,interactionMode:'characteristic',fanRecovery:true};
const demoRuns=[400,800].map(cellsPerL=>{
  const plain=solveHybrid({...base,cellsPerL,fanRecovery:false});
  const persistent=solveHybrid({...base,cellsPerL,fanContinuation:true});
  const refit=solveHybrid({...base,cellsPerL,fanContinuation:false});
  if([plain,persistent,refit].some(r=>r.failure||r.tEnd!==base.tEnd)) throw Error('Неполный демонстрационный расчёт');
  return {cellsPerL,plain:describe(plain),persistent:describe(persistent),refit:describe(refit)};
});
const {problem:twoPulse}=JSON.parse(readFileSync(new URL('two-pulse-stop-case.json',destination),'utf8'));
const controls=JSON.parse(readFileSync(new URL('two-pulse-verification.json',destination),'utf8')).semianalytic;
const twoPulses=[400,800].map((cellsPerL,i)=>{
  const long=solveHybrid({...twoPulse,cellsPerL,fanRecovery:true,fanContinuation:true});
  const control=controls[i], lifetimes=long.waveLifetimes??[];
  const summary={time:long.tEnd,failure:long.failure?.reason??null,cellsPerL,steps:long.steps,
    energyResidual:energyResidual(long),controlTime:control.end,controlEnergyResidual:control.relativeEnergyResidual,
    kin:long.kinematicError,shear:long.shearKinematicError,
    lives:lifetimes.length,longest:lifetimes.reduce<Lifetime|null>((a,b)=>!a||b.end-b.born>a.end-a.born?b:a,null),
    fronts:long.frames.at(-1)?.fronts,controlFronts:control.finalFronts,analyticUpdates:long.recoveryChecks?.recoveredCellUpdates,
    events:long.log.filter(e=>e.type==='restructure'||e.type==='collision').map(e=>({t:e.t,x:e.x,type:e.type,reason:e.reason})),
    maxConservation:lifetimes.reduce((v,l)=>Math.max(v,l.maxConservationResidual),0)};
  console.error('Два импульса',cellsPerL,summary.time,summary.failure,summary.energyResidual);
  return summary;
});
writeFileSync(new URL('wave-continuation.json',destination),JSON.stringify({
  revision:SOLVER_REVISION,demoInput:base,known,demoRuns,twoPulses,
})+'\n');
console.log(JSON.stringify({known:known.map(k=>[k.family,k.n,k.errorAtAge,k.history.length,k.reason]),
  demo:demoRuns.map(q=>[q.cellsPerL,q.persistent.lifetimes.length,q.persistent.energyResidual]),twoPulses}));
