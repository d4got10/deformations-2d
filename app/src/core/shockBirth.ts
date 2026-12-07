/**
 * Детектор сформировавшегося скачка в гладкой расчётной области.
 * Сближение характеристик — индикатор компрессии, не доказательство разрыва.
 * Для выделения требуется резкий переход, RH-совместимость, компрессия
 * именно одного семейства и энергетическая допустимость.
 */
import type { Material } from './material.ts';
import { traction, energy1d } from './material1d.ts';
import { planeSpectrum } from './specialStates.ts';
import type { WaveState } from './semianalytic.ts';

export interface BirthCandidate {
  face:number; x:number; G:number; family:number;
  left:WaveState; right:WaveState;
  strength:number; relativeRH:number; dissipation:number;
  compression:number; predictedCrossing:number; sharpness:number;
}
export interface CrossingEstimate { delay:number; x:number; family:number; face:number }
export interface BirthScan {
  crossing?:CrossingEstimate;
  candidate?: BirthCandidate;
  minCrossing?:number;
  compressionPairs:number;
  singularPairs:number;
}
const state=(U:Float64Array,i:number)=>Array.from(U.subarray(4*i,4*i+4)) as WaveState;
const difference=(a:WaveState,b:WaveState)=>Math.hypot(...a.map((v,k)=>v-b[k]));
function traction2(m:Material,p:number,s:number){
  const T=traction(m,[p,0,s]);return [T[0],T[2]] as const;
}
/** Независимая проверка без выбора касательной матрицы в направленно-негладком нуле. */
export function characteristicSpeeds(m:Material,w:WaveState):number[]|null{
  const [p,s]=w,scale=Math.hypot(p,s);
  if(!(scale>1e-11))return null;
  const e=1e-6*scale;
  const pl=traction2(m,p-e,s),pr=traction2(m,p+e,s);
  const sl=traction2(m,p,s-e),sr=traction2(m,p,s+e);
  const a=(pr[0]-pl[0])/(2*e),d=(sr[1]-sl[1])/(2*e),b=((pr[1]-pl[1])+(sr[0]-sl[0]))/(4*e);
  const tr=(a+d)/2,delta=Math.hypot((a-d)/2,b);
  if(!(tr>delta && Number.isFinite(tr+delta)))return null;
  const cf=Math.sqrt(tr+delta),cs=Math.sqrt(tr-delta);
  return [-cf,-cs,cs,cf];
}
export function scanShockBirth(m:Material,xs:Float64Array,U:Float64Array,trackTol=1e-9):BirthScan{
  const n=xs.length-1;
  let candidate:BirthCandidate|undefined,crossing:CrossingEstimate|undefined,compressionPairs=0,singularPairs=0;
  // Два объёма с каждой стороны: не принимать существующий фронт/срез
  // или его непосредственно прилегающий численный след за новый скачок.
  for(let face=2;face<=n-2;face++){
    const l=state(U,face-1),r=state(U,face);
    const dp=r[0]-l[0],ds=r[1]-l[1],strength=Math.hypot(dp,ds);
    const scale=Math.max(Math.hypot(l[0],l[1]),Math.hypot(r[0],r[1]),trackTol);
    if(strength<Math.max(trackTol*10,1e-4*scale))continue;
    const L=planeSpectrum(m,l[0],l[1]).speeds,R=planeSpectrum(m,r[0],r[1]).speeds;
    if(!L||!R){singularPairs++;continue;}
    // Скорость из кинематического скачка; исключаем смесь разных семейств.
    const G=-((r[2]-l[2])*dp+(r[3]-l[3])*ds)/(strength*strength);
    if(!Number.isFinite(G)||Math.abs(G)<1e-8)continue;
    const velRH=Math.hypot(r[2]-l[2]+G*dp,r[3]-l[3]+G*ds);
    if(velRH>0.15*Math.abs(G)*strength)continue;
    const dx=(xs[face+1]-xs[face-1])/2;
    let family=-1,compression=0,predictedCrossing=Infinity;
    for(let j=0;j<4;j++){
      const c=L[j]-R[j],margin=1e-8*Math.max(1,Math.abs(G));
      if(c<=margin || G<R[j]+margin||G>L[j]-margin)continue;
      if((j>0 && G<=L[j-1]) || (j<3 && G>=R[j+1]))continue;
      if(family>=0){family=-2;break;}
      family=j;compression=c;predictedCrossing=dx/c;
    }
    if(family<0)continue;
    compressionPairs++;
    if (!crossing || predictedCrossing < crossing.delay) {
      const center=(xs[face-1]+xs[face])/2;
      crossing={delay:predictedCrossing,x:center+L[family]*predictedCrossing,family,face};
    }
    // Непрерывный градиент отслеживается в диагностике, но не превращается
    // в разрыв. Нужен переход между почти постоянными следами.
    const jump=difference(l,r),neighbor=Math.max(difference(state(U,face-2),l),difference(r,state(U,face+1)),1e-15);
    const sharpness=jump/neighbor;
    if(sharpness<4 || strength<0.02*scale)continue;
    const Tl=traction2(m,l[0],l[1]),Tr=traction2(m,r[0],r[1]);
    const stressRH=Math.hypot(Tr[0]-Tl[0]-G*G*dp,Tr[1]-Tl[1]-G*G*ds);
    const relativeRH=Math.hypot(velRH,stressRH)/Math.max(Math.abs(G)*strength,G*G*strength,1e-20);
    if(relativeRH>1e-3)continue;
    const work=.5*((Tl[0]+Tr[0])*dp+(Tl[1]+Tr[1])*ds);
    const D=G*(energy1d(m,[r[0],0,r[1]])-energy1d(m,[l[0],0,l[1]])-work);
    if(D<-(1e-7*Math.abs(G*work)+1e-20))continue;
    const q={face,x:xs[face],G,family,left:l,right:r,strength,relativeRH,dissipation:D,compression,predictedCrossing,sharpness};
    if(!candidate||q.strength>candidate.strength)candidate=q;
  }
  return {candidate,crossing,minCrossing:crossing?.delay,compressionPairs,singularPairs};
}
/** Деление консервативных объёмов в существующей грани: ни одно среднее не меняется. */
export function splitConservedGrid(xs:Float64Array,U:Float64Array,face:number){
  if(!(face>0&&face<xs.length-1))throw new Error('Грань вне расчётной области');
  return {left:{xs:xs.slice(0,face+1),U:U.slice(0,4*face)},right:{xs:xs.slice(face),U:U.slice(4*face)}};
}
