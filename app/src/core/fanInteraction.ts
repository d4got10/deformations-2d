/** Local four-family characteristic interaction of two regular incident fans.
 * Rays are collocation points for a continuous profile. The only conserved
 * moments carried between steps are the four integrals over the entire cone.
 */
import type {Material} from './material.ts';
import {traction, energy1d} from './material1d.ts';
import {simpleModes} from './simpleWaveRecovery.ts';
import {solveLinear} from './newton.ts';
import {analyticPosition, analyticWavesAt, type AnalyticPlan, type AnalyticWave, type SpatialNode, type WaveState} from './semianalytic.ts';
import {causalSeeds, exteriorNodes, materialSpeedBound} from './interactionWindow.ts';
import type {Pulse} from './fv1d.ts';

type W = WaveState;
const zero = (): W => [0,0,0,0];
const mix = (a:W,b:W,u:number):W => a.map((v,k)=>v+u*(b[k]-v)) as W;
const diff = (a:number[],b:number[]) => Math.hypot(...a.map((v,k)=>v-b[k]));
const norm = (a:number[]) => Math.hypot(...a);
const eps = 1e-13;
export interface FanChecks {
  start:number; end:number; x:number; bound:number; steps:number; retries:number; reason:string;
  maxCondition:number; maxCorrection:number; maxBalance:number; maxEnergyDefect:number; maxWeakDefect:number;
  pointUpdates:number; handoffResidual?:number;
}
interface Layer {t:number; nodes:SpatialNode[]}
export interface FanInteraction {
  checks:FanChecks; layers:Layer[]; left:AnalyticWave[]; right:AnalyticWave[];
}
export interface FanOptions {resolution?:number; conditionLimit?:number}

function fanTrace(w:AnalyticWave,t:number,x:number):W {
  const n=w.nodes!, xi=(x-w.x0)/(t-w.born);
  let lo=0,hi=n.length-1;
  while(hi-lo>1){const j=(lo+hi)>>1;if(n[j].xi<xi)lo=j;else hi=j;}
  const a=n[lo],b=n[hi];
  return mix(a.w,b.w,Math.max(0,Math.min(1,(xi-a.xi)/(b.xi-a.xi))));
}
function at(nodes:SpatialNode[],x:number):W {
  if(nodes.length===1)return nodes[0].w;
  let lo=0,hi=nodes.length-1;
  while(hi-lo>1){const j=(lo+hi)>>1;if(nodes[j].x<x)lo=j;else hi=j;}
  const a=nodes[lo],b=nodes[hi];
  return mix(a.w,b.w,Math.max(0,Math.min(1,(x-a.x)/(b.x-a.x))));
}
function integrals(m:Material,nodes:SpatialNode[],lo=-Infinity,hi=Infinity){
  const u=zero();let e=0;
  for(let j=1;j<nodes.length;j++){
    const a=nodes[j-1],b=nodes[j],l=Math.max(lo,a.x),r=Math.min(hi,b.x);
    if(r<=l)continue;
    const dx=r-l, w=(z:number)=>mix(a.w,b.w,(z-a.x)/(b.x-a.x));
    const mid=(l+r)/2,avg=w(mid);
    for(let k=0;k<4;k++)u[k]+=dx*avg[k];
    for(const sign of [-1,1])e+=.5*dx*energy(m,w(mid+sign*dx/(2*Math.sqrt(3))));
  }
  return {u,e};
}
const energy=(m:Material,w:W)=>energy1d(m,[w[0],0,w[1]])+.5*(w[2]**2+w[3]**2);
function movingFlux(m:Material,w:W,speed:number){
  const T=traction(m,[w[0],0,w[1]]);
  return {u:[-w[2],-w[3],-T[0],-T[2]].map((v,k)=>v-speed*w[k]),
    e:-w[2]*T[0]-w[3]*T[2]-speed*energy(m,w)};
}
/** Necessary local caustic check. Two neighbouring rays of one family
 * must stay ordered under the forward predictor over the proposed step. */
export function orderedCharacteristics(m:Material,nodes:SpatialNode[],dt:number):boolean{
  let last:number[]|undefined;
  for(const [j,p] of nodes.entries()){
    const modes=simpleModes(m,p.w);
    if(!modes)return false;
    if(j){
      const a=nodes[j-1].w,dp=p.w[0]-a[0],ds=p.w[1]-a[1];
      const u=Math.max(0,Math.min(1,-(a[0]*dp+a[1]*ds)/(dp*dp+ds*ds||1)));
      if(Math.hypot(a[0]+u*dp,a[1]+u*ds)<=1e-11)return false;
    }
    const next=modes.map(q=>p.x+dt*q.lambda);
    if(last && next.some((x,k)=>x<=last![k]))return false;
    last=next;
  }
  return true;
}
function condition(A:number[][]){
  const inverse=[0,1,2,3].map(i=>solveLinear(A,[0,1,2,3].map(j=>+(i===j))));
  if(inverse.some(col=>!col))return Infinity;
  const rowNorm=(a:number[])=>a.reduce((v,n)=>v+Math.abs(n),0);
  return Math.max(...A.map(rowNorm))*Math.max(...A.map((_,i)=>rowNorm(inverse.map(col=>col![i]))));
}
function initialChecks(t0:number,x:number,bound:number):FanChecks {
  return {start:t0,end:t0,x,bound,steps:0,retries:0,pointUpdates:0,
    maxCondition:0,maxCorrection:0,maxBalance:0,maxEnergyDefect:0,maxWeakDefect:0,reason:''};
}
export function buildFanInteraction(plan:AnalyticPlan,m:Material,pulses:Pulse[],L:number,T:number,opt:FanOptions={}):FanInteraction {
  const d=plan.diagnostics,t0=d.until,X=d.x,C=materialSpeedBound(m);
  const checks=initialChecks(t0,X,C);
  const layers:Layer[]=[],active=analyticWavesAt(d,t0);
  const out:FanInteraction={checks,layers,left:[],right:[]};
  const stop=(reason:string)=>{checks.reason=reason;return out;};
  if(d.interactionType!=='fan-fan'||!(T>t0&&C>0))return stop('Нет встречи двух непрерывных вееров');
  const touching=active.filter(w=>analyticPosition(w,w.lo,t0)<=X+eps&&analyticPosition(w,w.hi,t0)>=X-eps);
  const [l,r]=touching;
  if(touching.length!==2||l.kind!=='fan'||r.kind!=='fan'||l.fam===r.fam||
    !l.nodes?.length||!r.nodes?.length||!(l.hi>r.lo&&C>Math.max(Math.abs(l.lo),Math.abs(r.hi)))||
    diff(l.right,r.left)>1e-10||!simpleModes(m,l.right))
    return stop('Особое состояние, неоднозначная встреча или несовместимые следы');
  const index=active.indexOf(l);
  out.left=active.slice(0,index+1);out.right=active.slice(index+1);
  const leftEdge=(t:number)=>X-C*(t-t0),rightEdge=(t:number)=>X+C*(t-t0);
  const trace=(side:number,t:number)=>side<0?fanTrace(l,t,leftEdge(t)):fanTrace(r,t,rightEdge(t));
  // Stop before either bounding trace leaves the incoming smooth fan. All
  // other boundary events, arrivals and unrelated collisions also bound time.
  const leftTime=(X-analyticPosition(l,l.lo,t0))/(C+l.lo);
  const rightTime=(analyticPosition(r,r.hi,t0)-X)/(C-r.hi);
  const next=causalSeeds(plan,pulses,L,T).filter(s=>s.t>t0+eps||Math.abs(s.x-X)>eps);
  let end=Math.min(T,t0+leftTime,t0+rightTime,t0+X/C,t0+(L-X)/C,...next.map(s=>s.t));
  if(end<T)end-=8*eps; // incoming one-sided trace at the limiting event
  if(end<=t0+eps)return stop('Нет изолированного регулярного интервала');
  const result=solveFanCone(m,t0,X,C,end,l.right,trace,opt);
  if(result.checks.end===end)result.checks.reason=end===T?'Достигнут горизонт':'Достигнута граница изолированной пары вееров';
  return {...out,...result};
}

/** Characteristic initial-boundary problem on x=X±C(t−t0). The exterior
 * supplies smooth one-sided traces. This entry point also admits manufactured
 * incoming profiles for independent verification in the linear limit. */
export function solveFanCone(m:Material,t0:number,X:number,C:number,end:number,initial:W,
  trace:(side:number,t:number)=>W,opt:FanOptions={}):Pick<FanInteraction,'layers'|'checks'> {
  const checks=initialChecks(t0,X,C),layers:Layer[]=[];
  const stop=(reason:string)=>{checks.reason=reason;return {checks,layers};};
  const modes=simpleModes(m,initial);
  if(!modes||!initial.every(Number.isFinite)||!(end>t0&&Number.isFinite(end)&&Number.isFinite(C)&&C>modes[3].lambda))
    return stop('Особое состояние или недостаточная граница скорости');
  if([-1,1].some(side=>!(diff(trace(side,t0),initial)<=1e-10)))return stop('Несовместимые следы в вершине');
  const leftEdge=(t:number)=>X-C*(t-t0),rightEdge=(t:number)=>X+C*(t-t0);
  const n=Math.round(opt.resolution??32),condLimit=opt.conditionLimit??100;
  if(!Number.isFinite(n)||n<8||n>256||!(condLimit>=1&&Number.isFinite(condLimit)))return stop('Недопустимые параметры уточнения');
  // Include the four linearized characteristics, where derivatives can jump.
  const rays=[...Array.from({length:n+1},(_,i)=>C*(2*i/n-1)),...modes.map(q=>q.lambda)]
    .sort((a,b)=>a-b).filter((v,i,a)=>i===0||v-a[i-1]>1e-8*C);
  const apex={t:t0,nodes:[{x:X,w:initial}]};
  layers.push(apex);
  const stepMax=(end-t0)/Math.max(4,n/4);
  let dt=stepMax;
  while(checks.end<end-eps){
    if(checks.steps>=1024)return stop('Предел числа характеристических шагов');
    const old=layers.at(-1)!,t=Math.min(end,old.t+dt),h=t-old.t;
    const coord=(s:number)=>X+s*(t-t0);
    function foot(x:number,speed:number):W {
      const z=x-speed*h;
      if(z>=leftEdge(old.t)&&z<=rightEdge(old.t))return at(old.nodes,z);
      const side=z<leftEdge(old.t)?-1:1;
      const hit=t0+(x-X-speed*(t-t0))/(side*C-speed);
      return trace(side,Math.min(t,Math.max(old.t,hit)));
    }
    const nodes:SpatialNode[]=[], lastFeet=[-Infinity,-Infinity,-Infinity,-Infinity];
    let maxCond=0,reason='';
    if(!orderedCharacteristics(m,old.nodes,h))reason='Пересечение характеристик или особое состояние';
    for(const ray of rays){
      if(reason)break;
      const x=coord(ray);
      let w=foot(x,0),converged=false;
      if(ray===rays[0]||ray===rays.at(-1))w=trace(ray<0?-1:1,t);
      // Each family has its own midpoint eigenvector and foot.
      const speed=modes.map(q=>q.lambda);
      for(let it=0;it<10;it++){
        const before=[...speed],A:number[][]=[],rhs:number[]=[];
        for(let j=0;j<4;j++){
          const a=foot(x,speed[j]),q=simpleModes(m,mix(w,a,.5))?.[j];
          if(!q||Math.abs(q.lambda)>=C){reason='Потеря строгой гиперболичности';break;}
          speed[j]=q.lambda;
          const b=foot(x,q.lambda),[rx,ry]=q.r,row=[-q.lambda*rx,-q.lambda*ry,rx,ry];
          A.push(row);rhs.push(row.reduce((s,v,k)=>s+v*b[k],0));
        }
        if(reason)break;
        const v=solveLinear(A,rhs) as W|null;
        if(!v){reason='Вырождение условий совместности';break;}
        if(diff(w,v)<1e-10*Math.max(norm(v),1e-8)&&diff(before,speed)<1e-8){
          const c=condition(A);maxCond=Math.max(c,maxCond);
          if(c>condLimit)reason='Превышен предел обусловленности';
          w=v;converged=true;break;
        }
        w=v;
      }
      if(!reason&&!converged)reason='Итерации совместности не сошлись';
      if(reason)break;
      for(let j=0;j<4;j++){
        const z=x-speed[j]*h;
        if(z<=lastFeet[j])reason='Пересечение характеристик одного семейства';
        lastFeet[j]=z;
      }
      if(reason)break;
      nodes.push({x,w});
    }
    const width=2*C*(t-t0),scale=Math.max(norm(initial),...nodes.map(p=>norm(p.w)),1e-12);
    let correction=0,balance=0,weak=0,energyDefect=0;
    if(!reason){
      const before=integrals(m,old.nodes),raw=integrals(m,nodes),target=[...before.u];
      let targetE=before.e;
      const leftGain=zero();
      for(const u of [.5-.5/Math.sqrt(3),.5+.5/Math.sqrt(3)]){
        const tt=old.t+h*u,fl=movingFlux(m,trace(-1,tt),-C),fr=movingFlux(m,trace(1,tt),C);
        for(let k=0;k<4;k++){target[k]+=.5*h*(fl.u[k]-fr.u[k]);leftGain[k]+=.5*h*fl.u[k];}
        targetE+=.5*h*(fl.e-fr.e);
      }
      // Add an endpoint-zero bubble. Its PL integral is exact on these rays.
      const shape=rays.map(v=>1-(v/C)**2);
      const area=nodes.slice(1).reduce((s,p,j)=>s+(p.x-nodes[j].x)*(shape[j]+shape[j+1])/2,0);
      const delta=target.map((v,k)=>(v-raw.u[k])/area);
      correction=norm(delta)/scale;
      for(let i=0;i<nodes.length;i++)nodes[i].w=nodes[i].w.map((v,k)=>v+shape[i]*delta[k]) as W;
      const after=integrals(m,nodes);
      balance=diff(after.u,target);
      energyDefect=Math.abs(after.e-targetE)/Math.max(scale**2*2*C*h,1e-30);
      // Weak PDE audit on the left half, independent of the whole-cone projection.
      const oldLeft=integrals(m,old.nodes,-Infinity,X),newLeft=integrals(m,nodes,-Infinity,X);
      const center=movingFlux(m,mix(at(old.nodes,X),at(nodes,X),.5),0);
      weak=diff(newLeft.u,oldLeft.u.map((v,k)=>v+leftGain[k]-h*center.u[k]))/(2*C*h*scale);
      if(!orderedCharacteristics(m,nodes,0)||!Number.isFinite(correction+energyDefect+weak+balance)||
         correction>0.002||energyDefect>0.002||weak>0.005||balance>1e-11*width*scale)
        reason='Не пройдена проверка баланса или локальной погрешности';
    }
    if(reason){
      if(dt<=stepMax/32||checks.retries>=32)return stop(reason);
      dt/=2;checks.retries++;continue;
    }
    layers.push({t,nodes});checks.end=t;checks.steps++;checks.pointUpdates+=nodes.length;
    checks.maxCondition=Math.max(checks.maxCondition,maxCond);checks.maxCorrection=Math.max(checks.maxCorrection,correction);
    checks.maxBalance=Math.max(checks.maxBalance,balance);checks.maxEnergyDefect=Math.max(checks.maxEnergyDefect,energyDefect);
    checks.maxWeakDefect=Math.max(checks.maxWeakDefect,weak);
    dt=Math.min(stepMax,dt*1.5);
  }
  return stop('Достигнут горизонт');
}

/** Reconstitute exterior waves and the meshless interior. Temporal interpolation
 * is only for display frames. Handoff always uses the last accepted layer. */
export function fanInteractionNodes(p:FanInteraction,initial:W,t:number,L:number):SpatialNode[]{
  const {start,x,bound}=p.checks,a=x-bound*(t-start),b=x+bound*(t-start);
  const i=p.layers.findIndex(q=>q.t>=t-eps);
  const next=p.layers[i<0?p.layers.length-1:Math.max(1,i)],prev=p.layers[Math.max(0,(i<0?p.layers.length-1:i)-1)];
  const u=Math.max(0,Math.min(1,(t-prev.t)/(next.t-prev.t)));
  const middle=next.nodes.slice(1,-1).map((q,j)=>{
    const last=prev.nodes.length===1?prev.nodes[0]:prev.nodes[j+1];
    return {x:last.x+u*(q.x-last.x),w:mix(last.w,q.w,u)};
  });
  const ext=exteriorNodes({start:a,end:b,t0:start,speedBound:bound,expansions:0,variableCuts:true,
    leftCut:p.left.at(-1)!.right,rightCut:p.right[0].left,leftWaves:p.left,rightWaves:p.right},initial,t,L);
  return [...ext.left,...middle,...ext.right];
}
