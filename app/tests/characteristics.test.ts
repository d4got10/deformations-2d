import { describe, expect, it } from 'vitest';
import { traceFace, type CharState } from '../src/core/characteristics.ts';
import { solveHybrid, hybridStateAt } from '../src/core/hybrid.ts';
import { solveImpact, profileAt } from '../src/core/impact.ts';
import { normalize } from '../src/core/material.ts';
import { MATERIAL_1, MATERIAL_2 } from '../src/core/presets.ts';
import { energy1d, traction, type Vec3 } from '../src/core/material1d.ts';
import { riemannProblem, type State } from '../src/core/fronts.ts';
import { caseReport, serializeCase } from '../src/core/caseReport.ts';
import type { HybridProblem } from '../src/core/hybrid.ts';

const material = normalize(MATERIAL_2);

describe('Метод характеристик с выделением ударных фронтов', () => {
  it('линейная система: четыре соотношения совместности восстанавливают точное состояние', () => {
    // c1=1, c2=1/2. Продольная волна идёт вправо, поперечная — влево.
    const sample = (x: number): CharState => {
      const p = 1 + 0.2*x, s = 0.5-0.1*x;
      return [p, s, -p, 0.5*s];
    };
    const A: [number,number,number] = [1,0,0.25];
    const q = traceFace(A, 0.1, sample, sample, 1, 1, () => A)!;
    expect(q[0]).toBeCloseTo(sample(-0.1)[0], 13);
    expect(q[1]).toBeCloseTo(sample(0.05)[1], 13);
    expect(q[2]).toBeCloseTo(sample(-0.1)[2], 13);
    expect(q[3]).toBeCloseTo(sample(0.05)[3], 13);
    expect(traceFace(A, 2, sample, sample, 1, 1, () => A)).toBeNull();
  });
  it('автомодельный непрерывный веер воспроизводится без отслеживаемых слабых разрывов', () => {
    const F0: Vec3 = [-0.005, 0, 0.001];
    const d = -0.0045;
    const t = 0.5;
    const ex = solveImpact({ material, F0, bc: { type: 'velocity', d } })!;
    expect(ex.warnings).toEqual([]);
    expect(ex.waves.every(w => w.kind === 'fan')).toBe(true);
    const r = solveHybrid({ material, F0, pulses: [{ start: 0, duration: 1, d }], tEnd: t, length: 1, frames: 21, cellsPerL: 100, smoothMethod: 'characteristics' });
    expect(r.initialAnalyticUntil).toBeCloseTo(t, 12);
    expect(r.frames).toHaveLength(21);
    expect(r.segments).toHaveLength(0);
    expect(r.frames.every(f => f.fronts.length === 0)).toBe(true);
    const frame = r.frames.at(-1)!;
    for (const w of ex.waves) {
      const xi = (w.xiBack + w.xiFront)/2;
      const a = hybridStateAt(frame,F0,xi*t), b = profileAt(ex,xi);
      expect(a.F[0]).toBeCloseTo(b.F[0], 8);
      expect(a.F[1]).toBeCloseTo(b.F[2], 8);
    }
    expect(Math.abs(r.kinematicError)).toBeLessThan(1e-8);
    expect(Math.abs(r.shearKinematicError)).toBeLessThan(1e-8);
  },30000);
  it('физические разрывы сохраняются при автомодельном ударе и переносе начального профиля', () => {
    const F0: Vec3 = [-0.005,0,0.001];
    const d=0.002, tEnd=0.8;
    const ex=solveImpact({material,F0,bc:{type:'velocity',d}})!;
    const r=solveHybrid({material,F0,pulses:[{start:0,duration:10,d}],tEnd,length:1.1,frames:5,cellsPerL:100,smoothMethod:'characteristics'});
    expect(r.initialAnalyticUntil).toBeCloseTo(tEnd,12);
    expect(r.frames.at(-1)!.fronts.map(f=>f.kind)).toEqual(['shock','shock']);
    expect(r.frames.at(-1)!.fronts[0].x).toBeCloseTo(ex.waves[1].xiFront*tEnd,10);
    expect(r.frames.at(-1)!.fronts[1].x).toBeCloseTo(ex.waves[0].xiFront*tEnd,10);
    expect(Math.abs(r.kinematicError)).toBeLessThan(1e-9);
  });
  it('три нормальных импульса с предсжатием: без потери разрывов, сходимость энергетического остатка', () => {
    const F0: Vec3 = [-0.005,0,0.001];
    const prob = { material,F0,pulses:[{start:0,duration:0.08,d:0.002,h:0},{start:0.25,duration:0.08,d:0.002},{start:0.5,duration:0.08,d:0.002}],tEnd:0.92,length:1.15,frames:601,smoothMethod:'characteristics' as const,untilQuiet:true };
    // untilQuiet намеренно true: характеристический режим не должен вызывать старый пробный расчёт.
    const coarse=solveHybrid({...prob,cellsPerL:200});
    const fine=solveHybrid({...prob,cellsPerL:400});
    for(const r of [coarse,fine]) {
      expect(r.tEnd).toBeCloseTo(prob.tEnd,12);
      expect(r.warnings).toEqual([]);
      expect(r.events).toBeLessThan(100);
      expect(r.characteristicFaces).toBeGreaterThan(0);
      expect(r.frames.every(f=>f.W.every(Number.isFinite))).toBe(true);
      expect(r.segments.every(s=>s.kind==='shock')).toBe(true);
      expect(Math.abs(r.kinematicError)).toBeLessThan(1e-9);
      expect(Math.abs(r.shearKinematicError)).toBeLessThan(1e-9);
      expect(r.frames.at(-1)!.ub3).toBeCloseTo(0,12);
      expect(r.untracked).toBe(0);
      expect(r.failure).toBeUndefined();
    }
    const residual=(r:ReturnType<typeof solveHybrid>)=>Math.abs(r.work-r.energyGain-r.shockDissipation)/Math.abs(r.work);
    expect(residual(fine)).toBeLessThan(residual(coarse));
    expect(residual(fine)).toBeLessThan(0.05);
  },30000);
  it('прежний сбой при встрече (материал 1): находит составную волну, проверяет замыкание и диссипацию', () => {
    const m = normalize(MATERIAL_1);
    const l: State = {F:[-0.00005066355054935858,0.0010049389777031892],v:[6.664759755261677e-7,-0.000002798717915225059]};
    const r: State = {F:[-0.0020355892563202658,0.0009972303626208283],v:[0.0019999985281164115,0.000002789736429430772]};
    const rp = riemannProblem({m,continuousFans:true},l,r,0.00025)!;
    expect(rp).not.toBeNull();
    expect(rp.RF.pieces.some(p=>p.kind==='shock')).toBe(true);
    expect(rp.RF.pieces.some(p=>p.kind==='simple')).toBe(true);
    expect(Math.hypot(...rp.LS.behind.F.map((v,i)=>v-rp.RS.behind.F[i]),...rp.LS.behind.v.map((v,i)=>v-rp.RS.behind.v[i]))).toBeLessThan(1e-11);
    let a = r;
    for (const p of rp.RF.pieces) {
      if (p.kind === 'shock') {
        const F1: Vec3 = [p.behind.F[0],0,p.behind.F[1]], F2: Vec3 = [a.F[0],0,a.F[1]];
        const T1 = traction(m,F1), T2 = traction(m,F2);
        const work = 0.5*((T1[0]+T2[0])*(F2[0]-F1[0])+(T1[2]+T2[2])*(F2[2]-F1[2]));
        expect(p.G*(energy1d(m,F2)-energy1d(m,F1)-work)).toBeGreaterThanOrEqual(0);
        expect(Math.hypot(T2[0]-T1[0]-p.G**2*(F2[0]-F1[0]),T2[2]-T1[2]-p.G**2*(F2[2]-F1[2]))).toBeLessThan(1e-11);
      }
      a = p.behind;
    }
  });
  it('три косых/нормальных удара из ненапряжённого состояния: проходит разгрузку и сохраняет последующий сбой в JSON', () => {
    const prob: HybridProblem = { material,F0:[0,0,0],pulses:[{start:0,duration:0.08,d:0.002,h:0.002},{start:0.25,duration:0.08,d:0.002},{start:0.5,duration:0.08,d:0.002}],tEnd:0.92,length:1.15,frames:601,smoothMethod:'characteristics',cellsPerL:400 };
    const r = solveHybrid(prob);
    expect(r.failure).toBeDefined();
    expect(r.tEnd).toBeGreaterThan(0.08);
    expect(r.tEnd).toBeLessThan(prob.tEnd);
    expect(r.untracked).toBe(0);
    expect(r.failure!.fronts.length).toBeGreaterThan(0);
    expect(r.failure!.regions.length).toBe(r.failure!.fronts.length+1);
    expect(r.frames.at(-1)!.t).toBe(r.tEnd);
    expect(r.frames.length).toBeLessThan(prob.frames);
    expect(r.frames.every((f,i)=>i===0||f.t>r.frames[i-1].t)).toBe(true);
    expect(r.frames.every(f=>f.W.every(Number.isFinite))).toBe(true);
    expect(r.frames.at(-1)!.ub3).toBeCloseTo(0.002*0.08,12);
    expect(Math.abs(r.kinematicError)).toBeLessThan(1e-9);
    expect(Math.abs(r.shearKinematicError)).toBeLessThan(1e-9);
    const report = JSON.parse(serializeCase(caseReport({method:'characteristics',problem:prob,materialInput:MATERIAL_2},r,123)));
    expect(report.version).toBe(1);
    expect(report.diagnostics.failure).toEqual(r.failure);
    expect(Array.isArray(report.lastFrame.W)).toBe(true);
    expect(report.lastFrame.W).toEqual(Array.from(r.frames.at(-1)!.W));
    const replay = solveHybrid(report.input.problem);
    expect(replay.failure).toEqual(r.failure);
    expect(replay.log).toEqual(r.log);
  },30000);
  it('предел шагов не обозначается как выполненный расчёт', () => {
    const r=solveHybrid({material,F0:[0,0,0],pulses:[],tEnd:0.92,frames:601,length:1.15,cellsPerL:100,smoothMethod:'characteristics',maxSteps:1});
    expect(r.failure?.kind).toBe('limit');
    expect(r.frames.at(-1)!.t).toBe(r.tEnd);
    expect(r.tEnd).toBeLessThan(0.92);
    expect(r.frames.length).toBeLessThan(601);
  });
  it('регрессия из выгруженного случая: три нормальных удара материала 1, составная волна при разгрузке', () => {
    // Исходные параметры отчёта (2026-12-05): ранее остановка при t=0.0837923463536585.
    const m = normalize(MATERIAL_1);
    const F0: Vec3 = [-0.00005,0,0.001];
    const prob: HybridProblem = {
      material:m,F0,pulses:[0,0.25,0.5].map(start=>({start,duration:0.08,d:0.002})),
      tEnd:0.92,length:1.25*0.92,frames:601,cellsPerL:400,maxCells:2400,
      fanStep:0.00025,untilQuiet:false,smoothMethod:'characteristics',
    };
    const r = solveHybrid(prob);
    expect(r.tEnd).toBeCloseTo(prob.tEnd,12);
    expect(r.failure).toBeUndefined();
    expect(r.warnings).toEqual([]);
    expect(r.untracked).toBe(0);
    expect(r.events).toBeLessThan(100);
    expect(r.frames.length).toBe(prob.frames);
    expect(r.frames.every(f=>f.W.every(Number.isFinite))).toBe(true);
    expect(r.log.some(e=>e.type==='collision'&&e.t>0.18&&e.t<0.19)).toBe(true);
    expect(r.log.some(e=>e.type==='boundary'&&e.t===0.08&&e.waves?.some(w=>w.kind==='shock'&&w.sonic===-1))).toBe(true);
    // Все физические скачки выше прежнего порога, без его огрубления.
    expect(r.log.flatMap(e=>e.waves??[]).filter(w=>w.kind==='shock'&&w.strength>=1e-9).every(w=>w.tracked)).toBe(true);
    expect(r.segments.every(seg=>seg.kind==='shock')).toBe(true);
    expect(Math.abs(r.kinematicError)).toBeLessThan(1e-9);
    expect(Math.abs(r.shearKinematicError)).toBeLessThan(1e-9);
    expect(Math.abs(r.work-r.energyGain-r.shockDissipation)/Math.abs(r.work)).toBeLessThan(0.001);
    expect(r.frontChecks!.fits).toBeGreaterThan(1000);
    expect(r.frontChecks!.sonicFits).toBeGreaterThan(0);
    expect(r.frontChecks!.maxRHResidual).toBeLessThan(1e-11);
    expect(r.frontChecks!.maxSonicResidual).toBeLessThan(2e-8);
    expect(r.frontChecks!.minDissipationMargin).toBeGreaterThanOrEqual(0);
    // На диаграмме должны отображаться именно согласованные следы, а не средние ячеек.
    const frame = r.frames.find(f=>f.t>0.1&&f.fronts.some(w=>w.sonic===-1))!;
    const f = frame.fronts.find(w=>w.sonic===-1)!;
    const a = hybridStateAt(frame,F0,f.x,false), b = hybridStateAt(frame,F0,f.x,true);
    const t1=traction(m,[a.F[0],0,a.F[1]]),t2=traction(m,[b.F[0],0,b.F[1]]);
    expect(Math.hypot(b.v[0]-a.v[0]+f.G*(b.F[0]-a.F[0]),b.v[1]-a.v[1]+f.G*(b.F[1]-a.F[1]))).toBeLessThan(1e-9);
    expect(Math.hypot(t2[0]-t1[0]-f.G**2*(b.F[0]-a.F[0]),t2[2]-t1[2]-f.G**2*(b.F[1]-a.F[1]))).toBeLessThan(1e-9);
  },30000);
  it('регрессия из второго выгруженного случая: косой удар материала 2, веер впереди скачка и смена структуры', () => {
    const prob: HybridProblem = {material,F0:[0,0,0],pulses:[{start:0,duration:0.08,d:0.002,h:0.001}],
      tEnd:0.92,length:1.25*0.92,frames:601,cellsPerL:400,maxCells:2400,
      fanStep:0.00025,untilQuiet:false,smoothMethod:'characteristics'};
    const coarse=solveHybrid(prob), fine=solveHybrid({...prob,cellsPerL:800});
    for(const r of [coarse,fine]){
      expect(r.tEnd).toBeCloseTo(prob.tEnd,12);
      expect(r.failure).toBeUndefined();
      expect(r.warnings).toEqual([]);
      expect(r.untracked).toBe(0);
      expect(r.events).toBeLessThan(100);
      expect(r.log.some(e=>e.type==='boundary'&&e.t===0.08&&e.waves?.some(w=>w.kind==='shock'&&w.sonic===1))).toBe(true);
      const transitions=r.log.filter(e=>e.type==='restructure'&&e.waves?.every(w=>!w.tracked));
      expect(transitions.every(e=>e.verificationFanStep!==undefined&&e.verificationFanStep>0)).toBe(true);
      expect(r.log.flatMap(e=>e.waves??[]).filter(w=>w.kind==='shock'&&w.strength>=1e-9).every(w=>w.tracked)).toBe(true);
      expect(r.frames.every(f=>f.W.every(Number.isFinite))).toBe(true);
      expect(r.segments.every(seg=>seg.kind==='shock')).toBe(true);
      expect(Math.abs(r.kinematicError)).toBeLessThan(1e-9);
      expect(Math.abs(r.shearKinematicError)).toBeLessThan(1e-9);
      expect(r.frames.at(-1)!.ub3).toBeCloseTo(0.001*0.08,12);
      expect(r.frontChecks!.sonicFits).toBeGreaterThan(0);
      expect(r.frontChecks!.maxRHResidual).toBeLessThan(1e-11);
      expect(r.frontChecks!.maxSonicResidual).toBeLessThan(2e-8);
      expect(r.frontChecks!.minDissipationMargin).toBeGreaterThanOrEqual(0);
    }
    const rel=(r:ReturnType<typeof solveHybrid>)=>Math.abs(r.work-r.energyGain-r.shockDissipation)/Math.abs(r.work);
    expect(rel(coarse)).toBeLessThan(0.08);
    expect(rel(fine)).toBeLessThan(rel(coarse));
    expect(rel(fine)).toBeLessThan(0.04);
  },60000);
  it('слабый быстрый скачок у веера переживает второй короткий импульс', () => {
    // В старой версии этот вариант отчёта останавливался при t ≈ 0.24896.
    const result = solveHybrid({
      semianalytic: true, interactionMode: 'characteristic', smoothMethod: 'characteristics',
      material, F0: [0, 0, 0], length: 2.5, tEnd: 0.3, frames: 61, cellsPerL: 400,
      maxCells: 2400, fanStep: 0.00025, pulses: [
        { start: 0, duration: 0.08, d: 0.002, h: 0.002 },
        { start: 0.185, duration: 0.004, d: 0.001, h: 0 },
      ],
    });
    expect(result.failure).toBeUndefined();
    expect(result.frames.at(-1)!.t).toBeCloseTo(0.3, 12);
    expect(result.frontChecks!.sonicFits).toBeGreaterThan(0);
    expect(result.frontChecks!.maxRHResidual).toBeLessThan(1e-11);
    expect(result.frontChecks!.maxSonicResidual).toBeLessThan(2e-8);
    expect(result.frontChecks!.minDissipationMargin).toBeGreaterThanOrEqual(0);
  }, 60000);

  it('невыпуклая интегральная кривая: исходный локальный сбой не превращает конечный скачок целиком в веер', () => {
    // Следы отвергнутого RH-корня из отчёта 2026-12-05, t=0.2714289028154285.
    const left: State={F:[-4.763125593825056e-6,-9.155278612340424e-5],v:[6.293253795489722e-6,5.8440278356625425e-5]};
    const right: State={F:[-1.5155955016297241e-5,-9.346747893070963e-5],v:[1.6792911882905582e-5,6.0374652433399246e-5]};
    const check=(step:number)=>{
      const rp=riemannProblem({m:material,continuousFans:true},left,right,step)!;
      expect(rp).not.toBeNull();
      expect(rp.RF.pieces.some(w=>w.kind==='simple')).toBe(true);
      const k=rp.RF.pieces.findIndex(w=>w.kind==='shock');
      expect(k).toBeGreaterThan(0);
      const w=rp.RF.pieces[k], a=rp.RF.pieces[k-1].behind, b=w.behind;
      const amp=Math.hypot(a.F[0]-b.F[0],a.F[1]-b.F[1]);
      expect(amp).toBeGreaterThan(7e-6);
      const F1:Vec3=[b.F[0],0,b.F[1]],F2:Vec3=[a.F[0],0,a.F[1]],T1=traction(material,F1),T2=traction(material,F2);
      expect(Math.hypot(T2[0]-T1[0]-w.G**2*(F2[0]-F1[0]),T2[2]-T1[2]-w.G**2*(F2[2]-F1[2]))).toBeLessThan(1e-11);
      const work=0.5*((T1[0]+T2[0])*(F2[0]-F1[0])+(T1[2]+T2[2])*(F2[2]-F1[2]));
      expect(w.G*(energy1d(material,F2)-energy1d(material,F1)-work)).toBeGreaterThan(0);
      expect(Math.hypot(...rp.LS.behind.F.map((v,i)=>v-rp.RS.behind.F[i]),...rp.LS.behind.v.map((v,i)=>v-rp.RS.behind.v[i]))).toBeLessThan(1e-11);
      return {amp,G:w.G};
    };
    const a=check(0.00025),b=check(1e-7);
    expect(Math.abs(a.amp-b.amp)).toBeLessThan(1e-9);
    expect(Math.abs(a.G-b.G)).toBeLessThan(1e-8);
  },30000);
});
