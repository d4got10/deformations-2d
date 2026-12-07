// Run from app with Node 24+. All errors compare conservative averages at the same time.
import assert from 'node:assert/strict';
import {gzipSync} from 'node:zlib';
import {SOLVER_REVISION} from '../src/core/caseReport.ts';
import {readFileSync, writeFileSync} from 'node:fs';
import {normalize} from '../src/core/material.ts';
import {simulate} from '../src/core/fv1d.ts';
import {trackFronts, type State} from '../src/core/fronts.ts';
import {solveHybrid, type HybridProblem} from '../src/core/hybrid.ts';
import {solveBimodular} from '../src/core/bimodular1d.ts';
import {analyticAverage, type SpatialNode, type WaveState} from '../src/core/semianalytic.ts';

type Field = WaveState;
type Method = 'fv' | 'fronts' | 'hybrid' | 'characteristics' | 'semianalytic';
type Problem = HybridProblem & {length:number};
type Case = {id:string; problem:Problem; exact?:SpatialNode[]};
const directory = new URL('../../docs/semianalytic-stages/results/', import.meta.url);
const saved = JSON.parse(readFileSync(new URL('difficult-case.json',directory),'utf8'));
const asField = (w:State):Field => [...w.F,...w.v];
const levels = [100,200,400];
const light = {material:normalize({lambda:2,mu:1,nu:0,alpha:0,beta:0}),F0:[0,0,0],
  length:1,tEnd:.32,frames:61,pulses:[{start:0,duration:.12,d:.002,h:.001}]} satisfies Problem;

function constantPieces(xs:number[], states:Field[], L:number):SpatialNode[] {
  assert(xs.length+1===states.length && xs.every((v,i)=>v>=0 && v<=L && (i===0 || v>=xs[i-1]-1e-13)));
  const out:SpatialNode[]=[{x:0,w:states[0]}];
  xs.forEach((x,i)=>out.push({x,w:states[i]},{x,w:states[i+1]}));
  out.push({x:L,w:states.at(-1)!});
  return out;
}

function exactPieces(p:Problem, edges:number[], state:(x:number)=>Field) {
  const xs = [...new Set(edges.filter(x=>x>0 && x<p.length))].sort((a,b)=>a-b);
  return constantPieces(xs,[...xs,p.length].map((x,i)=>state(((xs[i-1]??0)+x)/2)),p.length);
}
function cases():Case[] {
  const pulse=light.pulses[0], shearSpeed=Math.sqrt(light.material.mu);
  const active=(x:number,c:number)=>light.tEnd-x/c>=0 && light.tEnd-x/c<pulse.duration;
  const linear=exactPieces(light,[1,shearSpeed].flatMap(c=>[c*light.tEnd,c*(light.tEnd-pulse.duration)]),x=>{
    const v=active(x,1)?pulse.d:0, w=active(x,shearSpeed)?pulse.h:0;
    return [-v,-w/shearSpeed,v,w];
  });
  const material=normalize({lambda:19.8,mu:26.9,nu:15.3,alpha:0,beta:0});
  const c1=Math.sqrt(73.6e9/7600), ts=[0,.2,.5,.75,.9], u=[0,-3,0,4,0];
  const times=ts.slice(0,-1),velocities=times.map((t,i)=>(u[i+1]-u[i])/(ts[i+1]-t)/c1);
  const p:Problem={material,F0:[0,0,0],frames:61,length:3.2,tEnd:2.5,
    pulses:times.map((start,i)=>({start,duration:(times[i+1]??3)-start,d:velocities[i]}))};
  const ex=solveBimodular({a:Math.sqrt(1+2*material.nu),b:Math.sqrt(1-2*material.nu),times,velocities,tEnd:p.tEnd});
  const axial=exactPieces(p,ex.fronts.map(f=>f.x0+f.G*(p.tEnd-f.t0)),x=>{
    const s=ex.stateAt(x,p.tEnd); return [s.e,0,s.v,0];
  });
  return [{id:'hooke',problem:light,exact:linear},{id:'uniaxial-2022-Ia',problem:p,exact:axial},
    {id:'two-pulses',problem:saved.input.problem}];
}
function bin(nodes:SpatialNode[], p:Problem):Field[] {
  const n=Math.round(p.length*100);
  return Array.from({length:n},(_,i)=>analyticAverage(nodes,p.length*i/n,p.length*(i+1)/n));
}
function error(a:Field[], b:Field[], L:number) {
  assert(a.length===b.length && a.every(w=>w.every(Number.isFinite)));
  return [0,1,2,3].map(k=>L/a.length*a.reduce((sum,row,i)=>sum+Math.abs(row[k]-b[i][k]),0));
}
function crossing(v:Field[], threshold:number, dx:number) {
  // Outermost threshold crossing of the longitudinal velocity, linearly
  // interpolated between measurement-bin centres for all five methods.
  let position:number|null=null;
  for(let i=0;i+1<v.length;i++){
    const l=v[i][2],r=v[i+1][2];
    if(Math.sign(threshold)*(l-threshold)>=0 && Math.sign(threshold)*(r-threshold)<0)
      position=dx*(i+.5+(threshold-l)/(r-l));
  }
  return position;
}
function fv(p:Problem, cells:number,cfl:number) {
  const N=Math.round(p.length*cells), r=simulate({...p,N,cfl});
  const end=r.frames.at(-1)!, bins=Math.round(p.length*100),ratio=N/bins;
  assert(Number.isInteger(ratio) && end.U.every(Number.isFinite));
  const means=Array.from({length:bins},(_,i)=>[0,2,3,5].map(k=>{
    let sum=0;for(let j=0;j<ratio;j++)sum+=end.U[k*N+i*ratio+j];
    return sum/ratio;
  }) as Field);
  return {end:end.t,means,work:r.work,energy:r.energyGain,diss:0,kin:[r.kinematicError,r.shearKinematicError],
    steps:r.steps,fronts:null,flags:[] as string[]};
}
function calculate(p:Problem,method:Method,cells:number, cfl:number,fanStep:number) {
  if(method==='fv')return fv(p,cells,cfl);
  if(method==='fronts'){
    const r=trackFronts({...p,xMax:p.length,fanStep}),end=r.frames.at(-1)!;
    return {end:end.t,means:bin(constantPieces(end.xs,end.states.map(asField),p.length),p),work:r.work,energy:r.energyGain,diss:r.dissipation,
      kin:[r.kinematicError,r.shearKinematicError],steps:null,fronts:end.xs.filter((_,i)=>end.fan[i]<0),
      flags:r.warnings,coarsened:!!r.coarsened,linearPasses:r.linearPasses,absorbed:r.absorbed,events:r.events};
  }
  const r=solveHybrid({...p,semianalytic:method==='semianalytic',smoothMethod:method==='hybrid'?'fv':'characteristics',
    cellsPerL:cells,cfl,fanStep});
  const end=r.frames.at(-1)!;
  const nodes=Array.from(end.xs,(x,i)=>({x,w:[end.W[4*i]+p.F0[0],end.W[4*i+1]+p.F0[2],end.W[4*i+2],end.W[4*i+3]] as Field}));
  return {end:end.t,means:bin(nodes,p),work:r.work,energy:r.energyGain,diss:r.shockDissipation,
    kin:[r.kinematicError,r.shearKinematicError],steps:r.steps,fronts:end.fronts.filter(f=>f.kind==='shock').map(f=>f.x),
    flags:r.warnings, failure:r.failure&&{t:r.failure.t,x:r.failure.x,reason:r.failure.reason},
    checks:r.frontChecks,events:r.events,untracked:r.untracked};
}
function study(c:Case) {
  const p=c.problem, dx=.01, coarse=c.exact?null:fv(p,800,.4),fine=c.exact?null:fv(p,1600,.4);
  if(fine && coarse)assert(Math.abs(fine.end-p.tEnd)<1e-12 && Math.abs(coarse.end-p.tEnd)<1e-12);
  const reference=c.exact?bin(c.exact,p):fine!.means;
  const peak=reference.map(w=>w[2]).reduce((a,b)=>Math.abs(a)>Math.abs(b)?a:b);
  const threshold=peak/2,refX=crossing(reference,threshold,dx);
  assert(refX!==null);
  const rows=[];
  for(const method of ['fv','fronts','hybrid','characteristics','semianalytic'] as const){
    const configs=method==='fronts'?levels.map(n=>({cells:0,cfl:0,fanStep:.00025*100/n})):
      [...levels.map(cells=>({cells,cfl:.4,fanStep:.00025})),...[.2,.1].map(cfl=>({cells:100,cfl,fanStep:.00025}))];
    for(const cfg of configs){
      const {means,...measure}=calculate(p,method,cfg.cells,cfg.cfl,cfg.fanStep);
      const complete=Math.abs(measure.end-p.tEnd)<1e-12 && !('failure' in measure && measure.failure);
      const pos=complete?crossing(means,threshold,dx):null;
      if(!Number.isFinite(measure.end) || ![measure.work,measure.energy,measure.diss,...measure.kin].every(Number.isFinite))
        throw Error('Nonfinite diagnostics in '+c.id+' / '+method);
      rows.push({method,cells:method==='fronts'?null:cfg.cells,cfl:method==='fronts'?null:cfg.cfl,
        fanStep:method==='fv'?null:cfg.fanStep,...measure,complete,means:complete?means:null,
        l1:complete?error(means,reference,p.length):null,xHalf:pos,xError:pos===null?null:Math.abs(pos-refX),
        relativeEnergyResidual:measure.work ? (measure.work-measure.energy-measure.diss)/Math.abs(measure.work):null});
      console.log(c.id,method,cfg.cells,cfg.cfl,cfg.fanStep,measure.end,measure.fronts?.length,measure.flags.length);
    }
  }
  return {id:c.id,solverRevision:SOLVER_REVISION,node:process.version,fieldOrder:['p','s','v1','v3'],problem:p,dx,referenceType:c.exact?'exact':'finite-volume 1600/L',reference,referenceEdges:c.exact?.filter((q,i,a)=>i>0&&q.x===a[i-1].x).map(q=>q.x),
    referenceDifference:coarse&&error(coarse.means,reference,p.length),threshold,refX,rows};
}

const all=cases(), id=process.argv[2], selected=id?all.filter(c=>c.id===id):all;
assert(selected.length);
for(const c of selected){
  const result=study(c);
  writeFileSync(new URL('method-study-'+c.id+'.json.gz',directory),gzipSync(JSON.stringify(result)+'\n'));
}
