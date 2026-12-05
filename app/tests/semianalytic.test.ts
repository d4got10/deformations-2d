import {describe,expect,it} from 'vitest';
import {solveHybrid,hybridStateAt} from '../src/core/hybrid.ts';
import {analyticNodes,planAnalytic,analyticBalances} from '../src/core/semianalytic.ts';
import {normalize} from '../src/core/material.ts';
import {MATERIAL_2} from '../src/core/presets.ts';
import {solveImpact,profileAt} from '../src/core/impact.ts';
import {traction,type Vec3} from '../src/core/material1d.ts';
import {solveBimodular} from '../src/core/bimodular1d.ts';
import {caseReport,serializeCase} from '../src/core/caseReport.ts';
const material=normalize(MATERIAL_2);
const common={material,length:1.25,frames:31,cellsPerL:100,semianalytic:true};
describe('Полуаналитическое представление независимых пакетов',()=>{
  it('три импульса в ненапряжённой одноосной среде: весь расчёт событийный, без сеточных шагов',()=>{
    const F0:Vec3=[0,0,0];
    const pulses=[0,.25,.5].map(start=>({start,duration:.08,d:.002}));
    const p={...common,F0,pulses,tEnd:.92};
    const a=solveHybrid(p), b=solveHybrid({...p,cellsPerL:400});
    expect(a.analytic?.reason).toBe('horizon');
    expect(a.analytic?.launches).toBe(6);
    expect(a.analytic?.discontinuities).toBe(6);
    expect(a.steps).toBe(0);expect(b.steps).toBe(0);
    expect(a.frames).toEqual(b.frames);
    expect(a.segments).toEqual(b.segments);
    expect(a.analytic!.maxRHResidual).toBeLessThan(1e-11);
    expect(a.frames.at(-1)!.fronts).toHaveLength(6);
    expect(Math.abs(a.kinematicError)).toBeLessThan(1e-12);
    expect(Math.abs(a.shearKinematicError)).toBeLessThan(1e-12);
    expect(Math.abs(a.work-a.energyGain-a.shockDissipation)).toBeLessThan(1e-15);
  });
  it('задержанная нагрузка: непрерывный профиль Дудко воспроизводится независимо от сетки',()=>{
    const F0:Vec3=[-.005,0,.001], d=-.0045, start=.1, tEnd=.3;
    const p={...common,F0,pulses:[{start,duration:1,d}],tEnd};
    const r=solveHybrid(p);
    const ex=solveImpact({material,F0,bc:{type:'velocity',d}})!;
    expect(r.analytic?.fans).toBe(2);
    expect(r.analytic?.reason).toBe('horizon');
    expect(r.steps).toBe(0);
    expect(r.segments).toHaveLength(0);
    const f=r.frames.at(-1)!;
    for(const w of ex.waves){
      const xi=(w.xiFront+w.xiBack)/2;
      const q=hybridStateAt(f,F0,xi*(tEnd-start));
      const z=profileAt(ex,xi);
      expect(q.F[0]).toBeCloseTo(z.F[0],8);
      expect(q.F[1]).toBeCloseTo(z.F[2],8);
    }
    expect(Math.abs(r.kinematicError)).toBeLessThan(1e-8);
    expect(Math.abs(r.work-r.energyGain-r.shockDissipation)).toBeLessThan(1e-10);
  },30000);
  it('разгрузка и первый настоящий контакт с веером: отдельные пакеты и явный переход без потери входящих разрывов',()=>{
    const F0:Vec3=[-.005,0,.001];
    const pulses=[{start:0,duration:.08,d:.002}];
    const p={...common,F0,pulses,tEnd:.3};
    const plan=planAnalytic(p,p.length),a=plan.diagnostics;
    expect(a.launches).toBe(2);expect(a.fans).toBeGreaterThan(0);
    expect(a.until).toBeGreaterThan(.08);expect(a.until).toBeLessThan(p.tEnd);
    expect(a.reason).toBe('interaction');
    const nodes=analyticNodes(plan,a.until,p.length);
    expect(nodes.every((n,i)=>i===0||n.x>=nodes[i-1].x)).toBe(true);
    const shockCount=a.waves.filter(w=>w.kind==='shock').length;
    const r=solveHybrid(p);
    expect(r.analytic?.until).toBeCloseTo(a.until,12);
    const transition=r.frames.find(f=>Math.abs(f.t-a.until)<1e-12)!;
    expect(transition.fronts).toHaveLength(shockCount);
    expect(r.steps).toBeGreaterThan(0);
    expect(r.tEnd).toBeCloseTo(p.tEnd,12);
    expect(r.failure).toBeUndefined();
    expect(r.segments.every(s=>s.kind==='shock')).toBe(true);
    expect(Math.abs(r.kinematicError)).toBeLessThan(1e-8);
    const text=serializeCase(caseReport({method:'semianalytic',problem:p,materialInput:material},r,0));
    const report=JSON.parse(text);
    expect(report.diagnostics.analytic.reason).toBe('interaction');
    expect(report.diagnostics.analytic.waves).toHaveLength(a.waves.length);
  },30000);
  it('косое воздействие в ненапряжённой среде: узлы непрерывной кривой RK4 не становятся разрывами',()=>{
    const F0:Vec3=[0,0,0];
    const p={...common,F0,pulses:[{start:0,duration:.08,d:.002,h:.002}],tEnd:.12};
    const r=solveHybrid(p);
    expect(r.analytic?.reason).toBe('horizon');
    expect(r.analytic?.launches).toBe(2);
    expect(r.analytic?.fans).toBe(2);
    expect(r.steps).toBe(0);
    expect(r.segments.every(s=>s.kind==='shock')).toBe(true);
    expect(r.analytic!.waves.filter(w=>w.kind==='fan').every(w=>w.nodes!.length>2)).toBe(true);
    const b=analyticBalances(planAnalytic(p,p.length),material,p.tEnd,p.length);
    expect(Math.abs(b.kinematicError)).toBeLessThan(2e-7);
    expect(Math.abs(b.shearKinematicError)).toBeLessThan(2e-7);
  },30000);
});

describe('Событийные встречи и отражения',()=>{
  it('два осевых воздействия: встречи и отражение без перехода на сетку',()=>{
    const F0:Vec3=[0,0,0];
    const p={...common,F0,pulses:[{start:0,duration:.12,d:-.002},{start:.12,duration:.12,d:.002}],tEnd:4,length:5,frames:45};
    const r=solveHybrid(p),a=r.analytic!;
    expect(a.reason).toBe('horizon');
    expect(a.interactions).toBe(3);
    expect(a.reflections).toBe(1);
    expect(r.steps).toBe(0);
    expect(r.segments.some(s=>s.x0>0 && s.x1<s.x0)).toBe(true);
    expect(a.waves.some(w=>w.end!==undefined)).toBe(true);
    expect(a.events.filter(e=>e.type==='collision').every(e=>e.incoming.length>=2)).toBe(true);
    expect(r.frames.every(f=>f.xs.every((x,i)=>i===0||x>=f.xs[i-1]))).toBe(true);
    expect(r.frames.at(-1)!.fronts.length).toBe(a.waves.filter(w=>w.kind==='shock'&&w.end===undefined).length);
    expect(Math.abs(r.kinematicError)).toBeLessThan(1e-12);
    expect(Math.abs(r.work-r.energyGain-r.shockDissipation)).toBeLessThan(1e-15);
  });
});

describe('Независимый одноосный эталон с отражением',()=>{
  it('события и итоговые поля совпадают с независимым кусочно-линейным решателем',()=>{
    const F0:Vec3=[0,0,0],p={...common,F0,pulses:[{start:0,duration:.12,d:-.002},{start:.12,duration:.12,d:.002}],tEnd:4,length:5,frames:45};
    const a=Math.sqrt(-traction(material,[-1,0,0])[0]),b=Math.sqrt(traction(material,[1,0,0])[0]);
    const ref=solveBimodular({a,b,times:[0,.12,.24],velocities:[-.002,.002,0],tEnd:p.tEnd});
    const r=solveHybrid(p);
    expect(r.analytic!.events.length).toBe(ref.events.length);
    for(let i=0;i<500;i++){
      const x=(i+.5)*p.length/500,q=hybridStateAt(r.frames.at(-1)!,F0,x),z=ref.stateAt(x,p.tEnd);
      expect(q.F[0]).toBeCloseTo(z.e,9);expect(q.v[0]).toBeCloseTo(z.v,9);
    }
  });
});
