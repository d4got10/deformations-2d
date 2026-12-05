import {describe,it,expect,beforeAll} from 'vitest';
import {RESEARCH_DEMO} from '../src/core/presets.ts';
import {normalize} from '../src/core/material.ts';
import {solveHybrid,type HybridResult} from '../src/core/hybrid.ts';
import {calculationRegions,regionAt,regionSlice,frontPositions} from '../src/core/calculationRegions.ts';
import {analyticPosition} from '../src/core/semianalytic.ts';

let result:HybridResult;
beforeAll(()=>{
  const d=RESEARCH_DEMO;
  // Точно параметры интерфейса, включая плотность и количество кадров.
  result=solveHybrid({material:normalize(d.material),F0:d.F0,pulses:d.pulses,tEnd:d.tEnd,
    length:Math.max(1,1.25*d.tEnd),frames:601,cellsPerL:d.cellsPerL,fanStep:d.fanStep,semianalytic:true});
},30000);
describe('Демонстрационный шаблон и расчётные области',()=>{
  it('воспроизводит два непрерывных веера, локальную область и внешние разрывы',()=>{
    expect(result.failure).toBeUndefined();
    expect(result.tEnd).toBeCloseTo(RESEARCH_DEMO.tEnd,12);
    expect(result.analytic?.interactionType).toBe('fan-fan');
    expect(result.analytic?.fans).toBe(2);
    expect(result.analytic?.discontinuities).toBe(3);
    expect(result.analytic?.until).toBeCloseTo(.17842015934566421,9);
    expect(result.N).toBe(22);
    expect(result.dynamicWindows?.length).toBe(4);
    expect([...result.interactionWindow!.leftWaves,...result.interactionWindow!.rightWaves].filter(w=>w.kind==='shock').length).toBe(2);
    expect(result.segments.every(s=>s.kind==='shock')).toBe(true);
    expect(Math.abs(result.kinematicError)).toBeLessThan(2e-8);
    expect(Math.abs(result.shearKinematicError)).toBeLessThan(2e-8);
  });
  it('границы фановых областей и численного окна взяты из истории, а не из растра',()=>{
    const g=calculationRegions(result)!,a=result.analytic!,n=g.numeric!;
    expect(g.fans.filter(p=>p.t1<=a.until)).toHaveLength(2);
    const fan=g.fans[0],t=(fan.t0+fan.t1)/2,x=analyticPosition(fan.wave,(fan.wave.lo+fan.wave.hi)/2,t);
    expect(regionAt(g,t,x)).toBe('fan');
    expect(regionAt(g,t,.9)).toBe('constant');
    expect(n.t0).toBe(a.until);
    expect(n.x0).toBe(result.interactionWindow?.start);
    expect(n.x1).toBe(result.interactionWindow?.end);
    expect(regionAt(g,g.end,(n.x0+n.x1)/2)).toBe('numeric');
    expect(regionAt(g,g.end,.001)).toBe('constant');
    expect(regionAt(g,g.end,.9)).toBe('constant');
    expect(g.numericPatches).toHaveLength(result.dynamicWindows!.length);
    expect(g.fans.some(p=>p.t0>=n.t0&&p.x0!==undefined)).toBe(true);
  });
  it('сечения покрывают весь отрезок без щелей, численная доля равна размеру окна',()=>{
    const g=calculationRegions(result)!;
    for(const t of [0,.04,.1,g.numeric!.t0,g.end]){
      const zones=regionSlice(g,t);
      expect(zones[0].x0).toBe(0);
      expect(zones.at(-1)!.x1).toBe(g.length);
      zones.forEach((z,i)=>{if(i>0)expect(z.x0).toBeCloseTo(zones[i-1].x1,12);});
      const width=zones.filter(z=>z.kind==='numeric').reduce((s,z)=>s+z.x1-z.x0,0);
      expect(width).toBeCloseTo(t>g.numeric!.t0?g.numeric!.x1-g.numeric!.x0:0,12);
    }
    expect(frontPositions(g,g.end).length).toBe(result.frames.at(-1)!.fronts.length);
  });
  it('продолжение внешнего веера после перехода остаётся аналитическим',()=>{
    // Искусственная геометрическая фикстура: веер целиком слева от среза.
    const wave={...result.analytic!.waves.find(w=>w.kind==='fan')!,born:0,x0:0,lo:.5,hi:.6,end:undefined};
    const g=calculationRegions({...result,tEnd:.3,dynamicWindows:undefined,analytic:{...result.analytic!,until:.2,waves:[wave]},
      interactionWindow:{...result.interactionWindow!,start:.3,end:.4,t0:.2,leftWaves:[wave],rightWaves:[]},segments:[]})!;
    expect(g.fans).toHaveLength(2);
    expect(regionAt(g,.25,.1375)).toBe('fan');
    expect(regionAt(g,.25,.35)).toBe('numeric');
    expect(regionAt(g,.25,.75)).toBe('constant');
  });
  it('служебные отметки перехода и перестройки отделены от физических траекторий',()=>{
    const a=result.analytic!,t=a.until+1e-4;
    const synthetic={...result,log:[...result.log,
      {type:'restructure' as const,t,x:.1,reason:'Проверка ветви'},
      {type:'birth' as const,t:t+1e-4,x:.12},
      {type:'collision' as const,t,x:.13}]};
    const g=calculationRegions(synthetic)!;
    expect(g.markers[0]).toEqual({kind:'transition',t:a.until,x:a.x});
    expect(g.markers.some(m=>m.kind==='restructure'&&m.event?.reason==='Проверка ветви')).toBe(true);
    expect(g.markers.some(m=>m.kind==='birth'&&m.x===.12)).toBe(true);
    expect(g.markers.some(m=>m.x===.13)).toBe(false);
    expect(g.fronts).toEqual(result.segments.filter(s=>s.kind==='shock'));
    expect(calculationRegions({...result,analytic:{...a,reason:'horizon'},log:[]})!.markers).toHaveLength(0);
  });
  it('при глобальном переходе не подписывает сеточные веера как аналитические',()=>{
    const g=calculationRegions({...result,dynamicWindows:undefined,interactionWindow:undefined})!;
    expect(g.numeric?.x0).toBe(0);expect(g.numeric?.x1).toBe(result.xView);
    expect(regionAt(g,g.end,.9)).toBe('numeric');
    expect(calculationRegions({...result,analytic:undefined})).toBeNull();
  });
});
