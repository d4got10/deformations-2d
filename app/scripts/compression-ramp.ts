/** Smooth boundary loading on one right-going fast integral curve. The prescribed
 * characteristic speed is C¹ at both ends of the ramp. No initial jump is supplied. */
import { normalize } from '../src/core/material.ts';
import { MATERIAL_2 } from '../src/core/presets.ts';
import { curveStep, simpleModes } from '../src/core/simpleWaveRecovery.ts';
import { planeSpectrum } from '../src/core/specialStates.ts';
import { scanShockBirth } from '../src/core/shockBirth.ts';
import type { WaveState } from '../src/core/semianalytic.ts';

export function compressionRamp() {
  const material=normalize(MATERIAL_2), duration=.017, initial:WaveState=[.001,.001,0,0];
  const axis=simpleModes(material,initial)![3].r;
  let w=initial;
  const table:{speed:number;w:WaveState}[]=[];
  for(let i=0;i<=2048;i++){
    const speed=planeSpectrum(material,w[0],w[1]).speeds![3];
    if(i && speed<=table[i-1].speed) throw Error('Non-monotone fast curve');
    table.push({speed,w});
    if(i<2048) w=curveStep(material,w,axis,3,-.0008/2048)!;
  }
  const first=table[0].speed, last=table.at(-1)!.speed;
  const A=(last+first)/2,B=(last-first)/2;
  const speed=(b:number)=>A-B*Math.cos(Math.PI*Math.max(0,Math.min(1,b/duration)));
  const state=(c:number):WaveState=>{
    let lo=0,hi=table.length-1;
    while(hi-lo>1){const mid=(lo+hi)>>1;if(table[mid].speed<c)lo=mid;else hi=mid;}
    const q=(c-table[lo].speed)/(table[hi].speed-table[lo].speed);
    return table[lo].w.map((v,k)=>v+q*(table[hi].w[k]-v)) as WaveState;
  };
  // Minimise b+c/c' for x=c(b)(t-b). Rationalized positive root for cos(pi*b/duration).
  const b=duration/Math.PI*Math.acos(4*B/(A+Math.sqrt(A*A+8*B*B)));
  const delay=speed(b)/(B*Math.PI/duration*Math.sin(Math.PI*b/duration));
  const reference={emittedAt:b,time:b+delay,x:speed(b)*delay};
  const motion=(t:number):[number,number]=>{const v=state(speed(t));return [v[2],v[3]];};
  const forecast=(cells:number,expand=false)=>{
    const at=duration, c=(b:number)=>speed(expand?duration-b:b);
    const xs=Float64Array.from({length:cells+1},(_,i)=>i*c(0)*at/cells);
    const U=new Float64Array(4*cells);
    const sample=(x:number)=>{
      let lo=0,hi=at;
      for(let j=0;j<52;j++){
        const mid=(lo+hi)/2;
        if(c(mid)*(at-mid)>x)lo=mid;else hi=mid;
      }
      return state(c((lo+hi)/2));
    };
    // Two-point Gauss averages of the continuous physical state in each volume.
    for(let i=0;i<cells;i++){
      const mid=(xs[i]+xs[i+1])/2,offset=(xs[i+1]-xs[i])/Math.sqrt(12);
      const l=sample(mid-offset),r=sample(mid+offset);
      U.set(l.map((v,k)=>(v+r[k])/2),4*i);
    }
    const scan=scanShockBirth(material,xs,U);
    const prediction=scan.crossing;
    return {cells,candidate:!!scan.candidate,compressionPairs:scan.compressionPairs,
      time:prediction && at+prediction.delay,x:prediction?.x,family:prediction?.family};
  };
  return {material,initial,duration,first,last,reference,motion,forecast,final:w};
}
