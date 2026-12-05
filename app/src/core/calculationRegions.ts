/**
 * Геометрия применяемых представлений. Не пересчитывает физику и не
 * классифицирует области по цвету поля: использует историю самого решателя.
 */
import type { AnalyticWave } from './semianalytic.ts';
import { analyticPosition } from './semianalytic.ts';
import type { HybridResult } from './hybrid.ts';
import type { Segment } from './fronts.ts';

export type RegionKind = 'constant'|'fan'|'numeric';
export interface FanPatch {wave:AnalyticWave; t0:number; t1:number}
export interface NumericPatch {x0:number;x1:number;t0:number;t1:number}
export interface RegionGeometry {
  length:number;end:number;fans:FanPatch[];numeric:NumericPatch|null;fronts:Segment[];
}
export interface RegionSlice {x0:number;x1:number;kind:RegionKind}
export const REGION_NAMES:Record<RegionKind,string>={
  constant:'Постоянное состояние',
  fan:'Непрерывный автомодельный веер',
  numeric:'Характеристики + консервативная сетка',
};
export function calculationRegions(r:HybridResult):RegionGeometry|null{
  const a=r.analytic;
  if(!a)return null;
  const end=r.tEnd,until=Math.min(a.until,end),window=r.interactionWindow;
  const fans:FanPatch[]=[];
  for(const wave of a.waves){
    if(wave.kind!=='fan')continue;
    const t0=wave.born,t1=Math.min(wave.end??until,until);
    if(t1>t0)fans.push({wave,t0,t1});
  }
  // После перехода продолжаются исключительно пакеты, которые сам
  // решатель исключил из причинного окна. Остальные больше не автомодельны.
  if(end>until&&window)for(const wave of [...window.leftWaves,...window.rightWaves]){
    if(wave.kind==='fan')fans.push({wave,t0:until,t1:end});
  }
  const numeric=end>until+1e-13&&a.reason!=='horizon'
    ?{x0:window?.start??0,x1:window?.end??r.xView,t0:until,t1:end}:null;
  return {length:r.xView,end,fans,numeric,fronts:r.segments.filter(s=>s.kind==='shock')};
}
export function regionAt(g:RegionGeometry,t:number,x:number):RegionKind{
  const n=g.numeric;
  if(n&&t>n.t0&&t<=n.t1&&x>=n.x0&&x<=n.x1)return 'numeric';
  for(const p of g.fans){
    if(t<=p.t0||t>p.t1)continue;
    if(x>analyticPosition(p.wave,p.wave.lo,t)&&x<analyticPosition(p.wave,p.wave.hi,t))return 'fan';
  }
  return 'constant';
}
export function frontPositions(g:RegionGeometry,t:number):number[]{
  const xs=g.fronts.filter(s=>t>=s.t0&&t<=s.t1&&s.t1>s.t0)
    .map(s=>s.x0+(s.x1-s.x0)*(t-s.t0)/(s.t1-s.t0))
    .filter(x=>x>=0&&x<=g.length).sort((a,b)=>a-b);
  return xs.filter((x,i)=>i===0||x-xs[i-1]>1e-12);
}
export function regionSlice(g:RegionGeometry,t:number):RegionSlice[]{
  const edges=[0,g.length,...frontPositions(g,t)];
  for(const p of g.fans)if(t>p.t0&&t<=p.t1){
    edges.push(analyticPosition(p.wave,p.wave.lo,t),analyticPosition(p.wave,p.wave.hi,t));
  }
  if(g.numeric&&t>g.numeric.t0&&t<=g.numeric.t1)edges.push(g.numeric.x0,g.numeric.x1);
  const xs=edges.filter(x=>x>=0&&x<=g.length).sort((a,b)=>a-b);
  const out:RegionSlice[]=[];
  for(let i=1;i<xs.length;i++){
    const x0=xs[i-1],x1=xs[i];
    if(x1-x0<=1e-12)continue;
    out.push({x0,x1,kind:regionAt(g,t,(x0+x1)/2)});
  }
  return out;
}
