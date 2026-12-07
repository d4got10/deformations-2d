import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { readFileSync, writeFileSync } from 'node:fs';
import { compressionRamp } from './compression-ramp.ts';
import { simulate, type SeriesFrame } from '../src/core/fv1d.ts';
import { jumpDiagnostics, planeSpectrum } from '../src/core/specialStates.ts';
import { scanShockBirth } from '../src/core/shockBirth.ts';
import { normalize } from '../src/core/material.ts';
import { MATERIAL_1, MATERIAL_2 } from '../src/core/presets.ts';
import { boundaryProblem, riemannProblem, fitSlowFanShock, type State } from '../src/core/fronts.ts';
import { solveHybrid, type HybridProblem } from '../src/core/hybrid.ts';
import { caseReport, serializeCase } from '../src/core/caseReport.ts';
import type { WaveState } from '../src/core/semianalytic.ts';

const result=(name:string)=>new URL('../../docs/semianalytic-stages/results/'+name,import.meta.url);
const save=(name:string,data:unknown)=>writeFileSync(result(name),JSON.stringify(data,null,2)+'\n');
const ramp=compressionRamp(), length=.52,T=.4;
const resolutions=[32,64,128,256,512];
const forecasts=resolutions.map(n=>ramp.forecast(n));
const rarefactions=resolutions.map(n=>ramp.forecast(n,true));

function finiteVolume(N:number){
  const r=simulate({material:ramp.material,F0:[ramp.initial[0],0,ramp.initial[1]],
    pulses:[],length,N,tEnd:T,frames:81},undefined,ramp.motion);
  const dx=r.dx, xs=Float64Array.from({length:N+1},(_,i)=>i*dx);
  const state=(f:SeriesFrame,i:number):WaveState=>[f.U[i],f.U[2*N+i],f.U[3*N+i],f.U[5*N+i]];
  const scanFrame=(f:SeriesFrame)=>{
    const U=new Float64Array(4*N);
    for(let i=0;i<N;i++)U.set(state(f,i),4*i);
    return scanShockBirth(ramp.material,xs,U);
  };
  const before=r.frames[16], pre=scanFrame(before);
  const fvPrediction=pre.crossing && {observedAt:before.t,time:before.t+pre.crossing.delay,x:pre.crossing.x,
    family:pre.crossing.family,candidate:!!pre.candidate};
  const middle=(ramp.initial[0]+ramp.final[0])/2;
  let integralD=0,prevD=0,prevT=ramp.reference.time,detected=0,maxGradient=0;
  const history=r.frames.filter(f=>f.t>ramp.reference.time).map(f=>{
    let i=Math.max(1,Math.floor(.8*(f.t-ramp.duration)/dx));
    const end=Math.min(N-2,Math.ceil(1.05*f.t/dx));
    while(i<end && !(f.U[i]<=middle && f.U[i+1]>middle))i++;
    if(i===end)throw Error('Mid-level crossing missing');
    const x=dx*(i+.5+(middle-f.U[i])/(f.U[i+1]-f.U[i]));
    const width=Math.max(2,Math.ceil(Math.sqrt(.02/dx)));
    const l=state(f,i-width),right=state(f,i+1+width);
    const dp=right[0]-l[0],ds=right[1]-l[1];
    const G=-((right[2]-l[2])*dp+(right[3]-l[3])*ds)/(dp*dp+ds*ds);
    const jump=jumpDiagnostics(ramp.material,l,right,G);
    if(scanFrame(f).candidate)detected++;
    const gradient=(f.U[i+1]-f.U[i])/dx;
    maxGradient=Math.max(maxGradient,gradient);
    integralD+=(prevD+jump.dissipation)*(f.t-prevT)/2;
    prevD=jump.dissipation;prevT=f.t;
    return {time:f.t,x,gradient,radius:width*dx,left:l,right,...jump};
  });
  const last=history.at(-1)!, earlier=history.at(-9)!;
  const asState=(w:WaveState):State=>({F:[w[0],w[1]],v:[w[2],w[3]]});
  const local=riemannProblem({m:ramp.material,continuousFans:true},asState(last.left),asState(last.right),.000025);
  const wave=local?.RF;
  if (!wave || wave.pieces.length!==1 || wave.pieces[0].kind!=='shock') throw Error('Outgoing fast shock missing');
  const fitted=jumpDiagnostics(ramp.material,toW(wave.behind),last.right,wave.pieces[0].G);
  return {N,dx,fvPrediction,fitted,postShock:last,speedFromMotion:(last.x-earlier.x)/(last.time-earlier.time),
    framesWithSharpCandidate:detected,maxGradient,work:r.work,energyGain:r.energyGain,integralD,
    relativeEnergyResidual:Math.abs(r.work-r.energyGain-integralD)/Math.abs(r.work),
    kinematicError:r.kinematicError,shearKinematicError:r.shearKinematicError};
}
const fv=[400,800,1600,3200].map(finiteVolume);
const m1=normalize(MATERIAL_1),m2=ramp.material;
const spectrum=[m1,m2].flatMap((m,i)=>[[0,0],[-1e-19,0],[1e-19,0],[0,1e-19],[-.001,.002],[.001,.002]].map(([p,s])=>({material:i+1,p,s,...planeSpectrum(m,p,s)})));
function toW(z:State):WaveState{return [...z.F,...z.v];}
const fullInput=JSON.parse(readFileSync(result('two-pulse-stop-case.json'),'utf8'));
const traces=JSON.parse(readFileSync(result('slow-front-traces.json'),'utf8'));
const slow=fitSlowFanShock({m:m2,continuousFans:true},traces.left,traces.right,1,.00025)!;
const fastFixture:State={F:[-.00005,.001],v:[0,0]};
// Boundary release in material 1, after the initial compressive launch.
const compress=boundaryProblem({m:m1,continuousFans:true},fastFixture,.002,.00025)!;
const ahead=compress.slow.behind;
const unload=boundaryProblem({m:m1,continuousFans:true},ahead,0,.00025)!;
function compound(m:typeof m1,w:typeof slow.RS,initial:State,k:2|3){
  const i=w.pieces.findIndex(p=>p.kind==='shock');
  const shock=w.pieces[i],a=i?w.pieces[i-1].behind:initial;
  const fan=i?w.pieces[i-1]:w.pieces[i+1];
  if(!fan?.fanXi)throw Error('Continuous fan missing');
  const q=jumpDiagnostics(m,toW(shock.behind),toW(a),shock.G);
  const sonic=i?q.rightSpectrum:q.leftSpectrum;
  return {order:i?'fan-shock':'shock-fan',family:k,initial,shockLeft:shock.behind,shockRight:a,...q,
    sonicResidual:Math.abs(shock.G-sonic.speeds![k]),fanEdgeResidual:Math.abs(shock.G-fan.fanXi[i?1:0])};
}
const compounds=[compound(m1,unload.fast,ahead,3),compound(m2,slow.RS,slow.RF.behind,2)];
const loads:{name:string;F0:HybridProblem['F0'];d:number;h:number}[]=[
  {name:'sign-change',F0:[.0005,0,0],d:.0015,h:0},
  {name:'shear',F0:[0,0,.001],d:0,h:.0005},
  {name:'oblique',F0:[-.00005,0,.001],d:.001,h:.0005},
];
const launches=[m1,m2].flatMap((material,i)=>loads.map(({name,F0,d,h})=>{
  const problem={material,F0,pulses:[{start:0,duration:.1,d,h}],semianalytic:true,tEnd:.05,length:.1,cellsPerL:400,frames:11};
  const r=solveHybrid(problem);
  if(r.failure || r.tEnd!==problem.tEnd)throw Error('Incomplete launch: '+name);
  return {material:i+1,name,problem,work:r.work,energyGain:r.energyGain,dissipation:r.shockDissipation,
    energyResidual:r.work-r.energyGain-r.shockDissipation,
    waves:r.analytic!.waves.map(w=>({kind:w.kind,family:w.fam,lo:w.lo,hi:w.hi,left:w.left,right:w.right}))};
}));
const degeneracies=[{m:{lambda:-1,mu:1,nu:0,alpha:0,beta:0},p:1,s:0},
  {m:{lambda:3,mu:-1,nu:0,alpha:0,beta:0},p:1,s:0}].map(({m,p,s})=>({material:m,p,s,...planeSpectrum(m,p,s)}));
const prob:HybridProblem={...fullInput.problem,captureShearFan:false};
const begin=performance.now();
const strict=solveHybrid(prob);
const elapsed=performance.now()-begin;
if(!strict.failure)throw Error('Expected strict stop');
assert(strict.failure.rejectedJump && strict.failure.rejectedJump.dissipation < -strict.failure.rejectedJump.dissipationTolerance);
assert(compounds[0].order==='shock-fan' && compounds[1].order==='fan-shock');
assert(compounds.every(q=>q.dissipation>0 && q.rhNorm<1e-11 && q.sonicResidual<2e-8 && q.fanEdgeResidual<2e-8));
assert(rarefactions.every(q=>!q.candidate && !q.compressionPairs));
assert(forecasts.every(q=>!q.candidate && q.family===3));
const finest=fv.at(-1)!;
assert(finest.fvPrediction && Math.abs(finest.fvPrediction.x-ramp.reference.x)<.001);
assert(Math.abs(finest.speedFromMotion-finest.fitted.G)<.001 && finest.relativeEnergyResidual<.01);
assert(fv.every(q=>q.fitted.dissipation>0 && q.fitted.rhNorm<1e-11 &&
  q.fitted.leftSpectrum.speeds![3]>q.fitted.G && q.fitted.rightSpectrum.speeds![3]<q.fitted.G));
const report=caseReport({...fullInput,problem:prob},strict,elapsed);
writeFileSync(result('special-states-stop.json.gz'),gzipSync(serializeCase(report)+'\n'));
save('special-states.json',{ramp:{duration:ramp.duration,initial:ramp.initial,final:ramp.final,
  firstSpeed:ramp.first,lastSpeed:ramp.last,reference:ramp.reference},forecasts,rarefactions,fv,spectrum,degeneracies,launches,compounds,
  strictStop:{t:strict.failure.t,x:strict.failure.x,reason:strict.failure.reason,rejectedJump:strict.failure.rejectedJump}});
console.log(JSON.stringify({forecasts,compounds,reference:ramp.reference,
 fv:fv.map(q=>[q.N,q.postShock.x,q.postShock.dissipation,q.speedFromMotion,q.postShock.G,q.relativeEnergyResidual])}));
