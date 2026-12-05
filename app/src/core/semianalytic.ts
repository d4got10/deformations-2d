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
import { boundaryProblem, type Fam, type State } from './fronts.ts';
import { solveImpact, type ImpactSolution } from './impact.ts';

export type WaveState = [number, number, number, number];
export interface AnalyticNode { xi: number; w: WaveState }
export interface AnalyticWave {
  born: number;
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
}
export interface AnalyticDiagnostics {
  until: number;
  reason: 'horizon' | 'interaction' | 'boundary-solver' | 'outflow';
  x: number;
  launches: number;
  fans: number;
  discontinuities: number;
  maxRHResidual: number;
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
  return {born,fam,kind:'shock',lo:G,hi:G,left,right,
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
      out.push({born,fam:w.family as Fam,kind:'fan',lo:w.xiBack,hi:w.xiFront,left,right,nodes,dissipation:0});
    }else return null;
  }
  return out;
}
function fromCurves(mat: Material,a: WaveState,d: number,h: number,born: number,fanStep: number): AnalyticWave[] | null {
  const q=boundaryProblem({m:mat,continuousFans:true},asState(a),d,fanStep,h);
  if(!q)return null;
  const reversed: AnalyticWave[]=[];
  let ahead=a;
  for(const fam of ['fast','slow'] as const){
    const pcs=q[fam].pieces;
    for(let i=0;i<pcs.length;){
      const p=pcs[i],behind=fromState(p.behind);
      if(dist(ahead,behind)<1e-14){ahead=behind;i++;continue;}
      if(p.kind==='shock'){
        reversed.push(jump(mat,born,fam,p.G,behind,ahead));ahead=behind;i++;continue;
      }
      // Только доказанно непрерывные шаги RK4. Секущие Hugoniot нельзя
      // изображать непрерывным веером, даже если они помечены как simple.
      if(!p.fanXi)return null;
      const right=ahead;
      const nodes:AnalyticNode[]=[{xi:p.fanXi[0],w:ahead}];
      while(i<pcs.length && pcs[i].kind==='simple'){
        const pc=pcs[i++];
        if(!pc.fanXi || Math.abs(pc.fanXi[0]-nodes.at(-1)!.xi)>1e-8)return null;
        ahead=fromState(pc.behind);
        nodes.push({xi:pc.fanXi[1],w:ahead});
      }
      nodes.reverse();
      reversed.push({born,fam,kind:'fan',lo:nodes[0].xi,hi:nodes.at(-1)!.xi,left:ahead,right,nodes,dissipation:0});
    }
  }
  return reversed.reverse();
}
function valid(mat: Material,waves:AnalyticWave[],a:WaveState,d:number,h:number):boolean {
  let previous:AnalyticWave|undefined;
  for(const w of waves){
    if(!(w.lo>0 && w.hi>=w.lo && Number.isFinite(w.hi)) || ![...w.left,...w.right].every(Number.isFinite))return false;
    if(previous && (previous.hi>w.lo+2e-9 || dist(previous.right,w.left)>1e-10))return false;
    if(w.kind==='shock'){
      if(analyticRH(mat,w)>1e-11 || w.dissipation< -1e-13)return false;
    }else{
      const n=w.nodes!;
      if(!(w.hi>w.lo) || n.some((p,i)=>!Number.isFinite(p.xi)||!p.w.every(Number.isFinite)||(i>0 && p.xi<=n[i-1].xi))
        || dist(w.left,n[0].w)>1e-10 || dist(w.right,n.at(-1)!.w)>1e-10)return false;
    }
    previous=w;
  }
  const end=waves[0]?.left??a;
  // Конечное состояние справа совпадает с исходным; скорость у границы задана.
  return dist(waves.at(-1)?.right??a,a)<1e-10 && Math.hypot(end[2]-d,end[3]-h)<1e-10;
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
  for(let i=0;i<waves.length;i++){
    const w=waves[i];
    if(w.kind!=='shock')continue;
    const l=waves[i-1],r=waves[i+1];
    if(l?.kind==='fan' && l.fam===w.fam && Math.abs(l.hi-w.lo)<2e-9)w.sonic=-1;
    else if(r?.kind==='fan' && r.fam===w.fam && Math.abs(r.lo-w.hi)<2e-9)w.sonic=1;
  }
  return waves;
}
const pos = (w:AnalyticWave,c:number,t:number) => c*Math.max(0,t-w.born);
export function planAnalytic(prob:Problem,L:number):AnalyticPlan {
  const initial:WaveState=[prob.F0[0],prob.F0[2],0,0];
  let boundary=initial;
  const launches:Launch[]=[];
  const waves:AnalyticWave[]=[];
  const changes=[...new Set([0,...prob.pulses.flatMap(p=>[p.start,p.start+p.duration])])]
    .filter(t=>t>=0 && t<prob.tEnd).sort((a,b)=>a-b);
  let until=0,reason:AnalyticDiagnostics['reason']='horizon',x=0;
  // waves хранятся в пространственном порядке. Пока пакеты не встретились,
  // их соседние границы движутся по прямым; событий внутри веера нет.
  for(const t of [...changes,prob.tEnd]){
    let hit=t;
    let cause: typeof reason | 'interaction' | 'outflow' = 'horizon';
    let hitX=0;
    for(let i=0;i+1<waves.length;i++){
      const l=waves[i],r=waves[i+1];
      if(l.born===r.born || l.hi<=r.lo)continue;
      const tau=(l.hi*l.born-r.lo*r.born)/(l.hi-r.lo);
      if(tau>=until-1e-12 && tau<=hit){
        hit=Math.max(until,tau);cause='interaction';hitX=pos(l,l.hi,hit);
      }
    }
    for(const w of waves){
      const tau=w.born+L/w.hi;
      if(tau>=until-1e-12 && tau<=hit){
        hit=Math.max(until,tau);cause='outflow';hitX=L;
      }
    }
    if(cause!=='horizon'){until=hit;reason=cause;x=hitX;break;}
    until=t;
    if(t===prob.tEnd)break;
    const [d,h]=boundaryMotion(prob.pulses,t);
    if(Math.hypot(d-boundary[2],h-boundary[3])<1e-13)continue;
    const local=launch(prob,boundary,d,h,t);
    if(!local?.length){reason='boundary-solver';break;}
    const after=local[0].left;
    launches.push({t,before:boundary,after,d,h,waves:local});
    boundary=after;
    waves.unshift(...local);
  }
  return {initial,launches,diagnostics:{until,reason,x,launches:launches.length,
    fans:waves.filter(w=>w.kind==='fan').length,discontinuities:waves.filter(w=>w.kind==='shock').length,
    maxRHResidual:Math.max(0,...waves.filter(w=>w.kind==='shock').map(w=>analyticRH(prob.material,w))),waves}};
}
export interface SpatialNode {x:number;w:WaveState}
/** Непрерывные узлы интегральной кривой; двойной узел только на разрыве. */
export function analyticNodes(plan:Pick<AnalyticPlan,'diagnostics'|'initial'>,t:number,L:number):SpatialNode[] {
  const active=plan.diagnostics.waves.filter(w=>w.born<t);
  const out:SpatialNode[]=[{x:0,w:active[0]?.left??plan.initial}];
  for(const w of active){
    if(w.kind==='shock')out.push({x:pos(w,w.lo,t),w:w.left},{x:pos(w,w.lo,t),w:w.right});
    else for(const p of w.nodes!)out.push({x:pos(w,p.xi,t),w:p.w});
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
  for(const w of plan.diagnostics.waves)shockDiss+=w.dissipation*Math.max(0,t-w.born);
  return {ub,ub3,work,shockDiss};
}
export function analyticBalances(plan:AnalyticPlan,mat:Material,t:number,L:number) {
  const b=analyticBoundaryIntegrals(plan,mat,t);
  let energyGain=0,kin=0,kin3=0;
  const nodes=analyticNodes(plan,t,L),e0=energy(mat,plan.initial);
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
