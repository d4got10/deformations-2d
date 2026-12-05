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
import type { RecoveredWavePatch } from './simpleWaveRecovery.ts';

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
  /** Срез может проходить внутри независимого непрерывного веера. */
  variableCuts?: boolean;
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
export interface CausalSeed {x:number;t:number}
export function causalSeeds(plan:AnalyticPlan,pulses:Pulse[],L:number,T:number):CausalSeed[]{
  const t0=plan.diagnostics.until,active=analyticWavesAt(plan.diagnostics,t0),pos=analyticPosition;
  const seeds:CausalSeed[]=[{x:plan.diagnostics.x,t:t0}];
  const add=(x:number,t:number)=>{
    if(t<t0-eps||t>=T||x< -eps||x>L+eps)return;
    const tt=Math.max(t0,t),xx=Math.max(0,Math.min(L,x));
    if(!seeds.some(s=>Math.abs(s.x-xx)<eps&&Math.abs(s.t-tt)<eps))seeds.push({x:xx,t:tt});
  };
  for(const p of pulses)for(const t of [p.start,p.start+p.duration])add(0,t);
  for(let i=0;i<active.length;i++){
    const w=active[i],r=active[i+1];
    if(r&&w.hi>r.lo+eps){
      const tt=(r.x0-r.lo*r.born-w.x0+w.hi*w.born)/(w.hi-r.lo);
      add(pos(w,w.hi,tt),tt);
    }
    for(const [speed,edge] of [[w.lo,0],[w.hi,L]]){
      if((edge===0&&speed>=0)||(edge===L&&speed<=0))continue;
      add(edge,w.born+(edge-w.x0)/speed);
    }
  }
  return seeds.sort((a,b)=>a.t-b.t||a.x-b.x);
}
export function interactionWindow(plan:AnalyticPlan,material:Material,pulses:Pulse[],L:number,T:number,pad:number,previous?:Pick<InteractionWindow,'start'|'end'>,allowFanCuts=false,selectedSeeds?:CausalSeed[]):InteractionWindow {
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
  for(const seed of selectedSeeds??causalSeeds(plan,pulses,L,T))if(seed.t<T)cone(seed.x,seed.t);
  if(previous)include(previous.start,previous.end);
  // Срезы должны находиться в постоянных областях на всём интервале
  // [t0,T]. Расширяем до тех пор, пока ни один пакет не пересекает срез.
  for(let k=0;k<=active.length;k++){
    const aa=a,bb=b;
    for(const q of swept){
      if(allowFanCuts && q.w.kind==='fan')continue;
      if(a>0 && q.lo<=a+eps && q.hi>=a-eps)include(q.lo-pad,b);
      if(b<L && q.lo<=b+eps && q.hi>=b-eps)include(a,q.hi+pad);
    }
    if(Math.abs(a-aa)+Math.abs(b-bb)<eps)break;
  }
  if(!(b>a+eps)||a<eps&&b>L-eps)return full;
  // Проверка отделённости всех исключённых пакетов.
  if(swept.some(q=>(!allowFanCuts||q.w.kind==='shock')&&((a>eps&&q.lo<a&&q.hi>=a)||(b<L-eps&&q.lo<=b&&q.hi>b))))return full;
  const nodes=analyticNodes(plan,t0,L);
  return {start:a,end:b,t0,speedBound:C,expansions,variableCuts:allowFanCuts,
    leftCut:a>eps?stateAt(nodes,a):undefined,rightCut:b<L-eps?stateAt(nodes,b):undefined,
    leftWaves:swept.filter(q=>allowFanCuts&&q.w.kind==='fan'?q.lo<a-eps:q.hi<a-eps).map(q=>q.w),rightWaves:swept.filter(q=>allowFanCuts&&q.w.kind==='fan'?q.hi>b+eps:q.lo>b+eps).map(q=>q.w)};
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
function waveTrace(waves:AnalyticWave[],t:number,x:number,fallback:WaveState):WaveState{
  let state=fallback;
  for(const w of waves){
    const lo=analyticPosition(w,w.lo,t),hi=analyticPosition(w,w.hi,t);
    if(x<lo)return w.left;
    if(w.kind==='fan'&&x<hi){
      const xi=(x-w.x0)/Math.max(t-w.born,1e-300),nodes=w.nodes!;
      for(let i=1;i<nodes.length;i++)if(xi<=nodes[i].xi){
        const a=nodes[i-1],b=nodes[i],u=Math.max(0,Math.min(1,(xi-a.xi)/(b.xi-a.xi)));
        return a.w.map((v,k)=>v+u*(b.w[k]-v)) as WaveState;
      }
      return w.right;
    }
    state=w.right;
  }
  return state;
}
function clippedNodes(waves:AnalyticWave[],t:number,a:number,b:number,left:WaveState,right:WaveState):SpatialNode[]{
  const out:SpatialNode[]=[{x:a,w:waveTrace(waves,t,a,left)}];
  for(const w of waves){
    if(w.kind==='shock'){
      const x=analyticPosition(w,w.lo,t);
      if(x>a&&x<b)out.push({x,w:w.left},{x,w:w.right});
    }else for(const p of w.nodes!){
      const x=analyticPosition(w,p.xi,t);
      if(x>a&&x<b)out.push({x,w:p.w});
    }
  }
  out.push({x:b,w:waveTrace(waves,t,b,right)});
  return out;
}
/** Аналитический след, в том числе внутри непрерывного веера. */
export function exteriorTrace(window:InteractionWindow,t:number,side:'left'|'right',x?:number):WaveState|undefined{
  const cut=side==='left'?window.leftCut:window.rightCut;
  if(!cut||!window.variableCuts)return cut;
  return waveTrace(side==='left'?window.leftWaves:window.rightWaves,t,x??(side==='left'?window.start:window.end),cut);
}
export function exteriorNodes(window:InteractionWindow,initial:WaveState,t:number,L:number){
  const build=window.variableCuts?clippedNodes:nodesFor;
  return {
    left:window.leftCut?build(window.leftWaves,t,0,window.start,window.leftWaves[0]?.left??window.leftCut,window.leftCut):[],
    right:window.rightCut?build(window.rightWaves,t,window.end,L,window.rightCut,initial):[],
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

/** Фактические срезы численной области на временном слое [t0,t1].
 *  Окно ступенчатое: расширяемся до расчёта следующего слоя, не задним числом. */
export interface WindowSlab {
  t0:number; t1:number;
  window:InteractionWindow;
  component?:number;
  /** A genuine accepted ALE segment uses a second endpoint. */
  endWindow?:InteractionWindow;
  /** Stationary analytic gaps inside the numerical envelope. */
  gaps?:{start:number;end:number;state:WaveState}[];
  /** Accepted continuous simple-wave reconstruction on interior guarded cells. */
  recovered?:RecoveredWavePatch[];
}
/** Вложенные окна: на каждом слое охватывается причинный конус до его конца,
 *  а не до конечного горизонта. Включение целого пересекающего срез пакета
 *  сохраняет постоянные состояния на искусственных границах. */
export function dynamicWindowSchedule(plan:AnalyticPlan,material:Material,pulses:Pulse[],L:number,T:number,pad:number,h:number,seeds?:CausalSeed[]):WindowSlab[]{
  const t0=seeds?.[0]?.t??plan.diagnostics.until,C=materialSpeedBound(material);
  if(!(t0>0&&t0<T&&plan.diagnostics.reason==='interaction'&&C>0&&Number.isFinite(C)))return [];
  const span=T-t0;
  // Размер слоя ~ двух номинальных ячеек причинного конуса.
  // Ограничиваем служебную декомпозицию; шаг интегратора отдельно соблюдает CFL.
  const count=Math.max(1,Math.min(500,Math.ceil(span*C/(2*h))));
  const cuts=[...new Set([t0,T,...Array.from({length:count-1},(_,i)=>t0+(i+1)*span/count),
    ...(seeds?seeds.map(s=>s.t):pulses.flatMap(p=>[p.start,p.start+p.duration])).filter(t=>t>t0&&t<T)])].sort((a,b)=>a-b);
  const slabs:WindowSlab[]=[];
  let last:InteractionWindow|undefined;
  for(let i=1;i<cuts.length;i++){
    const a=cuts[i-1],b=cuts[i];
    if(b-a<=1e-13)continue;
    // Если в b стоит граничное событие, его разрешим уже в следующем
    // расширенном окне. В текущем сохраняем корректный левый след.
    let w=interactionWindow(plan,material,pulses,L,b,pad,last,true,seeds);
    // Геометрия должна быть вложена монотонно; неожиданный отказ
    // локализации на раннем слое безопасно оставляет полный отрезок.
    if(last&&(w.start>last.start+eps||w.end<last.end-eps)){
      w={start:0,end:L,t0,speedBound:C,leftWaves:[],rightWaves:[],expansions:0};
    }
    w.t0=t0;
    slabs.push({t0:a,t1:b,window:w});
    last=w;
  }
  return slabs;
}
/** В истории на стыке выбирается правый слой (после принятого расширения). */
export function slabAt(slabs:WindowSlab[]|undefined,t:number):WindowSlab|undefined{
  if(!slabs?.length)return undefined;
  // The history can contain hundreds of accepted time steps; binary search.
  let lo=0,hi=slabs.length;
  while(lo<hi){const m=(lo+hi)>>1;if(slabs[m].t1<=t+eps)lo=m+1;else hi=m;}
  return slabs[Math.min(lo,slabs.length-1)];
}
export function windowAt(slabs:WindowSlab[]|undefined,fallback:InteractionWindow|undefined,t:number):InteractionWindow|undefined{
  const s=slabAt(slabs,t);if(!s)return fallback;
  if(!s.endWindow)return s.window;
  const u=Math.max(0,Math.min(1,(t-s.t0)/(s.t1-s.t0)));
  return {...s.window,start:s.window.start+u*(s.endWindow.start-s.window.start),end:s.window.end+u*(s.endWindow.end-s.window.end)};
}

export interface IndependentComponent {seeds:CausalSeed[];slabs:WindowSlab[]}
/** Разделяем только те конусы, чьи огибающие не пересекаются до T.
 *  Конусы, которые могут встретиться, объединяются заранее — строгая,
 *  консервативная альтернатива динамическому слиянию численных решений. */
export function independentComponents(plan:AnalyticPlan,material:Material,pulses:Pulse[],L:number,T:number,pad:number,h:number):IndependentComponent[]{
  if(plan.diagnostics.reason!=='interaction'||!(plan.diagnostics.until>0&&plan.diagnostics.until<T))return [];
  const seeds=causalSeeds(plan,pulses,L,T);
  if(seeds.length<=1||seeds.length>32)return [];
  const w=(selected:CausalSeed[])=>interactionWindow(plan,material,pulses,L,T,pad,undefined,true,selected);
  let groups=seeds.map(seed=>({seeds:[seed],window:w([seed])}));
  for(let guard=0;guard<seeds.length;guard++){
    groups.sort((a,b)=>a.window.start-b.window.start);
    const i=groups.findIndex((q,i)=>i+1<groups.length&&q.window.end>=groups[i+1].window.start-eps);
    if(i<0)break;
    const merged=[...groups[i].seeds,...groups[i+1].seeds].sort((a,b)=>a.t-b.t);
    groups.splice(i,2,{seeds:merged,window:w(merged)});
  }
  if(groups.length<2||groups.length>8)return [];
  const components=groups.map((g,i)=>({seeds:g.seeds,
    slabs:dynamicWindowSchedule(plan,material,pulses,L,T,pad,h,g.seeds).map(s=>({...s,component:i}))}));
  if(components.some(c=>!c.slabs.length))return [];
  const ends=components.map(c=>c.slabs.at(-1)!.window);
  if(ends.some((w,i)=>i>0&&ends[i-1].end>=w.start-eps))return [];
  return components;
}
/** Интегралы по отрезку аналитического профиля с разбиением в узлах. */
export function profileIntegrals(nodes:SpatialNode[],initial:WaveState,m:Material,lo:number,hi:number){
  let kin=0,kin3=0,energy=0;
  const e=(w:WaveState)=>energy1d(m,[w[0],0,w[1]])+(w[2]**2+w[3]**2)/2,e0=e(initial);
  for(let i=1;i<nodes.length;i++){
    const a=nodes[i-1],b=nodes[i],l=Math.max(lo,a.x),r=Math.min(hi,b.x),dx=r-l;
    if(dx<=0||b.x<=a.x)continue;
    const mid=((l+r)/2-a.x)/(b.x-a.x);
    kin+=dx*(a.w[0]+mid*(b.w[0]-a.w[0])-initial[0]);
    kin3+=dx*(a.w[1]+mid*(b.w[1]-a.w[1])-initial[1]);
    for(const [u,weight] of [[.5-Math.sqrt(3/5)/2,5/18],[.5,4/9],[.5+Math.sqrt(3/5)/2,5/18]]){
      const f=(l+u*dx-a.x)/(b.x-a.x);
      energy+=dx*weight*(e(a.w.map((v,k)=>v+f*(b.w[k]-v)) as WaveState)-e0);
    }
  }
  return {kin,kin3,energy};
}
