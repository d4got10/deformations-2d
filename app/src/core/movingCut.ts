/**
 * One accepted ALE trajectory segment. The midpoint characteristic is
 * integrated in the exterior solution, never by extrapolating numerical
 * data beyond the proven causal envelope.
 */
import type { WaveState } from './semianalytic.ts';

export interface CutMotion {x0:number;x1:number;speed:number;residual:number;family:0|3}
export function characteristicCut(x:number,t:number,dt:number,family:0|3,
  speedAt:(x:number,t:number,family:0|3)=>number|null,bound:number,
  admissible:(x0:number,x1:number)=>boolean):CutMotion|null{
  const sign=family===0?-1:1;
  const valid=(v:number|null):v is number=>v!==null&&Number.isFinite(v)&&v*sign>0&&Math.abs(v)<=bound*(1+1e-8);
  const begin=speedAt(x,t,family);
  if(!valid(begin)||!(dt>0))return null;
  // Fixed point for implicit midpoint; the stored straight segment uses
  // exactly the same average velocity as the swept-volume flux.
  let v=begin;
  for(let i=0;i<8;i++){
    const next=speedAt(x+dt*v/2,t+dt/2,family);
    if(!valid(next))return null;
    if(Math.abs(next-v)<=1e-10*Math.max(1,Math.abs(next))){v=next;break;}
    v=next;
  }
  const end=x+dt*v,mid=speedAt((x+end)/2,t+dt/2,family);
  if(!valid(mid)||!admissible(x,end))return null;
  const residual=Math.abs(v-mid);
  if(residual>1e-8*Math.max(1,Math.abs(v)))return null;
  // No silently accepted switch through a singular endpoint.
  if(!valid(speedAt(end,t+dt,family)))return null;
  return {x0:x,x1:end,speed:(end-x)/dt,residual,family};
}
/** Time-averaged ALE flux along the same linear path used for the cell geometry. */
export function movingFlux(dt:number,x0:number,x1:number,
  trace:(x:number,u:number)=>WaveState,flux:(w:WaveState)=>WaveState):WaveState{
  const v=(x1-x0)/dt,q:WaveState=[0,0,0,0];
  for(const [u,weight] of [[.5-Math.sqrt(3/5)/2,5/18],[.5,4/9],[.5+Math.sqrt(3/5)/2,5/18]]){
    const w=trace(x0+u*(x1-x0),u),f=flux(w);
    for(let k=0;k<4;k++)q[k]+=weight*(f[k]-v*w[k]);
  }
  return q;
}
