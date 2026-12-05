/**
 * Геометрия применяемых представлений. Использует историю решателя,
 * включая ступенчатые подвижные срезы, а не цвет поля деформаций.
 */
import type { AnalyticWave } from './semianalytic.ts';
import { analyticPosition } from './semianalytic.ts';
import type { HybridResult } from './hybrid.ts';
import type { Segment } from './fronts.ts';

export type RegionKind = 'constant'|'fan'|'numeric';
export interface FanPatch {wave:AnalyticWave;t0:number;t1:number;x0?:number;x1?:number}
export interface NumericPatch {x0:number;x1:number;t0:number;t1:number;component?:number}
export interface RegionGeometry {
  length:number;end:number;fans:FanPatch[];
  /** Огибающая только для приближения; фактическая область — numericPatches. */
  numeric:NumericPatch|null;numericPatches:NumericPatch[];fronts:Segment[];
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
  const end=r.tEnd,until=Math.min(a.until,end),window=r.interactionWindow,recovery=r.windowChecks?.recovery?.time;
  const fans:FanPatch[]=[];
  for(const wave of a.waves){
    if(wave.kind!=='fan')continue;
    const t0=wave.born,t1=Math.min(wave.end??until,until);
    if(t1>t0)fans.push({wave,t0,t1});
  }
  const slabs=r.dynamicWindows?.length?r.dynamicWindows:(window?[{t0:until,t1:end,window}]:[]);
  const numericPatches:NumericPatch[]=[];
  // Каждый слой точно описывает, какие части вееров оставались внешними.
  for(const s of slabs){
    const t0=Math.max(until,s.t0),t1=Math.min(end,s.t1,recovery??end);
    if(t1<=t0+1e-13)continue;
    const w=s.window;
    numericPatches.push({x0:w.start,x1:w.end,t0,t1,component:s.component});
    const i=s.component??0,components=r.componentWindows;
    const a=components&&i>0?(components[i-1].window.end+components[i].window.start)/2:0;
    const b=components&&i+1<components.length?(components[i].window.end+components[i+1].window.start)/2:r.xView;
    for(const wave of w.leftWaves)if(wave.kind==='fan')fans.push({wave,t0,t1,x0:a,x1:w.start});
    for(const wave of w.rightWaves)if(wave.kind==='fan')fans.push({wave,t0,t1,x0:w.end,x1:b});
  }
  if(r.componentWindows){
    r.componentWindows.forEach((c,i)=>{
      const t1=c.slabs[0].t0;
      if(t1<=until)return;
      const x0=i?(r.componentWindows![i-1].window.end+c.window.start)/2:0;
      const x1=i+1<r.componentWindows!.length?(c.window.end+r.componentWindows![i+1].window.start)/2:r.xView;
      for(const wave of a.waves)if(wave.kind==='fan'&&wave.born<until&&(wave.end??Infinity)>until)
        fans.push({wave,t0:until,t1,x0,x1});
    });
  }
  if(recovery!==undefined&&window&&end>recovery){
    for(const wave of window.leftWaves)if(wave.kind==='fan')fans.push({wave,t0:recovery,t1:end,x0:0,x1:window.start});
    for(const wave of window.rightWaves)if(wave.kind==='fan')fans.push({wave,t0:recovery,t1:end,x0:window.end,x1:r.xView});
  }
  if(!slabs.length && end>until+1e-13&&a.reason!=='horizon')
    numericPatches.push({x0:0,x1:r.xView,t0:until,t1:end});
  const numeric=numericPatches.length?{
    x0:Math.min(...numericPatches.map(n=>n.x0)),x1:Math.max(...numericPatches.map(n=>n.x1)),
    t0:Math.min(...numericPatches.map(n=>n.t0)),t1:Math.max(...numericPatches.map(n=>n.t1))}:null;
  return {length:r.xView,end,fans,numeric,numericPatches,fronts:r.segments.filter(s=>s.kind==='shock')};
}
export function numericPatchesAt(g:RegionGeometry,t:number):NumericPatch[]{
  return g.numericPatches.filter(n=>t>n.t0&&t<=n.t1);
}
export function numericAt(g:RegionGeometry,t:number):NumericPatch|undefined{return numericPatchesAt(g,t)[0];}
export function regionAt(g:RegionGeometry,t:number,x:number):RegionKind{
  if(numericPatchesAt(g,t).some(n=>x>=n.x0&&x<=n.x1))return 'numeric';
  for(const p of g.fans){
    if(t<=p.t0||t>p.t1||x<(p.x0??0)||x>(p.x1??g.length))continue;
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
    const l=Math.max(p.x0??0,analyticPosition(p.wave,p.wave.lo,t));
    const r=Math.min(p.x1??g.length,analyticPosition(p.wave,p.wave.hi,t));
    if(r>l)edges.push(l,r);
  }
  for(const n of numericPatchesAt(g,t))edges.push(n.x0,n.x1);
  const xs=edges.filter(x=>x>=0&&x<=g.length).sort((a,b)=>a-b);
  const out:RegionSlice[]=[];
  for(let i=1;i<xs.length;i++){
    const x0=xs[i-1],x1=xs[i];
    if(x1-x0<=1e-12)continue;
    out.push({x0,x1,kind:regionAt(g,t,(x0+x1)/2)});
  }
  return out;
}
