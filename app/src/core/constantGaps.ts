import type {WaveState} from './semianalytic.ts';
import {recoverConstant} from './analyticRecovery.ts';

/** Finite propagation in a constant plateau: the entire backward cone
 * of every inactive cell fits inside the plateau for this step.
 * Cell means are deliberately NOT replaced; both interfaces use the same
 * physical flux, so the skipped conservative update is identically zero.
 */
export interface ConstantGap {
  first:number;last:number;start:number;end:number;state:WaveState;variation:number;
}
export function constantGaps(xs:Float64Array,U:Float64Array,guard:number):ConstantGap[]{
  const n=xs.length-1,out:ConstantGap[]=[];
  if(n<3||!(guard>=0)||U.length!==4*n)return out;
  const state=(j:number)=>Array.from(U.subarray(4*j,4*j+4)) as WaveState;
  const agrees=(a:WaveState,b:WaveState)=>Math.hypot(...a.map((v,k)=>v-b[k]))<=1e-12*Math.max(1e-6,Math.hypot(...a),Math.hypot(...b));
  for(let i=0;i<n;){
    const s=state(i);let j=i+1;
    while(j<n&&agrees(s,state(j)))j++;
    if(j-i>=3){
      let first=i+1,last=j-2; // At least one active guard cell at each end.
      while(first<=last&&xs[first]-xs[i]<guard+1e-13)first++;
      while(last>=first&&xs[j]-xs[last+1]<guard+1e-13)last--;
      if(first<=last){
        const rec=recoverConstant(xs.slice(i,j+1),U.slice(4*i,4*j),[s,state(j-1)],1e-12);
        if(rec)out.push({first,last,start:xs[first],end:xs[last+1],state:rec.state,variation:rec.variation});
      }
    }
    i=j;
  }
  return out;
}

/** Interior faces of a locally uniform mesh. Replace a plateau's core by one
 * finite volume. Three nominal cell widths on each side cover the reconstruction
 * stencil and the maximum travel (.8h) until the mesh is reconsidered. */
export function plateauFaces(xs:Float64Array,U:Float64Array,h:number,j0:number,j1:number):number[]|undefined {
  const n=xs.length-1;
  if(n<3 || j1-j0<6)return;
  const runs:{first:number;last:number}[]=[];
  for(let i=0;i<n;){
    let j=i+1;
    while(j<n && [0,1,2,3].every(k=>Math.abs(U[4*j+k]-U[4*i+k])<=
      2e-14*Math.max(1e-8,Math.abs(U[4*i+k]))))j++;
    if(j-i>=3){
      const first=Math.ceil(xs[i]/h+3),last=Math.floor(xs[j]/h-3);
      if(last>first+1)runs.push({first,last});
    }
    i=j;
  }
  if(!runs.length)return;
  const faces:number[]=[];
  let run=0;
  for(let j=j0;j<=j1;j++){
    if(run<runs.length && j===runs[run].first){
      faces.push(j*h);
      j=runs[run++].last;
    }
    faces.push(j*h);
  }
  return faces;
}
