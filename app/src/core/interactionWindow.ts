/**
 * Консервативное пространственное ограничение численной области.
 * Не оценка по текущим скоростям, а верхняя граница нормы касательной
 * жёсткости на всём плоском пространстве деформаций модели.
 */
import type { Material } from './material.ts';
import { energy1d } from './material1d.ts';
import { analyticNodes, analyticPosition, analyticWavesAt, type AnalyticPlan,
  type AnalyticWave, type SpatialNode, type WaveState } from './semianalytic.ts';
import type { Pulse } from './fv1d.ts';

export interface InteractionWindow {
  start: number;
  end: number;
  t0: number;
  speedBound: number;
  leftCut?: WaveState;
  rightCut?: WaveState;
  leftWaves: AnalyticWave[];
  rightWaves: AnalyticWave[];
  /** Причины расширения окна — не численные события внутри вееров. */
  expansions: number;
  /** Невязка численного следа постоянного среза (не заменяет проверку сходимости). */
  maxCutDeviation?: number;
}
export function materialSpeedBound(m:Material):number {
  // z=(p,s/√2), r=|z|. W=.5λp²+μr²+A p r+B p³/r.
  // ||H(pr)||≤3, ||H(p³/r)||≤14, ||dz/d(p,s)||≤1.
  const A=-m.nu+1.5*m.beta,B=m.alpha-.5*m.beta;
  return Math.sqrt(Math.abs(m.lambda)+2*Math.abs(m.mu)+3*Math.abs(A)+14*Math.abs(B));
}
const eps=1e-12;
function stateAt(nodes:SpatialNode[],x:number):WaveState {
  for(let i=1;i<nodes.length;i++){
    if(nodes[i].x<x)continue;
    const a=nodes[i-1],b=nodes[i],u=b.x>a.x?(x-a.x)/(b.x-a.x):0;
    return a.w.map((v,k)=>v+u*(b.w[k]-v)) as WaveState;
  }
  return nodes.at(-1)!.w;
}
export function interactionWindow(plan:AnalyticPlan,material:Material,pulses:Pulse[],L:number,T:number,pad:number):InteractionWindow {
  const t0=plan.diagnostics.until,C=materialSpeedBound(material);
  const full:InteractionWindow={start:0,end:L,t0,speedBound:C,leftWaves:[],rightWaves:[],expansions:0};
  if(!(t0>0 && t0<T && plan.diagnostics.reason==='interaction' && C>0 && Number.isFinite(C)))return full;
  const active=analyticWavesAt(plan.diagnostics,t0),pos=analyticPosition;
  const maxG=Math.max(0,...active.map(w=>Math.max(Math.abs(w.lo),Math.abs(w.hi))));
  if(maxG>C*(1+1e-8))return full; // отказ от локализации при невязке модели
  const swept=active.map(w=>({w,lo:Math.min(pos(w,w.lo,t0),pos(w,w.lo,T)),
    hi:Math.max(pos(w,w.hi,t0),pos(w,w.hi,T))}));
  let a=L,b=0,expansions=0;
  const include=(l:number,r:number)=>{
    const aa=Math.max(0,Math.min(a,l)),bb=Math.min(L,Math.max(b,r));
    if(aa<a-eps||bb>b+eps)expansions++;
    a=aa;b=bb;
  };
  const cone=(x:number,time:number)=>include(x-C*(T-time)-pad,x+C*(T-time)+pad);
  cone(plan.diagnostics.x,t0);
  // Любые ещё не обработанные граничные воздействия: их причинные конусы
  // тоже включаются. Лишняя область допустима, пропущенное влияние — нет.
  for(const p of pulses)for(const time of [p.start,p.start+p.duration])
    if(time>=t0-eps && time<T)cone(0,time);
  // Другие встречи свободно продолженных соседних волн и выходы.
  for(let i=0;i<active.length;i++){
    const w=active[i],r=active[i+1];
    if(r && w.hi>r.lo+eps){
      const tt=(r.x0-r.lo*r.born-w.x0+w.hi*w.born)/(w.hi-r.lo);
      if(tt>=t0-eps&&tt<T)cone(pos(w,w.hi,tt),Math.max(tt,t0));
    }
    for(const [speed,edge] of [[w.lo,0],[w.hi,L]]){
      if((edge===0&&speed>=0)||(edge===L&&speed<=0))continue;
      const tt=w.born+(edge-w.x0)/speed;
      if(tt>=t0-eps&&tt<T)cone(edge,Math.max(t0,tt));
    }
  }
  // Срезы должны находиться в постоянных областях на всём интервале
  // [t0,T]. Расширяем до тех пор, пока ни один пакет не пересекает срез.
  for(let k=0;k<=active.length;k++){
    const aa=a,bb=b;
    for(const q of swept){
      if(a>0 && q.lo<=a+eps && q.hi>=a-eps)include(q.lo-pad,b);
      if(b<L && q.lo<=b+eps && q.hi>=b-eps)include(a,q.hi+pad);
    }
    if(Math.abs(a-aa)+Math.abs(b-bb)<eps)break;
  }
  if(b-a<2*pad || a<eps&&b>L-eps)return full;
  // Проверка отделённости всех исключённых пакетов.
  if(swept.some(q=>(a>eps&&q.lo<a&&q.hi>=a)||(b<L-eps&&q.lo<=b&&q.hi>b)))return full;
  const nodes=analyticNodes(plan,t0,L);
  return {start:a,end:b,t0,speedBound:C,expansions,
    leftCut:a>eps?stateAt(nodes,a):undefined,rightCut:b<L-eps?stateAt(nodes,b):undefined,
    leftWaves:swept.filter(q=>q.hi<a-eps).map(q=>q.w),rightWaves:swept.filter(q=>q.lo>b+eps).map(q=>q.w)};
}
function nodesFor(waves:AnalyticWave[],t:number,a:number,b:number,left:WaveState,right:WaveState):SpatialNode[]{
  const out:SpatialNode[]=[{x:a,w:left}];
  for(const w of waves){
    if(w.kind==='shock')out.push({x:analyticPosition(w,w.lo,t),w:w.left},{x:analyticPosition(w,w.hi,t),w:w.right});
    else for(const p of w.nodes!)out.push({x:analyticPosition(w,p.xi,t),w:p.w});
  }
  out.push({x:b,w:right});
  return out;
}
export function exteriorNodes(window:InteractionWindow,initial:WaveState,t:number,L:number){
  return {
    left:window.leftCut?nodesFor(window.leftWaves,t,0,window.start,window.leftWaves[0]?.left??window.leftCut,window.leftCut):[],
    right:window.rightCut?nodesFor(window.rightWaves,t,window.end,L,window.rightCut,initial):[],
  };
}
export function exteriorIntegrals(window:InteractionWindow,initial:WaveState,m:Material,t:number,L:number){
  const profiles=exteriorNodes(window,initial,t,L);
  const e=(w:WaveState)=>energy1d(m,[w[0],0,w[1]])+(w[2]**2+w[3]**2)/2;
  let kin=0,kin3=0,energy=0;
  const e0=e(initial);
  for(const nodes of [profiles.left,profiles.right])for(let i=1;i<nodes.length;i++){
    const a=nodes[i-1],b=nodes[i],dx=b.x-a.x;
    if(dx<=0)continue;
    kin+=dx*((a.w[0]+b.w[0])/2-initial[0]);kin3+=dx*((a.w[1]+b.w[1])/2-initial[1]);
    for(const [u,weight] of [[.5-Math.sqrt(3/5)/2,5/18],[.5,4/9],[.5+Math.sqrt(3/5)/2,5/18]])
      energy+=dx*weight*(e(a.w.map((v,k)=>v+u*(b.w[k]-v)) as WaveState)-e0);
  }
  const dissipation=[...window.leftWaves,...window.rightWaves].reduce((s,w)=>s+w.dissipation*Math.max(0,t-window.t0),0);
  return {kin,kin3,energy,dissipation};
}
