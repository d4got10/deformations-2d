/**
 * Гибридный метод для серии нормальных и касательных воздействий: ударные волны выделяются точно, простые волны
 * (вееры) считаются на сетке как гладкое решение.
 *
 * Зачем. В методе волновых фронтов (fronts.ts) веер — пучок слабых разрывов; каждая встреча двух
 * лучей решается как задача о распаде разрыва и порождает новые слабые фронты. Решение получается
 * ступенчатым, число событий растёт как произведение числа лучей, а точность — первого порядка по
 * шагу веера. Здесь ступенек нет: гладкие области — это сетка второго порядка.
 *
 * Как устроено (лагранжева координата x̂ = x1/L, система w_t + f(w)_x = 0, w = (p, s, v1, v3),
 * f = −(v1, v3, T1(F), T3(F))):
 *  • Ударные волны — подвижные внутренние границы. На каждом шаге состояние по обе стороны
 *    находится из условий на разрыве (2.40)–(2.42) [f] = G[w] и соотношений на характеристиках,
 *    приходящих к фронту из соседних областей (по Лаксу их 5, неизвестных 9: w₋, w₊, G). Свободны
 *    лишь амплитуды трёх уходящих от фронта характеристических волн — так на фронте рождаются
 *    отражённые и прошедшие гладкие волны (например, при пересечении ударной волны с веером).
 *  • Между фронтами — конечные объёмы на равномерной сетке; объёмы, примыкающие к фронту, имеют
 *    подвижную границу (длина от h/2 до 3h/2), поток через неё f(w±) − G w± (по условиям на разрыве
 *    он одинаков с обеих сторон, поэтому схема консервативна). Реконструкция MUSCL (minmod),
 *    предиктор Хэнкока, поток по характеристикам |∂f/∂w| = diag(√A, √A) (A — акустическая матрица):
 *    каждое семейство сносится со своей скоростью, медленные волны не размываются быстрыми.
 *  • Встреча двух ударных волн, удар волны о границу и изменение скорости границы решаются точно
 *    (задача о распаде разрыва и краевая задача §2.3 из fronts.ts); ударные волны решения становятся
 *    новыми выделенными фронтами, простые волны уходят на сетку. Узкая область между только что
 *    родившимися (или сходящимися) фронтами, пока она уже h/2, хранится двумя крайними состояниями.
 *  • В характеристическом режиме данные на ударном фронте берутся с приходящих характеристик,
 *    с реконструкцией от предыдущего состояния на фронте. В точке касания с веером вместо
 *    одной входящей характеристики своего семейства используется G = λ_m (звуковое условие).
 *    Неразрешённый фронт не удаляется: расчёт останавливается. Старый гибрид допускает
 *    передачу фронта сетке.
 */
import type { Material } from './material.ts';
import { type Vec3, energy1d } from './material1d.ts';
import { type Pulse, boundaryMotion, tractionInto } from './fv1d.ts';
import { type Fam, type Segment, type State, boundaryProblem, riemannProblem, fitSlowFanShock, trackFronts } from './fronts.ts';
import { solveLinear } from './newton.ts';
import { profileAt, solveImpact, type ImpactSolution } from './impact.ts';
import { traceFace, type AcousticMatrix } from './characteristics.ts';
import { recoverConstant, type ConstantRecovery } from './analyticRecovery.ts';
import { characteristicCut, movingFlux } from './movingCut.ts';
import { constantGaps, plateauFaces, type ConstantGap } from './constantGaps.ts';
import { packProfileMeans,unpackProfileMeans,type PackedProfileMeans } from './profileStorage.ts';
import { WaveContinuation, type Lifetime, type RecoveryStep, type ContinuedStep } from './waveContinuation.ts';
import { prepareRecoveredWaves, type RecoveredWavePatch } from './simpleWaveRecovery.ts';
import { planeSpectrum, jumpDiagnostics } from './specialStates.ts';
import { type CrossingEstimate, scanShockBirth, splitConservedGrid, characteristicSpeeds, type BirthCandidate } from './shockBirth.ts';
import { interactionWindow, dynamicWindowSchedule, independentComponents, causalSeeds, profileIntegrals, exteriorNodes, exteriorTrace, exteriorIntegrals, type InteractionWindow, type WindowSlab, type IndependentComponent } from './interactionWindow.ts';
import { certifiedRiemannWaves, planAnalytic, analyticNodes, analyticWavesAt, analyticPosition, analyticAverage, analyticBalances, analyticBoundaryIntegrals, type AnalyticDiagnostics, type AnalyticPlan, type AnalyticWave } from './semianalytic.ts';

import {buildFanInteraction, fanInteractionNodes, type FanChecks, type FanOptions} from './fanInteraction.ts';

export interface HybridProblem {
  material: Material;
  F0: Vec3; // (p0, 0, s0)
  pulses: Pulse[];
  tEnd: number;
  frames: number;
  /** Ячеек на единицу длины L (по умолчанию 400). */
  cellsPerL?: number;
  /** Длина расчётного отрезка (по умолчанию 1). */
  length?: number;
  /** Предел общего числа ячеек (на длинном отрезке сетка огрубляется; время растёт как квадрат числа ячеек). */
  maxCells?: number;
  cfl?: number;
  /** Шаг разбиения вееров внутри точных задач о распаде разрыва (только чтобы распознать составные волны). */
  fanStep?: number;
  /** Ударные волны слабее (скачок деформации) не выделяются. */
  trackTol?: number;
  /** Считать «до затухания»: длина отрезка и конечное время — как у метода фронтов в этом режиме. */
  untilQuiet?: boolean;
  maxTime?: number;
  maxSteps?: number;
  /** Характеристическое трассирование в гладких областях (эксперимент). */
  smoothMethod?: 'fv' | 'characteristics';
  /** Сохранять независимо распространяющиеся автомодельные пакеты до их первой встречи. */
  semianalytic?: boolean;
  /** Контрольный расчёт: отключить локализацию, не отключая аналитическую стадию. */
  globalInteraction?: boolean;
  /** Сравнение фиксированного прямоугольника и растущего причинного окна. */
  interactionMode?: 'characteristic'|'dynamic'|'fixed';
  /** Disable sparse constant-gap blocks for the ALE control run. */
  disableTopology?:boolean;
  /** Experimental recovery of regular expansive simple-wave interiors. */
  fanRecovery?:boolean;
  fanContinuation?:boolean;
  /** Follow fitted characteristic charts, compress plateaus and subcycle disjoint cones. */
  adaptiveBlocks?:boolean;
  /** Opt-in characteristic collocation at the first isolated fan–fan event. */
  meshlessFans?:boolean;
  /** Project a verified subcell slow fan/shock onto the local mesh. False keeps a strict stop. */
  captureShearFan?: boolean;
  meshlessOptions?:FanOptions;
  disableRecovery?: boolean;
  /** Контрольный вариант с единой огибающей даже для независимых конусов. */
  disableMultipleWindows?: boolean;
  /** Контрольный вариант без автоматического выделения кандидатов на новый разрыв. */
  disableBirth?: boolean;
}

/** Кадр: кусочно-линейное решение по узлам; на выделенном фронте два узла с одинаковым x. */
export interface HybridFrame {
  t: number;
  ub: number;
  ub3: number;
  xs: Float64Array;
  /** (p − p0, s − s0, v1, v3) в узлах: [4·k + j]. */
  W: Float32Array;
  /** Выделенные фронты в этот момент. */
  fronts: { x: number; G: number; fam: Fam; kind: 'shock' | 'simple'; sonic?: -1 | 1 }[];
}

export interface HybridResult {
  frames: HybridFrame[];
  segments: Segment[];
  steps: number;
  /** Точные задачи (удары о границу, встречи ударных волн, изменения скорости границы). */
  events: number;
  maxFronts: number;
  /** Сколько ударных волн перестали выделяться (ослабли или стали недопустимыми). */
  untracked: number;
  warnings: string[];
  /** Неразрешённое событие: расчёт завершён ДО удаления физических фронтов. */
  failure?: HybridFailure;
  kinematicError: number;
  shearKinematicError: number;
  work: number;
  energyGain: number;
  /** Диссипация на выделенных ударных волнах (2.45); остаток work − energyGain − она — численная. */
  shockDissipation: number;
  tEnd: number;
  xView: number;
  cellsPerL: number;
  N: number;
  tQuiet?: number;
  horizonReached?: boolean;
  /** Журнал точных задач и потерь выделения (для разбора решения). */
  log: HybridEvent[];
  smoothMethod?: 'fv' | 'characteristics';
  /** Грани, на которых использованы обратные характеристики / запасной консервативный поток. */
  characteristicFaces?: number;
  fallbackFaces?: number;
  /** До какого момента применялся допустимый автомодельный профиль, без сеточного размазывания. */
  initialAnalyticUntil?: number;
  analytic?: AnalyticDiagnostics;
  meshless?: FanChecks;
  interactionWindow?: InteractionWindow;
  dynamicWindows?: WindowSlab[];
  movingChecks?:{segments:number;stationary:number;maxResidual:number;maxGCLResidual:number;minSpeed:number;maxSpeed:number};
  waveLifetimes?: Lifetime[];
  meshStorage?: {peakCells:number; peakBytes:number; cellSteps:number; steps:number; packedCellSteps:number; maxSavedBytes:number};
  joinedGrid?: {time:number; components:number; residual:number};
  componentClocks?: {steps:number; from:number; to:number}[];
  recoveryChecks?:{candidates:number;accepted:number;recoveredCellUpdates:number;maxFitResidual:number;maxCellResidual:number;
    maxIntegralResidual:number;maxTransportResidual:number;maxEnergyResidual:number;centered:number;families:number[]};
  topologyChecks?:{splits:number;merges:number;skippedCellUpdates:number;maxComponents:number;maxConservationResidual:number;
    events:{t:number;kind:'split'|'merge';before:number;after:number}[]};
  componentWindows?: {slabs:WindowSlab[];window:InteractionWindow}[];
  multiAttempt?: {components:number;failure?:string};
  /** Внутренние интегралы отдельной независимой подобласти для сборки общего решения. */
  componentBalance?: {kin:number;kin3:number;energy:number;outKin:number;outKin3:number;outEnergy:number;
    numericDissipation:number;captures:{wave:AnalyticWave;time:number}[]};
  /** Работа численного этапа и консервативная перестройка областей. */
  windowChecks?: { expansions:number; capturedFronts:number; cellUpdates:number; peakCells:number; minWidth:number;
    maxWidth:number; maxRemapResidual:number; recovery?: ConstantRecovery & {time:number;energyChange:number} };
  birthChecks?: { scans:number; compressionPairs:number; singularPairs:number; candidates:number; promoted:number; rejected:number;
    minPredictedCrossing?:number; crossing?:CrossingEstimate & {observedAt:number}; last?:BirthCandidate };
  /** Диагностика только принятых шагов характеристического сопровождения фронтов. */
  frontChecks?: { fits: number; sonicFits: number; maxStepHalvings: number; maxRHResidual: number; maxSonicResidual: number; minDissipationMargin: number };
}

/** Волна, родившаяся в точной задаче. */
export interface HybridWave {
  fam: Fam;
  /** +1 — вглубь (вправо), −1 — к границе. */
  dir: number;
  kind: 'shock' | 'simple';
  /** Скорость (для веера — по условиям на разрыве между его крайними состояниями). */
  G: number;
  /** Скачок деформации |[F]|. */
  strength: number;
  /** Ведётся ли дальше как выделенный разрыв (иначе — на сетке). */
  tracked: boolean;
  /** Сторона веера, касающегося фронта (−1 слева, +1 справа). */
  sonic?: -1 | 1;
  L: State;
  R: State;
}

export interface HybridEvent {
  t: number;
  x: number;
  type: 'boundary' | 'collision' | 'reflection' | 'restructure' | 'untrack' | 'failed' | 'birth';
  /** Состояния слева и справа от точки события до неё (для границы — у границы и впереди). */
  left?: State;
  right?: State;
  /** Скорость границы после события (для 'boundary' и 'reflection'). */
  d?: number;
  h?: number;
  /** Встретившиеся волны (для 'collision'), отражённая волна (для 'reflection'). */
  incoming?: { fam: Fam; dir: number; kind: 'shock' | 'simple'; G: number; strength: number; L?: State; R?: State; sonic?: -1 | 1 }[];
  waves?: HybridWave[];
  reason?: string;
  /** Шаг повторного расчёта перед переходом конечного скачка в гладкое решение. */
  verificationFanStep?: number;
  conversion?: 'shock-to-fan';
  fanConvergence?: {
    refinements: number; maxEdgeDifference: number; maxStateDifference: number;
    edges: { family: Fam; lo: number; hi: number }[]; transferResidual?: number;
  };
  shearCapture?: { head: number; speed: number; dissipation: number; rhResidual: number;
    refinementSpeedError: number; projectedWidth: number; cellWidth: number; transferResidual: number };
}

type V4 = [number, number, number, number];

export interface HybridFailure {
  kind: 'collision' | 'boundary' | 'reflection' | 'front' | 'limit';
  reason: string;
  t: number;
  x: number;
  left?: State;
  right?: State;
  d?: number;
  h?: number;
  dt?: number;
  /** Соотношения на скачке выполнены, но найденный след физически недопустим. */
  rejected?: { left: State; right: State };
  traceSpectra?: {left?:ReturnType<typeof planeSpectrum>; right?:ReturnType<typeof planeSpectrum>};
  rejectedJump?: ReturnType<typeof jumpDiagnostics>;
  /** Состояния, скорости и положения всех сохранённых фронтов. */
  fronts: HFront[];
  /** Полная сетка и средние состояния на момент остановки (без округления). */
  regions: { passive: boolean; wl: V4; wr: V4; Q: V4; n: number; xs: number[]; U: number[] }[];
}

interface HFront {
  x: number;
  G: number;
  fam: Fam;
  /** Номер характеристического семейства по возрастанию скорости: −c_f, −c_s, +c_s, +c_f. */
  m: number;
  wm: V4;
  wp: V4;
  /** 'shock' — ударная волна; 'simple' — тонкий веер, который до конца расчёта уже ячейки сетки. */
  kind: 'shock' | 'simple';
  /** Момент рождения (от него считается, насколько разошёлся бы тонкий веер). */
  born: number;
  /** Сторона непрерывного веера, касающегося ударной волны: G = λ_m(w). */
  sonic?: -1 | 1;
  segX: number;
  segT: number;
  segG: number;
  px: number;
  pt: number;
}

interface Region {
  passive: boolean;
  /** Узкая область: состояния у левого и правого концов (для соседних фронтов) и содержимое ∫w dx. */
  wl: V4;
  wr: V4;
  Q: V4;
  /** Активная область: края объёмов (xs[0], xs[n] — стенки) и средние (4 на объём). */
  n: number;
  xs: Float64Array;
  U: Float64Array;
}

function regionTotals(regions:Region[]):V4 {
  const q:V4=[0,0,0,0];
  for(const r of regions){
    if(r.passive){for(let k=0;k<4;k++)q[k]+=r.Q[k];}
    else for(let j=0;j<r.n;j++)for(let k=0;k<4;k++)q[k]+=(r.xs[j+1]-r.xs[j])*r.U[4*j+k];
  }
  return q;
}

const mOf = (fam: Fam, dir: number) => (dir < 0 ? (fam === 'fast' ? 0 : 1) : fam === 'slow' ? 2 : 3);
const toState = (w: V4): State => ({ F: [w[0], w[1]], v: [w[2], w[3]] });
const fromState = (s: State): V4 => [s.F[0], s.F[1], s.v[0], s.v[1]];
const minmod = (a: number, b: number) => (a * b <= 0 ? 0 : Math.abs(a) < Math.abs(b) ? a : b);

interface GridState {regions:Region[];fronts:HFront[];window:InteractionWindow;outKin:number;outKin3:number;outEnergy:number}
interface Restart extends GridState {prefix:HybridResult;residual:number;frameIndex:number}
interface ComponentContext {plan:AnalyticPlan;slabs:WindowSlab[];save?:(grid:GridState)=>void}
export function solveHybrid(prob: HybridProblem, onProgress?: (fraction: number) => void): HybridResult {
  // Гладкие волны могут взаимодействовать, даже когда выделенные фронты разошлись.
  // Для характеристического режима не используем дорогой пробный расчёт вееров разрывами.
  if(prob.semianalytic&&prob.interactionMode!=='fixed'&&(prob.interactionMode!=='characteristic'||prob.adaptiveBlocks&&!prob.meshlessFans)&&!prob.globalInteraction&&!prob.disableMultipleWindows){
    const L=prob.length??1,plan=planAnalytic(prob,L),h=1/(prob.cellsPerL??400);
    const components=independentComponents(plan,prob.material,prob.pulses,L,prob.tEnd,3*h,h);
    if(components.length>1){
      const solved=solveIndependent(prob,L,plan,components,onProgress);
      if(solved.result)return solved.result;
      const fallback=run(prob,L,prob.tEnd,onProgress,undefined,plan);
      fallback.multiAttempt={components:components.length,failure:solved.error??'Независимые подобласти не прошли контроль сборки'};
      return fallback;
    }
    if(prob.adaptiveBlocks && prob.interactionMode==='characteristic'){
      const prefix=separatePrefix(prob,L,plan,h);
      if(prefix){
        const grids:GridState[]=[];
        const first=solveIndependent({...prob,tEnd:prefix.time,frames:prefix.frame+1},L,plan,prefix.components,
          f=>onProgress?.(f*prefix.time/prob.tEnd),g=>grids.push(g));
        let failure=first.error;
        if(first.result){
          const state=joinGrids(first.result,grids,prefix.frame,h);
          if(typeof state==='string')failure=state;
          else{
            const joined=run(prob,L,prob.tEnd,onProgress,undefined,plan,state);
            if(!joined.failure)return joined;
            failure=joined.failure.reason;
          }
        }
        const fallback=run(prob,L,prob.tEnd,onProgress,undefined,plan);
        fallback.multiAttempt={components:prefix.components.length,failure:failure??'Не принято сопряжение независимых сеток'};
        return fallback;
      }
    }
    return run(prob,L,prob.tEnd,onProgress,undefined,plan);
  }
  if (prob.semianalytic || prob.smoothMethod === 'characteristics' || !prob.untilQuiet) return run(prob, prob.length ?? 1, prob.tEnd, onProgress);
  // те же отрезок и время, что у метода фронтов «до затухания» (грубый шаг веера — нужны лишь размеры)
  const fr = trackFronts({ material: prob.material, F0: prob.F0, pulses: prob.pulses, tEnd: prob.tEnd, frames: 2, untilQuiet: true, maxTime: prob.maxTime, fanStep: Math.max(prob.fanStep ?? 0, 1e-3) });
  onProgress?.(0.05);
  const res = run(prob, fr.xView, fr.tEnd, (f) => onProgress?.(0.05 + 0.95 * f));
  res.tQuiet = fr.tQuiet;
  res.horizonReached = fr.horizonReached;
  return res;
}

/** Last common output instant at which separate causal envelopes are certified.
 * Locate the first closure starting at the birth of a spatially separate seed. */
function separatePrefix(p:HybridProblem,L:number,plan:AnalyticPlan,h:number){
  const seeds=causalSeeds(plan,p.pulses,L,p.tEnd);
  const other=seeds.find(s=>Math.abs(s.x-seeds[0].x)>3*h);
  if(!other)return;
  const last=Math.max(2,p.frames)-1,frameTime=(i:number)=>p.tEnd*i/last;
  const at=(i:number)=>independentComponents(plan,p.material,p.pulses,L,frameTime(i),3*h,h);
  let lo=Math.floor(other.t*last/p.tEnd)+1;
  if(lo>=last)return;
  let components=at(lo);
  if(components.length<2)return;
  let hi=last;
  while(hi-lo>1){
    const mid=Math.floor((lo+hi)/2),candidate=at(mid);
    if(candidate.length===components.length){lo=mid;components=candidate;}else hi=mid;
  }
  return {frame:lo,time:frameTime(lo),components};
}

/** Consume each finite volume once. A bridge is allowed only in the common
 * constant exterior with no physical front. Other junctions use the unified solve. */
function joinGrids(prefix:HybridResult,grids:GridState[],frameIndex:number,h:number):Restart|string{
  if(grids.length<2)return 'Нет двух локальных сеток для сопряжения';
  const time=prefix.tEnd,first=grids[0],last=grids.at(-1)!;
  const regions=[...first.regions],fronts=[...first.fronts],target=regionTotals(grids.flatMap(g=>g.regions));
  for(let i=1;i<grids.length;i++){
    const left=grids[i-1].window,right=grids[i].window,a=left.end,b=right.start;
    const wl=exteriorTrace(left,time,'right'),wr=exteriorTrace(right,time,'left');
    if(!(b>a) || !wl || !wr || Math.hypot(...wl.map((v,k)=>v-wr[k]))>1e-12)return 'Не совпали следы на границах промежутка';
    if([...left.rightWaves,...right.leftWaves].some(w=>
      analyticPosition(w,w.lo,time)<b+1e-12 && analyticPosition(w,w.hi,time)>a-1e-12))return 'В промежутке осталась внешняя волна';
    const A=regions.pop()!,B=grids[i].regions[0];
    if(A.passive||B.passive)return 'Узел сопряжения попал в узкую фронтовую область';
    const gapCells=Math.max(1,Math.ceil((b-a)/h)),n=A.n+gapCells+B.n;
    const xs=new Float64Array(n+1),U=new Float64Array(4*n);
    xs.set(A.xs);U.set(A.U);
    for(let j=0;j<gapCells;j++){xs[A.n+j]=a+(b-a)*j/gapCells;U.set(wl,4*(A.n+j));}
    xs.set(B.xs,A.n+gapCells);U.set(B.U,4*(A.n+gapCells));
    if(xs.some((x,j)=>j>0&&x<=xs[j-1]))return 'Нарушен порядок узлов соединённой сетки';
    for(let k=0;k<4;k++)target[k]+=(b-a)*wl[k];
    regions.push({...A,wr:B.wr,n,xs,U},...grids[i].regions.slice(1));
    fronts.push(...grids[i].fronts);
  }
  const total=regionTotals(regions),residual=Math.hypot(...total.map((v,k)=>v-target[k]));
  if(regions.length!==fronts.length+1 || !(residual<=1e-12*Math.max(1e-9,Math.hypot(...target))))return 'Нарушен интегральный баланс сопряжения';
  const window={...first.window,end:last.window.end,rightCut:last.window.rightCut,rightWaves:last.window.rightWaves,t0:time};
  return {prefix,regions,fronts,window,residual,frameIndex,outKin:last.outKin,outKin3:last.outKin3,outEnergy:last.outEnergy};
}

/** Сборка только пространственно раздельных до горизонта причинных конусов.
 *  При любой нестыковке используем единый расчёт, а не теряем разрывы. */
function solveIndependent(prob:HybridProblem,L:number,plan:AnalyticPlan,components:IndependentComponent[],
  onProgress?: (fraction:number)=>void,save?:(grid:GridState)=>void):{result?:HybridResult;error?:string}{
  const T=prob.tEnd,t0=plan.diagnostics.until,U0:V4=[prob.F0[0],prob.F0[2],0,0];
  const rr:HybridResult[]=[];
  let retainedBytes=0,retainedCells=0,peakBytes=0,peakCells=0;
  for(let i=0;i<components.length;i++){
    const c=components[i],seed=c.seeds[0];
    const localPlan:AnalyticPlan={...plan,diagnostics:{...plan.diagnostics,until:seed.t,x:seed.x}};
    let savedBytes=0,savedCells=0;
    const r=run(prob,L,T,f=>onProgress?.((i+f)/components.length),{plan:localPlan,slabs:c.slabs,save:save?g=>{
      savedBytes=g.regions.reduce((n,r)=>n+r.xs.byteLength+r.U.byteLength,0);
      savedCells=g.regions.reduce((n,r)=>n+r.n,0);save(g);
    }:undefined});
    if(r.failure||r.tEnd<T-1e-12||!r.interactionWindow||!r.componentBalance)
      return {error:'Подобласть '+(i+1)+': '+(r.failure?.reason??'неполный расчёт')};
    peakBytes=Math.max(peakBytes,retainedBytes+(r.meshStorage?.peakBytes??0));
    peakCells=Math.max(peakCells,retainedCells+(r.meshStorage?.peakCells??0));
    retainedBytes+=savedBytes;retainedCells+=savedCells;
    rr.push(r);
  }
  const wins=rr.map(r=>r.interactionWindow!);
  if(wins.some((w,i)=>i>0&&wins[i-1].end>=w.start))return {error:'Пересечение конечных сеток'};
  const cuts=[0,...wins.slice(1).map((w,i)=>(w.start+wins[i].end)/2),L];
  const frames:HybridFrame[]=[];
  const vec=(s:State)=>[s.F[0]-U0[0],s.F[1]-U0[1],...s.v];
  const normDiff=(a:number[],b:number[])=>Math.hypot(...a.map((v,k)=>v-b[k]));
  const nF=Math.max(2,prob.frames);
  // Кадры могут содержать дополнительную точку начала каждого компонента.
  // Сохраняем общую регулярную шкалу и точный момент первой встречи.
  const times=[...new Set([...Array.from({length:nF},(_,i)=>T*i/(nF-1)),t0])].sort((a,b)=>a-b);
  for(const t of times){
    if(t<=t0+1e-13){
      const nodes=analyticNodes(plan,t,L),b=analyticBoundaryIntegrals(plan,prob.material,t);
      frames.push({t,ub:b.ub,ub3:b.ub3,xs:Float64Array.from(nodes.map(n=>n.x)),
        W:Float32Array.from(nodes.flatMap(n=>[n.w[0]-U0[0],n.w[1]-U0[1],n.w[2],n.w[3]])),
        fronts:analyticWavesAt(plan.diagnostics,t).filter(w=>w.kind==='shock').map(w=>({x:analyticPosition(w,w.lo,t),G:w.lo,fam:w.fam,kind:'shock',sonic:w.sonic}))});
      continue;
    }
    const fs=rr.map(r=>r.frames.find(f=>Math.abs(f.t-t)<1e-12));
    if(fs.some(f=>!f))return {error:'Не совпала временная шкала подобластей'};
    const xs:number[]=[],W:number[]=[],fronts:HybridFrame['fronts']=[];
    for(let i=0;i<rr.length;i++){
      let f=fs[i]!;const a=cuts[i],b=cuts[i+1];
      // Свободная экстраполяция ВНЕ собственной подобласти может
      // пересекаться с чужим конусом. Проверяем порядок в принадлежащей
      // компоненту части; чужие узлы не участвуют в сборке.
      if(f.xs.some((x,j)=>j>0&&x<f.xs[j-1]-1e-12)){
        if(f.xs.some((x,j)=>j>0&&x<f.xs[j-1]-1e-12&&x<b&&f.xs[j-1]>a))
          return {error:'Нарушен порядок узлов внутри подобласти'};
        const order=Array.from(f.xs.keys()).sort((j,k)=>f.xs[j]-f.xs[k]);
        f={...f,xs:Float64Array.from(order.map(j=>f.xs[j])),W:Float32Array.from(order.flatMap(j=>Array.from(f.W.slice(4*j,4*j+4))))};
      }
      if(i&&f.fronts.some(q=>Math.abs(q.x-a)<1e-11))return {error:'Физический разрыв на стыке подобластей'};
      const left=vec(hybridStateAt(f,prob.F0,a,true)),right=vec(hybridStateAt(f,prob.F0,b));
      if(i&&normDiff(W.slice(-4),left)>1e-8)return {error:'Не совпали аналитические следы между подобластями'};
      if(!i){xs.push(a);W.push(...left);}
      f.xs.forEach((x,j)=>{if(x>a&&x<b){xs.push(x);W.push(...f.W.slice(4*j,4*j+4));}});
      xs.push(b);W.push(...right);
      fronts.push(...f.fronts.filter(q=>q.x>=a&&(i===rr.length-1?q.x<=b:q.x<b)));
    }
    frames.push({t,ub:fs[0]!.ub,ub3:fs[0]!.ub3,xs:Float64Array.from(xs),W:Float32Array.from(W),fronts});
  }
  const segments:Segment[]=[];
  for(let i=0;i<rr.length;i++)for(const q of rr[i].segments){
    const dx=q.x1-q.x0,a=cuts[i],b=cuts[i+1];
    if(Math.abs(dx)<1e-15){if(q.x0>=a&&q.x0<b)segments.push(q);continue;}
    const f=Math.max(0,Math.min((a-q.x0)/dx,(b-q.x0)/dx));
    const g=Math.min(1,Math.max((a-q.x0)/dx,(b-q.x0)/dx));
    if(g>f)segments.push({...q,x0:q.x0+f*dx,x1:q.x0+g*dx,t0:q.t0+f*(q.t1-q.t0),t1:q.t0+g*(q.t1-q.t0)});
  }
  const totals={kin:0,kin3:0,energy:0};
  const add=(q:typeof totals)=>{totals.kin+=q.kin;totals.kin3+=q.kin3;totals.energy+=q.energy;};
  const capture=new Map<AnalyticWave,number>();
  let diss=analyticBoundaryIntegrals(plan,prob.material,t0).shockDiss;
  for(let i=0;i<rr.length;i++){
    const b=rr[i].componentBalance!,w=wins[i],ext=exteriorNodes(w,U0,T,L);
    add(b);
    if(i===0&&w.start>0)add(profileIntegrals(ext.left,U0,prob.material,0,w.start));
    const end=wins[i+1]?.start??L;
    if(end>w.end)add(profileIntegrals(ext.right,U0,prob.material,w.end,end));
    diss+=b.numericDissipation;
    for(const c of b.captures){
      if(capture.has(c.wave))return {error:'Разрыв захвачен двумя подобластями'};
      capture.set(c.wave,c.time);
    }
  }
  for(const w of analyticWavesAt(plan.diagnostics,t0))if(w.kind==='shock')
    diss+=w.dissipation*Math.max(0,(capture.get(w)??T)-t0);
  const last=rr.at(-1)!.componentBalance!,fr=frames.at(-1)!;
  const kin=totals.kin+fr.ub+last.outKin,kin3=totals.kin3+fr.ub3+last.outKin3;
  const work=rr[0].work,energyGain=totals.energy+last.outEnergy;
  if(!Number.isFinite(work)||!Number.isFinite(energyGain)||Math.abs(work-energyGain-diss)>.05*Math.max(1e-20,Math.abs(work),Math.abs(energyGain),Math.abs(diss)))
    return {error:'Не прошёл контроль энергетического баланса при сборке'};
  if(![kin,kin3,diss,totals.energy].every(Number.isFinite)||Math.max(Math.abs(kin),Math.abs(kin3))>1e-7)
    return {error:'Не прошёл контроль кинематического баланса при сборке'};
  const sum=(f:(r:HybridResult)=>number)=>rr.reduce((q,r)=>q+f(r),0);
  const max=(f:(r:HybridResult)=>number)=>Math.max(...rr.map(f));
  const wc=rr.map(r=>r.windowChecks!),fc=rr.map(r=>r.frontChecks!);
  const log=[...rr[0].log.filter(e=>e.t<t0),...rr.flatMap((r,i)=>r.log.filter(e=>e.t>=components[i].seeds[0].t&&e.x>=cuts[i]&&e.x<=cuts[i+1]))].sort((a,b)=>a.t-b.t);
  const bc=rr.map(r=>r.birthChecks!);
  const shortest=bc.map(b=>b.crossing).filter(b=>b!==undefined).sort((a,b)=>a.delay-b.delay)[0];
  const mc=rr.flatMap(r=>r.movingChecks?[r.movingChecks]:[]);
  const rc=rr.flatMap(r=>r.recoveryChecks?[r.recoveryChecks]:[]);
  const tc:HybridResult['topologyChecks']=mc.length?{splits:0,merges:0,
    skippedCellUpdates:sum(r=>r.topologyChecks?.skippedCellUpdates??0),maxComponents:1,
    maxConservationResidual:max(r=>r.topologyChecks?.maxConservationResidual??0),events:[]}:undefined;
  if(tc){
    const counts=rr.map(()=>0);
    const changes=rr.flatMap((r,i)=>[{t:components[i].seeds[0].t,i,after:1},
      ...(r.topologyChecks?.events??[]).map(e=>({t:e.t,i,after:e.after}))]).sort((a,b)=>a.t-b.t);
    for(let j=0;j<changes.length;){
      const t=changes[j].t,before=counts.reduce((a,b)=>a+b,0);
      while(j<changes.length && changes[j].t<=t+1e-13){const e=changes[j++];counts[e.i]=e.after;}
      const after=counts.reduce((a,b)=>a+b,0);
      tc.maxComponents=Math.max(tc.maxComponents,after);
      if(before===0 || before===after)continue;
      const kind=after>before?'split':'merge';
      tc.events.push({t,before,after,kind});
      if(after>before)tc.splits+=after-before;else tc.merges+=before-after;
    }
  }
  return {result:{frames,segments,steps:sum(r=>r.steps),events:log.length,maxFronts:Math.max(...frames.map(f=>f.fronts.length)),
    untracked:sum(r=>r.untracked),warnings:[...new Set(rr.flatMap(r=>r.warnings))],
    kinematicError:kin,shearKinematicError:kin3,work:rr[0].work,energyGain:totals.energy+last.outEnergy,shockDissipation:diss,
    tEnd:T,xView:L,N:sum(r=>r.N),cellsPerL:max(r=>r.cellsPerL),log,smoothMethod:'characteristics',
    characteristicFaces:sum(r=>r.characteristicFaces??0),fallbackFaces:sum(r=>r.fallbackFaces??0),
    initialAnalyticUntil:t0,analytic:plan.diagnostics,
    waveLifetimes:rr.some(r=>r.waveLifetimes) ? rr.flatMap(r=>r.waveLifetimes??[]) : undefined,
    dynamicWindows:rr.flatMap(r=>r.dynamicWindows??[]),
    topologyChecks:tc,
    componentClocks:rr.map((r,i)=>({steps:r.steps,from:components[i].seeds[0].t,to:r.tEnd})),
    meshStorage:{peakCells,peakBytes,
      packedCellSteps:sum(r=>r.meshStorage?.packedCellSteps??0),maxSavedBytes:max(r=>r.meshStorage?.maxSavedBytes??0),
      cellSteps:sum(r=>r.meshStorage?.cellSteps??0),steps:sum(r=>r.meshStorage?.steps??0)},
    movingChecks:mc.length?{segments:sum(r=>r.movingChecks!.segments),stationary:sum(r=>r.movingChecks!.stationary),
      maxResidual:max(r=>r.movingChecks!.maxResidual),maxGCLResidual:max(r=>r.movingChecks!.maxGCLResidual),
      minSpeed:Math.min(...mc.map(c=>c.minSpeed)),maxSpeed:max(r=>r.movingChecks!.maxSpeed)}:undefined,
    recoveryChecks:rc.length?{candidates:sum(r=>r.recoveryChecks!.candidates),accepted:sum(r=>r.recoveryChecks!.accepted),
      recoveredCellUpdates:sum(r=>r.recoveryChecks!.recoveredCellUpdates),centered:sum(r=>r.recoveryChecks!.centered),
      families:[0,1,2,3].map(k=>sum(r=>r.recoveryChecks!.families[k])),
      maxFitResidual:max(r=>r.recoveryChecks!.maxFitResidual),maxCellResidual:max(r=>r.recoveryChecks!.maxCellResidual),
      maxIntegralResidual:max(r=>r.recoveryChecks!.maxIntegralResidual),maxTransportResidual:max(r=>r.recoveryChecks!.maxTransportResidual),
      maxEnergyResidual:max(r=>r.recoveryChecks!.maxEnergyResidual)}:undefined,
    componentWindows:rr.map(r=>({slabs:r.dynamicWindows!,window:r.interactionWindow!})),multiAttempt:{components:rr.length},
    windowChecks:{expansions:wc.reduce((s,c)=>s+c.expansions,0),capturedFronts:wc.reduce((s,c)=>s+c.capturedFronts,0),
      cellUpdates:wc.reduce((s,c)=>s+c.cellUpdates,0),peakCells:wc.reduce((s,c)=>s+c.peakCells,0),
      minWidth:Math.min(...wc.map(c=>c.minWidth)),maxWidth:Math.max(...wc.map(c=>c.maxWidth)),maxRemapResidual:Math.max(...wc.map(c=>c.maxRemapResidual))},
    frontChecks:{fits:fc.reduce((s,c)=>s+c.fits,0),sonicFits:fc.reduce((s,c)=>s+c.sonicFits,0),
      maxStepHalvings:Math.max(...fc.map(c=>c.maxStepHalvings)),
      maxRHResidual:Math.max(...fc.map(c=>c.maxRHResidual)),maxSonicResidual:Math.max(...fc.map(c=>c.maxSonicResidual)),
      minDissipationMargin:fc.some(c=>c.fits)?Math.min(...fc.filter(c=>c.fits).map(c=>c.minDissipationMargin)):0},
    birthChecks:{crossing:shortest,minPredictedCrossing:shortest?.delay,scans:bc.reduce((s,c)=>s+c.scans,0),compressionPairs:bc.reduce((s,c)=>s+c.compressionPairs,0),singularPairs:bc.reduce((s,c)=>s+c.singularPairs,0),
      candidates:bc.reduce((s,c)=>s+c.candidates,0),promoted:bc.reduce((s,c)=>s+c.promoted,0),rejected:bc.reduce((s,c)=>s+c.rejected,0)}
  }};
}

function run(prob: HybridProblem,L:number,tEnd:number,onProgress?: (fraction:number)=>void,component?:ComponentContext,prepared?:AnalyticPlan,restart?:Restart):HybridResult {
  const mat = prob.material;
  const characteristic = prob.semianalytic || prob.smoothMethod === 'characteristics';
  let characteristicFaces = 0;
  const birthChecks:NonNullable<HybridResult['birthChecks']>={scans:0,compressionPairs:0,singularPairs:0,candidates:0,promoted:0,rejected:0};
  let initialExact: ImpactSolution | null = null;
  let initialAnalyticUntil = 0;
  const analytic: AnalyticPlan | undefined = component?.plan??prepared??(prob.semianalytic ? planAnalytic(prob,L) : undefined);
  const characteristicWindow=prob.semianalytic&&prob.interactionMode==='characteristic';
  const patch=analytic && characteristicWindow && prob.meshlessFans && !prob.globalInteraction
    ? buildFanInteraction(analytic,mat,prob.pulses,L,tEnd,prob.meshlessOptions) : undefined;
  const accepted=patch && patch.checks.steps>0 ? patch : undefined;
  const numericalStart=restart?.prefix.tEnd??accepted?.checks.end ?? analytic?.diagnostics.until ?? 0;
  const semiProfileAt=(a:AnalyticPlan,time:number)=>accepted && time>a.diagnostics.until
    ? fanInteractionNodes(accepted,a.initial,time,L) : analyticNodes(a,time,L);
  const pad=(characteristicWindow?2:3)/(prob.cellsPerL??400);
  const finalWindow=component?.slabs.at(-1)?.window??(analytic && !prob.globalInteraction ? interactionWindow(analytic,mat,prob.pulses,L,tEnd,pad) : undefined);
  const fixedWidth=(finalWindow?.end??L)-(finalWindow?.start??0);
  // Сохраняем ту же номинальную сетку, что и у прямоугольного режима,
  // чтобы эксперимент сравнивал геометрию, а не разрешение.
  const plannedN=Math.max(8,Math.min(Math.round((prob.cellsPerL??400)*fixedWidth),prob.maxCells??Infinity));
  const plannedH=fixedWidth/plannedN;
  const plannedSchedule=component?.slabs??(analytic && finalWindow && prob.interactionMode!=='fixed'
    ?dynamicWindowSchedule(analytic,mat,prob.pulses,L,tEnd,pad,plannedH):[]);
  const schedule=accepted || restart ? plannedSchedule.filter(s=>s.t1>numericalStart+1e-13)
    .map(s=>({...s,t0:Math.max(s.t0,numericalStart),window:{...s.window,t0:numericalStart}})) : plannedSchedule;
  const envelope=schedule.at(-1)?.window??finalWindow;
  const width=(envelope?.end??L)-(envelope?.start??0);
  let slabIndex=0;
  let window=restart?.window??schedule[0]?.window??finalWindow;
  let xMin=window?.start??0,xMax=window?.end??L;
  let externalWaves=[...new Set([...(window?.leftWaves??[]),...(window?.rightWaves??[])])];
  let local=!!(window?.leftCut||window?.rightCut);
  const windowChecks:NonNullable<HybridResult['windowChecks']>={expansions:0,capturedFronts:0,cellUpdates:0,peakCells:0,
    minWidth:xMax-xMin,maxWidth:xMax-xMin,maxRemapResidual:0};
  const moving=prob.semianalytic&&prob.interactionMode==='characteristic'&&schedule.length>0;
  const acceptedWindows:WindowSlab[]=[];
  const movingChecks:NonNullable<HybridResult['movingChecks']>={segments:0,stationary:0,maxResidual:0,maxGCLResidual:0,minSpeed:Infinity,maxSpeed:0};
  const topology=moving&&!prob.disableTopology;
  const topologyChecks:NonNullable<HybridResult['topologyChecks']>={splits:0,merges:0,skippedCellUpdates:0,maxComponents:1,maxConservationResidual:0,events:[]};
  const meshStorage={peakCells:0,peakBytes:0,cellSteps:0,steps:0,packedCellSteps:0,maxSavedBytes:0};
  let previousComponents=1;
  const recoverFans=moving&&prob.fanRecovery===true;
  const persistent=recoverFans&&prob.fanContinuation
    ? new WaveContinuation(component ? 'wave-'+component.slabs[0].window.start : 'wave',prob.adaptiveBlocks) : undefined;
  const recoveryChecks:NonNullable<HybridResult['recoveryChecks']>={candidates:0,accepted:0,recoveredCellUpdates:0,
    maxFitResidual:0,maxCellResidual:0,maxIntegralResidual:0,maxTransportResidual:0,maxEnergyResidual:0,centered:0,families:[0,0,0,0]};
  let fallbackFaces = 0;
  const frontChecks = { fits: 0, sonicFits: 0, maxStepHalvings: 0, maxRHResidual: 0, maxSonicResidual: 0, minDissipationMargin: Infinity };
  const c = { m: mat, continuousFans: characteristic };
  const N = Math.max(8,Math.min(Math.round((prob.cellsPerL??400)*width),prob.maxCells??Infinity));
  const h = width/N;
  const cfl = prob.cfl ?? 0.4;
  const fanStep = prob.fanStep ?? 2.5e-4;
  const trackTol = prob.trackTol ?? 1e-9;
  const p0 = prob.F0[0];
  const s0 = prob.F0[2];
  const U0: V4 = [p0, s0, 0, 0];
  const warnings: string[] = [];
  const captures:{wave:AnalyticWave;time:number}[]=[];
  let numericDissipation=0;

  // ------------------------------------------------------------ материал
  const tb = new Float64Array(3);
  /** T = (σ11, σ31) в out[o], out[o+1]. */
  const Tq = (p: number, s: number, out: Float64Array | number[], o: number) => {
    tractionInto(mat, p, 0, s, tb, 0);
    out[o] = tb[0];
    out[o + 1] = tb[2];
  };
  const Ta = new Float64Array(4);
  /** Акустическая матрица ∂T/∂F (симметричная): [a11, a12, a22]. */
  const acoustic = (p: number, s: number, out: Float64Array | number[], o: number) => {
    const hp = 1e-7 * Math.max(Math.abs(p), 1e-4);
    const hs = 1e-7 * Math.max(Math.abs(s), Math.abs(p), 1e-4);
    Tq(p + hp, s, Ta, 0);
    Tq(p - hp, s, Ta, 2);
    const a11 = (Ta[0] - Ta[2]) / (2 * hp);
    const a21 = (Ta[1] - Ta[3]) / (2 * hp);
    Tq(p, s + hs, Ta, 0);
    Tq(p, s - hs, Ta, 2);
    const a12 = (Ta[0] - Ta[2]) / (2 * hs);
    const a22 = (Ta[1] - Ta[3]) / (2 * hs);
    out[o] = a11;
    out[o + 1] = 0.5 * (a12 + a21);
    out[o + 2] = a22;
  };
  const Am = [0, 0, 0];
  /** Собственные пары акустической матрицы: скорости c_s ≤ c_f и векторы. */
  const eig = (w: V4 | Float64Array, o = 0) => {
    acoustic(w[o], w[o + 1], Am, 0);
    const [a, b, d] = Am;
    const tr = (a + d) / 2;
    const disc = Math.sqrt(((a - d) / 2) ** 2 + b * b);
    const vec = (l: number): [number, number] => {
      const v: [number, number] = Math.abs(b) > 1e-300 ? [b, l - a] : Math.abs(l - a) < Math.abs(l - d) ? [1, 0] : [0, 1];
      const n = Math.hypot(v[0], v[1]);
      return [v[0] / n, v[1] / n];
    };
    const ls = Math.max(tr - disc, 0);
    const lf = Math.max(tr + disc, 0);
    return { cs: Math.sqrt(ls), cf: Math.sqrt(lf), rs: vec(tr - disc), rf: vec(tr + disc), A: [a, b, d] as [number, number, number] };
  };
  /** Характеристическая скорость семейства m. */
  const sigma = (e: ReturnType<typeof eig>, m: number) => [-e.cf, -e.cs, e.cs, e.cf][m];
  /** Направление в пространстве w простой волны семейства j: (r, −σ r). */
  const waveDir = (e: ReturnType<typeof eig>, j: number): V4 => {
    const r = j === 0 || j === 3 ? e.rf : e.rs;
    const sg = sigma(e, j);
    return [r[0], r[1], -sg * r[0], -sg * r[1]];
  };

  // численный поток по характеристикам между состояниями L и R
  const fT = new Float64Array(4);
  /** a, b, d — акустическая матрица у грани (среднее по соседним объёмам). */
  const numFlux = (L: Float64Array | number[], lo: number, R: Float64Array | number[], ro: number, out: Float64Array, o: number, a: number, b: number, d: number) => {
    const det = Math.max(a * d - b * b, 0);
    const sq = Math.sqrt(det);
    const tt = Math.sqrt(Math.max(a + d + 2 * sq, 1e-300));
    const c11 = (a + sq) / tt;
    const c12 = b / tt;
    const c22 = (d + sq) / tt;
    Tq(L[lo], L[lo + 1], fT, 0);
    Tq(R[ro], R[ro + 1], fT, 2);
    const d0 = R[ro] - L[lo];
    const d1 = R[ro + 1] - L[lo + 1];
    const d2 = R[ro + 2] - L[lo + 2];
    const d3 = R[ro + 3] - L[lo + 3];
    out[o] = -0.5 * (L[lo + 2] + R[ro + 2]) - 0.5 * (c11 * d0 + c12 * d1);
    out[o + 1] = -0.5 * (L[lo + 3] + R[ro + 3]) - 0.5 * (c12 * d0 + c22 * d1);
    out[o + 2] = -0.5 * (fT[0] + fT[2]) - 0.5 * (c11 * d2 + c12 * d3);
    out[o + 3] = -0.5 * (fT[1] + fT[3]) - 0.5 * (c12 * d2 + c22 * d3);
  };
  const exactFlux = (w: V4): V4 => {
    Tq(w[0], w[1], fT, 0);
    return [-w[2], -w[3], -fT[0], -fT[1]];
  };
  /** Состояние у границы x = 0 со скоростью (d, h): по приходящим к границе характеристикам. */
  const boundaryState = (w: V4, d: number, h: number): V4 => linearBoundaryState(eig(w).A, w, d, h);

  /** Расхождение характеристик семейства m по обе стороны разрыва (> 0 — это веер). */
  const fanSpread = (wm: V4, wp: V4, m: number) => sigma(eig(wp), m) - sigma(eig(wm), m);
  /**
   * Веер, родившийся в момент born, ведётся одним разрывом, пока его ширина spread·τ (τ — время
   * после рождения) меньше того, на сколько сетка размазала бы его сама: max(h/2, ½·h^⅔·τ^⅓) — так
   * схема второго порядка размазывает почти линейную волну (скорость характеристик почти одна).
   * Сразу после рождения так ведётся любой веер: центрированный веер из точки сетка всё равно не
   * разрешит, а соотношения на соседнем фронте не порождают веер своего же семейства (составная
   * волна при невыпуклости). Если и к концу расчёта веер останется таким узким — он ведётся до конца.
   * При измельчении сетки вееры отдаются сетке раньше и решение сходится к точному.
   */
  const numWidth = (tau: number) => Math.max(0.5 * h, 0.5 * Math.cbrt(h * h * Math.max(tau, 0)));
  const thin = (spread: number, born: number) => spread <= 0 || spread * (t - born) <= numWidth(t - born) || spread * (tEnd - born) <= numWidth(tEnd - born);

  // ------------------------------------------------------------ фронты и области
  let fronts: HFront[] = [];
  const uniform = (a: number, b: number, w: V4): Region => {
    const r: Region = { passive: false, wl: [...w], wr: [...w], Q: [0, 0, 0, 0], n: 1, xs: Float64Array.of(a, b), U: Float64Array.from(w) };
    return r;
  };
  let regions: Region[] = [];
  const leftWall = (i: number) => (i === 0 ? xMin : fronts[i - 1].x);
  const rightWall = (i: number) => (i === fronts.length ? xMax : fronts[i].x);

  /** Наклоны (minmod по соседям внутри области; у стенок — односторонние). */
  const slopesOf = (r: Region, S: Float64Array) => {
    const n = r.n;
    for (let i = 0; i < n; i++) {
      const ci = 0.5 * (r.xs[i] + r.xs[i + 1]);
      for (let k = 0; k < 4; k++) {
        const u = r.U[4 * i + k];
        let sl = 0;
        if (n > 1) {
          const dl = i > 0 ? (u - r.U[4 * (i - 1) + k]) / (ci - 0.5 * (r.xs[i - 1] + r.xs[i])) : NaN;
          const dr = i < n - 1 ? (r.U[4 * (i + 1) + k] - u) / (0.5 * (r.xs[i + 1] + r.xs[i + 2]) - ci) : NaN;
          sl = Number.isNaN(dl) ? dr : Number.isNaN(dr) ? dl : minmod(dl, dr);
        }
        S[4 * i + k] = sl;
      }
    }
  };
  let scratchS = new Float64Array(4 * (prob.adaptiveBlocks ? 16 : N + 16));
  const ensure = (n: number) => {
    if (scratchS.length < 4 * (n + 4)) scratchS = new Float64Array(4 * (n + 4) * 2);
  };
  /** Значение реконструкции области в точке x (по ближайшему объёму). */
  const endValue = (r: Region, right: boolean): V4 => {
    if (r.passive) return right ? [...r.wr] : [...r.wl];
    ensure(r.n);
    slopesOf(r, scratchS);
    const i = right ? r.n - 1 : 0;
    const x = right ? r.xs[r.n] : r.xs[0];
    const ci = 0.5 * (r.xs[i] + r.xs[i + 1]);
    return [0, 1, 2, 3].map((k) => r.U[4 * i + k] + scratchS[4 * i + k] * (x - ci)) as V4;
  };

  /** Привести область к сетке: узкая — пассивная; иначе края объёмов — узлы сетки не ближе h/2 к стенкам. */
  const normalize = (i: number) => {
    const r = regions[i];
    const a = leftWall(i);
    const b = rightWall(i);
    const len = b - a;
    if (r.passive) {
      if (len >= 0.6 * h) {
        const w: V4 = [0, 1, 2, 3].map((k) => r.Q[k] / len) as V4;
        regions[i] = uniform(a, b, w);
        normalize(i);
      }
      return;
    }
    r.xs[0] = a;
    r.xs[r.n] = b;
    if (len < 0.5 * h) {
      const wl = endValue(r, false);
      const wr = endValue(r, true);
      // среднее сохраняется: (wl + wr)/2 = среднее по области для линейной реконструкции одного объёма
      const Q: V4 = [0, 0, 0, 0];
      for (let j = 0; j < r.n; j++) for (let k = 0; k < 4; k++) Q[k] += r.U[4 * j + k] * (r.xs[j + 1] - r.xs[j]);
      const tot = len > 0 ? (Q.map((v) => v / len) as V4) : Q;
      if (r.n > 1 && len > 0) {
        // линейный профиль с тем же средним
        const mid = wl.map((v, k) => 0.5 * (v + wr[k]));
        for (let k = 0; k < 4; k++) {
          wl[k] += tot[k] - mid[k];
          wr[k] += tot[k] - mid[k];
        }
      }
      regions[i] = { passive: true, wl, wr, Q, n: 0, xs: new Float64Array(0), U: new Float64Array(0) };
      return;
    }
    const j0 = Math.floor((a + 0.5 * h) / h) + 1;
    const j1 = Math.ceil((b - 0.5 * h) / h) - 1;
    const want = Math.max(0, j1 - j0 + 1);
    const compact=topology && prob.adaptiveBlocks ? plateauFaces(r.xs,r.U,h,j0,j1) : undefined;
    // Keep an accepted moving interface through a remesh. Replacing its
    // nearest nominal face is safe only while both new cells remain resolved.
    const anchors=new Map<number,number>();
    if(prob.adaptiveBlocks && persistent?.active.length){
      for(const {patch} of persistent.active)for(const x of [patch.startAtEnd,patch.endAtEnd]){
        if(x===undefined || x<a+.55*h || x>b-.55*h)continue;
        const k=Math.round(x/h);
        if(k<j0 || k>j1 || Math.abs(x-k*h)>.45*h || anchors.has(k))continue;
        if([k-1,k+1].some(j=>anchors.has(j)&&Math.abs(x-anchors.get(j)!)<.55*h))continue;
        anchors.set(k,x);
      }
    }
    const face=(j:number)=>{
      const x=compact ? compact[j-1] : (j0+j-1)*h;
      return anchors.size ? anchors.get(Math.round(x/h))??x : x;
    };
    const n = (compact?.length??want) + 1;
    let same = n === r.n;
    if (same) for (let j = 1; j < n && same; j++) same = Math.abs(r.xs[j] - face(j)) < 1e-12 * h;
    if (same) return;
    // консервативная перекладка по линейной реконструкции
    ensure(r.n);
    slopesOf(r, scratchS);
    const xs = new Float64Array(n + 1);
    xs[0] = a;
    xs[n] = b;
    for (let j = 1; j < n; j++) xs[j] = face(j);
    const U = new Float64Array(4 * n);
    let o = 0;
    for (let j = 0; j < n; j++) {
      const xa = xs[j];
      const xb = xs[j + 1];
      while (o < r.n - 1 && r.xs[o + 1] <= xa) o++;
      let q = o;
      while (q < r.n && r.xs[q] < xb) {
        const lo = Math.max(xa, r.xs[q]);
        const hi = Math.min(xb, r.xs[q + 1]);
        if (hi > lo) {
          const cq = 0.5 * (r.xs[q] + r.xs[q + 1]);
          const mid = 0.5 * (lo + hi);
          for (let k = 0; k < 4; k++) U[4 * j + k] += (hi - lo) * (r.U[4 * q + k] + scratchS[4 * q + k] * (mid - cq));
        }
        q++;
      }
      for (let k = 0; k < 4; k++) U[4 * j + k] /= xb - xa;
    }
    regions[i] = { passive: false, wl: r.wl, wr: r.wr, Q: [0, 0, 0, 0], n, xs, U };
  };

  /** Слить области i и i+1 (фронт i перестал выделяться или исчез). */
  const mergeAt = (i: number) => {
    const A = regions[i];
    const B = regions[i + 1];
    const x = fronts[i].x;
    const a = leftWall(i);
    const b = rightWall(i + 1);
    const vols: { xa: number; xb: number; w: V4 }[] = [];
    const extra: V4 = [0, 0, 0, 0]; // содержимое узких областей нулевой длины
    const add = (r: Region, ra: number, rb: number) => {
      if (r.passive) {
        if (rb > ra) vols.push({ xa: ra, xb: rb, w: r.Q.map((q) => q / (rb - ra)) as V4 });
        else for (let k = 0; k < 4; k++) extra[k] += r.Q[k];
      } else
        for (let j = 0; j < r.n; j++) {
          const xa = j === 0 ? ra : r.xs[j];
          const xb = j === r.n - 1 ? rb : r.xs[j + 1];
          if (xb > xa) vols.push({ xa, xb, w: [r.U[4 * j], r.U[4 * j + 1], r.U[4 * j + 2], r.U[4 * j + 3]] });
        }
    };
    add(A, a, x);
    add(B, x, b);
    closeSeg(fronts[i]);
    fronts.splice(i, 1);
    let R: Region;
    if (!vols.length) R = { passive: true, wl: A.passive ? A.wl : endValue(A, false), wr: B.passive ? B.wr : endValue(B, true), Q: extra, n: 0, xs: new Float64Array(0), U: new Float64Array(0) };
    else {
      const n = vols.length;
      const xs = new Float64Array(n + 1);
      const U = new Float64Array(4 * n);
      vols.forEach((v, j) => {
        xs[j] = v.xa;
        for (let k = 0; k < 4; k++) U[4 * j + k] = v.w[k];
      });
      xs[n] = vols[n - 1].xb;
      xs[0] = a;
      xs[n] = b;
      R = { passive: false, wl: [...U0], wr: [...U0], Q: [0, 0, 0, 0], n, xs, U };
      const l0 = xs[1] - xs[0];
      for (let k = 0; k < 4; k++) U[k] += extra[k] / l0;
    }
    regions.splice(i, 2, R);
    normalize(i);
  };

  // ------------------------------------------------------------ отрезки траекторий (для диаграммы)
  const segments: Segment[] = [];
  let t = 0;
  const segTol = 2e-4 * L;
  const strengthF = (f: HFront) => Math.hypot(f.wp[0] - f.wm[0], f.wp[1] - f.wm[1]);
  const closeSeg = (f: HFront) => {
    if (t > f.segT) segments.push({ x0: f.segX, t0: f.segT, x1: f.x, t1: t, fam: f.fam, kind: f.kind, strength: strengthF(f) });
  };
  const trackSeg = (f: HFront) => {
    if (Math.abs(f.x - (f.segX + f.segG * (t - f.segT))) > segTol && f.pt > f.segT) {
      segments.push({ x0: f.segX, t0: f.segT, x1: f.px, t1: f.pt, fam: f.fam, kind: f.kind, strength: strengthF(f) });
      f.segG = (f.x - f.px) / Math.max(t - f.pt, 1e-300);
      f.segX = f.px;
      f.segT = f.pt;
    }
    f.px = f.x;
    f.pt = t;
  };

  // ------------------------------------------------------------ точные задачи: новые фронты
  type Piece = { G: number; behind: State; kind: 'shock' | 'simple'; fam: Fam };
  /** Скорость разрыва L | R по условиям на разрыве (МНК): G² = [T]·[F]/|[F]|². */
  const rhSpeed = (Lw: V4, Rw: V4, sign: number) => {
    const TL = [0, 0];
    const TR = [0, 0];
    Tq(Lw[0], Lw[1], TL, 0);
    Tq(Rw[0], Rw[1], TR, 0);
    const dF = [Rw[0] - Lw[0], Rw[1] - Lw[1]];
    const G2 = ((TR[0] - TL[0]) * dF[0] + (TR[1] - TL[1]) * dF[1]) / (dF[0] ** 2 + dF[1] ** 2 || 1e-300);
    return sign * Math.sqrt(Math.max(G2, 0));
  };
  let merges = 0;
  /**
   * Последовательность волн (слева направо, у каждой — состояние справа) → выделяемые ударные волны
   * и пары крайних состояний промежутков между ними (gaps.length = новых фронтов + 1).
   */
  const buildFronts = (x: number, left: State, seq: Piece[], parents?: { fam: Fam; dir: number; s: number }[]) => {
    const ws: { G: number; fam: Fam; kind: 'shock' | 'simple'; L: V4; R: V4 }[] = [];
    let prev = fromState(left);
    for (const p of seq) {
      const next = fromState(p.behind);
      if (Math.hypot(next[0] - prev[0], next[1] - prev[1]) < 1e-14) {
        prev = next;
        continue;
      }
      ws.push({ G: p.G, fam: p.fam, kind: p.kind, L: prev, R: next });
      prev = next;
    }
    // составная волна (невыпуклость): соседние разрывы одного семейства в обратном порядке скоростей
    // сливаются в один ударный (как в fronts.ts)
    for (let k = 0; k + 1 < ws.length; ) {
      const A = ws[k];
      const B = ws[k + 1];
      if (A.fam === B.fam && Math.sign(A.G) === Math.sign(B.G) && A.G > B.G + 1e-13) {
        ws.splice(k, 2, { G: rhSpeed(A.L, B.R, Math.sign(A.G)), fam: A.fam, kind: 'shock', L: A.L, R: B.R });
        merges++;
        if (k > 0) k--;
      } else k++;
    }
    // лучи одного веера (подряд идущие простые волны одного семейства и направления) — одна волна
    const waves: typeof ws = [];
    for (let k = 0; k < ws.length; ) {
      const A = ws[k];
      let q = k + 1;
      if (A.kind === 'simple') while (q < ws.length && ws[q].kind === 'simple' && ws[q].fam === A.fam && Math.sign(ws[q].G) === Math.sign(A.G)) q++;
      const B = ws[q - 1];
      waves.push(q === k + 1 ? A : { G: rhSpeed(A.L, B.R, Math.sign(A.G)), fam: A.fam, kind: 'simple', L: A.L, R: B.R });
      k = q;
    }
    // какие волны выделять: ударные и тонкие вееры (сильнее порога)
    const str = (w: (typeof waves)[number]) => Math.hypot(w.R[0] - w.L[0], w.R[1] - w.L[1]);
    const maxParent = Math.max(0, ...(parents ?? []).map((q) => q.s));
    const uniaxial = waves.every((w) => w.L[1] === 0 && w.R[1] === 0);
    const track = waves.map((w, k) => {
      if (str(w) < trackTol) return false;
      // При встрече: продолжения встретившихся волн выделяются всегда, а новые (отражения и
      // переходы в другое семейство) — только если они не слабее 1 % встретившихся. Слабые волны
      // отлично считает сетка, а их выделение порождало бы лавину всё более слабых встреч.
      // В одноосном случае (s ≡ 0) материал кусочно-линеен: все волны — не расходящиеся разрывы, число
      // встреч конечно и лавины нет, а на сетке разрывы только размазываются — выделяются все.
      if (!characteristic && parents && !uniaxial && !parents.some((q) => q.fam === w.fam && q.dir === Math.sign(w.G)) && str(w) < 0.01 * maxParent) return false;
      if (w.kind === 'shock') return true;
      // В характеристическом режиме простые волны НИКОГДА не живут как отслеживаемые разрывы.
      if (characteristic) return false;
      // Веер ведётся одним разрывом, если до конца расчёта он останется уже размазывания сетки, или
      // если к нему примыкает ударная волна того же семейства (составная волна при невыпуклости:
      // соотношения на фронте не порождают веер своего же семейства) — тогда, пока он узкий.
      const adj = [waves[k - 1], waves[k + 1]].some((q) => q && q.kind === 'shock' && q.fam === w.fam && Math.sign(q.G) === Math.sign(w.G));
      // Веер, родившийся вместе с выделяемой ударной волной, тоже сначала ведётся одним разрывом:
      // иначе соседний фронт на первых шагах видит со стороны веера ещё не тронутую сетку (состояние
      // до события) и соотношения на нём сходятся к чужой ветви. Сетке веер отдаётся, когда станет
      // шире её размазывания (thin в solveFront) — к этому моменту он уже отошёл от фронта на несколько ячеек.
      const withShock = waves.some((q, j) => j !== k && q.kind === 'shock' && str(q) >= trackTol);
      const spread = fanSpread(w.L, w.R, mOf(w.fam, Math.sign(w.G)));
      return spread <= 0 || spread * (tEnd - t) <= numWidth(tEnd - t) || adj || withShock;
    });
    const nf: HFront[] = [];
    const sonicByWave = new Map<number, -1 | 1>();
    const gaps: [V4, V4][] = [];
    let gl = fromState(left);
    waves.forEach((w, k) => {
      if (!track[k]) return;
      const m = mOf(w.fam, Math.sign(w.G));
      gaps.push([gl, w.L]);
      // У составной волны один край веера касается ударного фронта.
      // У собственного семейства на этой стороне нет отдельной входящей
      // характеристики: вместо неё ставим условие касания G = λ_m.
      const touching = (j: number, q: V4) => {
        const a = waves[j];
        return a?.kind === 'simple' && a.fam === w.fam && Math.sign(a.G) === Math.sign(w.G)
          && Math.abs(sigma(eig(q),m)-w.G) <= 2e-6*Math.abs(w.G);
      };
      const sonic = characteristic && w.kind === 'shock' ? touching(k-1,w.L) ? -1 : touching(k+1,w.R) ? 1 : undefined : undefined;
      if (sonic) sonicByWave.set(k, sonic);
      nf.push({ x, G: w.G, fam: w.fam, m, wm: w.L, wp: w.R, kind: w.kind, born: t, sonic, segX: x, segT: t, segG: w.G, px: x, pt: t });
      gl = w.R;
    });
    gaps.push([gl, prev]);
    const out: HybridWave[] = waves.map((w, k) => ({ fam: w.fam, dir: Math.sign(w.G), kind: w.kind, G: w.G, strength: str(w), tracked: track[k], sonic: sonicByWave.get(k), L: toState(w.L), R: toState(w.R) }));
    return { nf, gaps, waves: out };
  };
  const passive = (wl: V4, wr: V4): Region => ({ passive: true, wl: [...wl], wr: [...wr], Q: [0, 0, 0, 0], n: 0, xs: new Float64Array(0), U: new Float64Array(0) });
  /** Содержимое исчезающей узкой области — соседней (чтобы балансы сохранялись точно). */
  const dumpQ = (Q: V4, i: number, atRight: boolean) => {
    const r = regions[i];
    if (!r) return;
    if (r.passive) for (let k = 0; k < 4; k++) r.Q[k] += Q[k];
    else {
      const j = atRight ? r.n - 1 : 0;
      const len = r.xs[j + 1] - r.xs[j];
      if (len > 0) for (let k = 0; k < 4; k++) r.U[4 * j + k] += Q[k] / len;
    }
  };

  let events = 0;
  const log: HybridEvent[] = [];
  const inc = (f: HFront) => ({ fam: f.fam, dir: f.m >= 2 ? 1 : -1, kind: f.kind, G: f.G, strength: strengthF(f), L: toState(f.wm), R: toState(f.wp), sonic: f.sonic });
  let maxFronts = 0;
  let untracked = 0;
  let failure: HybridFailure | undefined;
  const stopAt = (kind: HybridFailure['kind'], reason: string, x: number, extra: Partial<Pick<HybridFailure, 'left' | 'right' | 'd' | 'h' | 'dt' | 'rejected' | 'rejectedJump'>> = {}) => {
    if (failure) return;
    failure = { kind, reason, t, x, ...extra,
      traceSpectra: {left:extra.left && planeSpectrum(mat,...extra.left.F),right:extra.right && planeSpectrum(mat,...extra.right.F)},
      fronts: fronts.map(f => ({ ...f, wm: [...f.wm], wp: [...f.wp] })),
      regions: regions.map(r => ({ passive: r.passive, n: r.n, wl: [...r.wl], wr: [...r.wr], Q: [...r.Q], xs: Array.from(r.xs), U: Array.from(r.U) })) };
    warnings.push(`t = ${t.toFixed(6)}, x = ${x.toFixed(6)}: ${reason}. Расчёт остановлен; фронты сохранены.`);
  };
  /** Новые волны у границы x = 0 из состояния a (впереди) при скорости границы (d, h). */
  const boundaryWaves = (a: V4, d: number, h: number) => {
    if (characteristic && t === 0 && (d !== 0 || h !== 0)) {
      // В момент первого воздействия используем напрямую автомодельные уравнения Дудко
      // (включая интегральную кривую гладкой волны), если решение допустимо.
      let ex: ReturnType<typeof solveImpact> = null;
      try { ex = solveImpact({ material: mat, F0: [a[0], 0, a[1]], v0: [a[2], 0, a[3]], bc: { type: 'velocity', d, h }, noWaveCurves: true }); } catch { /* локальный решатель ниже */ }
      if (ex && !ex.warnings.length && ex.waves.every(w => w.family !== 'neutral')) {
        initialExact = ex;
        const seq: Piece[] = [];
        for (let j = ex.waves.length - 1; j >= 0; j--) {
          const w = ex.waves[j], z = ex.zones[j];
          seq.push({ G: 0.5 * (w.xiFront + w.xiBack), behind: { F: [z.F[0], z.F[2]], v: [z.v[0], z.v[2]] }, kind: w.kind === 'fan' ? 'simple' : 'shock', fam: w.family as Fam });
        }
        const b = ex.zones.at(-1)!;
        return buildFronts(0, { F: [b.F[0], b.F[2]], v: [b.v[0], b.v[2]] }, seq);
      }
    }
    const res = boundaryProblem(c, toState(a), d, fanStep, h);
    if (!res) {
      warnings.push(`t = ${t.toFixed(4)}: краевая задача не решена`);
      return null;
    }
    const seq: Piece[] = [];
    const chain = (w: (typeof res)['fast'], ahead0: State, fam: Fam) => {
      const ahead = [ahead0, ...w.pieces.map((p) => p.behind)];
      for (let j = w.pieces.length - 1; j >= 0; j--) seq.push({ G: w.pieces[j].G, behind: ahead[j], kind: w.pieces[j].kind, fam });
    };
    chain(res.slow, res.fast.behind, 'slow');
    chain(res.fast, toState(a), 'fast');
    return buildFronts(0, res.slow.behind, seq);
  };
  /** Вставить рождённые у границы фронты (слева от всех). */
  const insertAtBoundary = (b: ReturnType<typeof buildFronts>) => {
    const k = b.nf.length;
    if (!k) {
      // только простые волны: у пассивной области обновляем левое состояние, активную ведёт граничное условие
      if (regions[0].passive) regions[0].wl = b.gaps[0][0];
      return;
    }
    fronts.splice(0, 0, ...b.nf);
    regions.splice(0, 0, ...b.gaps.slice(0, k).map(([wl, wr]) => passive(wl, wr)));
    if (regions[k].passive) regions[k].wl = b.gaps[k][0];
  };
  const applyBoundary = (dNew: number, hNew: number, dOld: number, hOld: number) => {
    const a = regions[0].passive ? boundaryState(regions[0].wl, dOld, hOld) : boundaryState(endValue(regions[0], false), dOld, hOld);
    const b = boundaryWaves(a, dNew, hNew);
    if (!b) {
      if (characteristic) log.push({ t, x: 0, type: 'failed', right: toState(a), d: dNew, h: hNew });
      if (characteristic) stopAt('boundary', 'Не найдена допустимая волновая структура на границе', 0, { right: toState(a), d: dNew, h: hNew });
      return;
    }
    log.push({ t, x: 0, type: 'boundary', left: toState(a), d: dNew, h: hNew, waves: b.waves });
    insertAtBoundary(b);
    events++;
  };
  const riemannSequence = (rp: NonNullable<ReturnType<typeof riemannProblem>>, right: State) => {
    const seq: Piece[] = [];
    for (const p of rp.LF.pieces) seq.push({ ...p, fam: 'fast' });
    for (const p of rp.LS.pieces) seq.push({ ...p, fam: 'slow' });
    const rightChain = (w: (typeof rp)['RF'], ahead0: State, fam: Fam) => {
      const ahead = [ahead0, ...w.pieces.map((p) => p.behind)];
      for (let j = w.pieces.length - 1; j >= 0; j--) seq.push({ G: w.pieces[j].G, behind: ahead[j], kind: w.pieces[j].kind, fam });
    };
    rightChain(rp.RS, rp.RF.behind, 'slow');
    rightChain(rp.RF, right, 'fast');
    return seq;
  };
  const collide = (i: number) => {
    const A = fronts[i];
    const B = fronts[i + 1];
    const x = 0.5 * (A.x + B.x);
    A.x = B.x = x;
    const l = A.wm;
    const r = B.wp;
    const rp = riemannProblem(c, toState(l), toState(r), fanStep);
    if (!rp && characteristic) {
      log.push({ t, x, type: 'failed', left: toState(l), right: toState(r), incoming: [inc(A), inc(B)] });
      stopAt('collision', 'Не найдено допустимое решение задачи о распаде разрыва', x, { left: toState(l), right: toState(r) });
      return;
    }
    if (!rp) {
      // не решилась: обе волны перестают выделяться (их ведёт сетка)
      warnings.push(`t = ${t.toFixed(4)}: встреча ударных волн не решена точно — дальше их ведёт сетка`);
      log.push({ t, x, type: 'failed', left: toState(l), right: toState(r), incoming: [inc(A), inc(B)] });
      mergeAt(i + 1);
      mergeAt(i);
      untracked += 2;
      return;
    }
    const b = buildFronts(x, toState(l), riemannSequence(rp,toState(r)), [A, B].map((f) => ({ fam: f.fam, dir: f.m >= 2 ? 1 : -1, s: strengthF(f) })));
    const k = b.nf.length;
    events++;
    log.push({ t, x, type: 'collision', left: toState(l), right: toState(r), incoming: [inc(A), inc(B)], waves: b.waves });
    if (!k) {
      // все волны — простые: области сливаются, разрыв l | r дальше ведёт сетка
      regions[i + 1].wl = l;
      regions[i + 1].wr = r;
      mergeAt(i);
      mergeAt(i);
      return;
    }
    closeSeg(A);
    closeSeg(B);
    dumpQ(regions[i + 1].Q, i, true);
    fronts.splice(i, 2, ...b.nf);
    regions.splice(i + 1, 1, ...b.gaps.slice(1, k).map(([wl, wr]) => passive(wl, wr)));
    if (regions[i].passive) regions[i].wr = b.gaps[0][1];
    if (regions[i + k].passive) regions[i + k].wl = b.gaps[k][0];
  };
  const hit = () => {
    const f = fronts[0];
    const a = f.wp;
    // При неразрешённом отражении сохраняем ВСЕ входящие фронты и области.
    const b = boundaryWaves(a, dCur, hCur);
    if (!b && characteristic) {
      log.push({ t, x: 0, type: 'failed', left: toState(f.wm), right: toState(a), d: dCur, h: hCur, incoming: [inc(f)] });
      stopAt('reflection', 'Не найдено допустимое отражение от границы', 0, { left: toState(f.wm), right: toState(a), d: dCur, h: hCur });
      return;
    }
    closeSeg(f);
    fronts.shift();
    const gone = regions.shift()!;
    dumpQ(gone.Q, 0, false);
    events++;
    if (!b) return;
    log.push({ t, x: 0, type: 'reflection', left: toState(f.wm), right: toState(a), d: dCur, h: hCur, incoming: [inc(f)], waves: b.waves });
    insertAtBoundary(b);
  };

  // ------------------------------------------------------------ решение на выделенном фронте
  /**
   * По данным wL (слева) и wR (справа) найти G и состояния w₋, w₊: [f] = G[w], а слева/справа
   * меняются только амплитуды уходящих от фронта характеристических волн.
   */
  /** Условие (2.45) с допуском только на численную точность энергии и напряжений. */
  const dissipation = (wm: V4, wp: V4, G: number) => {
    const TL = [0, 0], TR = [0, 0];
    Tq(wm[0], wm[1], TL, 0);
    Tq(wp[0], wp[1], TR, 0);
    const w = 0.5 * ((TL[0]+TR[0])*(wp[0]-wm[0]) + (TL[1]+TR[1])*(wp[1]-wm[1]));
    const D = G*(energy1d(mat,[wp[0],0,wp[1]])-energy1d(mat,[wm[0],0,wm[1]])-w);
    return { D, tolerance: 1e-7*Math.abs(G*w)+1e-20 };
  };
  // При смене допустимой структуры решаем новую локальную задачу, используя
  // найденные согласованные следы (Ранкин–Гюгонио, но отрицательная D). Нулевая длина новых промежуточных областей
  // означает, что интегральное содержимое сетки не меняется в момент события.
  const captureShear = (i: number, left: State, right: State, reason: string, rp: ReturnType<typeof riemannProblem>) => {
    const old = fronts[i], A = regions[i], B = regions[i+1];
    if (!prob.semianalytic || prob.captureShearFan === false || old.fam !== 'slow' ||
        A.passive || B.passive || A.xs[A.n] !== old.x || B.xs[0] !== old.x) return false;
    const dir = old.m === 2 ? 1 : -1;
    let seed: number | undefined;
    if (rp) {
      const side = dir===1 ? rp.RS : rp.LS;
      const ahead = dir===1 ? rp.RF.behind : rp.LF.behind;
      const end = side.pieces.at(-2);
      if (side.pieces.at(-1)?.kind !== 'shock' || end?.kind !== 'simple') return false;
      seed = Math.log(ahead.F[1]/end.behind.F[1]);
      if (!(seed > 0 && seed < 32)) return false;
    }
    const solution = fitSlowFanShock(c,left,right,dir,fanStep,seed);
    if (!solution) return false;
    const projectedWidth = Math.abs(solution.checks.head-solution.checks.speed)*(tEnd-t);
    if (projectedWidth >= 0.5*h) return false;
    const b = buildFronts(old.x,left,riemannSequence(solution,right));
    if (b.nf.length !== 1 || b.nf[0].m !== old.m || b.nf[0].sonic !== dir) return false;

    // Keep the shared physical face as an ordinary interior face for the next
    // step. No average, energy or neighbouring fitted front changes at the event.
    const n = A.n+B.n, xs = new Float64Array(n+1), U = new Float64Array(4*n);
    xs.set(A.xs); xs.set(B.xs.subarray(1),A.n+1);
    U.set(A.U.subarray(0,4*A.n)); U.set(B.U.subarray(0,4*B.n),4*A.n);
    const joined: Region = { ...A, n, xs, U, wr: B.wr };
    const before = regionTotals([A,B]), after = regionTotals([joined]);
    const transferResidual = Math.hypot(...before.map((v,k)=>v-after[k]));
    if (!(transferResidual <= 1e-12*Math.max(1e-15,Math.hypot(...before)))) return false;
    const shearCapture = { ...solution.checks, projectedWidth, cellWidth: h, transferResidual };
    log.push({ t, x: old.x, type: 'restructure', reason: 'Составная медленная волна передана сетке. '+reason, left, right, incoming: [inc(old)],
      waves: b.waves.map(w=>({...w,tracked:false})), shearCapture });
    closeSeg(old);
    fronts.splice(i,1);
    regions.splice(i,2,joined);
    events++;
    untracked++;
    return true;
  };
  const restructure = (i: number, left: State, right: State, reason: string): boolean => {
    const old = fronts[i];
    let rp = riemannProblem(c,left,right,fanStep);
    if (captureShear(i,left,right,reason,rp)) return true;
    if (!rp) return false;
    let b = buildFronts(old.x,left,riemannSequence(rp,right));
    let verificationFanStep: number | undefined;
    let fanConvergence: HybridEvent['fanConvergence'];
    if (!b.nf.length && strengthF(old) >= trackTol) {
      // Переход в гладкую волну меняет топологию расчётной области.
      // Не принимать его на одном грубом приближении интегральной кривой:
      // повторно решаем задачу с не менее чем 64 шагами по амплитуде.
      // Если уточнение не сошлось, сохраняем исходный фронт и останавливаемся.
      const amplitude = strengthF(old);
      let reference = certifiedRiemannWaves(mat, fromState(left), fromState(right), t, old.x, rp);
      verificationFanStep = Math.min(fanStep / 2, amplitude / 64);
      // При сильной кривизне около F = 0 номинальный шаг может давать
      // неточный край веера. Сравниваем соседние уровни уточнения.
      for (let level = 1; level <= 4; level++, verificationFanStep /= 2) {
        rp = riemannProblem(c, left, right, verificationFanStep);
        if (!rp) return false;
        b = buildFronts(old.x, left, riemannSequence(rp, right));
        if (b.nf.length) break;
        const waves = certifiedRiemannWaves(mat, fromState(left), fromState(right), t, old.x, rp);
        if (!waves?.length || waves.some(w => w.kind !== 'fan')) return false;
        const previous = reference;
        if (previous?.length === waves.length && waves.every((w, k) =>
          previous[k].kind === 'fan' && w.fam === previous[k].fam && Math.sign(w.lo) === Math.sign(previous[k].lo))) {
          const maxEdgeDifference = Math.max(...waves.flatMap((w, k) =>
            [Math.abs(w.lo - previous[k].lo), Math.abs(w.hi - previous[k].hi)]));
          const maxStateDifference = Math.max(...waves.map((w, k) =>
            Math.hypot(...w.right.map((v, j) => v - previous[k].right[j]))));
          if (maxEdgeDifference <= 2e-6 && maxStateDifference <= 1e-4 * amplitude) {
            fanConvergence = { refinements: level, maxEdgeDifference, maxStateDifference,
              edges: waves.map(w => ({ family: w.fam, lo: w.lo, hi: w.hi })) };
            break;
          }
        }
        reference = waves;
      }
      if (!b.nf.length && !fanConvergence) return false;
    }
    const k = b.nf.length;
    // Повтор той же схемы фронта не является изменением структуры.
    if (k===1 && b.nf[0].m===old.m && b.nf[0].sonic===old.sonic) return false;
    for(const f of b.nf) {
      const fm=exactFlux(f.wm), fp=exactFlux(f.wp);
      const residual=Math.hypot(...fp.map((v,j)=>v-fm[j]-f.G*(f.wp[j]-f.wm[j])));
      const {D,tolerance}=dissipation(f.wm,f.wp,f.G);
      if (!(residual<=1e-11 && D>=-tolerance)) return false;
    }
    log.push({t,x:old.x,type:'restructure',left,right,incoming:[inc(old)],waves:b.waves,reason,verificationFanStep,
      conversion: fanConvergence && 'shock-to-fan', fanConvergence });
    events++;
    if (!k) {
      const before = fanConvergence && regionTotals([regions[i], regions[i+1]]);
      mergeAt(i);
      if (fanConvergence && before) {
        const after = regionTotals([regions[i]]);
        fanConvergence.transferResidual = Math.hypot(...after.map((v, j) => v - before[j]));
      }
      return true;
    }
    closeSeg(old);
    fronts.splice(i,1,...b.nf);
    regions.splice(i+1,0,...b.gaps.slice(1,k).map(([wl,wr])=>passive(wl,wr)));
    if(regions[i].passive) regions[i].wr=b.gaps[0][1];
    if(regions[i+k].passive) regions[i+k].wl=b.gaps[k][0];
    maxFronts=Math.max(maxFronts,fronts.length);
    return true;
  };
  let frontReason = '';
  let fitFailure = { extinct: false, lostBranch: false };
  let rejectedTraces: { left: State; right: State; G:number } | undefined;
  const solveFront = (f: HFront, wL: V4, wR: V4): boolean => {
    frontReason = f.sonic ? 'Ньютон не сошёлся на условиях Ранкина–Гюгонио и касания веера' : 'Ньютон не сошёлся на условиях Ранкина–Гюгонио';
    fitFailure = { extinct: false, lostBranch: false };
    rejectedTraces = undefined;
    const eL = eig(wL);
    const eR = eig(wR);
    const dirs: { side: -1 | 1; e: V4 }[] = [];
    for (let j = 0; j < 4; j++) if (j < f.m) dirs.push({ side: -1, e: waveDir(eL, j) });
    for (let j = 0; j < 4; j++) if (j > f.m) dirs.push({ side: 1, e: waveDir(eR, j) });
    if (f.sonic) dirs.push({ side: f.sonic, e: waveDir(f.sonic < 0 ? eL : eR, f.m) });
    const ig = dirs.length;
    const z = [...dirs.map(() => 0), f.G];
    if (f.sonic) {
      const d = dirs[ig-1];
      const q = f.sonic < 0 ? f.wm : f.wp;
      const a = f.sonic < 0 ? wL : wR;
      z[ig-1] = d.e.reduce((v,e,k) => v + e*(q[k]-a[k]),0) / d.e.reduce((v,e)=>v+e*e,0);
    }
    const states = () => {
      const wm = [...wL] as V4;
      const wp = [...wR] as V4;
      dirs.forEach((d, j) => {
        const w = d.side < 0 ? wm : wp;
        for (let k = 0; k < 4; k++) w[k] += z[j] * d.e[k];
      });
      return { wm, wp };
    };
    let ok = false;
    for (let it = 0; it < 30; it++) {
      const { wm, wp } = states();
      const fm = exactFlux(wm);
      const fp = exactFlux(wp);
      const G = z[ig];
      const R = [0, 1, 2, 3].map((k) => fp[k] - fm[k] - G * (wp[k] - wm[k]));
      const scale = Math.hypot(fp[0] - fm[0], fp[1] - fm[1], fp[2] - fm[2], fp[3] - fm[3]);
      // предел точности — округление в напряжениях (~1e-16 от их величины)
      const floor = 1e-14 * (Math.abs(fm[2]) + Math.abs(fm[3]) + Math.abs(fp[2]) + Math.abs(fp[3]));
      const qs = f.sonic === -1 ? wm : wp;
      const sonicResidual = f.sonic ? sigma(eig(qs),f.m)-G : 0;
      if (Math.hypot(...R) <= 1e-12 * scale + floor && Math.abs(sonicResidual) <= 2e-8*Math.abs(G)) {
        ok = true;
        break;
      }
      const Am_ = eig(wm).A;
      const Ap = eig(wp).A;
      const J: number[][] = [[], [], [], []];
      dirs.forEach((d, j) => {
        const A = d.side < 0 ? Am_ : Ap;
        // Df(w)·e = −(e_v, A e_F)
        const Df = [-d.e[2], -d.e[3], -(A[0] * d.e[0] + A[1] * d.e[1]), -(A[1] * d.e[0] + A[2] * d.e[1])];
        for (let k = 0; k < 4; k++) J[k][j] = d.side < 0 ? -Df[k] + G * d.e[k] : Df[k] - G * d.e[k];
      });
      for (let k = 0; k < 4; k++) J[k][ig] = -(wp[k] - wm[k]);
      if (f.sonic) {
        const h = 1e-5*Math.max(Math.hypot(qs[0],qs[1]),1e-4);
        const row = dirs.map(d => {
          if (d.side !== f.sonic) return 0;
          const a = qs.map((v,k)=>v+h*d.e[k]) as V4;
          const b = qs.map((v,k)=>v-h*d.e[k]) as V4;
          return (sigma(eig(a),f.m)-sigma(eig(b),f.m))/(2*h);
        });
        J.push([...row,-1]);
        R.push(sonicResidual);
      }
      const dz = solveLinear(J, R.map((v) => -v));
      if (!dz) return false;
      for (let k = 0; k < z.length; k++) z[k] += dz[k];
    }
    if (!ok || !Number.isFinite(z[ig])) return false;
    const { wm, wp } = states();
    // Ударная волна рождается допустимой (из точной задачи о распаде разрыва) и меняется непрерывно;
    // при невыпуклости (материал 1 около p = 0) простое условие Лакса σ(w₋) ≥ G ≥ σ(w₊) к ней
    // неприменимо, поэтому её перестаём вести, только если она ослабла до порога или решение
    // «перескочило» на другую ветвь (скорость резко изменилась). Тонкий веер ведём, пока он к концу
    // расчёта остаётся уже половины ячейки; иначе его ведёт сетка.
    const G = z[ig];
    if (Math.sign(G) !== (f.m >= 2 ? 1 : -1) || Math.abs(G - f.G) > 0.02 * Math.abs(f.G)) {
      fitFailure.lostBranch = true;
      frontReason = 'Скорость фронта изменилась более допуска продолжения ветви или сменила знак';
      return false;
    }
    if (f.kind === 'simple' && !thin(fanSpread(wm, wp, f.m), f.born)) return false;
    if (Math.hypot(wp[0] - wm[0], wp[1] - wm[1]) < trackTol) {
      // Не принимать вырожденный (нулевой) корень Ньютона вместо конечного скачка.
      fitFailure.extinct = !characteristic || strengthF(f) <= 2*trackTol;
      fitFailure.lostBranch = !fitFailure.extinct;
      frontReason = fitFailure.extinct ? 'Скачок меньше численного порога выделения' : 'Ньютон перешёл к нулевому скачку из ненулевого фронта';
      return false;
    }
    if (characteristic && f.kind === 'shock') {
      const sides=[planeSpectrum(mat,wm[0],wm[1]),planeSpectrum(mat,wp[0],wp[1])];
      if (sides.some(q=>!q.speeds && q.status!=='directional-origin')) {
        frontReason='На следе скачка отсутствуют четыре раздельные действительные скорости';
        return false;
      }
      if (f.sonic && sides[f.sonic<0?0:1].status==='directional-origin') {
        frontReason='Для звукового касания в нуле требуется односторонний след веера';
        return false;
      }
      const { D, tolerance } = dissipation(wm, wp, G);
      if (D < -tolerance) {
        // Сохраняем только согласованные следы с ненулевым скачком и
        // продолжением скорости прежнего семейства, но отрицательной D.
        rejectedTraces = {left:toState(wm),right:toState(wp),G};
        frontReason = `Нарушено условие диссипации (2.45): D = ${D.toExponential(6)}`;
        return false;
      }
    }
    f.G = G;
    f.wm = wm;
    f.wp = wp;
    return true;
  };

  // ------------------------------------------------------------ шаг
  const nF = Math.max(2, prob.frames);
  const frames: HybridFrame[] = [];
  let ub = 0;
  let ub3 = 0;
  let work = 0;
  let shockDiss = 0;
  let outKin = 0;
  let outKin3 = 0;
  let outEnergy = 0;
  const E = (w: V4) => energy1d(mat, [w[0], 0, w[1]]) + 0.5 * (w[2] ** 2 + w[3] ** 2);
  const W0 = energy1d(mat, prob.F0);

  /** Узлы кадра: центры объёмов и концы областей (реконструкция), у фронта — два узла. */
  const snapshot = () => {
    const xs: number[] = [];
    const W: number[] = [];
    const push = (x: number, w: ArrayLike<number>, o = 0) => {
      xs.push(x);
      W.push(w[o] - p0, w[o + 1] - s0, w[o + 2], w[o + 3]);
    };
    regions.forEach((r, i) => {
      const a = leftWall(i);
      const b = rightWall(i);
      if (r.passive) {
        push(a, characteristic && i > 0 ? fronts[i-1].wp : r.wl);
        push(b, characteristic && i < fronts.length ? fronts[i].wm : r.wr);
        return;
      }
      ensure(r.n);
      slopesOf(r, scratchS);
      const c0 = 0.5 * (r.xs[0] + r.xs[1]);
      push(a, characteristic && i > 0 ? fronts[i-1].wp : [0, 1, 2, 3].map((k) => r.U[k] + scratchS[k] * (a - c0)));
      for (let j = 0; j < r.n; j++) push(0.5 * (r.xs[j] + r.xs[j + 1]), r.U, 4 * j);
      const cn = 0.5 * (r.xs[r.n - 1] + r.xs[r.n]);
      push(b, characteristic && i < fronts.length ? fronts[i].wm : [0, 1, 2, 3].map((k) => r.U[4 * (r.n - 1) + k] + scratchS[4 * (r.n - 1) + k] * (b - cn)));
    });
    let fs:HybridFrame['fronts']=fronts.map((f)=>({x:f.x,G:f.G,fam:f.fam,kind:f.kind,sonic:f.sonic}));
    if(local && analytic && t>=analytic.diagnostics.until){
      const ext=exteriorNodes(window!,U0,t,L);
      const vec=(w:V4)=>[w[0]-p0,w[1]-s0,w[2],w[3]];
      // На искусственных срезах сохранён аналитический след. Снаружи ни
      // одна волна не проецируется на расчётную сетку.
      if(ext.left.length){W.splice(0,4,...vec(ext.left.at(-1)!.w));xs.unshift(...ext.left.slice(0,-1).map(n=>n.x));W.unshift(...ext.left.slice(0,-1).flatMap(n=>vec(n.w)));}
      if(ext.right.length){W.splice(W.length-4,4,...vec(ext.right[0].w));xs.push(...ext.right.slice(1).map(n=>n.x));W.push(...ext.right.slice(1).flatMap(n=>vec(n.w)));}
      fs.push(...externalWaves.filter(w=>w.kind==='shock').map(w=>({x:analyticPosition(w,w.lo,t),G:w.lo,fam:w.fam,kind:'shock' as const,sonic:w.sonic})));
      fs.sort((a,b)=>a.x-b.x);
    }
    frames.push({t,ub,ub3,xs:Float64Array.from(xs),W:Float32Array.from(W),fronts:fs});
  };

  if(!accepted){
    regions = [uniform(xMin,xMax,U0)];
    normalize(0);
  }
  const changes = component&&finalWindow!.start>1e-12?[]:[...new Set(prob.pulses.flatMap((p) => [p.start, p.start + p.duration]))].filter((x) => x >= 0 && x < tEnd).sort((a, b) => a - b);
  const applied = new Set<number>();
  let nextFrame = 0;
  let steps = 0;
  const maxSteps = prob.maxSteps ?? 400000;
  let dCur = 0;
  let hCur = 0;

  // рабочие массивы шага
  const pred: Float64Array[] = []; // предсказанные на полшага средние (по областям)
  const slope: Float64Array[] = [];
  const nAct: number[] = [];
  const acm: Float64Array[] = []; // акустические матрицы объёмов [a11, a12, a22]

  // Трассирование приходящих характеристик к текущей стенке-фронту.
  // Из середины следующего шага следуем назад к x_f + (G−λ_j)·dt/2.
  // У стенки интерполируем от последнего согласованного состояния до центра
  // ячейки: её среднее не равно значению на границе узкого веера.
  // Проецируем только приходящие моды; уходящие определит решение на фронте.
  const incoming = (f: HFront, i: number, side: -1 | 1, dt: number): V4 => {
    const r = regions[i];
    const ref = side < 0 ? f.wm : f.wp;
    const out = [...ref] as V4;
    const eig0 = eig(ref);
    const wall = f.x;
    const len = rightWall(i)-leftWall(i);
    const sample = (dx: number): V4 => {
      const dist = Math.min(Math.abs(dx), Math.max(0,len));
      if (r.passive) {
        if (len <= 1e-14) return ref;
        const far = side < 0 ? r.wl : r.wr;
        const u = dist/len;
        return ref.map((v,k)=>v+u*(far[k]-v)) as V4;
      }
      const j = side < 0 ? r.n-1 : 0;
      const xc = 0.5*(r.xs[j]+r.xs[j+1]);
      const dc = Math.abs(xc-wall);
      const u = Math.min(1, dist/Math.max(dc,1e-300));
      if (dist <= dc) return ref.map((v,k)=>v+u*(r.U[4*j+k]-v)) as V4;
      const xx = wall+side*dist;
      let kcell = j;
      while(kcell>0 && xx<r.xs[kcell]) kcell--;
      while(kcell<r.n-1 && xx>r.xs[kcell+1]) kcell++;
      const cc = 0.5*(r.xs[kcell]+r.xs[kcell+1]);
      return ref.map((_,k)=>r.U[4*kcell+k]+slope[i][4*kcell+k]*(xx-cc)) as V4;
    };
    for (let j=0;j<4;j++) {
      if (side < 0 ? j<f.m : j>f.m) continue;
      if (f.sonic===side && j===f.m) continue;
      const speed = sigma(eig0,j);
      const dx = (f.G-speed)*dt/2;
      if (dx*side <= 0 || Math.abs(speed)<1e-12) continue;
      const w = sample(dx);
      const e = waveDir(eig0,j);
      // Левый собственный вектор: (r, -r/λ)/2.
      const a = 0.5*(e[0]*(w[0]-ref[0])+e[1]*(w[1]-ref[1])+(e[2]*(w[2]-ref[2])+e[3]*(w[3]-ref[3]))/(speed*speed));
      for(let k=0;k<4;k++) out[k]+=a*e[k];
    }
    return out;
  };

  const handleEventsAt = () => {
    // встречи (повторяем, пока есть: после встречи возможны новые совпадения)
    let guard = 0;
    for (; guard < 1000; guard++) {
      let done = true;
      for (let i = 0; i + 1 < fronts.length; i++) {
        if (fronts[i + 1].x - fronts[i].x <= 1e-12 * Math.max(1, L) && fronts[i].G > fronts[i + 1].G + 1e-12) {
          collide(i);
          if (failure) return;
          done = false;
          break;
        }
      }
      if (fronts.length && fronts[0].G < 0 && fronts[0].x <= xMin+1e-12 * Math.max(1, L)) {
        if(window?.leftCut){stopAt('front','Фронт достиг искусственного левого среза',xMin);return;}
        hit();
        if (failure) return;
        done = false;
      }
      while (fronts.length && fronts.at(-1)!.x >= xMax - 1e-12 * L) {
        if(window?.rightCut){stopAt('front','Фронт достиг искусственного правого среза',xMax);return;}
        const i = fronts.length - 1;
        closeSeg(fronts[i]);
        fronts.pop();
        dumpQ(regions.pop()!.Q, regions.length - 1, true);
        done = false;
      }
      if (done) break;
    }
    if (guard === 1000 && characteristic) {
      stopAt('limit', 'Превышен предел одновременных событий', fronts[0]?.x ?? 0);
      return;
    }
    for (const b of changes)
      if (Math.abs(b - t) < 1e-12 && !applied.has(b)) {
        applied.add(b);
        const [dNew, hNew] = boundaryMotion(prob.pulses, t + 1e-13);
        applyBoundary(dNew, hNew, dCur, hCur);
        if (failure) return;
        dCur = dNew;
        hCur = hNew;
      }
    for (let i = 0; i < regions.length; i++) normalize(i);
    maxFronts = Math.max(maxFronts, fronts.length);
  };

  // начальный кадр и воздействия в t = 0
  const frameTime = (k: number) => (k * tEnd) / (nF - 1);
  if(!accepted)snapshot();
  nextFrame = 1;
  if (!prob.semianalytic) handleEventsAt();

  // При постоянной начальной скорости границы волны из одной точки автомодельны.
  // Если удалось получить допустимое решение (2.34)–(2.42), сохраняем непрерывный
  // профиль до первого изменения граничной скорости. Затем консервативно переносим
  // его в движущиеся области и продолжаем характеристическим потоком.
  const seed = (ex: ImpactSolution) => {
    const tt = changes.find(x => x > 0) ?? tEnd;
    if (!(tt > 0) || ex.waves.some(w => w.xiFront * tt >= L) || fronts.some(f => f.kind !== 'shock')) return;
    const bd = ex.zones.at(-1)!;
    const speeds = [...new Set([0, ...ex.waves.flatMap(w => [w.xiFront, w.xiBack, ...(w.profile ?? []).map(p => p.xi)])])].sort((a,b) => a-b);
    const at = (xi: number): V4 => {
      const q = profileAt(ex, xi);
      return [q.F[0], q.F[2], q.v[0], q.v[2]];
    };
    // Интегрируем кусочно-линейное представление по профилю Дудко внутри ячейки.
    // Разбиваем только интеграл в местах смены наклона, не вводим разрывы веера.
    const average = (a: number, b: number): V4 => {
      if (b <= a) return at(a / tt);
      const xs = [a, ...speeds.map(c => c * tt).filter(x => x > a && x < b), b];
      const q: V4 = [0,0,0,0];
      for (let j=1; j<xs.length; j++) {
        const w = at((xs[j]+xs[j-1]) / (2*tt));
        for (let k=0; k<4; k++) q[k] += (xs[j]-xs[j-1]) * w[k] / (b-a);
      }
      return q;
    };
    // Точные кадры: узлы веера — только точки интерполяции. Ударный фронт — две
    // записи с одной координатой и состояниями по разные стороны.
    while (nextFrame < nF && frameTime(nextFrame) <= tt + 1e-13) {
      const time = frameTime(nextFrame);
      const xs: number[] = [], W: number[] = [];
      const push = (xi: number, w: V4) => {
        xs.push(xi * time); W.push(w[0]-p0,w[1]-s0,w[2],w[3]);
      };
      for (const xi of speeds) {
        const k = ex.waves.findIndex(w => w.kind === 'shock' && w.xiFront === xi);
        if (k >= 0) {
          const l = ex.zones[k+1], r = ex.zones[k];
          push(xi, [l.F[0],l.F[2],l.v[0],l.v[2]]);
          push(xi, [r.F[0],r.F[2],r.v[0],r.v[2]]);
        } else push(xi, at(xi));
      }
      push(L/time,U0);
      frames.push({t:time, ub:bd.v[0]*time, ub3:bd.v[2]*time,
        xs:Float64Array.from(xs),W:Float32Array.from(W),
        fronts:fronts.map(f => ({x:f.G*time,G:f.G,fam:f.fam,kind:f.kind})) });
      nextFrame++;
    }
    t = tt;
    ub = bd.v[0] * tt; ub3 = bd.v[2] * tt;
    work = -(bd.T[0]*bd.v[0] + bd.T[2]*bd.v[2])*tt;
    shockDiss = ex.waves.reduce((sum,w) => sum+w.dissipation,0)*tt;
    for (const f of fronts) { f.x = f.G * t; f.px = f.x; f.pt = t; }
    regions = Array.from({length:fronts.length+1},(_,i) => {
      const a = leftWall(i), b = rightWall(i);
      return uniform(a,b,average(a,b));
    });
    for (let i=0; i<regions.length; i++) {
      normalize(i);
      const r = regions[i], a=leftWall(i), b=rightWall(i);
      if(r.passive) {
        const avg = average(a,b);
        r.Q = avg.map(v => v*(b-a)) as V4;
        r.wl = i>0 ? [...fronts[i-1].wp] : at(0);
        r.wr = i<fronts.length ? [...fronts[i].wm] : [...U0];
      } else for(let j=0; j<r.n; j++) r.U.set(average(r.xs[j],r.xs[j+1]),4*j);
    }
    initialAnalyticUntil = tt;
    onProgress?.(t/tEnd);
    handleEventsAt();
  };
  // Расширение на временном слое: переносим интегралы новых ячеек из
  // прежнего аналитического экстерьера. Старые средние копируются без
  // интерполяции; каждый поглощённый физический разрыв сохраняется.
  const growWindow=(next:InteractionWindow):boolean=>{
    if(!window || !analytic)return false;
    const old=window,oldA=xMin,oldB=xMax;
    if(next.start>oldA+1e-12||next.end<oldB-1e-12)return false;
    const same=next.start===oldA&&next.end===oldB;
    if(same){
      const waves=[...new Set([...next.leftWaves,...next.rightWaves])];
      if(restart && (waves.length!==externalWaves.length || waves.some(w=>!externalWaves.includes(w))))return false;
      next.maxCutDeviation=old.maxCutDeviation;window=next;return true;
    }
    const ext=exteriorNodes(old,U0,t,L);
    const nextExternal=[...new Set([...next.leftWaves,...next.rightWaves])];
    const captured=externalWaves.filter(w=>!nextExternal.includes(w));
    const sf=(w:import('./semianalytic.ts').AnalyticWave):HFront=>{
      const x=analyticPosition(w,w.lo,t);
      return {x,G:w.lo,fam:w.fam,m:mOf(w.fam,Math.sign(w.lo)),wm:[...w.left],wp:[...w.right],
        kind:'shock',born:w.born,sonic:w.sonic,segX:restart?analyticPosition(w,w.lo,numericalStart):w.x0,
        segT:restart?numericalStart:w.born,segG:w.lo,px:x,pt:t};
    };
    const leftF=captured.filter(w=>w.kind==='shock'&&analyticPosition(w,w.lo,t)<oldA).map(sf).sort((a,b)=>a.x-b.x);
    const rightF=captured.filter(w=>w.kind==='shock'&&analyticPosition(w,w.lo,t)>oldB).map(sf).sort((a,b)=>a.x-b.x);
    if(leftF.length+rightF.length!==captured.filter(w=>w.kind==='shock').length ||
       leftF.some(f=>f.x<next.start-1e-12)||rightF.some(f=>f.x>next.end+1e-12))return false;
    // Не допускаем расширения через неаналитический участок или отсутствие
    // прежнего экстерьера: из него и берутся все входящие средние.
    if((next.start<oldA&&!ext.left.length)||(next.end>oldB&&!ext.right.length))return false;
    const oldQ=regionTotals(regions);
    const make=(a:number,b:number,nodes:import('./semianalytic.ts').SpatialNode[],wl:V4,wr:V4):Region=>{
      const len=b-a;
      if(len<=1e-14)return passive(wl,wr);
      const n=Math.max(1,Math.ceil(len/h));
      const xs=Float64Array.from({length:n+1},(_,j)=>a+j*len/n);
      const U=new Float64Array(4*n);
      for(let j=0;j<n;j++)U.set(analyticAverage(nodes,xs[j],xs[j+1]),4*j);
      return {passive:false,wl,wr,Q:[0,0,0,0],n,xs,U};
    };
    const pack=(r:Region,a:number,b:number):{xs:number[];U:number[];zero:V4}=>{
      if(!r.passive)return {xs:Array.from(r.xs),U:Array.from(r.U),zero:[0,0,0,0]};
      if(b>a+1e-14)return {xs:[a,b],U:r.Q.map(v=>v/(b-a)),zero:[0,0,0,0]};
      return {xs:[a],U:[],zero:[...r.Q]};
    };
    const joinRegion=(l:Region,r:Region,a:number,m:number,b:number):Region=>{
      const A=pack(l,a,m),B=pack(r,m,b);
      const xs=Float64Array.from([...A.xs,...B.xs.slice(1)]),U=Float64Array.from([...A.U,...B.U]);
      const n=xs.length-1;
      if(!n){const p=passive(l.wl,r.wr);p.Q=A.zero.map((v,k)=>v+B.zero[k]) as V4;return p;}
      for(let k=0;k<4;k++){
        U[k]+=A.zero[k]/(xs[1]-xs[0]);
        U[4*(n-1)+k]+=B.zero[k]/(xs[n]-xs[n-1]);
      }
      return {passive:false,wl:l.wl,wr:r.wr,Q:[0,0,0,0],n,xs,U};
    };
    const added:V4=[0,0,0,0];
    const add=(a:number,b:number,nodes:import('./semianalytic.ts').SpatialNode[])=>{
      if(b>a){const q=analyticAverage(nodes,a,b);for(let k=0;k<4;k++)added[k]+=(b-a)*q[k];}
    };
    // Расширяем левый край, включая ранее внешние разрывы в список
    // движущихся физических границ, а не превращая их в сеточные ячейки.
    if(next.start<oldA){
      add(next.start,oldA,ext.left);
      const extRegs:Region[]=[];
      const first=regions[0],firstR=fronts[0]?.x??oldB;
      for(let j=0;j<=leftF.length;j++){
        const a=j?leftF[j-1].x:next.start,b=j<leftF.length?leftF[j].x:oldA;
        const wl=j?leftF[j-1].wp:exteriorTrace(next,t,'left')??ext.left[0].w;
        const wr=j<leftF.length?leftF[j].wm:ext.left.at(-1)!.w;
        extRegs.push(make(a,b,ext.left,wl,wr));
      }
      const last=extRegs.pop()!,a=leftF.at(-1)?.x??next.start;
      extRegs.push(joinRegion(last,first,a,oldA,firstR));
      regions.splice(0,1,...extRegs);
      fronts.unshift(...leftF);
    }
    if(next.end>oldB){
      add(oldB,next.end,ext.right);
      const extRegs:Region[]=[];
      const last=regions.at(-1)!,lastL=fronts.at(-1)?.x??next.start;
      for(let j=0;j<=rightF.length;j++){
        const a=j?rightF[j-1].x:oldB,b=j<rightF.length?rightF[j].x:next.end;
        const wl=j?rightF[j-1].wp:ext.right[0].w;
        const wr=j<rightF.length?rightF[j].wm:exteriorTrace(next,t,'right')??U0;
        extRegs.push(make(a,b,ext.right,wl,wr));
      }
      const first=extRegs.shift()!,b=rightF[0]?.x??next.end;
      extRegs.unshift(joinRegion(last,first,lastL,oldB,b));
      regions.splice(regions.length-1,1,...extRegs);
      fronts.push(...rightF);
    }
    for(const w of captured){shockDiss+=w.dissipation*Math.max(0,t-numericalStart);if(w.kind==='shock')captures.push({wave:w,time:t});}
    windowChecks.capturedFronts+=leftF.length+rightF.length;
    next.maxCutDeviation=old.maxCutDeviation;
    window=next;xMin=next.start;xMax=next.end;externalWaves=nextExternal;
    local=!!(next.leftCut||next.rightCut);
    for(let j=0;j<regions.length;j++)normalize(j);
    const q=regionTotals(regions),res=Math.hypot(...q.map((v,k)=>v-oldQ[k]-added[k]));
    windowChecks.maxRemapResidual=Math.max(windowChecks.maxRemapResidual,res);
    windowChecks.expansions++;windowChecks.minWidth=Math.min(windowChecks.minWidth,xMax-xMin);
    windowChecks.maxWidth=Math.max(windowChecks.maxWidth,xMax-xMin);
    maxFronts=Math.max(maxFronts,fronts.length+externalWaves.filter(w=>w.kind==='shock').length);
    return res<1e-10*Math.max(1,Math.hypot(...q))&&regions.length===fronts.length+1;
  };
  const advanceWindow=()=>{
    while(slabIndex+1<schedule.length&&t>=schedule[slabIndex].t1-1e-13){
      const target=schedule[slabIndex+1];
      // Prior motion only expands the certified envelope. If it has
      // exceeded a preplanned slab, enlarge the next slab and reclassify
      // swept shocks before remapping rather than clipping back.
      const next=moving&&window&&!component
        ?interactionWindow(analytic!,mat,prob.pulses,L,target.t1,pad,window,true)
        :target.window;
      if(accepted||restart)next.t0=numericalStart;
      if(!growWindow(next)){stopAt('front','Не удалось консервативно расширить причинную область',xMin);return;}
      slabIndex++;
    }
  };
  if(restart){
    const prefix=restart.prefix;
    t=prefix.tEnd;initialAnalyticUntil=analytic!.diagnostics.until;
    fronts=restart.fronts;regions=restart.regions;
    for(const f of fronts){f.segX=f.px=f.x;f.segT=f.pt=t;f.segG=f.G;}
    frames.splice(0,frames.length,...prefix.frames);nextFrame=restart.frameIndex+1;
    log.push(...prefix.log);events=prefix.events;maxFronts=prefix.maxFronts;untracked=prefix.untracked;
    segments.push(...prefix.segments);steps=prefix.steps;
    ub=frames.at(-1)!.ub;ub3=frames.at(-1)!.ub3;work=prefix.work;shockDiss=prefix.shockDissipation;
    outKin=restart.outKin;outKin3=restart.outKin3;outEnergy=restart.outEnergy;
    [dCur,hCur]=boundaryMotion(prob.pulses,t-1e-13);
    for(const change of changes)if(change<t-1e-13)applied.add(change);
    Object.assign(windowChecks,prefix.windowChecks);Object.assign(meshStorage,prefix.meshStorage);
    if(prefix.frontChecks)Object.assign(frontChecks,prefix.frontChecks);
    if(prefix.birthChecks)Object.assign(birthChecks,prefix.birthChecks);
    if(prefix.recoveryChecks)Object.assign(recoveryChecks,prefix.recoveryChecks);
    if(prefix.movingChecks)Object.assign(movingChecks,prefix.movingChecks);
    if(persistent)persistent.lives.push(...(prefix.waveLifetimes??[]).map(l=>l.reason==='horizon'?{...l,reason:'grid-join'}:l));
    if(prefix.topologyChecks)Object.assign(topologyChecks,prefix.topologyChecks,{events:[...prefix.topologyChecks.events]});
    previousComponents=topologyChecks.events.at(-1)?.after??prefix.componentClocks!.length;
    const initial=interactionWindow(analytic!,mat,prob.pulses,L,schedule[0].t1,pad,window,true);
    initial.t0=t;
    if(!growWindow(initial))stopAt('front','Не принят перенос сеток в общую огибающую',xMin);
    if(!failure)handleEventsAt();
  }else if (prob.semianalytic) {
    const a = analytic!;
    const tt = numericalStart;
    initialAnalyticUntil = a.diagnostics.until;
    if (tt > 0) {
      const makeFrame = (time: number): HybridFrame => {
        const nodes = semiProfileAt(a,time);
        const b = analyticBoundaryIntegrals(a, mat, time);
        return {t:time, ub:b.ub, ub3:b.ub3,
          xs:Float64Array.from(nodes.map(n=>n.x)),
          W:Float32Array.from(nodes.flatMap(n=>[n.w[0]-p0,n.w[1]-s0,n.w[2],n.w[3]])),
          fronts:analyticWavesAt(a.diagnostics,time).filter(w=>w.kind==='shock').map(w=>({
            x:Math.max(0,Math.min(L,analyticPosition(w,w.lo,time))), G:w.lo, fam:w.fam, kind:'shock', sonic:w.sonic
          }))};
      };
      frames[0] = makeFrame(0);
      while (nextFrame < nF && frameTime(nextFrame) <= tt + 1e-13) {
        frames.push(makeFrame(Math.min(tt,frameTime(nextFrame))));
        nextFrame++;
      }
      // Кадр в точный момент перехода, даже если он между временными слоями вывода.
      if (frames.at(-1)!.t < tt-1e-13) frames.push(makeFrame(tt));
      if(accepted && !frames.some(f=>Math.abs(f.t-a.diagnostics.until)<1e-13)){
        const i=frames.findIndex(f=>f.t>a.diagnostics.until);
        frames.splice(i,0,makeFrame(a.diagnostics.until));
      }
      t=tt;
      const nodes=semiProfileAt(a,t);
      const b=analyticBalances(a,mat,t,L,nodes);
      ub=b.ub; ub3=b.ub3; work=b.work; shockDiss=b.shockDiss;
      const last=a.launches.at(-1);
      dCur=last?.d??0; hCur=last?.h??0;
      for(const change of changes) if(change<t) applied.add(change);
      const eventWave=(w:import('./semianalytic.ts').AnalyticWave):HybridWave=>({fam:w.fam,dir:Math.sign((w.lo+w.hi)/2),
        kind:w.kind==='fan'?'simple':'shock',G:(w.lo+w.hi)/2,
        strength:Math.hypot(w.left[0]-w.right[0],w.left[1]-w.right[1]),
        tracked:w.kind==='shock',L:toState(w.left),R:toState(w.right),sonic:w.sonic});
      for(const e of a.diagnostics.events){
        log.push({t:e.t,x:e.x,type:e.type,left:toState(e.left),right:e.right?toState(e.right):undefined,
          d:e.d,h:e.h,incoming:e.incoming.map(eventWave),waves:e.outgoing.map(eventWave)});
        events++;
      }
      const active=analyticWavesAt(a.diagnostics,t);
      for(const w of active)if(w.kind==='shock'&&!externalWaves.includes(w))captures.push({wave:w,time:t});
      for(const w of a.diagnostics.waves.filter(w=>w.kind==='shock' && w.end!==undefined && w.end<t)){
        segments.push({x0:w.x0,t0:w.born,x1:analyticPosition(w,w.lo,w.end!),t1:w.end!,
          fam:w.fam,kind:'shock',strength:Math.hypot(w.left[0]-w.right[0],w.left[1]-w.right[1])});
      }
      fronts=active.filter(w=>w.kind==='shock' && !externalWaves.includes(w)).map(w=>({
        x:Math.max(0,Math.min(L,analyticPosition(w,w.lo,t))),G:w.lo,fam:w.fam,m:mOf(w.fam,Math.sign(w.lo)),
        wm:[...w.left],wp:[...w.right],kind:'shock',born:w.born,sonic:w.sonic,
        segX:w.x0,segT:w.born,segG:w.lo,px:Math.max(0,Math.min(L,analyticPosition(w,w.lo,t))),pt:t
      }));
      // Одновременное касание может дать одинаковые координаты округлённо.
      for(let i=1;i<fronts.length;i++) fronts[i].x=Math.max(fronts[i-1].x,fronts[i].x);
      maxFronts=Math.max(fronts.length,...frames.map(f=>f.fronts.length));
      regions=accepted && tt===tEnd ? [] : Array.from({length:fronts.length+1},(_,i)=>{
        const l=leftWall(i),r=rightWall(i);
        if(r-l<0.5*h) {
          const q=analyticAverage(nodes,l,r);
          const reg=passive(i>0?fronts[i-1].wp:window?.leftCut??last?.after??U0,i<fronts.length?fronts[i].wm:window?.rightCut??U0);
          reg.Q=q.map(v=>v*(r-l)) as V4;
          return reg;
        }
        return uniform(l,r,analyticAverage(nodes,l,r));
      });
      for(let i=0;i<regions.length;i++){
        normalize(i);
        const r=regions[i];
        if(!r.passive)for(let j=0;j<r.n;j++)r.U.set(analyticAverage(nodes,r.xs[j],r.xs[j+1]),4*j);
      }
      if(accepted && t<tEnd){
        const mean=analyticAverage(nodes,xMin,xMax),q=regionTotals(regions);
        const residual=Math.hypot(...q.map((v,k)=>v-mean[k]*(xMax-xMin)));
        accepted.checks.handoffResidual=residual;
        if(!(residual<=1e-12*Math.max(1e-9,Math.hypot(...q)))){
          const control=run({...prob,meshlessFans:false},L,tEnd,onProgress,undefined,a);
          control.meshless={...accepted.checks,start:a.diagnostics.until,end:a.diagnostics.until,
            steps:0,reason:'Перенос на сетку не прошёл проверку четырёх интегралов'};
          return control;
        }
        for(const front of fronts){closeSeg(front);front.segX=front.x;front.segT=t;}
      }
      // На полностью аналитическом интервале проекция на сетку нужна
      // только для общего формата решателя. Балансы считаются по профилю.
      onProgress?.(t/tEnd);
    }
    if (t < tEnd-1e-13) handleEventsAt();
  } else if (characteristic && initialExact && !failure) seed(initialExact);

  const detectBirth=()=>{
    if(!prob.semianalytic||prob.disableBirth||failure)return;
    for(let i=0;i<regions.length;i++){
      const r=regions[i];
      if(r.passive||r.n<4)continue;
      const scan=scanShockBirth(mat,r.xs,r.U,trackTol);
      birthChecks.scans++;birthChecks.compressionPairs+=scan.compressionPairs;birthChecks.singularPairs+=scan.singularPairs;
      if(scan.crossing && scan.crossing.delay<(birthChecks.minPredictedCrossing??Infinity)) {
        birthChecks.minPredictedCrossing=scan.crossing.delay;
        birthChecks.crossing={...scan.crossing,observedAt:t};
      }
      const q=scan.candidate;
      if(!q)continue;
      birthChecks.candidates++;birthChecks.last=q;
      const left=toState(q.left),right=toState(q.right);
      let b:ReturnType<typeof buildFronts>|null=null;
      try{
        const rp=riemannProblem(c,left,right,fanStep);
        if(rp)b=buildFronts(q.x,left,riemannSequence(rp,right));
      }catch{/* сохраняем исходную область в stopAt */}

      const good=b && b.nf.some(f=>f.m===q.family && strengthF(f)>=0.8*q.strength) && b.nf.every(f=>{
        const fm=exactFlux(f.wm),fp=exactFlux(f.wp);
        const residual=Math.hypot(...fp.map((v,k)=>v-fm[k]-f.G*(f.wp[k]-f.wm[k])));
        const {D,tolerance}=dissipation(f.wm,f.wp,f.G);
        return residual<=1e-11 && D>=-tolerance && f.kind==='shock' && Number.isFinite(f.G);
      });
      if(!good||!b){
        birthChecks.rejected++;
        log.push({t,x:q.x,type:'failed',left,right,reason:'Не удалось выделить RH-совместимого кандидата, сохранено исходное состояние'});
        stopAt('front','Кандидат на новый разрыв не прошёл локальную задачу Римана',q.x,{left,right});
        return;
      }
      // Перестройка геометрии только в существующей грани. Все интегральные
      // содержания остаются в старых объёмах, новые области имеют длину 0.
      const grids=splitConservedGrid(r.xs,r.U,q.face);
      const mk=(g:typeof grids.left,wl:V4,wr:V4):Region=>({passive:false,wl,wr,Q:[0,0,0,0],n:g.xs.length-1,xs:g.xs,U:g.U});
      const k=b.nf.length;
      fronts.splice(i,0,...b.nf);
      regions.splice(i,1,mk(grids.left,r.wl,b.nf[0].wm),...b.gaps.slice(1,k).map(([l,r])=>passive(l,r)),mk(grids.right,b.nf[k-1].wp,r.wr));
      for(let j=i;j<=i+k;j++)normalize(j);
      log.push({t,x:q.x,type:'birth',left,right,waves:b.waves,reason:'RH-совместимый сжимающий переход в численной области'});
      birthChecks.promoted++;events++;maxFronts=Math.max(maxFronts,fronts.length+externalWaves.filter(w=>w.kind==='shock').length);
      return; // один новый узел события за принятый шаг
    }
  };
  // Возврат к аналитическому постоянному состоянию. Консервативное
  // усреднение допускается лишь при совпадении следов, отсутствии
  // фронтов и новых воздействий и доказанном отсутствии пересечения
  // внешних волновых пакетов со срезами до конечного горизонта.
  const tryRecover=():boolean=>{
    if(component||!prob.semianalytic||prob.interactionMode==='fixed'||prob.disableRecovery||failure||!analytic||!window||fronts.length||regions.length!==1||tEnd-t<1e-12)return false;
    if(changes.some(b=>b>=t-1e-12&&!applied.has(b)))return false;
    const r=regions[0];if(r.passive)return false;
    // Все исходные внешние линии/веера должны остаться снаружи
    // восстановленной области. Их пересечения между собой также
    // не должны требовать ещё одного численного окна.
    if(schedule.slice(slabIndex+1).some(s=>s.window.start<xMin-1e-12||s.window.end>xMax+1e-12)){
      // Расширение конуса само по себе не физическое событие.
      // Проверяем отдельно изменение состава внешних пакетов.
      if(schedule.slice(slabIndex+1).some(s=>externalWaves.some(w=>![...s.window.leftWaves,...s.window.rightWaves].includes(w))))return false;
    }
    for(const w of externalWaves){
      const lo=Math.min(analyticPosition(w,w.lo,t),analyticPosition(w,w.lo,tEnd));
      const hi=Math.max(analyticPosition(w,w.hi,t),analyticPosition(w,w.hi,tEnd));
      if(lo<=1e-12||hi>=L-1e-12||!(hi<xMin-1e-12||lo>xMax+1e-12))return false;
    }
    // Не удаляем область, если ожидается другая встреча в экстерьере.
    const ordered=[...externalWaves].sort((a,b)=>analyticPosition(a,a.lo,t)-analyticPosition(b,b.lo,t));
    for(let i=0;i+1<ordered.length;i++){
      const l=ordered[i],q=ordered[i+1];
      if(l.hi>q.lo&&analyticPosition(l,l.hi,tEnd)>=analyticPosition(q,q.lo,tEnd))return false;
    }
    const traces:V4[]=[];
    const left=exteriorTrace(window,t,'left'),right=exteriorTrace(window,t,'right');
    if(left)traces.push(left,exteriorTrace(window,tEnd,'left')!);
    if(right)traces.push(right,exteriorTrace(window,tEnd,'right')!);else traces.push(U0);
    const rec=recoverConstant(r.xs,r.U,traces);
    if(!rec)return false;
    if(xMin===0&&Math.hypot(rec.state[2]-dCur,rec.state[3]-hCur)>1e-13)return false;
    let oldE=0;
    for(let j=0;j<r.n;j++)oldE+=(r.xs[j+1]-r.xs[j])*E(Array.from(r.U.subarray(4*j,4*j+4)) as V4);
    const energyChange=(xMax-xMin)*E(rec.state)-oldE;
    if(Math.abs(energyChange)>1e-12*Math.max(1e-20,Math.abs(oldE)))return false;
    windowChecks.recovery={...rec,time:t,energyChange};
    regions=[uniform(xMin,xMax,rec.state)];
    const power=exactFlux(xMin===0?rec.state:exteriorNodes(window,U0,t,L).left[0].w);
    const advance=(tt:number)=>{const dt=tt-t;ub+=dCur*dt;ub3+=hCur*dt;work+=dt*(dCur*power[2]+hCur*power[3]);t=tt;};
    while(nextFrame<nF){
      const tt=frameTime(nextFrame);
      if(tt>=t-1e-13){advance(Math.max(t,tt));snapshot();}
      nextFrame++;
    }
    advance(tEnd);
    return true;
  };
  const retained=new Map<Region,PackedProfileMeans>();
  const restoreMeans=(r:Region)=>{
    const packed=retained.get(r);
    if(packed){r.U=unpackProfileMeans(r.xs,packed);retained.delete(r);}
  };
  const retainMeans=()=>{
    if(!prob.adaptiveBlocks || !persistent?.active.length)return;
    const charts=persistent.active.map(({patch:p,life})=>({start:p.startAtEnd??p.start,end:p.endAtEnd??p.end,
      profile:p.profile,age:t-life.born})).sort((a,b)=>a.start-b.start);
    let saved=0;
    for(const r of regions){
      if(r.passive)continue;
      const local=charts.filter(p=>p.start>=r.xs[0] && p.end<=r.xs[r.n]);
      if(!local.length)continue;
      const packed=packProfileMeans(r.xs,r.U,local);
      if(!packed)continue;
      saved+=r.U.byteLength-packed.bytes;
      meshStorage.packedCellSteps+=packed.cells;
      retained.set(r,packed);r.U=packed.outside;
    }
    meshStorage.maxSavedBytes=Math.max(meshStorage.maxSavedBytes,saved);
  };
  let restructureT = -1, restructureCount = 0;
  while (!failure && t < tEnd - 1e-13 && steps < maxSteps) {
    // наклоны, скорость звука, активная часть каждой области
    let cmax = 1e-6;
    // A plateau is recognized from the current conservative means, not
    // from a colour/threshold in the output plot. The guard is at least
    // the maximum characteristic travel over any step accepted below (C dt <= .8h).
    const gaps:ConstantGap[][]=regions.map(r=>{
      if(!topology || r.passive)return [];
      const packed=retained.get(r);
      if(!packed)return constantGaps(r.xs,r.U,.8*h);
      // Scan only the numerical blocks while the chart interiors remain packed.
      const found:ConstantGap[]=[];
      let first=0,offset=0;
      const scan=(end:number)=>{
        const size=4*(end-first);
        for(const gap of constantGaps(r.xs.subarray(first,end+1),packed.outside.subarray(offset,offset+size),.8*h))
          found.push({...gap,first:gap.first+first,last:gap.last+first});
        offset+=size;
      };
      for(const q of packed.runs){scan(q.first);first=q.last;}
      scan(r.n);
      return found;
    });
    const masks=regions.map((r,i)=>{
      const mask:(ConstantGap|undefined)[]=Array(r.n).fill(undefined);
      for(const g of gaps[i])for(let j=g.first;j<=g.last;j++)mask[j]=g;
      return mask;
    });
    for (let i = 0; i < regions.length; i++) {
      const r = regions[i];
      if (r.passive) {
        nAct[i] = 0;
        continue;
      }
      restoreMeans(r);
      if (!slope[i] || slope[i].length < 4 * r.n) slope[i] = new Float64Array(4 * r.n + 64);
      if (!pred[i] || pred[i].length < 4 * r.n) pred[i] = new Float64Array(4 * r.n + 64);
      if (!acm[i] || acm[i].length < 3 * r.n) acm[i] = new Float64Array(3 * r.n + 48);
      // правее последнего возмущённого объёма всё равно исходному состоянию — не считаем
      let last = -1;
      for (let j = r.n - 1; j >= 0; j--) {
        const o = 4 * j;
        if (r.U[o] !== U0[0] || r.U[o + 1] !== U0[1] || r.U[o + 2] !== 0 || r.U[o + 3] !== 0) {
          last = j;
          break;
        }
      }
      nAct[i] = i === regions.length - 1 && !moving ? Math.min(r.n, last + 4) : r.n;
      slopesOf(r, slope[i]);
      const Ac = acm[i];
      for (let j = 0; j < Math.min(r.n, nAct[i] + 1); j++) {
        if(masks[i][j])continue;
        acoustic(r.U[4 * j], r.U[4 * j + 1], Ac, 3 * j);
        const a = Ac[3 * j];
        const b = Ac[3 * j + 1];
        const d = Ac[3 * j + 2];
        cmax = Math.max(cmax, Math.sqrt(Math.max(0, 0.5 * (a + d) + Math.sqrt(0.25 * (a - d) ** 2 + b * b))));
      }
    }
    for (const f of fronts) cmax = Math.max(cmax, Math.abs(f.G));
    if(local && cmax>window!.speedBound*(1+1e-7)){
      stopAt('front','Нарушена проверка границы скорости причинного окна',xMin);break;
    }
    let dt = (cfl * h) / cmax;
    if(moving)dt=Math.min(dt,.8*h/window!.speedBound);
    const tFrame = frameTime(nextFrame);
    for (const b of [...changes.filter((x) => !applied.has(x)), tFrame, tEnd, schedule[slabIndex]?.t1??tEnd]) if (b > t + 1e-13 && t + dt > b) dt = b - t;

    // предиктор Хэнкока и решение на фронтах; если встреча раньше — шаг укорачивается
    let tries = 0;
    let failed = -1;
    let failedInput: { left: State; right: State } | undefined;
    const previous = characteristic ? fronts.map(f => ({ G: f.G, wm: f.wm, wp: f.wp, sonic: f.sonic })) : [];
    let refinements = 0;
    const restoreFronts = () => previous.forEach((p,i) => Object.assign(fronts[i],p));
    const predict=(skip?:(boolean|undefined)[][])=>{
      for (let i = 0; i < regions.length; i++) {
        const r = regions[i];
        if (r.passive) continue;
        const S = slope[i];
        const P = pred[i];
        const Ac = acm[i];
        for (let j = 0; j < Math.min(r.n, nAct[i] + 1); j++) {
          if(masks[i][j]||skip?.[i]?.[j])continue;
          const o = 4 * j;
          const q = 3 * j;
          P[o] = r.U[o] + 0.5 * dt * S[o + 2];
          P[o + 1] = r.U[o + 1] + 0.5 * dt * S[o + 3];
          P[o + 2] = r.U[o + 2] + 0.5 * dt * (Ac[q] * S[o] + Ac[q + 1] * S[o + 1]);
          P[o + 3] = r.U[o + 3] + 0.5 * dt * (Ac[q + 1] * S[o] + Ac[q + 2] * S[o + 1]);
        }
      }
    };
    for (;;) {
      // Incoming characteristic data at physical shocks do not require
      // the Hancock predictor. With recovery enabled, defer that work
      // until the accepted step and skip recovered interiors altogether.
      if(!recoverFans)predict();
      const faceVal = (i: number, right: boolean, x: number): V4 => {
        const r = regions[i];
        if (r.passive) return right ? [...r.wr] : [...r.wl];
        const j = right ? r.n - 1 : 0;
        const cj = 0.5 * (r.xs[j] + r.xs[j + 1]);
        return [0, 1, 2, 3].map((k) => pred[i][4 * j + k] + slope[i][4 * j + k] * (x - cj)) as V4;
      };
      failed = -1;
      for (let i = 0; i < fronts.length; i++) {
        const f = fronts[i];
        const xh = f.x + 0.5 * dt * f.G;
        const wl = characteristic ? incoming(f, i, -1, dt) : faceVal(i, true, xh);
        const wr = characteristic ? incoming(f, i+1, 1, dt) : faceVal(i + 1, false, xh);
        let ok=solveFront(f,wl,wr);
        if(!ok && characteristic && f.sonic) {
          const old={G:f.G,wm:f.wm,wp:f.wp,sonic:f.sonic};
          const why=frontReason, traces=rejectedTraces;
          const attachedFailure = fitFailure;
          f.sonic=undefined;
          ok=solveFront(f,incoming(f,i,-1,dt),incoming(f,i+1,1,dt));
          // Отрыв от веера допустим лишь при сжимающей волне Лакса.
          if(ok && (sigma(eig(f.wm),f.m)<f.G-2e-8 || sigma(eig(f.wp),f.m)>f.G+2e-8))ok=false;
          if (!ok) {
            Object.assign(f, old);
            frontReason = why;
            rejectedTraces = traces;
            fitFailure = attachedFailure;
          }
        }
        if (!ok) {
          failedInput = { left: toState(wl), right: toState(wr) };
          failed = i;
          break;
        }
      }
      if (failed >= 0) {
        // При срыве на другую ветвь шаг по CFL может оставаться слишком
        // большим для слабого фронта даже после шести делений. Уточняем
        // входящие характеристики, не ослабляя проверок на самом скачке.
        const front = fronts[failed];
        const shift = failedInput ? Math.max(
          Math.hypot(...fromState(failedInput.left).map((v, k) => v - front.wm[k])),
          Math.hypot(...fromState(failedInput.right).map((v, k) => v - front.wp[k]))) : 0;
        const maxRefinements = fitFailure.lostBranch || shift > strengthF(front) ? 18 : 6;
        if (characteristic && !fitFailure.extinct && refinements < maxRefinements && dt > 1e-12) {
          // Сначала пробуем меньший шаг, не изменяя исходное состояние.
          restoreFronts();
          dt *= 0.5;
          refinements++;
          continue;
        }
        break;
      }
      // ближайшая встреча/удар/выход по новым скоростям
      let tc = Infinity;
      for (let i = 0; i + 1 < fronts.length; i++) {
        const a = fronts[i];
        const b = fronts[i + 1];
        if (a.G > b.G + 1e-12) tc = Math.min(tc, Math.max(0, b.x - a.x) / (a.G - b.G));
      }
      if (fronts.length && fronts[0].G < 0) tc = Math.min(tc, (fronts[0].x-xMin) / -fronts[0].G);
      if (fronts.length && fronts.at(-1)!.G > 0) tc = Math.min(tc, (xMax - fronts.at(-1)!.x) / fronts.at(-1)!.G);
      if (tc < dt - 1e-15 && tries < 2) {
        dt = Math.max(tc, 0);
        tries++;
        if (characteristic) restoreFronts();
        continue;
      }
      if (tc < dt) dt = Math.max(tc, 0);
      break;
    }
    if (failed >= 0) {
      const ff = fronts[failed];
      if (characteristic && !fitFailure.extinct) {
        restoreFronts();
        if (t!==restructureT) { restructureT=t; restructureCount=0; }
        // Не перестраивать фронт по вырожденному корню Ньютона; сохранение
        // существенного скачка при переходе к новой волновой структуре.
        if (rejectedTraces && Math.hypot(rejectedTraces.right.F[0]-rejectedTraces.left.F[0],rejectedTraces.right.F[1]-rejectedTraces.left.F[1])>=0.5*strengthF(ff)
          && restructureCount<8 && restructure(failed,rejectedTraces.left,rejectedTraces.right,frontReason)) {
          restructureCount++;
          continue;
        }
        log.push({ t, x: ff.x, type: 'failed', ...failedInput, incoming: [inc(ff)] });
        stopAt('front', frontReason, ff.x, { ...failedInput, dt, rejected: rejectedTraces,
          rejectedJump: rejectedTraces && jumpDiagnostics(mat,fromState(rejectedTraces.left),fromState(rejectedTraces.right),rejectedTraces.G) });
        break;
      }
      if (characteristic) restoreFronts();
      // Численно исчезнувший скачок или старый гибридный режим.
      log.push({ t, x: ff.x, type: 'untrack', left: toState(ff.wm), right: toState(ff.wp), incoming: [inc(ff)] });
      mergeAt(failed);
      untracked++;
      continue;
    }

    if (characteristic && dt > 0) frontChecks.maxStepHalvings = Math.max(frontChecks.maxStepHalvings, refinements);
    if (characteristic) fronts.forEach((f,i)=>{
      const old=previous[i];
      if(old.sonic && !f.sonic){
        // Смена ветви принята только после проверок Ранкина–Гюгонио,
        // условия диссипации и сжатия Лакса.
        log.push({t,x:f.x,type:'restructure',reason:'Отделение ударной волны от веера (условие Лакса)',
          incoming:[inc({...f,...old})], left:toState(old.wm),right:toState(old.wp),
          waves:[{...inc(f),tracked:true}]});
        events++;
      }
    });
    // Проверки на принятых, а не пробных шагах. Не включаем веера как разрывы.
    if (characteristic) for (const f of fronts) if (f.kind === 'shock') {
      const fm = exactFlux(f.wm), fp = exactFlux(f.wp);
      frontChecks.fits++;
      frontChecks.maxRHResidual = Math.max(frontChecks.maxRHResidual,
        Math.hypot(...fp.map((v,k)=>v-fm[k]-f.G*(f.wp[k]-f.wm[k]))));
      const { D, tolerance } = dissipation(f.wm, f.wp, f.G);
      frontChecks.minDissipationMargin = Math.min(frontChecks.minDissipationMargin, D+tolerance);
      if (f.sonic) {
        frontChecks.sonicFits++;
        frontChecks.maxSonicResidual = Math.max(frontChecks.maxSonicResidual,
          Math.abs(sigma(eig(f.sonic < 0 ? f.wm : f.wp), f.m)-f.G));
      }
    }
    // потоки и обновление
    const d = dCur;
    const hs = hCur;
    const flatGaps=gaps.flat().sort((a,b)=>a.start-b.start);
    // Only fit after the time step and all physical-front states have
    // been accepted. Failure of a fit uses the ordinary numerical
    // predictor and solver. The incoming cone is guarded;
    // both neighbours use the same time-integrated analytic flux.
    const longStep=persistent?.advance(mat,regions,t,dt,window!.speedBound,exactFlux,(i,j)=>!!masks[i][j]);
    if(longStep) recoveryChecks.candidates+=longStep.candidates;
    const recovered:RecoveryStep[][]=longStep?.waves ?? (recoverFans?regions.map((r,i)=>{
      if(r.passive||dt<=1e-15)return [];
      const q=prepareRecoveredWaves(mat,r.xs,r.U,dt,window!.speedBound,exactFlux,j=>!!masks[i][j]);
      recoveryChecks.candidates+=q.candidates;
      return q.waves;
    }):[]);
    const projected=recovered.map((list,i)=>{
      const cells: (ContinuedStep|undefined)[]=Array(regions[i].n);
      for(const wave of list) if('means' in wave) cells.fill(wave,wave.first,wave.last+1);
      return cells;
    });
    const recoverFluxes=recovered.map((list,i)=>{
      const faces:(V4|undefined)[]=Array(regions[i].n+1).fill(undefined);
      for(const q of list) {
        if('means' in q) { faces[q.first]=q.leftFlux; faces[q.last+1]=q.rightFlux; }
        else for(let j=q.first;j<=q.last+1;j++) faces[j]=q.fluxes[j-q.first];
      }
      return faces;
    });
    if(recoverFans){
      const skip=recovered.map((list,i)=>{
        const mask:(boolean|undefined)[]=Array(regions[i].n).fill(undefined);
        for(const r of list)for(let j=r.first;j<=r.last;j++)mask[j]=true;
        return mask;
      });
      predict(skip);
    }
    const flatRecovered=recovered.flat();
    const recoveredCount=flatRecovered.reduce((s,r)=>s+r.last-r.first+1,0);
    const recoveredHistory:RecoveredWavePatch[]=flatRecovered.map(w=>{
      if('patch' in w) return w.patch;
      const {first,last,fluxes,...patch}=w;
      return patch;
    });
    for(const [i,q] of recoveredHistory.entries()){
      recoveryChecks.accepted++;recoveryChecks.recoveredCellUpdates+=flatRecovered[i].last-flatRecovered[i].first+1;
      recoveryChecks.families[q.profile.family]++;
      if(q.profile.centered)recoveryChecks.centered++;
      recoveryChecks.maxFitResidual=Math.max(recoveryChecks.maxFitResidual,q.fitResidual);
      recoveryChecks.maxCellResidual=Math.max(recoveryChecks.maxCellResidual,q.cellResidual);
      recoveryChecks.maxIntegralResidual=Math.max(recoveryChecks.maxIntegralResidual,q.integralResidual);
      recoveryChecks.maxTransportResidual=Math.max(recoveryChecks.maxTransportResidual,q.transportResidual);
      recoveryChecks.maxEnergyResidual=Math.max(recoveryChecks.maxEnergyResidual,q.energyResidual);
    }
    const components=1+flatGaps.length+flatRecovered.length;
    if(topology&&dt>1e-15){
      if(components!==previousComponents){
        const kind=components>previousComponents?'split':'merge';
        topologyChecks.events.push({t,kind,before:previousComponents,after:components});
        if(kind==='split')topologyChecks.splits+=components-previousComponents;
        else topologyChecks.merges+=previousComponents-components;
      }
      previousComponents=components;topologyChecks.maxComponents=Math.max(topologyChecks.maxComponents,components);
    }
    const oldWindow=window;
    let nextXMin=xMin,nextXMax=xMax;
    // The stationary start-of-slab bounds cover the complete causal cone
    // up to the end of the slab. Thus outward motion cannot expose a
    // previously influenced point. In the presence of a swept shock,
    // physical boundary or undefined acoustic state, keep that cut fixed.
    const move=(side:'left'|'right')=>{
      if(!moving||!window||!(side==='left'?window.leftCut:window.rightCut)||dt<=1e-15)return null;
      const x=side==='left'?xMin:xMax;
      const waves=side==='left'?window.leftWaves:window.rightWaves;
      const motion=characteristicCut(x,t,dt,side==='left'?0:3,(xx,tt,family)=>{
        const w=exteriorTrace(window!,tt,side,xx);
        return w?(characteristicSpeeds(mat,w)?.[family]??null):null;
      },window.speedBound,(a,b)=>{
        if(b<=1e-11||b>=L-1e-11)return false;
        if(component){
          const limit=(schedule[slabIndex+1]??schedule[slabIndex]).window;
          if(b<limit.start || b>limit.end)return false;
        }
        return waves.filter(w=>w.kind==='shock').every(w=>{
          const p=analyticPosition(w,w.lo,t),q=analyticPosition(w,w.lo,t+dt);
          const future=analyticPosition(w,w.lo,schedule[slabIndex]?.t1??t+dt);
          return side==='left'?p<a-1e-11&&Math.max(q,future)<b-1e-11:p>a+1e-11&&Math.min(q,future)>b+1e-11;
        });
      });
      if(!motion){movingChecks.stationary++;return null;}
      movingChecks.segments++;
      movingChecks.maxResidual=Math.max(movingChecks.maxResidual,motion.residual);
      movingChecks.minSpeed=Math.min(movingChecks.minSpeed,Math.abs(motion.speed));
      movingChecks.maxSpeed=Math.max(movingChecks.maxSpeed,Math.abs(motion.speed));
      return motion;
    };
    const ml=move('left'),mr=move('right');if(ml)nextXMin=ml.x1;if(mr)nextXMax=mr.x1;
    const cutFlux=(side:'left'|'right'):V4|undefined=>{
      if(!window)return undefined;
      const trace=exteriorTrace(window,t,side);
      if(!trace)return undefined;
      if(!window.variableCuts||dt<=1e-15)return exactFlux(trace);
      const x0=side==='left'?xMin:xMax,x1=side==='left'?nextXMin:nextXMax;
      return movingFlux(dt,x0,x1,(x,u)=>exteriorTrace(window!,t+u*dt,side,x)!,exactFlux);
    };
    const leftFlux=cutFlux('left'),rightFlux=cutFlux('right');
    for (let i = 0; i < regions.length; i++) {
      const r = regions[i];
      if (r.passive) continue;
      const n = r.n;
      const na = Math.max(nAct[i], 1);
      const P = pred[i];
      const S = slope[i];
      const flux = new Float64Array(4 * (n + 1));
      const fl = new Float64Array(4);
      const fr = new Float64Array(4);
      // внутренние грани
      for (let j = 0; j < Math.min(na, n - 1); j++) {
        // Both sides of an inactive block see the identical analytic
        // flux; active neighbours participate in the same balance.
        if(projected[i]?.[j] && projected[i][j]===projected[i][j+1]) continue;
        const gap=masks[i][j]??masks[i][j+1];
        if(gap){flux.set(exactFlux(gap.state),4*(j+1));continue;}
        const recoveredFlux=recoverFluxes[i]?.[j+1];
        if(recoveredFlux){flux.set(recoveredFlux,4*(j+1));continue;}
        const cj = 0.5 * (r.xs[j] + r.xs[j + 1]);
        const cj1 = 0.5 * (r.xs[j + 1] + r.xs[j + 2]);
        const xf = r.xs[j + 1];
        for (let k = 0; k < 4; k++) {
          fl[k] = P[4 * j + k] + S[4 * j + k] * (xf - cj);
          fr[k] = P[4 * (j + 1) + k] + S[4 * (j + 1) + k] * (xf - cj1);
        }
        const Ac = acm[i];
        const A: AcousticMatrix = [0.5 * (Ac[3 * j] + Ac[3 * j + 3]), 0.5 * (Ac[3 * j + 1] + Ac[3 * j + 4]), 0.5 * (Ac[3 * j + 2] + Ac[3 * j + 5])];
        if (characteristic) {
          const sample = (k: number, xc: number, offset: number): V4 =>
            [0, 1, 2, 3].map(q => r.U[4 * k + q] + S[4 * k + q] * (xf + offset - xc)) as V4;
          // Не линеаризуем на настоящем скачке, не выделенном на сетке, или близко к
          // направленно-негладкому нулю: там используем проверенный консервативный поток.
          const a = sample(j, cj, 0), b = sample(j + 1, cj1, 0);
          const jump = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2], a[3] - b[3]);
          const scale = Math.max(Math.hypot(a[0], a[1], a[2], a[3]), Math.hypot(b[0], b[1], b[2], b[3]));
          const minF = Math.min(Math.hypot(a[0], a[1]), Math.hypot(b[0], b[1]));
          const w = jump <= 0.2 * scale && (minF > 1e-14 || jump === 0)
            ? traceFace(A, dt / 2, dx => sample(j, cj, dx), dx => sample(j + 1, cj1, dx),
                xf - r.xs[j], r.xs[j + 2] - xf,
                q => { const C: AcousticMatrix = [0, 0, 0]; acoustic(q[0], q[1], C, 0); return C; })
            : null;
          if (w) {
            flux.set(exactFlux(w), 4 * (j + 1));
            characteristicFaces++;
            continue;
          }
          fallbackFaces++;
        }
        numFlux(fl, 0, fr, 0, flux, 4 * (j + 1), ...A);
      }
      // левая стенка
      if (i === 0) {
        const c0 = 0.5 * (r.xs[0] + r.xs[1]);
        for (let k = 0; k < 4; k++) fr[k] = P[k] + S[k] * (0 - c0);
        if(window?.leftCut){
          flux.set(leftFlux!,0);
          const w=window.leftWaves[0]?.left??window.leftCut,f=exactFlux(w);
          work+=dt*(d*f[2]+hs*f[3]);
        }else{
          const g:V4=[fr[0],fr[1],2*d-fr[2],2*hs-fr[3]];
          numFlux(g,0,fr,0,flux,0,acm[i][0],acm[i][1],acm[i][2]);
          work+=dt*(d*flux[2]+hs*flux[3]);
        }
      } else {
        const f = fronts[i - 1];
        const ff = exactFlux(f.wp);
        for (let k = 0; k < 4; k++) flux[k] = ff[k] - f.G * f.wp[k];
      }
      // правая стенка
      if (i === regions.length - 1) {
        if (na >= n && window?.rightCut){
          flux.set(rightFlux!,4*n);
        } else if (na >= n) {
          // свободный выход: поток по среднему в последнем объёме (экстраполяция наклона здесь неустойчива)
          for (let k = 0; k < 4; k++) fl[k] = P[4 * (n - 1) + k];
          const ff = exactFlux(fl as unknown as V4);
          for (let k = 0; k < 4; k++) flux[4 * n + k] = ff[k];
          // ушедшее через правый край (для балансов): ∫(p − p0) и энергия (мощность −T·v)
          outKin += dt * ff[0];
          outKin3 += dt * ff[1];
          outEnergy += dt * (ff[2] * fl[2] + ff[3] * fl[3]);
        }
      } else {
        const f = fronts[i];
        const ff = exactFlux(f.wm);
        for (let k = 0; k < 4; k++) flux[4 * n + k] = ff[k] - f.G * f.wm[k];
      }
      // новые длины: стенки-фронты сдвигаются
      const a1 = i === 0 ? nextXMin : fronts[i - 1].x + dt * fronts[i - 1].G;
      const b1 = i === regions.length - 1 ? nextXMax : fronts[i].x + dt * fronts[i].G;
      const movedFaces=new Map<number,number>();
      for(const w of recovered[i]??[]){
        if('patch' in w && w.patch.startAtEnd!==undefined && w.patch.endAtEnd!==undefined){
          movedFaces.set(w.first,w.patch.startAtEnd);
          movedFaces.set(w.last+1,w.patch.endAtEnd);
        }
      }
      const upto = i === regions.length - 1 && na < n ? na : n;
      for (let j = 0; j < upto; j++) {
        if(masks[i][j]){
          topologyChecks.skippedCellUpdates++;
          topologyChecks.maxConservationResidual=Math.max(topologyChecks.maxConservationResidual,
            dt*Math.hypot(...[0,1,2,3].map(k=>flux[4*(j+1)+k]-flux[4*j+k])));
          continue;
        }
        const patch=projected[i]?.[j];
        if(patch) {
          const offset=4*(j-patch.first);
          r.U.set(patch.means.subarray(offset,offset+4),4*j);
          continue;
        }
        const lo = r.xs[j + 1] - r.xs[j];
        const xa = j === 0 ? a1 : movedFaces.get(j)??r.xs[j];
        const xb = j === n - 1 ? b1 : movedFaces.get(j+1)??r.xs[j + 1];
        const ln = xb - xa;
        for (let k = 0; k < 4; k++) r.U[4 * j + k] = (lo * r.U[4 * j + k] - dt * (flux[4 * (j + 1) + k] - flux[4 * j + k])) / ln;
      }
      for(const [j,x] of movedFaces)r.xs[j]=x;
      r.xs[0] = a1;
      r.xs[n] = b1;
    }
    // узкие области: содержимое меняется потоками через стенки (как у объёма)
    for (let i = 0; i < regions.length; i++) {
      const r = regions[i];
      if (!r.passive) continue;
      let fl: V4;
      if (i === 0) {
        if(window?.leftCut){
          r.wl=[...exteriorTrace(window,t,'left')!];fl=leftFlux!;
          const w=window.leftWaves[0]?.left??window.leftCut,f=exactFlux(w);
          work+=dt*(d*f[2]+hs*f[3]);
        }else{
          r.wl=boundaryState(r.wl,d,hs);fl=exactFlux(r.wl);
          work+=dt*(d*fl[2]+hs*fl[3]);
        }
      } else {
        const f = fronts[i - 1];
        const ff = exactFlux(f.wp);
        fl = ff.map((v, k) => v - f.G * f.wp[k]) as V4;
      }
      let fr: V4;
      if (i === regions.length - 1) fr = rightFlux??exactFlux(r.wr);
      else {
        const f = fronts[i];
        const ff = exactFlux(f.wm);
        fr = ff.map((v, k) => v - f.G * f.wm[k]) as V4;
      }
      for (let k = 0; k < 4; k++) r.Q[k] += dt * (fl[k] - fr[k]);
    }
    // диссипация на выделенных ударных волнах (2.45)
    for (const f of fronts) {
      const [ahead, behind] = f.G > 0 ? [f.wp, f.wm] : [f.wm, f.wp];
      const tA = [0, 0];
      const tB = [0, 0];
      Tq(ahead[0], ahead[1], tA, 0);
      Tq(behind[0], behind[1], tB, 0);
      const pw = (T: number[], w: V4) => T[0] * w[2] + T[1] * w[3];
      const sg = f.G > 0 ? 1 : -1;
      const dd=dt*(sg*(pw(tA,ahead)-pw(tB,behind))+Math.abs(f.G)*(E(ahead)-E(behind)));
      shockDiss+=dd;numericDissipation+=dd;
    }
    for (const f of fronts) f.x += dt * f.G;
    if(moving&&oldWindow){
      const endWindow={...oldWindow,start:nextXMin,end:nextXMax};
      xMin=nextXMin;xMax=nextXMax;window=endWindow;
      if(dt>1e-15){
        acceptedWindows.push({component:component?.slabs[0].component,t0:t,t1:t+dt,window:oldWindow,endWindow,gaps:flatGaps.map(g=>({start:g.start,end:g.end,state:g.state})),recovered:recoveredHistory.length?recoveredHistory:undefined});
        // Discrete geometric conservation law, including when both cuts move.
        const swept=(mr?.speed??0)-(ml?.speed??0);
        movingChecks.maxGCLResidual=Math.max(movingChecks.maxGCLResidual,
          Math.abs((endWindow.end-endWindow.start)-(oldWindow.end-oldWindow.start)-dt*swept));
      }
      windowChecks.maxWidth=Math.max(windowChecks.maxWidth,xMax-xMin);
    }
    // пассивные области между фронтами получают состояния с фронтов
    for (let i = 0; i < regions.length; i++) {
      const r = regions[i];
      if (!r.passive) continue;
      if (i > 0) r.wl = [...fronts[i - 1].wp];
      if (i < fronts.length) r.wr = [...fronts[i].wm];
    }
    // фронты не должны перескочить друг друга из-за округления
    for (let i = 0; i + 1 < fronts.length; i++) if (fronts[i + 1].x < fronts[i].x) fronts[i + 1].x = fronts[i].x;
    if (fronts.length && fronts[0].x < xMin) fronts[0].x = xMin;
    ub += d * dt;
    ub3 += hs * dt;
    t += dt;
    const activeCells=regions.reduce((sum,r)=>sum+(r.passive?0:r.n),0);
    meshStorage.peakCells=Math.max(meshStorage.peakCells,activeCells);
    meshStorage.peakBytes=Math.max(meshStorage.peakBytes,regions.reduce((v,r)=>v+r.xs.byteLength+r.U.byteLength,0));
    meshStorage.cellSteps+=activeCells;meshStorage.steps++;
    const numericCells=activeCells-flatGaps.reduce((s,g)=>s+g.last-g.first+1,0)-recoveredCount;
    windowChecks.cellUpdates+=numericCells;windowChecks.peakCells=Math.max(windowChecks.peakCells,numericCells);
    if(local && window){
      const check=(r:Region,right:boolean,w:V4)=>{
        const q=endValue(r,right);
        window.maxCutDeviation=Math.max(window.maxCutDeviation??0,Math.hypot(...q.map((v,k)=>v-w[k])));
      };
      if(window.leftCut)check(regions[0],false,exteriorTrace(window,t,'left')!);
      if(window.rightCut)check(regions.at(-1)!,true,exteriorTrace(window,t,'right')!);
    }
    steps++;
    for (const f of fronts) trackSeg(f);
    advanceWindow();
    if(!failure)handleEventsAt();
    detectBirth();
    if(tryRecover())break;
    if (t >= tFrame - 1e-12 && nextFrame < nF) {
      snapshot();
      nextFrame++;
      if (nextFrame % 10 === 0) onProgress?.(t / tEnd);
    }
    if(!failure && t<tEnd-1e-13)retainMeans();
  }
  for(const r of retained.keys())restoreMeans(r);
  if (steps >= maxSteps && t < tEnd - 1e-13) {
    if (characteristic) stopAt('limit', `Достигнут предел числа шагов (${maxSteps})`, 0);
    else warnings.push(`Достигнут предел числа шагов (${maxSteps}).`);
  }
  for (const f of fronts) closeSeg(f);
  for(const w of externalWaves)if(w.kind==='shock'&&t>w.born){
    const begin=restart?Math.max(w.born,numericalStart):w.born;
    segments.push({x0:analyticPosition(w,w.lo,begin),t0:begin,x1:analyticPosition(w,w.lo,t),t1:t,fam:w.fam,kind:'shock',
      strength:Math.hypot(w.left[0]-w.right[0],w.left[1]-w.right[1])});
  }
  if (failure) {
    // Не создавать фиктивные кадры после неразрешённого события.
    if (frames.at(-1)!.t >= t - 1e-13) frames.pop();
    snapshot();
  } else while (frames.length < nF) snapshot();

  // балансы по последнему кадру
  let kin = 0;
  let kin3 = 0;
  let en = 0;
  regions.forEach((r, i) => {
    const a = leftWall(i);
    const b = rightWall(i);
    if (r.passive) {
      kin += r.Q[0] - p0 * (b - a);
      kin3 += r.Q[1] - s0 * (b - a);
      if (b > a) {
        const w = r.Q.map((q) => q / (b - a));
        en += (energy1d(mat, [w[0], 0, w[1]]) - W0 + 0.5 * (w[2] ** 2 + w[3] ** 2)) * (b - a);
      }
      return;
    }
    for (let j = 0; j < r.n; j++) {
      const len = r.xs[j + 1] - r.xs[j];
      const o = 4 * j;
      kin += (r.U[o] - p0) * len;
      kin3 += (r.U[o + 1] - s0) * len;
      en += (energy1d(mat, [r.U[o], 0, r.U[o + 1]]) - W0 + 0.5 * (r.U[o + 2] ** 2 + r.U[o + 3] ** 2)) * len;
    }
  });
  if(component?.save && window)component.save({regions,fronts,window,outKin,outKin3,outEnergy});
  const componentBalance=component?{kin,kin3,energy:en,outKin,outKin3,outEnergy,numericDissipation,captures}:undefined;
  if(local && window && steps>0){
    const e=exteriorIntegrals(window,U0,mat,t,L);
    kin+=e.kin;kin3+=e.kin3;en+=e.energy;shockDiss+=e.dissipation;
  }
  if (analytic && steps===0 && t===numericalStart) {
    const b=analyticBalances(analytic,mat,t,L,semiProfileAt(analytic,t));
    kin=b.kinematicError-ub; kin3=b.shearKinematicError-ub3; en=b.energyGain;
  }
  if(persistent) for(const track of persistent.active) {
    track.life.reason=failure?'solver-stop':Math.abs(track.life.end-tEnd)<1e-12?'horizon':'window-end';
  }
  void merges;
  return {
    frames,
    segments,
    steps,
    events,
    maxFronts,
    untracked,
    warnings,
    failure,
    kinematicError: kin + ub + outKin,
    shearKinematicError: kin3 + ub3 + outKin3,
    work,
    energyGain: en + outEnergy,
    shockDissipation: shockDiss,
    tEnd: t,
    xView: L,
    cellsPerL: N / width,
    N,
    log,
    smoothMethod: characteristic ? 'characteristics' : 'fv',
    characteristicFaces,
    fallbackFaces,
    initialAnalyticUntil,
    analytic: analytic?.diagnostics,
    meshless: patch?.checks,
    interactionWindow: window,
    meshStorage:prob.semianalytic?meshStorage:undefined,
    waveLifetimes:persistent?.lives,
    recoveryChecks:recoverFans?recoveryChecks:undefined,
    topologyChecks:topology?topologyChecks:undefined,
    movingChecks:moving?{...movingChecks,minSpeed:Number.isFinite(movingChecks.minSpeed)?movingChecks.minSpeed:0}:undefined,
    ...(restart?{joinedGrid:{time:numericalStart,components:restart.prefix.componentClocks!.length,residual:restart.residual},
      componentClocks:restart.prefix.componentClocks,componentWindows:restart.prefix.componentWindows}:{}),
    dynamicWindows: moving?(restart?[...restart.prefix.dynamicWindows!,...acceptedWindows]:acceptedWindows):schedule.length ? schedule.slice(0,slabIndex+1).filter(s=>s.t0<(windowChecks.recovery?.time??t)).map(s=>({...s,t1:Math.min(windowChecks.recovery?.time??t,s.t1)})) : undefined,
    windowChecks: prob.semianalytic ? windowChecks : undefined,
    componentBalance,
    birthChecks: prob.semianalytic ? birthChecks : undefined,
    frontChecks: characteristic ? { ...frontChecks, minDissipationMargin: frontChecks.fits ? frontChecks.minDissipationMargin : 0 } : undefined,
  };
}

/** Квадратный корень C = (A + √det A·I)/√(tr A + 2√det A) симметричной положительно определённой A = [a, b; b, d]. */
export function sqrtSym(a: number, b: number, d: number): [number, number, number] {
  const sq = Math.sqrt(Math.max(a * d - b * b, 1e-300));
  const tt = Math.sqrt(a + d + 2 * sq);
  return [(a + sq) / tt, b / tt, (d + sq) / tt];
}

/**
 * Граничное состояние по линейной акустике: на характеристиках, приходящих к границе x = 0
 * (скорость −C), сохраняется v + C·F, поэтому при скорости границы (d, h)
 *   F_b = F − C⁻¹ (v_b − v),  v_b = (d, h).
 * A = [a11, a12, a22] — акустическая матрица в состоянии w = (p, s, v1, v3).
 */
export function linearBoundaryState(A: [number, number, number], w: [number, number, number, number], d: number, h = 0): [number, number, number, number] {
  const [c11, c12, c22] = sqrtSym(A[0], A[1], A[2]);
  const cdet = c11 * c22 - c12 * c12;
  const dv0 = d - w[2];
  const dv1 = h - w[3];
  return [w[0] - (c22 * dv0 - c12 * dv1) / cdet, w[1] - (-c12 * dv0 + c11 * dv1) / cdet, d, h];
}

/** Состояние в точке x кадра (линейная интерполяция по узлам; на фронте — справа, если right). */
export function hybridStateAt(fr: HybridFrame, F0: Vec3, x: number, right = false): State {
  const xs = fr.xs;
  const n = xs.length;
  let lo = 0;
  let hi = n - 1;
  if (x <= xs[0]) return node(fr, F0, 0);
  if (x >= xs[n - 1]) return node(fr, F0, n - 1);
  // первый узел с xs > x (или ≥ x для правой стороны)
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (right ? xs[mid] <= x : xs[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  const j = Math.max(1, lo);
  const xa = xs[j - 1];
  const xb = xs[j];
  const u = xb > xa ? (x - xa) / (xb - xa) : right ? 1 : 0;
  const A = node(fr, F0, j - 1);
  const B = node(fr, F0, j);
  return {
    F: [A.F[0] + u * (B.F[0] - A.F[0]), A.F[1] + u * (B.F[1] - A.F[1])],
    v: [A.v[0] + u * (B.v[0] - A.v[0]), A.v[1] + u * (B.v[1] - A.v[1])],
  };
}

function node(fr: HybridFrame, F0: Vec3, k: number): State {
  const W = fr.W;
  return { F: [F0[0] + W[4 * k], F0[2] + W[4 * k + 1]], v: [W[4 * k + 2], W[4 * k + 3]] };
}
