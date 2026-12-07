/** Single outgoing, self-similar boundary step. Both tangential velocities are prescribed.
 * Isotropy gives radial fast/slow waves and a rotation preserving |shear strain|.
 * The neutral jump obeys v_after = v_before + c_rot (F_before - F_after). */
import { solveImpact } from './impact.ts';
import { boundaryProblem, type State } from './fronts.ts';
import { energy1d, traction, shearStiffness, type Vec3 } from './material1d.ts';
import type { Material } from './material.ts';

export interface Knot { xi:number; F:Vec3; v:Vec3 }
export interface Band { family:'fast'|'neutral'|'slow'; kind:'shock'|'rotation'|'fan'|'ray'|'contact'; points:Knot[] }
export interface Packet { bands:Band[]; initial:Knot; wall:Knot; boundaryError:number; warnings:string[] }
const radius = (a:Vec3) => Math.hypot(a[1],a[2]);
const rest = (F:Vec3):Knot => ({xi:0,F,v:[0,0,0]});

function radial(material:Material,F0:Vec3,d:number,h:number,fanStep?:number) {
  const bands:Band[]=[];
  const warnings:string[]=[];
  if(fanStep===undefined){
    const sol=solveImpact({material,F0,bc:{type:'velocity',d,h},noWaveCurves:true});
    if(!sol)throw Error('Радиальная краевая задача не решена');
    warnings.push(...sol.warnings);
    sol.waves.forEach((w,i)=>{
      const points=w.profile ?? [{xi:w.xiFront,...sol.zones[i]},{xi:w.xiBack,...sol.zones[i+1]}];
      bands.push({family:w.family,kind:w.kind,points});
    });
  } else {
    const start:State={F:[F0[0],F0[2]],v:[0,0]};
    const sol=boundaryProblem({m:material},start,d,fanStep,h);
    if(!sol)throw Error('Краевая задача метода фронтов не решена');
    let current=start;
    for(const family of ['fast','slow'] as const){
      for(const pc of sol[family].pieces){
        const points=[current,pc.behind].map((s):Knot=>({xi:pc.G,F:[s.F[0],0,s.F[1]],v:[s.v[0],0,s.v[1]]}));
        bands.push({family,kind:pc.kind==='simple'?'ray':'shock',points}); current=pc.behind;
      }
    }
  }
  return {bands,warnings};
}

/** Rotates a whole radial solution around the normal, preserving velocities relative to
 * the state immediately behind the neutral wave. F0 lies along positive x3 in this study. */
export function obliquePacket(material:Material,F0:Vec3,target:Vec3,fanStep?:number):Packet {
  if(F0[1]!==0||F0[2]<=0)throw Error('Требуется начальный сдвиг вдоль положительной оси x₃');
  const initial=rest(F0);
  for(const position of ['after-fast','after-slow'] as const){
    let h=target[2]-Math.hypot(target[1],target[2])*.25;
    for(let iteration=0;iteration<22;iteration++){
      const {bands,warnings}=radial(material,F0,target[0],h,fanStep);
      const firstSlow=bands.findIndex(w=>w.family==='slow');
      const cut=position==='after-fast' && firstSlow>=0 ? firstSlow : bands.length;
      const pivot=cut?bands[cut-1].points.at(-1)!:initial;
      const c=Math.sqrt(shearStiffness(material,pivot.F));
      const a=pivot.v[2]+c*pivot.F[2];
      const radialSpeed=Math.hypot(target[1],target[2]-a);
      if(!(radialSpeed>0))throw Error('Направление поляризации вырождено');
      const next=a-radialSpeed;
      if(Math.abs(next-h)>2e-11){h=next;continue}
      const e=[-target[1]/radialSpeed,(a-target[2])/radialSpeed];
      const rotating=Math.hypot(e[0],e[1]-1)>1e-9;
      const hi=cut?bands[cut-1].points.at(-1)!.xi:Infinity;
      const lo=cut<bands.length?bands[cut].points[0].xi:0;
      if(rotating && (c>hi+1e-8||c<lo-1e-8))break;
      const turn=(q:Knot):Knot=>({xi:q.xi,F:[q.F[0],q.F[2]*e[0],q.F[2]*e[1]],
        v:[q.v[0],(q.v[2]-a)*e[0],a+(q.v[2]-a)*e[1]]});
      const out=bands.slice(0,cut);
      if(rotating)out.push({family:'neutral',kind:'rotation',points:[{...pivot,xi:c},{...turn(pivot),xi:c}]});
      out.push(...bands.slice(cut).map(w=>({...w,points:w.points.map(turn)})));
      const wall=out.at(-1)?.points.at(-1)??initial;
      const boundaryError=Math.hypot(...target.map((v,i)=>v-wall.v[i]));
      if(boundaryError>1e-8)throw Error('Не замкнулась скорость границы');
      return {bands:out,initial,wall,boundaryError,warnings};
    }
  }
  throw Error('Не найден согласованный порядок для волны поворота');
}

export interface Conewise { Kminus:number; Kplus:number; mu:number }
export function cleTraction(m:Conewise,p:number,g:number,s:number):Vec3 {
  return [((p<0?m.Kminus:m.Kplus)+4*m.mu/3)*p,m.mu*g,m.mu*s];
}
export function cleEnergy(m:Conewise,F:Vec3){
  const t=cleTraction(m,...F);return F.reduce((sum,v,i)=>sum+v*t[i],0)/2;
}
/** Exact two outgoing contacts while both end states stay on the same volumetric branch. */
export function clePacket(m:Conewise,F0:Vec3,v:Vec3):Packet {
  if(Math.min(m.Kminus,m.Kplus,m.mu)<=0)throw Error('Модули должны быть положительны');
  const cp=Math.sqrt((F0[0]<0?m.Kminus:m.Kplus)+4*m.mu/3),cs=Math.sqrt(m.mu);
  const p=F0[0]-v[0]/cp;
  if(F0[0]*p<=0)throw Error('Аналитический эталон требует одной объёмной ветви');
  const initial=rest(F0), bands:Band[]=[];
  let wall=initial;
  if(v[0]!==0){
    wall={xi:cp,F:[p,F0[1],F0[2]],v:[v[0],0,0]};
    bands.push({family:'fast',kind:'contact',points:[{...initial,xi:cp},wall]});
  }
  if(radius(v)>0){
    const back:Knot={xi:cs,F:[p,F0[1]-v[1]/cs,F0[2]-v[2]/cs],v};
    bands.push({family:'slow',kind:'contact',points:[{...wall,xi:cs},back]});wall=back;
  }
  return {initial,wall,bands,boundaryError:0,warnings:[]};
}

export function jumpChecks(m:Material,bands:Band[]){
  let rh=0,minD=Infinity;
  for(const w of bands){
    if(w.kind==='fan')continue;
    const [a,b]=w.points, T=traction(m,a.F),S=traction(m,b.F),c=a.xi;
    rh=Math.max(rh,...T.map((t,i)=>Math.abs(t-S[i]+c*(a.v[i]-b.v[i]))),
      ...a.F.map((f,i)=>Math.abs(a.v[i]-b.v[i]+c*(f-b.F[i]))));
    const energy=(q:Knot)=>energy1d(m,q.F)+q.v.reduce((s,u)=>s+u*u,0)/2;
    if(w.kind!=='ray')minD=Math.min(minD,T.reduce((s,t,i)=>s+t*a.v[i]-S[i]*b.v[i],0)+c*(energy(a)-energy(b)));
  }
  return {rh,minD:Number.isFinite(minD)?minD:null};
}
