/**
 * Recovery of a regular simple wave from conservative cell averages.
 *
 * In a strictly hyperbolic state U=(p,s,v1,v3) the eigenvector of
 * F'(U) for lambda is (r,-lambda*r), where A r=lambda² r.
 * Along one integral curve only the scalar parameter is transported.
 * For a rarefaction the map x=x_ref+lambda(U_ref)dt is one-to-one.
 *
 * This is a controlled approximate reconstruction: no cell mean is
 * overwritten by the fit. Its flux is used in one conservative update.
 */
import type {Material} from './material.ts';
import {traction,energy1d} from './material1d.ts';
import type {WaveState} from './semianalytic.ts';

export type Family=0|1|2|3;
interface Mode {lambda:number;r:[number,number];v:WaveState}
export interface SimpleNode {x:number;lambda:number;w:WaveState}
export interface SimpleProfile {family:Family;nodes:SimpleNode[];speedSpan:number;centered?:{x:number;age:number;relativeResidual:number}}
export interface RecoveredWavePatch {
  start:number;end:number;startAtEnd?:number;endAtEnd?:number;profile:SimpleProfile;
  continuation?: { id:string; born:number; step:number; traceResidual:number; conservationResidual:number };
  fitResidual:number;cellResidual:number;integralResidual:number;transportResidual:number;energyResidual:number;
}
export interface PreparedWave extends RecoveredWavePatch {
  first:number;last:number;fluxes:WaveState[];
}
const norm=(w:ArrayLike<number>)=>Math.hypot(...Array.from(w));
const sub=(a:WaveState,b:WaveState)=>a.map((v,k)=>v-b[k]) as WaveState;
const plus=(a:WaveState,b:WaveState,k:number)=>a.map((v,i)=>v+k*b[i]) as WaveState;
const dot=(a:WaveState,b:WaveState)=>a.reduce((s,v,k)=>s+v*b[k],0);
const mix=(a:WaveState,b:WaveState,u:number)=>plus(a,sub(b,a),u);
const zero=():WaveState=>[0,0,0,0];
const eps=1e-12;
const state=(U:Float64Array,j:number)=>Array.from(U.subarray(4*j,4*j+4)) as WaveState;
const gauss=[[.5-Math.sqrt(3/5)/2,5/18],[.5,4/9],[.5+Math.sqrt(3/5)/2,5/18]] as const;

/** Independent acoustic eigensystem; refuse the singular zero state and
 * nearly coincident eigenvalues (the direction is not then unique). */
export function simpleModes(m:Material,w:WaveState):Mode[]|null{
  const p=w[0],s=w[1],f=Math.hypot(p,s);
  if(!(f>1e-11))return null;
  const d=1e-6*f;
  const T=(p:number,s:number)=>{const q=traction(m,[p,0,s]);return [q[0],q[2]];};
  const pl=T(p-d,s),pr=T(p+d,s),sl=T(p,s-d),sr=T(p,s+d);
  const a=(pr[0]-pl[0])/(2*d),b=((pr[1]-pl[1])+(sr[0]-sl[0]))/(4*d),c=(sr[1]-sl[1])/(2*d);
  const tr=(a+c)/2,delta=Math.hypot((a-c)/2,b);
  if(!(tr>delta&&delta>1e-8*Math.max(1,tr)&&Number.isFinite(tr+delta)))return null;
  const angle=.5*Math.atan2(2*b,a-c);
  const rf:[number,number]=[Math.cos(angle),Math.sin(angle)],rs:[number,number]=[-rf[1],rf[0]];
  const cf=Math.sqrt(tr+delta),cs=Math.sqrt(tr-delta);
  const make=(lambda:number,r:[number,number]):Mode=>({lambda,r,v:[r[0],r[1],-lambda*r[0],-lambda*r[1]]});
  return [make(-cf,rf),make(-cs,rs),make(cs,rs),make(cf,rf)];
}
function transverse(delta:WaveState,mode:Mode){
  const a=dot(delta,mode.v)/dot(mode.v,mode.v);
  return norm(plus(delta,mode.v,-a))/Math.max(1e-30,norm(delta));
}

/** RK4 on the integral curve, using projection of (p,s) on a fixed
 * reference direction as the scalar parameter. Turning/singular curves
 * cannot be represented in this local chart and are rejected. */
export function curveStep(m:Material,w:WaveState,axis:[number,number],family:Family,dq:number):WaveState|null{
  const fun=(w:WaveState):WaveState|null=>{
    const e=simpleModes(m,w)?.[family];if(!e)return null;
    const a=e.r[0]*axis[0]+e.r[1]*axis[1];
    if(Math.abs(a)<.35)return null;
    return e.v.map(v=>v/a) as WaveState;
  };
  const a=fun(w);if(!a)return null;
  const b=fun(plus(w,a,dq/2));if(!b)return null;
  const c=fun(plus(w,b,dq/2));if(!c)return null;
  const d=fun(plus(w,c,dq));if(!d)return null;
  return w.map((v,k)=>v+dq*(a[k]+2*b[k]+2*c[k]+d[k])/6) as WaveState;
}

/** Sample the continuous solution by inverting the characteristic map;
 * outside its represented interval return null rather than extrapolate. */
function interval(p:SimpleProfile,dt:number,x:number):number {
  const n=p.nodes;
  let lo=0,hi=n.length-1;
  while(hi-lo>1){
    const k=(lo+hi)>>1;if(n[k].x+dt*n[k].lambda<=x)lo=k;else hi=k;
  }
  return lo;
}
/** Position at the next time of the same characteristic label. */
export function advectedFace(p:SimpleProfile,age:number,dt:number,x:number):number {
  const i=interval(p,age,x),a=p.nodes[i],b=p.nodes[i+1];
  const l=a.x+age*a.lambda,r=b.x+age*b.lambda;
  const u=(x-l)/(r-l);
  return x+dt*(a.lambda+u*(b.lambda-a.lambda));
}
export function simpleWaveAt(p:SimpleProfile,dt:number,x:number):WaveState|null{
  const n=p.nodes,pos=(i:number)=>n[i].x+dt*n[i].lambda;
  if(x<pos(0)-eps||x>pos(n.length-1)+eps)return null;
  const lo=interval(p,dt,x),hi=lo+1,l=pos(lo),r=pos(hi);
  if(!(r>l))return null;
  return mix(n[lo].w,n[hi].w,Math.max(0,Math.min(1,(x-l)/(r-l))));
}
/** Integrate in x piecewise at every characteristic node, so the
 * continuous piecewise-linear reconstruction is integrated exactly. */
export function simpleIntegral(p:SimpleProfile,dt:number,a:number,b:number):WaveState|null{
  if(!(b>a))return null;
  const A=simpleWaveAt(p,dt,a),B=simpleWaveAt(p,dt,b);if(!A||!B)return null;
  let x=a,w=A;const q=zero();
  const add=(z:number,v:WaveState)=>{for(let k=0;k<4;k++)q[k]+=(z-x)*(w[k]+v[k])/2;x=z;w=v;};
  for(let i=interval(p,dt,a)+1;i<p.nodes.length;i++){const n=p.nodes[i],z=n.x+dt*n.lambda;if(z>=b)break;if(z>a)add(z,n.w);}
  add(b,B);
  return q;
}
export function energyIntegral(m:Material,p:SimpleProfile,dt:number,a:number,b:number):number|null{
  const A=simpleWaveAt(p,dt,a),B=simpleWaveAt(p,dt,b);if(!A||!B)return null;
  const energy=(w:WaveState)=>energy1d(m,[w[0],0,w[1]])+(w[2]**2+w[3]**2)/2;
  let x=a,w=A,total=0;
  const add=(z:number,v:WaveState)=>{
    for(const [u,weight] of gauss)total+=(z-x)*weight*energy(mix(w,v,u));
    x=z;w=v;
  };
  for(let i=interval(p,dt,a)+1;i<p.nodes.length;i++){const n=p.nodes[i],z=n.x+dt*n.lambda;if(z>=b)break;if(z>a)add(z,n.w);}
  add(b,B);return total;
}
export function timeFlux(p:SimpleProfile,dt:number,x:number,flux:(w:WaveState)=>WaveState,age=0,xEnd=x,
  density:(w:WaveState)=>WaveState=w=>w):WaveState|null{
  const q=zero();
  // Split the quadrature at every crossing of an interpolated curve node.
  const cuts=[0,dt],speed=(xEnd-x)/dt;
  const i0=interval(p,age,x),i1=interval(p,age+dt,xEnd);
  for(let j=Math.max(0,Math.min(i0,i1)-1);j<=Math.min(p.nodes.length-1,Math.max(i0,i1)+1);j++){
    const n=p.nodes[j];
    if(Math.abs(n.lambda-speed)<1e-14)continue;
    const t=speed ? (x-(n.x+age*n.lambda))/(n.lambda-speed) : (x-n.x)/n.lambda-age;if(t>0&&t<dt)cuts.push(t);
  }
  cuts.sort((a,b)=>a-b);
  for(let i=1;i<cuts.length;i++){
    const l=cuts[i-1],r=cuts[i];
    for(const [u,weight] of gauss){
      const tau=l+u*(r-l);
      const w=simpleWaveAt(p,age+l+u*(r-l),x+speed*tau);if(!w)return null;
      const f=flux(w),v=speed?density(w):w;
      for(let k=0;k<4;k++)q[k]+=weight*(r-l)*(f[k]-speed*v[k])/dt;
    }
  }
  return q;
}
function fit(m:Material, xs:Float64Array,U:Float64Array,start:number,end:number,family:Family,bound:number):{profile:SimpleProfile;fitResidual:number;amp:number}|null{
  const first=state(U,start),last=state(U,end),amp=norm(sub(last,first));
  if(amp<Math.max(1e-8,1e-4*Math.max(norm(first),norm(last))))return null;
  const e=simpleModes(m,first)?.[family];if(!e||Math.abs(e.lambda)>bound*(1+1e-7))return null;
  const axis=e.r,q=(w:WaveState)=>w[0]*axis[0]+w[1]*axis[1],dir=Math.sign(q(last)-q(first));
  if(!dir)return null;
  const xc=(j:number)=>(xs[j]+xs[j+1])/2;
  const nodes:SimpleNode[]=[{x:xc(start),lambda:e.lambda,w:first}];
  let w=first,fitResidual=0,prev=q(first),maxArc=0;
  for(let j=start+1;j<=end;j++){
    const s=state(U,j),dq=q(s)-prev;
    if(dq*dir<=1e-12||norm(sub(s,state(U,j-1)))>.45*amp)return null;
    // Subdivide spatially and in deformation to control interpolation
    // error independently of the numerical cell width.
    const n=Math.max(3,Math.ceil(Math.abs(dq)/(.025*Math.max(1e-11,Math.hypot(w[0],w[1])))));
    if(n>64)return null;
    for(let k=1;k<=n;k++){
      const z=curveStep(m,w,axis,family,dq/n);if(!z)return null;
      const lambda=simpleModes(m,z)?.[family].lambda;
      if(lambda===undefined||Math.abs(lambda)>bound*(1+1e-7)||lambda<nodes.at(-1)!.lambda-1e-9)return null;
      const arc=transverse(sub(z,w),simpleModes(m,mix(w,z,.5))?.[family]??e);
      maxArc=Math.max(maxArc,arc);
      const x=xc(j-1)+k*(xc(j)-xc(j-1))/n;
      nodes.push({x,lambda,w:z});w=z;
    }
    fitResidual=Math.max(fitResidual,norm(sub(w,s))/amp);prev=q(s);
    if(fitResidual>.012)return null;
  }
  const speedSpan=nodes.at(-1)!.lambda-nodes[0].lambda;
  if(speedSpan<1e-5||maxArc>2e-3)return null;
  // A generalized simple wave need not have a single vertex. Only
  // report a centered fan if the x-lambda regression supports it.
  const lm=nodes.reduce((s,n)=>s+n.lambda,0)/nodes.length,xm=nodes.reduce((s,n)=>s+n.x,0)/nodes.length;
  let b=0,v=0;for(const n of nodes){b+=(n.lambda-lm)*(n.x-xm);v+=(n.lambda-lm)**2;}
  b/=v;
  const a=xm-b*lm,residual=nodes.reduce((v,n)=>Math.max(v,Math.abs(n.x-a-b*n.lambda)),0)/(nodes.at(-1)!.x-nodes[0].x);
  const centered=b>0&&residual<=.03?{x:a,age:b,relativeResidual:residual}:undefined;
  return {profile:{family,nodes,speedSpan,centered},fitResidual,amp};
}

/** Recognize maximal groups of near-collinear expansive increments.
 * Each accepted interior has guard widths >= C dt on both sides.
 * Independent groups cannot overlap; no physical front is inside the
 * input region. The supplied flux is shared with numerical neighbours.
 */
export function prepareRecoveredWaves(m:Material,xs:Float64Array,U:Float64Array,dt:number,bound:number,
  flux:(w:WaveState)=>WaveState,blocked:(j:number)=>boolean=()=>false):{waves:PreparedWave[];candidates:number}{
  const n=xs.length-1,waves:PreparedWave[]=[];
  if(n<5||!(dt>0&&bound>0))return {waves,candidates:0};
  let candidates=0;
  const fam:(Family|null)[]=[];
  const modes:(Mode[]|null|undefined)[]=Array(n).fill(undefined);
  const modeAt=(j:number):Mode[]|null=>{
    if(modes[j]===undefined)modes[j]=simpleModes(m,state(U,j));
    return modes[j]??null;
  };
  for(let j=0;j<n-1;j++){
    const a=state(U,j),b=state(U,j+1),d=sub(b,a);
    let k:Family|null=null,err=.045;
    if(!blocked(j)&&!blocked(j+1)&&norm(d)>Math.max(1e-10,1e-5*Math.max(norm(a),norm(b)))&&modeAt(j)&&modeAt(j+1)){
      const mid=simpleModes(m,mix(a,b,.5));
      if(mid)for(let f=0;f<4;f++){
        // Reject compression even before fitting a curve.
        if(modes[j+1]![f].lambda<modes[j]![f].lambda+1e-9)continue;
        const e=transverse(d,mid[f]);
        if(e<err){err=e;k=f as Family;}
      }
    }
    fam.push(k);
  }
  for(let start=0;start<n-1;){
    const kind=fam[start];if(kind===null){start++;continue;}
    let end=start+1;while(end<n-1&&fam[end]===kind)end++;
    // [start,end] are cells. Keep at least one guard cell, and ensure
    // every predecessor characteristic originates inside the fitted data.
    if(end-start>=4){
      candidates++;
      const f=fit(m,xs,U,start,end,kind,bound);
      if(f){
        const {profile,fitResidual,amp}=f,guard=bound*dt;
        let first=start+1,last=end-1;
        const lo=profile.nodes[0].x,hi=profile.nodes.at(-1)!.x;
        while(first<=last&&xs[first]-lo<guard+eps)first++;
        while(last>=first&&hi-xs[last+1]<guard+eps)last--;
        if(first<=last&&profile.nodes.every((n,i)=>!i||n.x+dt*n.lambda>profile.nodes[i-1].x+dt*profile.nodes[i-1].lambda)){
          const fluxes:WaveState[]=[];
          let valid=true,cellResidual=0,transportResidual=0,energyResidual=0;
          const defect=zero();let length=0;
          const energyFluxes:number[]=[];
          const energyScale=amp*profile.nodes.reduce((v,n)=>Math.max(v,norm(n.w)),Math.max(amp,1e-6));
          for(let j=first;j<=last+1;j++){
            const q=timeFlux(profile,dt,xs[j],flux);
            if(!q){valid=false;break;}fluxes.push(q);
            const ef=timeFlux(profile,dt,xs[j],w=>{
              const f=flux(w);return [f[2]*w[2]+f[3]*w[3],0,0,0];
            });
            if(!ef){valid=false;break;}energyFluxes.push(ef[0]);
          }
          if(valid)for(let j=first;j<=last;j++){
            const L=xs[j+1]-xs[j],Q0=simpleIntegral(profile,0,xs[j],xs[j+1]),
              Q1=simpleIntegral(profile,dt,xs[j],xs[j+1]);
            if(!Q0||!Q1){valid=false;break;}
            const mean=state(U,j),diff=Q0.map((v,k)=>v-L*mean[k]) as WaveState;
            cellResidual=Math.max(cellResidual,norm(diff)/(L*amp));
            for(let k=0;k<4;k++)defect[k]+=diff[k];
            length+=L;
            const bal=sub(Q1,Q0).map((v,k)=>v+dt*(fluxes[j-first+1][k]-fluxes[j-first][k]));
            transportResidual=Math.max(transportResidual,norm(bal)/(L*amp));
            const E0=energyIntegral(m,profile,0,xs[j],xs[j+1]),E1=energyIntegral(m,profile,dt,xs[j],xs[j+1]);
            if(E0===null||E1===null){valid=false;break;}
            energyResidual=Math.max(energyResidual,Math.abs(E1-E0+dt*(energyFluxes[j-first+1]-energyFluxes[j-first]))/(L*energyScale));
          }
          const integralResidual=norm(defect)/Math.max(1e-30,length*amp);
          if(valid&&length>0&&cellResidual<=.015&&integralResidual<=.008&&transportResidual<=2e-4&&energyResidual<=2e-4)
            waves.push({first,last,start:xs[first],end:xs[last+1],profile,fluxes,fitResidual,cellResidual,integralResidual,transportResidual,energyResidual});
        }
      }
    }
    start=end;
  }
  return {waves,candidates};
}
