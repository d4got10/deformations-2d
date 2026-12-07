import { normalize } from './material.ts';
import { traction, shearStiffness, type Vec3 } from './material1d.ts';
import { MATERIAL_2, IMPACT_PRESETS, DISSERTATION_CH2 } from './presets.ts';
import { solveImpact } from './impact.ts';
import { newton } from './newton.ts';
import { planeSpectrum } from './specialStates.ts';
import { clePacket, cleTraction, cleEnergy, obliquePacket, jumpChecks, type Packet, type Conewise } from './oblique.ts';
import { simulate, type FluxLaw } from './fv1d.ts';

export const studyVersion='dudko-oblique-v1';
export const printed=IMPACT_PRESETS['§2.4.2 косой удар, материал 2 (рис. 18)'];
export const material=normalize(MATERIAL_2);
export const initial=printed.F0;
export const T=.4, length=.5;
export const fanSteps=[.00025,.000125,.0000625];
export const grids=[120,240,480];
export function anchor(){
  const sol=solveImpact({...printed,material});
  if(!sol||sol.warnings.length)throw Error('Не воспроизведена опорная постановка');
  return {F0:initial,bc:printed.bc,velocity:sol.zones.at(-1)!.v,material,
    calculated:sol.waves.map(w=>[w.label,w.xiFront,w.xiBack]),figure:DISSERTATION_CH2.fig18};
}
export function calibrate():Conewise {
  const mu=shearStiffness(material,initial);
  const bulk=(p:number)=>planeSpectrum(material,p,initial[2]).eigenvalues![1]-4*mu/3;
  return {mu,Kminus:bulk(initial[0]),Kplus:bulk(-initial[0])};
}
/** At zero slow-wave strength only the fast shock and rotation remain.
 * Allowed wall shear velocities then lie on a circle; intersect with the chosen straight loading path. */
export function transitionFactors(v:Vec3){
  const T0=traction(material,initial),d=v[0];
  const root=newton(([p,s,c])=>{
    const t=traction(material,[p,0,s]);return [t[0]-T0[0]-c*c*(p-initial[0]),
      t[2]-T0[2]-c*c*(s-initial[2]),d+c*(p-initial[0])];
  },[initial[0]-d,initial[2],1.08],{scale:[.01,.001,1],tol:1e-15});
  if(!root.converged)throw Error('Не найден изолированный быстрый скачок');
  const [p,s,c]=root.x,B=Math.sqrt(shearStiffness(material,[p,0,s]))*s,A=c*(initial[2]-s)+B;
  const H=v[1]**2+v[2]**2,disc=(A*v[2])**2-H*(A*A-B*B);
  if(disc<0)throw Error('Нет пересечений направления нагрузки с окружностью поворота');
  return [-1,1].map(sign=>(A*v[2]+sign*Math.sqrt(disc))/H);
}
export function inputFor(k:number,velocity:Vec3):Vec3{return [velocity[0],k*velocity[1],k*velocity[2]]}
export function describe(packet:Packet){
  const bands=packet.bands;
  const groups=bands.map(b=>({family:b.family,type:b.kind==='ray'?'fan':b.kind,
    front:b.points[0].xi,back:b.points.at(-1)!.xi}));
  const summary:typeof groups=[];
  for(const g of groups){
    const prev=summary.at(-1);
    if(prev && prev.type==='fan' && g.type==='fan' && prev.family===g.family)prev.back=g.back;
    else summary.push({...g});
  }
  const ordered=bands.every((b,i)=>b.points.every((p,j)=>Number.isFinite(p.xi)&&p.xi>0 &&
    (j===0||p.xi<=b.points[j-1].xi+1e-8))&&(i===0 || b.points[0].xi<=bands[i-1].points.at(-1)!.xi+1e-8));
  return {waves:summary,ordered,wall:packet.wall.F,velocity:packet.wall.v,
    boundaryError:packet.boundaryError,warnings:packet.warnings};
}
/** Exact cell averages of the numerical self-similar representation, split at all discontinuities. */
export function profileMeans(packet:Packet,N:number){
  const out=Array.from({length:N},()=>[0,0,0,0,0,0]);
  const points=packet.bands.flatMap(w=>w.points).reverse();
  const knots=[{...packet.wall,xi:0},...points,{...packet.initial,xi:length/T}];
  for(let j=1;j<knots.length;j++){
    const a=knots[j-1],b=knots[j],x0=T*a.xi,x1=T*b.xi,dx=length/N;
    if(x1<x0-1e-8)throw Error('Порядок фронтов нарушен');
    if(x1<=x0)continue;
    const av=[...a.F,...a.v],bv=[...b.F,...b.v];
    for(let i=Math.max(0,Math.floor(x0/dx));i<Math.min(N,Math.ceil(x1/dx));i++){
      const lo=Math.max(x0,i*dx),hi=Math.min(x1,(i+1)*dx);
      if(hi<=lo)continue;
      const u=((lo+hi)/2-x0)/(x1-x0);
      for(let k=0;k<6;k++)out[i][k]+=(hi-lo)/dx*(av[k]+u*(bv[k]-av[k]));
    }
  }
  return out;
}
function difference(a:number[][],b:number[][]){
  return a[0].map((_,k)=>a.reduce((s,row,i)=>s+Math.abs(row[k]-b[i][k]),0)*length/a.length);
}
export function cleFlux(cle:Conewise):FluxLaw {
  return {energy:F=>cleEnergy(cle,F),
    tractionInto:(p,g,s,out,o)=>out.set(cleTraction(cle,p,g,s),o),
    maxSpeed:Math.sqrt(Math.max(cle.Kplus,cle.Kminus)+4*cle.mu/3)};
}
function finiteVolume(v:Vec3,ref:Packet,N:number,cle?:Conewise){
  const law=cle && cleFlux(cle);
  const r=simulate({material,F0:initial,pulses:[{start:0,duration:2*T,d:v[0],h:v[2]}],
    N,length,tEnd:T,frames:2,cfl:.4},undefined,undefined,{law,velocity2:()=>v[1]});
  const u=r.frames.at(-1)!.U;
  const rows=Array.from({length:N},(_,i)=>Array.from({length:6},(_,k)=>u[k*N+i]));
  const kin=initial.map((f,k)=>rows.reduce((s,row)=>s+(row[k]-f),0)*length/N+T*v[k]);
  return {N,steps:r.steps,firstCell:rows[0],errors:difference(rows,profileMeans(ref,N)),kin,work:r.work,energyGain:r.energyGain};
}
export function pointStudy(k:number,velocity:Vec3){
  const v=inputFor(k,velocity),cle=calibrate();
  const analytic=obliquePacket(material,initial,v);
  const exact=clePacket(cle,initial,v);
  const semi={...describe(analytic),...jumpChecks(material,analytic.bands)};
  const fronts=fanSteps.map(step=>{
    const p=obliquePacket(material,initial,v,step);
    return {...describe(p),...jumpChecks(material,p.bands),step,rays:p.bands.filter(w=>w.kind==='ray').length,
      errors:difference(profileMeans(p,480),profileMeans(analytic,480))};
  });
  return {k,velocity:v,semi,fronts,cle:describe(exact),fv:grids.map(n=>finiteVolume(v,analytic,n)),
    cleFV:grids.map(n=>finiteVolume(v,exact,n,cle))};
}
export type PointResult=ReturnType<typeof pointStudy>;
