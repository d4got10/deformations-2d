/**
 * Событийное автомодельное представление до первого взаимодействия областей.
 * Каждое изменение граничной скорости рождает локальную краевую задачу
 * в постоянном состоянии слева от ранее рождённых волн. Веер — непрерывная
 * волновая кривая, а не цепочка разрывов. Встреча внешних границ разных
 * пакетов прекращает независимое автомодельное распространение.
 *
 * Эксперимент: после этой встречи поручаем эволюцию консервативному
 * характеристическому решателю с выделением разрывов (hybrid.ts).
 */
import type { Material } from './material.ts';
import { energy1d, traction, type Vec3 } from './material1d.ts';
import { boundaryMotion, type Pulse } from './fv1d.ts';
import { boundaryProblem, riemannProblem, type Fam, type State } from './fronts.ts';
import { jumpDiagnostics, planeSpectrum } from './specialStates.ts';
import { solveImpact, type ImpactSolution } from './impact.ts';

export type WaveState = [number, number, number, number];
export interface AnalyticNode { xi: number; w: WaveState }
export interface AnalyticWave {
  born: number;
  x0: number;
  /** Момент поглощения волны локальной задачей; история сохраняется. */
  end?: number;
  fam: Fam;
  kind: 'shock' | 'fan';
  /** Скорости границ области, в порядке слева направо. */
  lo: number;
  hi: number;
  left: WaveState;
  right: WaveState;
  nodes?: AnalyticNode[];
  dissipation: number;
  sonic?: -1 | 1;
}
interface Launch {
  t: number;
  before: WaveState;
  after: WaveState;
  d: number;
  h: number;
  waves: AnalyticWave[];
  type?: 'boundary' | 'reflection';
}
export interface AnalyticEvent {
  t: number; x: number; type: 'boundary'|'collision'|'reflection';
  left: WaveState; right?: WaveState; d?: number; h?: number;
  incoming: AnalyticWave[]; outgoing: AnalyticWave[];
}
export interface AnalyticDiagnostics {
  until: number;
  reason: 'horizon' | 'interaction' | 'boundary-solver' | 'outflow';
  x: number;
  launches: number;
  fans: number;
  discontinuities: number;
  maxRHResidual: number;
  interactions: number;
  /** Разрывы с особым нулевым состоянием, где обычная проверка Лакса неприменима. */
  singularDiscontinuities: number;
  reflections: number;
  events: AnalyticEvent[];
  interactionType?: 'shock-shock' | 'shock-fan' | 'fan-fan' | 'fan-boundary';
  /** Данные, из которых можно восстановить непрерывные профили до перехода. */
  waves: AnalyticWave[];
}
export interface AnalyticPlan {
  diagnostics: AnalyticDiagnostics;
  launches: Launch[];
  initial: WaveState;
}
interface Problem {
  material: Material; F0: Vec3; pulses: Pulse[]; tEnd: number; fanStep?: number;
}
const fromState = (s: State): WaveState => [s.F[0], s.F[1], s.v[0], s.v[1]];
const asState = (w: WaveState): State => ({ F: [w[0],w[1]], v: [w[2],w[3]] });
const fromZone = (z: {F: Vec3; v: Vec3}): WaveState => [z.F[0],z.F[2],z.v[0],z.v[2]];
const dist = (a: WaveState,b: WaveState) => Math.hypot(...a.map((v,i)=>v-b[i]));
const energy = (mat: Material, w: WaveState) => energy1d(mat,[w[0],0,w[1]]) + (w[2]**2+w[3]**2)/2;
const flux = (mat: Material, w: WaveState) => {
  const T=traction(mat,[w[0],0,w[1]]);
  return [-w[2],-w[3],-T[0],-T[2]];
};
export function analyticRH(mat: Material, w: AnalyticWave): number {
  const l=flux(mat,w.left),r=flux(mat,w.right);
  return Math.hypot(...r.map((v,i)=>v-l[i]-w.lo*(w.right[i]-w.left[i])));
}
function jump(mat: Material,born: number,fam: Fam,G: number,left: WaveState,right: WaveState): AnalyticWave {
  const q=(w: WaveState) => {const f=flux(mat,w);return f[2]*w[2]+f[3]*w[3];};
  return {born,x0:0,fam,kind:'shock',lo:G,hi:G,left,right,
    dissipation:G*(energy(mat,right)-energy(mat,left))-(q(right)-q(left))};
}
function fromImpact(mat: Material,ex: ImpactSolution,born: number): AnalyticWave[] | null {
  if (ex.warnings.length || ex.waves.some(w=>w.family==='neutral')) return null;
  const out: AnalyticWave[]=[];
  for(let i=ex.waves.length-1;i>=0;i--){
    const w=ex.waves[i],left=fromZone(ex.zones[i+1]),right=fromZone(ex.zones[i]);
    if(dist(left,right)<1e-14)continue;
    if(w.kind==='shock')out.push(jump(mat,born,w.family as Fam,w.xiFront,left,right));
    else if(w.kind==='fan' && w.profile && w.profile.length>=2){
      const nodes=w.profile.map(p=>({xi:p.xi,w:fromZone(p)})).reverse();
      out.push({born,x0:0,fam:w.family as Fam,kind:'fan',lo:w.xiBack,hi:w.xiFront,left,right,nodes,dissipation:0});
    }else return null;
  }
  return out;
}
type CurvePiece = {G:number; behind:State; kind:'shock'|'simple'; fanXi?:[number,number]};
type Curve = {pieces:CurvePiece[]};
function curveWaves(mat:Material,a:WaveState,curves:{fam:Fam;curve:Curve}[],dir:1|-1,born:number,x0:number):AnalyticWave[]|null{
  const out:AnalyticWave[]=[];
  let ahead=a;
  for(const {fam,curve} of curves){
    const pcs=curve.pieces;
    for(let i=0;i<pcs.length;){
      const p=pcs[i],behind=fromState(p.behind);
      if(dist(ahead,behind)<1e-14){ahead=behind;i++;continue;}
      if(p.kind==='shock'){
        out.push({...jump(mat,born,fam,p.G,dir>0?behind:ahead,dir>0?ahead:behind),x0});
        ahead=behind;i++;continue;
      }
      // Только непрерывные шаги RK4, не секущие ударной адиабаты.
      if(!p.fanXi)return null;
      const start=ahead;
      const nodes:AnalyticNode[]=[{xi:p.fanXi[0],w:ahead}];
      while(i<pcs.length && pcs[i].kind==='simple'){
        const pc=pcs[i++];
        if(!pc.fanXi || Math.abs(pc.fanXi[0]-nodes.at(-1)!.xi)>1e-8)return null;
        ahead=fromState(pc.behind);
        nodes.push({xi:pc.fanXi[1],w:ahead});
      }
      if(dir>0)nodes.reverse();
      out.push({born,x0,fam,kind:'fan',lo:nodes[0].xi,hi:nodes.at(-1)!.xi,
        left:dir>0?ahead:start,right:dir>0?start:ahead,nodes,dissipation:0});
    }
  }
  return dir>0?out.reverse():out;
}
function fromCurves(mat:Material,a:WaveState,d:number,h:number,born:number,fanStep:number):AnalyticWave[]|null{
  const q=boundaryProblem({m:mat,continuousFans:true},asState(a),d,fanStep,h);
  return q?curveWaves(mat,a,[{fam:'fast',curve:q.fast},{fam:'slow',curve:q.slow}],1,born,0):null;
}
function validSequence(mat:Material,waves:AnalyticWave[],left:WaveState,right:WaveState):boolean {
  let previous:AnalyticWave|undefined;
  for(const w of waves){
    if(!(Number.isFinite(w.lo) && w.hi>=w.lo && Number.isFinite(w.hi)) || ![...w.left,...w.right].every(Number.isFinite))return false;
    if(previous && (previous.hi>w.lo+2e-9 || dist(previous.right,w.left)>1e-10))return false;
    const dir=(w.lo+w.hi)<0?-1:1;
    const family=dir<0?(w.fam==='fast'?0:1):(w.fam==='slow'?2:3);
    if(w.kind==='shock'){
      const q=jumpDiagnostics(mat,w.left,w.right,w.lo);
      if(!(q.rhNorm<=1e-11 && q.dissipation>=-q.dissipationTolerance && w.dissipation>=-1e-13))return false;
      const ls=q.leftSpectrum,rs=q.rightSpectrum;
      if ((!ls.speeds && ls.status!=='directional-origin') || (!rs.speeds && rs.status!=='directional-origin')) return false;
      const l=ls.speeds,r=rs.speeds;
      // В регулярной области используем эволюционную проверку Лакса
      // (нестрого: контакт и касание составной волны допустимы).
      const tol=2e-7*Math.max(1,Math.abs(w.lo));
      if(l&&r&&(w.lo>l[family]+tol||w.lo<r[family]-tol||
        (family>0&&w.lo<l[family-1]-tol)||(family<3&&w.lo>r[family+1]+tol)))return false;
    }else{
      const n=w.nodes!;
      if(!(w.hi>w.lo) || n.some((p,i)=>!Number.isFinite(p.xi)||!p.w.every(Number.isFinite)||(i>0 && p.xi<=n[i-1].xi))
        || dist(w.left,n[0].w)>1e-10 || dist(w.right,n.at(-1)!.w)>1e-10)return false;
      for(let j=0;j<n.length;j++){
        const p=n[j], spectrum=planeSpectrum(mat,p.w[0],p.w[1]);
        let speeds=spectrum.speeds;
        if(spectrum.status==='directional-origin' && (j===0 || j===n.length-1)) {
          // One-sided limit along this wave's own resolved strain direction.
          const near=n[j===0?1:j-1].w;
          speeds=planeSpectrum(mat,near[0],near[1]).speeds;
        }
        if(!speeds || Math.abs(speeds[family]-p.xi)>2e-6*Math.max(1,Math.abs(p.xi)))return false;
      }
    }
    previous=w;
  }
  if(!waves.length)return dist(left,right)<1e-10;
  return dist(waves[0].left,left)<1e-10 && dist(waves.at(-1)!.right,right)<1e-10;
}
function valid(mat:Material,waves:AnalyticWave[],a:WaveState,d:number,h:number):boolean{
  const left=waves[0]?.left??a;
  return waves.every(w=>w.lo>0) && validSequence(mat,waves,left,a) && Math.hypot(left[2]-d,left[3]-h)<1e-10;
}
function sonic(waves:AnalyticWave[]){
  for(let i=0;i<waves.length;i++){
    const w=waves[i];
    if(w.kind!=='shock')continue;
    const l=waves[i-1],r=waves[i+1];
    if(l?.kind==='fan' && l.fam===w.fam && Math.abs(l.hi-w.lo)<2e-9)w.sonic=-1;
    else if(r?.kind==='fan' && r.fam===w.fam && Math.abs(r.lo-w.hi)<2e-9)w.sonic=1;
  }
  return waves;
}
/** Validate the actual continuous integral curves, their ordering and all physical jumps. */
export function certifiedRiemannWaves(material:Material,left:WaveState,right:WaveState,t:number,x:number,
  rp:NonNullable<ReturnType<typeof riemannProblem>>):AnalyticWave[]|null {
  const l=curveWaves(material,left,[{fam:'fast',curve:rp.LF},{fam:'slow',curve:rp.LS}],-1,t,x);
  const r=curveWaves(material,right,[{fam:'fast',curve:rp.RF},{fam:'slow',curve:rp.RS}],1,t,x);
  if(!l || !r)return null;
  const result=[...l,...r];
  return validSequence(material,result,left,right)?sonic(result):null;
}
function solveMeeting(prob:Problem,left:WaveState,right:WaveState,t:number,x:number):AnalyticWave[]|null{
  if(dist(left,right)<1e-13)return [];
  try{
    const rp=riemannProblem({m:prob.material,continuousFans:true},asState(left),asState(right),prob.fanStep??2.5e-4);
    if(!rp)return null;
    return certifiedRiemannWaves(prob.material,left,right,t,x,rp);
  }catch{return null;}
}
function launch(prob:Problem,a:WaveState,d:number,h:number,born:number):AnalyticWave[]|null {
  let waves:AnalyticWave[]|null=null;
  try {
    // Одноосная ненапряжённая среда: локальные волновые кривые обрабатывают
    // вырожденные разрывы без фиктивной касательной матрицы в нуле.
    if(Math.hypot(a[0],a[1])>1e-12 && (a[1]!==0 || h!==0)){
      const ex=solveImpact({material:prob.material,F0:[a[0],0,a[1]],v0:[a[2],0,a[3]],
        bc:{type:'velocity',d,h},noWaveCurves:true});
      if(ex)waves=fromImpact(prob.material,ex,born);
    }
    if(!waves || !valid(prob.material,waves,a,d,h))waves=fromCurves(prob.material,a,d,h,born,prob.fanStep??2.5e-4);
  }catch{return null;}
  if(!waves || !valid(prob.material,waves,a,d,h))return null;
  return sonic(waves);
}
export const analyticPosition=(w:AnalyticWave,c:number,t:number)=>w.x0+c*Math.max(0,t-w.born);
/** Левый временной след: в точности в момент события сохраняются входящие волны. */
export function analyticWavesAt(d:AnalyticDiagnostics,t:number):AnalyticWave[]{
  return d.waves.filter(w=>w.born<t && (w.end===undefined||w.end>=t))
    .sort((a,b)=>{
      const dx=analyticPosition(a,a.lo,t)-analyticPosition(b,b.lo,t);
      return Math.abs(dx)>1e-13?dx:b.lo-a.lo;
    });
}
export function planAnalytic(prob:Problem,L:number):AnalyticPlan {
  const initial:WaveState=[prob.F0[0],prob.F0[2],0,0];
  let boundary=initial,dCur=0,hCur=0;
  const launches:Launch[]=[],events:AnalyticEvent[]=[];
  const waves:AnalyticWave[]=[],active:AnalyticWave[]=[];
  const changes=[...new Set([0,...prob.pulses.flatMap(p=>[p.start,p.start+p.duration])])]
    .filter(t=>t>=0 && t<prob.tEnd).sort((a,b)=>a-b);
  let until=0,reason:AnalyticDiagnostics['reason']='horizon',x=0,index=0;
  let interactionType:AnalyticDiagnostics['interactionType'];
  const tol=1e-12*Math.max(1,L),pos=analyticPosition;
  const accept=(newWaves:AnalyticWave[])=>waves.push(...newWaves);
  const replace=(i:number,count:number,out:AnalyticWave[])=>{
    const incoming=active.slice(i,i+count);
    for(const w of incoming)w.end=until;
    active.splice(i,count,...out);accept(out);
    return incoming;
  };
  for(let guard=0;guard<10000;guard++){
    let hit=changes[index]??prob.tEnd;
    let cause:'boundary'|'horizon'|'collision'|'reflection'|'outflow'=index<changes.length?'boundary':'horizon';
    let hitX=0,at=-1;
    for(let i=0;i+1<active.length;i++){
      const l=active[i],r=active[i+1];
      if(l.hi<=r.lo+1e-12)continue;
      const tau=(r.x0-r.lo*r.born-l.x0+l.hi*l.born)/(l.hi-r.lo);
      if(tau>=until-1e-12 && tau<=hit && tau<prob.tEnd){
        hit=Math.max(until,tau);cause='collision';hitX=pos(l,l.hi,hit);at=i;
      }
    }
    if(active.length && active[0].lo<0){
      const w=active[0],tau=w.born-w.x0/w.lo;
      if(tau>=until-1e-12 && tau<=hit && tau<prob.tEnd){hit=Math.max(until,tau);cause='reflection';hitX=0;at=0;}
    }
    for(const w of active){
      if(w.hi<=0)continue;
      const tau=w.born+(L-w.x0)/w.hi;
      if(tau>=until-1e-12 && tau<=hit && tau<prob.tEnd){hit=Math.max(until,tau);cause='outflow';hitX=L;}
    }
    until=hit;x=hitX;
    if(cause==='horizon')break;
    if(cause==='outflow'){reason='outflow';break;}
    if(cause==='collision'){
      let i=at,j=at+1;
      // Одновременная встреча: нельзя решить пару, оставив третью волну в той же точке.
      while(i>0 && Math.abs(pos(active[i-1],active[i-1].hi,until)-x)<tol)i--;
      while(j+1<active.length && Math.abs(pos(active[j+1],active[j+1].lo,until)-x)<tol)j++;
      const parents=active.slice(i,j+1),fans=parents.filter(w=>w.kind==='fan').length;
      if(fans){reason='interaction';interactionType=fans===parents.length?'fan-fan':'shock-fan';break;}
      const left=parents[0].left,right=parents.at(-1)!.right;
      const out=solveMeeting(prob,left,right,until,x);
      if(!out){reason='interaction';interactionType='shock-shock';break;}
      const incoming=replace(i,j-i+1,out);
      events.push({t:until,x,type:'collision',left,right,incoming,outgoing:out});
      continue;
    }
    // Изменение граничной скорости и одновременное отражение решаются одной краевой задачей.
    let count=0,a=boundary;
    if(cause==='reflection'){
      while(count<active.length && Math.abs(pos(active[count],active[count].lo,until))<tol){
        if(active[count].kind==='fan'){reason='interaction';interactionType='fan-boundary';break;}
        a=active[count].right;count++;
      }
      if(reason==='interaction')break;
    }
    const change=changes[index]!==undefined && Math.abs(changes[index]-until)<1e-12;
    const [d,h]=change?boundaryMotion(prob.pulses,changes[index]):[dCur,hCur];
    if(!count && Math.hypot(d-a[2],h-a[3])<1e-13){index++;continue;}
    const local= Math.hypot(d-a[2],h-a[3])<1e-13 ? [] : launch(prob,a,d,h,until);
    if(!local){reason='boundary-solver';break;}
    if(!local.length && !count){reason='boundary-solver';break;}
    if(change)index++;
    const after=local[0]?.left??a;
    const type=count?'reflection':'boundary';
    const incoming=replace(0,count,local);
    launches.push({t:until,before:a,after,d,h,waves:local,type});
    events.push({t:until,x:0,type,left:boundary,right:a,d,h,incoming,outgoing:local});
    boundary=after;dCur=d;hCur=h;
    if(guard===9999){reason='interaction';break;}
  }
  // Не выдаём исчерпание лимита за достижение горизонта.
  if(reason==='horizon' && until<prob.tEnd){reason='interaction';}
  return {initial,launches,diagnostics:{until,reason,x,interactionType,launches:launches.filter(l=>l.type!=='reflection').length,
    interactions:events.filter(e=>e.type==='collision').length,singularDiscontinuities:waves.filter(w=>w.kind==='shock'&&(Math.hypot(w.left[0],w.left[1])<=1e-11||Math.hypot(w.right[0],w.right[1])<=1e-11)).length,reflections:events.filter(e=>e.type==='reflection').length,events,
    fans:waves.filter(w=>w.kind==='fan').length,discontinuities:waves.filter(w=>w.kind==='shock').length,
    maxRHResidual:Math.max(0,...waves.filter(w=>w.kind==='shock').map(w=>analyticRH(prob.material,w))),waves}};
}
export interface SpatialNode {x:number;w:WaveState}
/** Непрерывные узлы интегральной кривой; двойной узел только на разрыве. */
export function analyticNodes(plan:Pick<AnalyticPlan,'diagnostics'|'initial'>,t:number,L:number):SpatialNode[] {
  const active=analyticWavesAt(plan.diagnostics,t);
  const out:SpatialNode[]=[{x:0,w:active[0]?.left??plan.initial}];
  for(const w of active){
    if(w.kind==='shock')out.push({x:analyticPosition(w,w.lo,t),w:w.left},{x:analyticPosition(w,w.lo,t),w:w.right});
    else for(const p of w.nodes!)out.push({x:analyticPosition(w,p.xi,t),w:p.w});
  }
  out.push({x:L,w:plan.initial});
  // Округление в момент касания; нулевая длина допустима.
  for(let i=1;i<out.length;i++)out[i].x=Math.max(out[i-1].x,Math.min(L,out[i].x));
  return out;
}
/** Интеграл по кусочно-линейному профилю, без усреднения через скачок. */
export function analyticAverage(nodes:SpatialNode[],a:number,b:number):WaveState {
  const q:WaveState=[0,0,0,0];
  for(let i=1;i<nodes.length;i++){
    const l=nodes[i-1],r=nodes[i],lo=Math.max(a,l.x),hi=Math.min(b,r.x);
    if(hi<=lo)continue;
    const u=((lo+hi)/2-l.x)/(r.x-l.x);
    for(let k=0;k<4;k++)q[k]+=(hi-lo)*(l.w[k]+u*(r.w[k]-l.w[k]))/(b-a);
  }
  return q;
}
export function analyticBoundaryIntegrals(plan:AnalyticPlan,mat:Material,t:number) {
  let ub=0,ub3=0,work=0,shockDiss=0;
  for(let i=0;i<plan.launches.length;i++){
    const l=plan.launches[i],dt=Math.max(0,Math.min(t,plan.launches[i+1]?.t??t)-l.t);
    ub+=l.d*dt;ub3+=l.h*dt;
    const f=flux(mat,l.after);work+=(l.d*f[2]+l.h*f[3])*dt;
  }
  for(const w of plan.diagnostics.waves)shockDiss+=w.dissipation*Math.max(0,Math.min(t,w.end??t)-w.born);
  return {ub,ub3,work,shockDiss};
}
export function analyticBalances(plan:AnalyticPlan,mat:Material,t:number,L:number,nodes=analyticNodes(plan,t,L)) {
  const b=analyticBoundaryIntegrals(plan,mat,t);
  let energyGain=0,kin=0,kin3=0;
  const e0=energy(mat,plan.initial);
  for(let i=1;i<nodes.length;i++){
    const l=nodes[i-1],r=nodes[i],dx=r.x-l.x;
    if(dx<=0)continue;
    kin+=dx*((l.w[0]+r.w[0])/2-plan.initial[0]);
    kin3+=dx*((l.w[1]+r.w[1])/2-plan.initial[1]);
    // Квадратура Гаусса по непрерывному интерполированному профилю.
    for(const [u,weight] of [[0.5-Math.sqrt(3/5)/2,5/18],[0.5,4/9],[0.5+Math.sqrt(3/5)/2,5/18]]){
      const w=l.w.map((v,k)=>v+u*(r.w[k]-v)) as WaveState;
      energyGain+=dx*weight*(energy(mat,w)-e0);
    }
  }
  return {...b,energyGain,kinematicError:kin+b.ub,shearKinematicError:kin3+b.ub3};
}
