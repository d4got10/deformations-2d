/**
 * Геометрия применяемых представлений. Использует историю решателя,
 * включая ступенчатые подвижные срезы, а не цвет поля деформаций.
 */
import type { AnalyticWave } from './semianalytic.ts';
import { analyticPosition } from './semianalytic.ts';
import type { HybridResult, HybridEvent } from './hybrid.ts';
import type { Segment } from './fronts.ts';
import type { RecoveredWavePatch } from './simpleWaveRecovery.ts';

export type RegionKind = 'constant'|'fan'|'numeric'|'recovered'|'meshless';
export interface RecoveryPatch extends RecoveredWavePatch {t0:number;t1:number}
export interface FanPatch {wave:AnalyticWave;t0:number;t1:number;x0?:number;x1?:number;x0End?:number;x1End?:number}
export interface NumericPatch {x0:number;x1:number;t0:number;t1:number;component?:number;x0End?:number;x1End?:number}
/** Solver representation events; deliberately separate from physical trajectories. */
export interface CalculationMarker {
  kind:'transition'|'restructure'|'birth';t:number;x:number;
  event?:HybridEvent;
}
export interface RegionGeometry {
  length:number;end:number;fans:FanPatch[];recovered:RecoveryPatch[];
  /** Огибающая только для приближения; фактическая область — numericPatches. */
  meshless?:NumericPatch;
  numeric:NumericPatch|null;numericPatches:NumericPatch[];fronts:Segment[];markers:CalculationMarker[];
}
export interface RegionSlice {x0:number;x1:number;kind:RegionKind}
export const REGION_NAMES:Record<RegionKind,string>={
  meshless:'Бессеточное взаимодействие вееров',
  constant:'Постоянное состояние',
  fan:'Непрерывный автомодельный веер',
  numeric:'Характеристики + консервативная сетка',
  recovered:'Восстановленная простая волна (приближённая)',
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
  const p=r.meshless?.steps ? r.meshless : undefined;
  const dx=p ? p.bound*(p.end-p.start) : 0;
  const meshless=p ? {t0:p.start,t1:p.end,x0:p.x,x1:p.x,x0End:p.x-dx,x1End:p.x+dx} : undefined;
  if(p)for(const wave of a.waves){
    if(wave.kind!=='fan'||wave.born>=p.start||(wave.end??Infinity)<=p.start)continue;
    const left=analyticPosition(wave,wave.hi,p.start)<=p.x+1e-12;
    fans.push(left?{wave,t0:p.start,t1:p.end,x0:0,x1:p.x,x1End:p.x-dx}:
      {wave,t0:p.start,t1:p.end,x0:p.x,x0End:p.x+dx,x1:r.xView});
  }
  const gridStart=p?.end??until;
  const slabs:import("./interactionWindow.ts").WindowSlab[]=r.dynamicWindows?.length?r.dynamicWindows:(window?[{t0:gridStart,t1:end,window}]:[]);
  const numericPatches:NumericPatch[]=[];
  const recovered:RecoveryPatch[]=[];
  // Каждый слой точно описывает, какие части вееров оставались внешними.
  for(const s of slabs){
    const t0=Math.max(until,s.t0),t1=Math.min(end,s.t1,recovery??end);
    if(t1<=t0+1e-13)continue;
    const w=s.window;
    const e=s.endWindow??w;
    const exclusions:{start:number;end:number;startAtEnd?:number;endAtEnd?:number}[]=[...(s.gaps??[]),...(s.recovered??[])].sort((a,b)=>a.start-b.start);
    for(const p of s.recovered??[])recovered.push({...p,t0,t1});
    if(exclusions.length){
      let left=w.start,leftEnd=e.start;
      for(const gap of exclusions){
        if(gap.start>left+1e-13)numericPatches.push({x0:left,x1:gap.start,x0End:leftEnd,x1End:gap.startAtEnd??gap.start,t0,t1,component:s.component});
        left=gap.end;leftEnd=gap.endAtEnd??gap.end;
      }
      if(w.end>left+1e-13)numericPatches.push({x0:left,x1:w.end,x0End:leftEnd,x1End:e.end,t0,t1,component:s.component});
    }else numericPatches.push({x0:w.start,x1:w.end,x0End:s.endWindow?.start,x1End:s.endWindow?.end,t0,t1,component:s.component});
    const i=s.component??0,components=s.component===undefined?undefined:r.componentWindows;
    const a=components&&i>0?(components[i-1].window.end+components[i].window.start)/2:0;
    const b=components&&i+1<components.length?(components[i].window.end+components[i+1].window.start)/2:r.xView;
    for(const wave of w.leftWaves)if(wave.kind==='fan')fans.push({wave,t0,t1,x0:a,x1:w.start,x1End:s.endWindow?.start});
    for(const wave of w.rightWaves)if(wave.kind==='fan')fans.push({wave,t0,t1,x0:w.end,x1:b,x0End:s.endWindow?.end});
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
  if(!slabs.length && end>gridStart+1e-13&&a.reason!=='horizon')
    numericPatches.push({x0:0,x1:r.xView,t0:gridStart,t1:end});
  const numeric=numericPatches.length?{
    x0:Math.min(...numericPatches.flatMap(n=>[n.x0,n.x0End??n.x0])),x1:Math.max(...numericPatches.flatMap(n=>[n.x1,n.x1End??n.x1])),
    t0:Math.min(...numericPatches.map(n=>n.t0)),t1:Math.max(...numericPatches.map(n=>n.t1))}:null;
  const markers:CalculationMarker[]=[];
  if(a.reason!=='horizon'&&a.until<=end+1e-12)
    markers.push({kind:'transition',t:a.until,x:a.x});
  for(const e of r.log)if((e.type==='restructure'||e.type==='birth')&&e.t<=end+1e-12)
    markers.push({kind:e.type,t:e.t,x:e.x,event:e});
  return {length:r.xView,end,fans,recovered,meshless,numeric,numericPatches,fronts:r.segments.filter(s=>s.kind==='shock'),markers};
}
export function patchBounds(p:{t0:number;t1:number;x0?:number;x1?:number;x0End?:number;x1End?:number},t:number,L:number):[number,number]{
  const u=Math.max(0,Math.min(1,(t-p.t0)/Math.max(1e-300,p.t1-p.t0)));
  const a=p.x0??0,b=p.x1??L;
  return [a+u*((p.x0End??a)-a),b+u*((p.x1End??b)-b)];
}
export function numericPatchesAt(g:RegionGeometry,t:number):NumericPatch[]{
  const moving=g.numericPatches.some(n=>n.x0End!==undefined||n.x1End!==undefined);
  return g.numericPatches.filter(n=>moving?(t>(g.numeric?.t0??0)&&t>=n.t0-1e-13&&(t<n.t1-1e-13||Math.abs(t-g.end)<1e-13&&Math.abs(n.t1-g.end)<1e-13)):(t>n.t0&&t<=n.t1)).map(n=>{
    const [x0,x1]=patchBounds(n,t,g.length);return {...n,x0,x1};
  });
}
export function numericAt(g:RegionGeometry,t:number):NumericPatch|undefined{return numericPatchesAt(g,t)[0];}
export function recoveredBounds(p:RecoveryPatch,t:number):[number,number]{
  return patchBounds({t0:p.t0,t1:p.t1,x0:p.start,x1:p.end,x0End:p.startAtEnd,x1End:p.endAtEnd},t,0);
}
export function recoveredAt(g:RegionGeometry,t:number,x:number):RecoveryPatch|undefined{
  return g.recovered.find(p=>t>=p.t0-1e-13&&(t<p.t1-1e-13||Math.abs(t-g.end)<1e-13&&Math.abs(p.t1-g.end)<1e-13)&&recoveredBounds(p,t).every((edge,i)=>i===0?x>edge:x<edge));
}
export function regionAt(g:RegionGeometry,t:number,x:number):RegionKind{
  if(g.meshless && t>g.meshless.t0 && t<=g.meshless.t1){
    const [a,b]=patchBounds(g.meshless,t,g.length);
    if(x>=a&&x<=b)return 'meshless';
  }
  if(numericPatchesAt(g,t).some(n=>x>=n.x0&&x<=n.x1))return 'numeric';
  if(recoveredAt(g,t,x))return 'recovered';
  for(const p of g.fans){
    const [a,b]=patchBounds(p,t,g.length);
    if(t<=p.t0||t>p.t1||x<a||x>b)continue;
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
    const [a,b]=patchBounds(p,t,g.length);
    const l=Math.max(a,analyticPosition(p.wave,p.wave.lo,t));
    const r=Math.min(b,analyticPosition(p.wave,p.wave.hi,t));
    if(r>l)edges.push(l,r);
  }
  if(g.meshless && t>g.meshless.t0 && t<=g.meshless.t1)edges.push(...patchBounds(g.meshless,t,g.length));
  for(const n of numericPatchesAt(g,t))edges.push(n.x0,n.x1);
  for(const p of g.recovered)if(t>=p.t0-1e-13&&(t<p.t1-1e-13||Math.abs(t-g.end)<1e-13&&Math.abs(p.t1-g.end)<1e-13))edges.push(...recoveredBounds(p,t));
  const xs=edges.filter(x=>x>=0&&x<=g.length).sort((a,b)=>a-b);
  const out:RegionSlice[]=[];
  for(let i=1;i<xs.length;i++){
    const x0=xs[i-1],x1=xs[i];
    if(x1-x0<=1e-12)continue;
    out.push({x0,x1,kind:regionAt(g,t,(x0+x1)/2)});
  }
  return out;
}
