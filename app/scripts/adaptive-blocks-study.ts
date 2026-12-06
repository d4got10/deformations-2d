import {readFileSync,writeFileSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {solveHybrid,hybridStateAt,type HybridProblem,type HybridResult} from '../src/core/hybrid.ts';
import {normalize} from '../src/core/material.ts';
import {traction} from '../src/core/material1d.ts';
import {ADAPTIVE_BLOCKS_DEMO,TOPOLOGY_DEMO} from '../src/core/presets.ts';
import {SOLVER_REVISION} from '../src/core/caseReport.ts';

const dir=new URL('../../docs/semianalytic-stages/results/',import.meta.url);
const base:HybridProblem={...ADAPTIVE_BLOCKS_DEMO,material:normalize(ADAPTIVE_BLOCKS_DEMO.material),semianalytic:true,
  interactionMode:'characteristic',fanRecovery:true,fanContinuation:true,frames:601,length:1,tEnd:.35};
const topology:HybridProblem={...base,...TOPOLOGY_DEMO,material:base.material,fanRecovery:false,fanContinuation:false};
const long:HybridProblem=JSON.parse(readFileSync(new URL('two-pulse-stop-case.json',dir),'utf8')).problem;
function solve(p:HybridProblem){
  const start=performance.now(),r=solveHybrid(p),ms=performance.now()-start;
  if(r.failure || Math.abs(r.tEnd-p.tEnd)>1e-10)throw Error(JSON.stringify(r.failure??r.tEnd));
  const lives=r.waveLifetimes??[];
  const summary={ms,steps:r.steps,t:r.tEnd,profiles:lives.length,longest:lives.reduce((v,l)=>Math.max(v,l.end-l.born),0),
    analyticUpdates:r.recoveryChecks?.recoveredCellUpdates??0,numericUpdates:r.windowChecks?.cellUpdates,
    maxConservation:lives.reduce((v,l)=>Math.max(v,l.maxConservationResidual),0),mesh:r.meshStorage,
    clocks:r.componentClocks,join:r.joinedGrid,assemblyFallback:r.multiAttempt?.failure,splitMerge:r.topologyChecks?.events,fronts:r.frames.at(-1)!.fronts,
    captures:r.windowChecks?.capturedFronts,energy:(r.work-r.energyGain-r.shockDissipation)/r.work,
    kinematics:[r.kinematicError,r.shearKinematicError],gcl:r.movingChecks?.maxGCLResidual,
    remap:r.windowChecks?.maxRemapResidual,events:r.log.filter(e=>e.type==='collision').map(e=>({t:e.t,x:e.x}))};
  console.error('n',p.cellsPerL,'T',p.tEnd,'adaptive',p.adaptiveBlocks,'ms',ms.toFixed(0),'energy',summary.energy);
  return {r,summary};
}
function compare(a:HybridResult,b:HybridResult,p:HybridProblem){
  let stateL1=0,peakComponentDiff=0,tractionL1=0;
  for(let j=0;j<2048;j++){
    const x=(j+.5)*a.xView/2048;
    const v=[a,b].map(r=>hybridStateAt(r.frames.at(-1)!,p.F0,x));
    const d=Math.hypot(...v[0].F.map((q,k)=>q-v[1].F[k]),...v[0].v.map((q,k)=>q-v[1].v[k]));
    const stress=v.map(w=>traction(p.material,[w.F[0],0,w.F[1]]));
    tractionL1+=Math.hypot(stress[0][0]-stress[1][0],stress[0][2]-stress[1][2])*a.xView/2048;
    stateL1+=d*a.xView/2048;peakComponentDiff=Math.max(peakComponentDiff,d);
  }
  return {stateL1,tractionL1,maxStateDistance:peakComponentDiff};
}
function map(r:HybridResult){
  return r.dynamicWindows!.flatMap(s=>(s.recovered??[]).map(w=>[s.t0,s.t1,w.start,w.end,w.continuation!.id,w.startAtEnd??w.start,w.endAtEnd??w.end]));
}
const benchCases:Record<string,HybridProblem>={wave:base,disjoint:{...topology,tEnd:.19},topology};
if(process.argv[2]==='--sample'){
  const p=benchCases[process.argv[3]],adaptiveBlocks=process.argv[4]==='on';
  const {summary}=solve({...p,adaptiveBlocks});
  console.log(JSON.stringify({ms:summary.ms,maxRSSKiB:process.resourceUsage().maxRSS,meshBytes:summary.mesh?.peakBytes,
    steps:summary.steps,join:summary.join}));
}else if(process.argv.includes('--bench')){
  const samples=[];
  for(const name of Object.keys(benchCases))for(let repeat=0;repeat<3;repeat++){
    for(const mode of (repeat%2?['on','off']:['off','on'])){
      const data=execFileSync(process.execPath,[fileURLToPath(import.meta.url),'--sample',name,mode],{encoding:'utf8',stdio:['ignore','pipe','inherit']});
      samples.push({name,repeat,mode,...JSON.parse(data)});
    }
  }
  writeFileSync(new URL('adaptive-blocks-cost.json',dir),JSON.stringify({node:process.version,platform:process.platform,samples},null,2)+'\n');
}else if(process.argv.includes('--long')){
  const runs=[];
  for(const cellsPerL of [400,800]){
    const p={...long,cellsPerL,fanRecovery:true,fanContinuation:true,adaptiveBlocks:true};
    runs.push({input:p,...solve(p).summary});
    writeFileSync(new URL('adaptive-blocks-long.json',dir),JSON.stringify({revision:SOLVER_REVISION,runs})+'\n');
  }
}else{
  const cases=[];
  for(const [name,p] of [['wave',base],['disjoint',{...topology,tEnd:.19}],['topology',topology]] as const){
    const a=solve({...p,adaptiveBlocks:false}),b=solve({...p,adaptiveBlocks:true});
    cases.push({name,input:p,original:a.summary,adaptive:b.summary,difference:compare(a.r,b.r,p)});
    if(name==='wave')writeFileSync(new URL('adaptive-blocks-map.json',dir),JSON.stringify({columns:['t0','t1','x0','x1','id','x0End','x1End'],
      original:map(a.r),adaptive:map(b.r)})+'\n');
  }
  const controls=['fixed','dynamic','characteristic'].map(method=>{
    const input:HybridProblem={...topology,interactionMode:method as HybridProblem['interactionMode'],adaptiveBlocks:false};
    return {input,...solve(input).summary};
  });
  writeFileSync(new URL('adaptive-blocks.json',dir),JSON.stringify({revision:SOLVER_REVISION,cases,controls},null,2)+'\n');
}
