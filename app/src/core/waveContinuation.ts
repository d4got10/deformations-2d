import type { Material } from './material.ts';
import { energy1d } from './material1d.ts';
import type { WaveState } from './semianalytic.ts';
import { advectedFace, energyIntegral, prepareRecoveredWaves, simpleIntegral, timeFlux,
  type PreparedWave, type RecoveredWavePatch } from './simpleWaveRecovery.ts';

type Flux = (w: WaveState) => WaveState;
export interface Lifetime {
  id: string; born: number; end: number; family: number; steps: number; cells: number;
  reason: string; maxTraceResidual: number; maxConservationResidual: number;
  maxEnergyResidual: number; maxCorrection: number;
}
interface Track { patch: RecoveredWavePatch; life: Lifetime }
interface Mesh { xs: Float64Array; U: Float64Array; n: number; passive: boolean }
export interface ContinuedStep {
  first: number; last: number; means: Float64Array; leftFlux: WaveState; rightFlux: WaveState;
  patch: RecoveredWavePatch;
}
export type RecoveryStep = PreparedWave | ContinuedStep;
const zero = (): WaveState => [0,0,0,0];
const distance = (a: WaveState, b: WaveState) => Math.hypot(...a.map((v,k) => v-b[k]));
const energy = (m: Material, w: WaveState) => energy1d(m,[w[0],0,w[1]]) + (w[2]**2+w[3]**2)/2;

/** Evolve the immutable fitted profile from its original coordinates. Only its two
 * boundary fluxes couple to the surrounding solver. Cell means are a conservative
 * projection for output, remeshing and immediate return to the numerical method. */
export function advanceProfile(material: Material, mesh: Mesh, track: Track, t: number, dt: number,
  bound: number, flux: Flux, blocked: (j: number) => boolean, followFamily=false): ContinuedStep | string {
  const { xs, U, n } = mesh;
  const { patch, life } = track, profile = patch.profile, nodes = profile.nodes;
  const age = t-life.born, horizon = age+dt;
  if (!(dt>0 && bound>0 && age>=0) || nodes.length<2) return 'time';
  const a = nodes[0], b = nodes[nodes.length-1];
  for (let i=0; i<nodes.length; i++) {
    const q=nodes[i], prev=nodes[i-1];
    if (Math.abs(q.lambda)>bound || (prev && !(q.x+horizon*q.lambda>prev.x+horizon*prev.lambda))) return 'characteristic';
  }
  // Compare against fresh numerical data in the entire one-step incoming cone.
  // Both end times must lie inside the immutable characteristic chart.
  const guard = bound*dt;
  const chartLeft = a.x + age*a.lambda, chartRight = b.x + age*b.lambda;
  const edgeLeft = Math.max(chartLeft+guard, a.x+horizon*a.lambda);
  const edgeRight = Math.min(chartRight-guard, b.x+horizon*b.lambda);
  const left = followFamily ? edgeLeft : Math.max(patch.start,a.x+bound*horizon);
  const right = followFamily ? edgeRight : Math.min(patch.end,b.x-bound*horizon);
  let first=1, last=n-2;
  while (first<=last && xs[first]<left-1e-14) first++;
  while (last>=first && xs[last+1]>right+1e-14) last--;
  // A moving face is shared with a numerical neighbour. Keep at least 60%
  // of either adjacent cell, also when a second profile approaches it.
  const move=(j:number)=>{
    const x=xs[j],next=advectedFace(profile,age,dt,x);
    return Math.abs(next-x)<=.4*Math.min(x-xs[j-1],xs[j+1]-x) ? next : x;
  };
  if (followFamily) {
    // Require complete measured guard cells, including their averages, in the
    // original chart. Near a tracked front also retain the full cone width.
    while (first<=last && (xs[first-1]<chartLeft-1e-14 || xs[first]-xs[0]<guard)) first++;
    while (last>=first && (xs[last+2]>chartRight+1e-14 || xs[n]-xs[last+1]<guard)) last--;
    // Trim the chart until every full cell intersecting the backward cone
    // of the swept edge is available at the start of this step.
    const leftCovered=(j:number)=>{
      const limit=move(j)-guard;
      if(limit<xs[0])return false;
      let i=j-1;while(i>0 && xs[i]>limit)i--;
      return xs[i]>=chartLeft-1e-14;
    };
    const rightCovered=(j:number)=>{
      const limit=move(j)+guard;
      if(limit>xs[n])return false;
      let i=j+1;while(i<n && xs[i]<limit)i++;
      return xs[i]<=chartRight+1e-14;
    };
    while(first<=last && !leftCovered(first))first++;
    while(last>=first && !rightCovered(last+1))last--;
  }
  if (followFamily && life.steps && patch.startAtEnd!==undefined && patch.endAtEnd!==undefined) {
    // Prefer the two accepted material labels whenever the new grid still
    // contains those faces and the incoming guard covers them.
    for(let j=first;j<=last;j++)if(Math.abs(xs[j]-patch.startAtEnd)<1e-14){first=j;break;}
    for(let j=last;j>=first;j--)if(Math.abs(xs[j+1]-patch.endAtEnd)<1e-14){last=j;break;}
  }
  if (first>last) return 'causal-boundary';
  for (let j=first-1; j<=last+1; j++) if (blocked(j)) return 'neighbour';
  const lo=xs[first], hi=xs[last+1], width=hi-lo;
  const lo1=followFamily?move(first):lo, hi1=followFamily?move(last+1):hi;
  const endFace=(j:number)=>j===first?lo1:j===last+1?hi1:xs[j];
  const nextWidth=hi1-lo1;
  if(!(nextWidth>0) || (followFamily &&
     (lo1-guard<xs[0] || hi1+guard>xs[n])))return 'causal-boundary';
  const amplitude=distance(a.w,b.w);
  if (!(width>0 && amplitude>0)) return 'amplitude';
  const scaleE=amplitude*Math.max(amplitude,...[a,b].map(q=>Math.hypot(...q.w)),1e-6);
  const q0 = simpleIntegral(profile,age,lo,hi), q1 = simpleIntegral(profile,horizon,lo1,hi1);
  const fl = timeFlux(profile,dt,lo,flux,age,lo1), fr = timeFlux(profile,dt,hi,flux,age,hi1);
  if (!q0 || !q1 || !fl || !fr) return 'trace';
  const balance = q1.map((v,k)=>v-q0[k]+dt*(fr[k]-fl[k]));
  const transportResidual = Math.hypot(...balance)/(width*amplitude);
  if (!(transportResidual<=2e-4)) return 'balance';
  const means=new Float64Array(4*(last-first+1)), target=zero(), provisional=zero();
  let traceResidual=0, cellResidual=0, oldEnergy=0;
  for (let j=first; j<=last; j++) {
    const dx=xs[j+1]-xs[j], w=Array.from(U.subarray(4*j,4*j+4)) as WaveState;
    const old=simpleIntegral(profile,age,xs[j],xs[j+1]), next=simpleIntegral(profile,horizon,endFace(j),endFace(j+1));
    const dx1=endFace(j+1)-endFace(j);
    if (!old || !next || !(dx>0 && dx1>0)) return 'trace';
    const error=Math.hypot(...old.map((v,k)=>v/dx-w[k]))/amplitude;
    cellResidual=Math.max(cellResidual,error);
    if (j===first || j===last) traceResidual=Math.max(traceResidual,error);
    oldEnergy+=dx*energy(material,w);
    // Preserve the local defect of the initial fit (or of a conservative remap).
    // Redistributing it between cells would introduce a jump at acquisition.
    for (let k=0;k<4;k++) {
      target[k]+=dx*w[k];
      const value=followFamily?(dx*w[k]+(next[k]-old[k]))/dx1:w[k]+(next[k]-old[k])/dx;
      means[4*(j-first)+k]=value;
      provisional[k]+=dx1*value;
    }
  }
  // Independent neighbouring means at each edge guard against incompatible data
  // after a mesh change. Never extrapolate a trace beyond the sampled profile.
  const guards=[first-1,last+1];
  if(followFamily){
    for(let j=first-2;j>=0 && xs[j+1]>lo1-guard;j--)guards.push(j);
    for(let j=last+2;j<n && xs[j]<hi1+guard;j++)guards.push(j);
  }
  for (const j of guards) {
    if(followFamily && blocked(j))return 'neighbour';
    const mean=simpleIntegral(profile,age,xs[j],xs[j+1]);
    if (!mean) {
      if(followFamily)return 'trace';
      continue;
    }
    const dx=xs[j+1]-xs[j];
    traceResidual=Math.max(traceResidual,Math.hypot(...mean.map((v,k)=>v/dx-U[4*j+k]))/amplitude);
  }
  if (!(traceResidual<=.05 && cellResidual<=.02)) return 'trace';
  for (let k=0;k<4;k++) target[k]+=dt*(fl[k]-fr[k]);
  const shift=target.map((v,k)=>(v-provisional[k])/nextWidth);
  const correction=Math.hypot(...shift)/amplitude;
  if (!(correction<=.008)) return 'correction';
  const total=zero(); let newEnergy=0;
  for (let j=first;j<=last;j++) {
    const offset=4*(j-first), dx=endFace(j+1)-endFace(j);
    for(let k=0;k<4;k++) { means[offset+k]+=shift[k]; total[k]+=dx*means[offset+k]; }
    newEnergy+=dx*energy(material,Array.from(means.subarray(offset,offset+4)) as WaveState);
  }
  const conservationResidual=distance(total,target);
  if (!(conservationResidual<=1e-11*width*Math.max(amplitude,Math.hypot(...a.w),Math.hypot(...b.w)))) return 'conservation';
  const ef: Flux = w => { const f=flux(w); return [f[2]*w[2]+f[3]*w[3],0,0,0]; };
  const ed:Flux=w=>[energy(material,w),0,0,0];
  const el=timeFlux(profile,dt,lo,ef,age,lo1,ed), er=timeFlux(profile,dt,hi,ef,age,hi1,ed);
  const e0=energyIntegral(material,profile,age,lo,hi), e1=energyIntegral(material,profile,horizon,lo1,hi1);
  if (!el || !er || e0===null || e1===null) return 'energy';
  const flow=dt*(er[0]-el[0]);
  const energyResidual=Math.abs(e1-e0+flow)/(width*scaleE);
  const projectedEnergyResidual=Math.abs(newEnergy-oldEnergy+flow)/(width*scaleE);
  if (!(energyResidual<=2e-4 && projectedEnergyResidual<=.002)) return 'energy';
  return {first,last,means,leftFlux:fl,rightFlux:fr,patch:{
    start:lo,end:hi,...(followFamily?{startAtEnd:lo1,endAtEnd:hi1}:{}),profile,fitResidual:patch.fitResidual,cellResidual,integralResidual:correction,transportResidual,
    energyResidual:Math.max(energyResidual,projectedEnergyResidual),continuation:{
      id:life.id,born:life.born,step:life.steps+1,traceResidual,conservationResidual,
    },
  }};
}

/** One owner per active profile. A failed check retires its original anchor.
 * Future accepted fits receive a new identity, even at the same location. */
export class WaveContinuation {
  lives: Lifetime[] = [];
  active: Track[] = [];
  prefix: string;
  followFamily: boolean;
  constructor(prefix='wave', followFamily=false) { this.prefix=prefix; this.followFamily=followFamily; }

  advance(material: Material, regions: Mesh[], t: number, dt: number, bound: number, flux: Flux,
    blocked:(i:number,j:number)=>boolean) {
    const waves: ContinuedStep[][]=regions.map(()=>[]);
    if (!(dt>1e-15)) return {waves,candidates:0};
    const next: Track[]=[];
    const occupied=regions.map(r=>new Uint8Array(r.n));
    let candidates=0;
    const attempt=(track:Track,i:number) => {
      const step=advanceProfile(material,regions[i],track,t,dt,bound,flux,j=>blocked(i,j)||!!occupied[i][j],this.followFamily);
      const life=track.life;
      if (typeof step==='string') { life.reason=step; return false; }
      const p=step.patch, checks=p.continuation!;
      for (let j=step.first;j<=step.last;j++) occupied[i][j]=1;
      waves[i].push(step);
      life.steps++; life.cells+=step.last-step.first+1; life.end=t+dt;
      life.maxTraceResidual=Math.max(life.maxTraceResidual,checks.traceResidual);
      life.maxConservationResidual=Math.max(life.maxConservationResidual,checks.conservationResidual);
      life.maxEnergyResidual=Math.max(life.maxEnergyResidual,p.energyResidual);
      life.maxCorrection=Math.max(life.maxCorrection,p.integralResidual);
      next.push({patch:p,life});
      return true;
    };
    for (const track of this.active) {
      const {start,end}=track.patch;
      const i=regions.findIndex(r=>!r.passive && r.xs[0]<=start && r.xs[r.n]>=end);
      if(i<0) track.life.reason='topology';
      else attempt(track,i);
    }
    regions.forEach((r,i)=>{
      if (r.passive) return;
      const unavailable=(j:number)=>blocked(i,j)||!!(occupied[i][j]||occupied[i][j-1]||occupied[i][j+1]);
      const result=prepareRecoveredWaves(material,r.xs,r.U,dt,bound,flux,unavailable);
      candidates+=result.candidates;
      for (const p of result.waves) {
        const life: Lifetime={id:this.prefix+'-'+(this.lives.length+1),family:p.profile.family,born:t,end:t,steps:0,cells:0,
          reason:'last-accepted',maxTraceResidual:0,maxConservationResidual:0,maxEnergyResidual:0,maxCorrection:0};
        if(attempt({patch:p,life},i)) this.lives.push(life);
      }
    });
    this.active=next;
    return {waves,candidates};
  }
}
