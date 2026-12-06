import type { Material } from './material.ts';
import { energy1d } from './material1d.ts';
import type { WaveState } from './semianalytic.ts';
import { energyIntegral, prepareRecoveredWaves, simpleIntegral, timeFlux,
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
  bound: number, flux: Flux, blocked: (j: number) => boolean): ContinuedStep | string {
  const { xs, U, n } = mesh;
  const { patch, life } = track, profile = patch.profile, nodes = profile.nodes;
  const age = t-life.born, horizon = age+dt;
  if (!(dt>0 && bound>0 && age>=0) || nodes.length<2) return 'time';
  const a = nodes[0], b = nodes[nodes.length-1];
  for (let i=0; i<nodes.length; i++) {
    const q=nodes[i], prev=nodes[i-1];
    if (Math.abs(q.lambda)>bound || (prev && !(q.x+horizon*q.lambda>prev.x+horizon*prev.lambda))) return 'characteristic';
  }
  // At both outermost sampled points any unmodelled family may enter at +/-bound.
  const left = Math.max(patch.start,a.x+bound*horizon);
  const right = Math.min(patch.end,b.x-bound*horizon);
  let first=1, last=n-2;
  while (first<=last && xs[first]<left-1e-14) first++;
  while (last>=first && xs[last+1]>right+1e-14) last--;
  if (first>last) return 'causal-boundary';
  for (let j=first-1; j<=last+1; j++) if (blocked(j)) return 'neighbour';
  const lo=xs[first], hi=xs[last+1], width=hi-lo;
  const amplitude=distance(a.w,b.w);
  if (!(width>0 && amplitude>0)) return 'amplitude';
  const scaleE=amplitude*Math.max(amplitude,...[a,b].map(q=>Math.hypot(...q.w)),1e-6);
  const q0 = simpleIntegral(profile,age,lo,hi), q1 = simpleIntegral(profile,horizon,lo,hi);
  const fl = timeFlux(profile,dt,lo,flux,age), fr = timeFlux(profile,dt,hi,flux,age);
  if (!q0 || !q1 || !fl || !fr) return 'trace';
  const balance = q1.map((v,k)=>v-q0[k]+dt*(fr[k]-fl[k]));
  const transportResidual = Math.hypot(...balance)/(width*amplitude);
  if (!(transportResidual<=2e-4)) return 'balance';
  const means=new Float64Array(4*(last-first+1)), target=zero(), provisional=zero();
  let traceResidual=0, cellResidual=0, oldEnergy=0;
  for (let j=first; j<=last; j++) {
    const dx=xs[j+1]-xs[j], w=Array.from(U.subarray(4*j,4*j+4)) as WaveState;
    const old=simpleIntegral(profile,age,xs[j],xs[j+1]), next=simpleIntegral(profile,horizon,xs[j],xs[j+1]);
    if (!old || !next || !(dx>0)) return 'trace';
    const error=Math.hypot(...old.map((v,k)=>v/dx-w[k]))/amplitude;
    cellResidual=Math.max(cellResidual,error);
    if (j===first || j===last) traceResidual=Math.max(traceResidual,error);
    oldEnergy+=dx*energy(material,w);
    // Preserve the local defect of the initial fit (or of a conservative remap).
    // Redistributing it between cells would introduce a jump at acquisition.
    for (let k=0;k<4;k++) {
      target[k]+=dx*w[k];
      const value=w[k]+(next[k]-old[k])/dx;
      means[4*(j-first)+k]=value;
      provisional[k]+=dx*value;
    }
  }
  // Independent neighbouring means at each edge guard against incompatible data
  // after a mesh change. Never extrapolate a trace beyond the sampled profile.
  for (const j of [first-1,last+1]) {
    const mean=simpleIntegral(profile,age,xs[j],xs[j+1]);
    if (!mean) continue;
    const dx=xs[j+1]-xs[j];
    traceResidual=Math.max(traceResidual,Math.hypot(...mean.map((v,k)=>v/dx-U[4*j+k]))/amplitude);
  }
  if (!(traceResidual<=.05 && cellResidual<=.02)) return 'trace';
  for (let k=0;k<4;k++) target[k]+=dt*(fl[k]-fr[k]);
  const shift=target.map((v,k)=>(v-provisional[k])/width);
  const correction=Math.hypot(...shift)/amplitude;
  if (!(correction<=.008)) return 'correction';
  const total=zero(); let newEnergy=0;
  for (let j=first;j<=last;j++) {
    const offset=4*(j-first), dx=xs[j+1]-xs[j];
    for(let k=0;k<4;k++) { means[offset+k]+=shift[k]; total[k]+=dx*means[offset+k]; }
    newEnergy+=dx*energy(material,Array.from(means.subarray(offset,offset+4)) as WaveState);
  }
  const conservationResidual=distance(total,target);
  if (!(conservationResidual<=1e-11*width*Math.max(amplitude,Math.hypot(...a.w),Math.hypot(...b.w)))) return 'conservation';
  const ef: Flux = w => { const f=flux(w); return [f[2]*w[2]+f[3]*w[3],0,0,0]; };
  const el=timeFlux(profile,dt,lo,ef,age), er=timeFlux(profile,dt,hi,ef,age);
  const e0=energyIntegral(material,profile,age,lo,hi), e1=energyIntegral(material,profile,horizon,lo,hi);
  if (!el || !er || e0===null || e1===null) return 'energy';
  const flow=dt*(er[0]-el[0]);
  const energyResidual=Math.abs(e1-e0+flow)/(width*scaleE);
  const projectedEnergyResidual=Math.abs(newEnergy-oldEnergy+flow)/(width*scaleE);
  if (!(energyResidual<=2e-4 && projectedEnergyResidual<=.002)) return 'energy';
  return {first,last,means,leftFlux:fl,rightFlux:fr,patch:{
    start:lo,end:hi,profile,fitResidual:patch.fitResidual,cellResidual,integralResidual:correction,transportResidual,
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
  constructor(prefix='wave') { this.prefix=prefix; }

  advance(material: Material, regions: Mesh[], t: number, dt: number, bound: number, flux: Flux,
    blocked:(i:number,j:number)=>boolean) {
    const waves: ContinuedStep[][]=regions.map(()=>[]);
    if (!(dt>1e-15)) return {waves,candidates:0};
    const next: Track[]=[];
    const occupied=regions.map(r=>new Uint8Array(r.n));
    let candidates=0;
    const attempt=(track:Track,i:number) => {
      const step=advanceProfile(material,regions[i],track,t,dt,bound,flux,j=>blocked(i,j)||!!occupied[i][j]);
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
