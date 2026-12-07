/**
 * Нестационарный численный решатель одномерной задачи (глава 2 без предположения автомодельности):
 * серия нормальных и касательных воздействий по границе x1 = 0 предварительно деформированного полупространства.
 *
 * Безразмерные переменные: x̂ = x1/L, t̂ = c1 t/L, F = (p, g, s) = (u1,1, u2,1, u3,1), v̂ = v/c1,
 * T̂ = σ_i1/(λ+2μ). Система законов сохранения (ρ c1² = λ+2μ):
 *     ∂F/∂t̂ = ∂v̂/∂x̂,     ∂v̂/∂t̂ = ∂T̂(F)/∂x̂.
 * Схема: конечные объёмы, MUSCL (minmod) + поток Русанова, SSP-RK2. Граница x̂ = 0 — заданная скорость
 * v̂*(t̂) = (d(t̂), 0, h(t̂)) через зеркальные фиктивные ячейки (v_g = 2v* − v, F_g = F); справа —
 * свободный выход. Ударные волны схема выделяет сама (численная вязкость обеспечивает допустимость).
 */
import type { Material } from './material.ts';
import { type Vec3, energy1d } from './material1d.ts';

/** Импульс: скорость границы (d·c1, 0, h·c1) при t̂ ∈ [start, start + duration). */
export interface Pulse {
  start: number;
  duration: number;
  d: number;
  /** Касательная скорость v3/c1; отсутствующее значение эквивалентно нулю. */
  h?: number;
}

export interface SeriesProblem {
  /** Модули, нормированные на λ+2μ. */
  material: Material;
  F0: Vec3;
  pulses: Pulse[];
  /** Число ячеек на расчётном отрезке x̂ ∈ [0, length]. */
  N: number;
  /** Длина расчётного отрезка (по умолчанию 1). */
  length?: number;
  /** Конечное время t̂. */
  tEnd: number;
  /** Сколько кадров сохранить. */
  frames: number;
  cfl?: number;
}

export interface SeriesFrame {
  t: number;
  /** p, g, s, v1, v2, v3 по ячейкам: [k*N + i]. */
  U: Float32Array;
  /** Перемещение границы u1(0, t) (в единицах L). */
  ub: number;
  /** Касательное перемещение границы u3(0,t)/L. */
  ub3: number;
}

export interface SeriesResult {
  N: number;
  dx: number;
  frames: SeriesFrame[];
  /** Баланс: кинематика — ∫(F − F0)dx + ∫v* dt (должно быть ≈ 0, точно для схемы). */
  kinematicError: number;
  shearKinematicError: number;
  /** Энергия: работа границы, прирост энергии среды, численно рассеянная энергия. */
  work: number;
  energyGain: number;
  steps: number;
}

/** Суммарные нормальная и касательная скорости всех активных импульсов. */
export function boundaryMotion(pulses: Pulse[], t: number): [number, number] {
  let d = 0;
  let h = 0;
  for (const p of pulses) if (t >= p.start && t < p.start + p.duration) {
    d += p.d;
    h += p.h ?? 0;
  }
  return [d, h];
}

export function boundaryVelocity(pulses: Pulse[], t: number): number {
  return boundaryMotion(pulses, t)[0];
}

/** Напряжения T = (σ11, σ21, σ31) без выделения памяти (модель (1.9)). */
export function tractionInto(m: Material, p: number, g: number, s: number, out: Float64Array, o: number) {
  // как coeffs в material1d.ts: инварианты для F/M, иначе при |F| ~ 1e-100 получается 0/0
  const M = Math.max(Math.abs(p), Math.abs(g), Math.abs(s));
  if (!(M > 0)) {
    // ненапряжённое состояние: T(0) = 0 (потенциал однороден второй степени)
    out[o] = out[o + 1] = out[o + 2] = 0;
    return;
  }
  const P = p / M;
  const q = (g / M) ** 2 + (s / M) ** 2;
  const rs = Math.sqrt(P * P + q / 2);
  const phi = P / rs;
  const eta = (P * P * P + 0.75 * P * q) / (rs * rs * rs);
  const A = m.lambda * p - m.nu * M * rs + 3 * m.alpha * phi * p;
  const B = 2 * m.mu - m.nu * phi - m.alpha * phi * phi * phi - m.beta * eta;
  const C = (3 * m.beta) / rs; // C·M
  const k = (B + C * P) / 2;
  out[o] = A + B * p + C * M * (P * P + q / 4);
  out[o + 1] = k * g;
  out[o + 2] = k * s;
}

const minmod = (a: number, b: number) => (a * b <= 0 ? 0 : Math.abs(a) < Math.abs(b) ? a : b);

/** An alternative constitutive law in the same nondimensional conservation equations. */
export interface FluxLaw {
  tractionInto(p:number,g:number,s:number,out:Float64Array,offset:number):void;
  energy(F:Vec3):number;
  maxSpeed:number;
}
export interface VectorBoundaryOptions {
  velocity2?:(time:number)=>number;
  law?:FluxLaw;
}

/** A continuous boundary history, when supplied, is sampled at both SSP-RK2 stages.
 * Piecewise constant pulses retain their one-sided value up to each switch. */
export function simulate(prob: SeriesProblem, onProgress?: (fraction: number) => void,
  continuousMotion?: (t:number)=>[number,number], options:VectorBoundaryOptions={}): SeriesResult {
  const { material: m, F0, N, tEnd } = prob;
  const law = options.law;
  const stress = law?.tractionInto ?? ((p:number,g:number,s:number,out:Float64Array,o:number)=>tractionInto(m,p,g,s,out,o));
  const potential = law?.energy ?? ((F:Vec3)=>energy1d(m,F));
  if(law && !(Number.isFinite(law.maxSpeed) && law.maxSpeed>0))throw Error("Invalid wave speed bound");
  const cfl = prob.cfl ?? 0.4;
  const G = 2; // фиктивные ячейки с каждой стороны
  const M = N + 2 * G;
  const dx = (prob.length ?? 1) / N;
  const U = Array.from({ length: 6 }, () => new Float64Array(M));
  const U1 = Array.from({ length: 6 }, () => new Float64Array(M));
  const R = Array.from({ length: 6 }, () => new Float64Array(M));
  for (let i = 0; i < M; i++) for (let k = 0; k < 3; k++) U[k][i] = U1[k][i] = F0[k]; // U1 тоже: вне активной части он не обновляется
  const T = new Float64Array(6);
  const slope = Array.from({ length: 6 }, () => new Float64Array(M));
  const cf = new Float64Array(M);
  const flux = Array.from({ length: 6 }, () => new Float64Array(M + 1));
  const TL = new Float64Array(3);
  const TR = new Float64Array(3);
  const L = new Float64Array(6);
  const Rr = new Float64Array(6);
  let boundaryT1 = 0; // напряжения σ11 и σ31 на границе (из потока) — для работы
  let boundaryT2 = 0;
  let boundaryT3 = 0;
  // Активная часть отрезка: правее последней ячейки, отличной от начального состояния (с допуском
  // 1e-30), все ячейки равны F0 и их правая часть — тождественный ноль, поэтому их можно не считать.
  // Шаблон схемы за шаг (две стадии RK) расширяет возмущение не более чем на 4 ячейки — берём запас 8.
  // На длинном отрезке (расчёт «до затухания») это примерно вдвое сокращает работу.
  let Ne = N;
  let last = -1; // последняя возмущённая ячейка

  const fillGhosts = (W: Float64Array[], vstar: number, hstar: number, fstar: number) => {
    for (let j = 0; j < G; j++) {
      const src = G + j;
      const dst = G - 1 - j;
      for (let k = 0; k < 3; k++) W[k][dst] = W[k][src];
      W[3][dst] = 2 * vstar - W[3][src];
      W[4][dst] = 2*fstar - W[4][src];
      W[5][dst] = 2 * hstar - W[5][src];
      if (Ne === N) {
        const srcR = G + N - 1 - j;
        const dstR = G + N + j;
        for (let k = 0; k < 6; k++) W[k][dstR] = W[k][srcR];
      }
    }
  };

  /** Правая часть dU/dt; возвращает максимальную скорость. */
  const rhs = (W: Float64Array[], vstar: number, hstar: number, fstar: number): number => {
    fillGhosts(W, vstar, hstar, fstar);
    let amax = 0;
    const iEnd = Math.min(M, G + Ne + G);
    for (let i = 0; i < iEnd; i++) {
      // оценка скорости быстрых возмущений: √(∂σ11/∂p) с запасом
      if(law) cf[i]=law.maxSpeed;
      else {
        const h = 1e-7 * Math.max(Math.abs(W[0][i]), 1e-4);
        tractionInto(m, W[0][i] + h, W[1][i], W[2][i], T, 0);
        tractionInto(m, W[0][i] - h, W[1][i], W[2][i], T, 3);
        cf[i] = 1.1 * Math.sqrt(Math.max((T[0] - T[3]) / (2 * h), 1e-6));
      }
      if (i >= G && i < G + Ne) amax = Math.max(amax, cf[i]);
    }
    for (let k = 0; k < 6; k++)
      for (let i = 1; i < iEnd - 1; i++) slope[k][i] = minmod(W[k][i] - W[k][i - 1], W[k][i + 1] - W[k][i]);
    // интерфейсы i+1/2 между ячейками i и i+1, i = G−1 … G+N−1
    for (let i = G - 1; i < G + Ne; i++) {
      for (let k = 0; k < 6; k++) {
        L[k] = W[k][i] + 0.5 * slope[k][i];
        Rr[k] = W[k][i + 1] - 0.5 * slope[k][i + 1];
      }
      stress(L[0], L[1], L[2], TL, 0);
      stress(Rr[0], Rr[1], Rr[2], TR, 0);
      const a = Math.max(cf[i], cf[i + 1]);
      for (let k = 0; k < 3; k++) {
        flux[k][i] = 0.5 * (-L[3 + k] - Rr[3 + k]) - 0.5 * a * (Rr[k] - L[k]);
        flux[3 + k][i] = 0.5 * (-TL[k] - TR[k]) - 0.5 * a * (Rr[3 + k] - L[3 + k]);
      }
      if (i === G - 1) { boundaryT1 = -flux[3][i]; boundaryT2 = -flux[4][i]; boundaryT3 = -flux[5][i]; }
    }
    for (let k = 0; k < 6; k++) for (let i = G; i < G + Ne; i++) R[k][i] = -(flux[k][i] - flux[k][i - 1]) / dx;
    return amax;
  };

  const frames: SeriesFrame[] = [];
  const nF = Math.max(2, prob.frames);
  let nextFrame = 0;
  let t = 0;
  let ub = 0;
  let ub3 = 0;
  let work = 0;
  const W0 = potential(F0);
  const energy = (W: Float64Array[]) => {
    let e = 0;
    for (let i = G; i < G + N; i++) e += (potential([W[0][i], W[1][i], W[2][i]]) - W0 + 0.5 * (W[3][i] ** 2 + W[4][i] ** 2 + W[5][i] ** 2)) * dx;
    return e;
  };
  const snap = () => {
    const A = new Float32Array(6 * N);
    for (let k = 0; k < 6; k++) for (let i = 0; i < N; i++) A[k * N + i] = U[k][G + i];
    frames.push({ t, U: A, ub, ub3 });
  };
  const breakTimes = prob.pulses.flatMap((p) => [p.start, p.start + p.duration]).filter((x) => x > 0 && x < tEnd);
  let steps = 0;
  snap();
  nextFrame = 1;
  while (t < tEnd - 1e-12) {
    const [v0, h0] = continuousMotion?.(t) ?? boundaryMotion(prob.pulses, t + 1e-12);
    for (let i = Math.min(N - 1, last + 8); i > last; i--) {
      const j = G + i;
      if (Math.abs(U[0][j] - F0[0]) > 1e-30 || Math.abs(U[1][j] - F0[1]) > 1e-30 || Math.abs(U[2][j] - F0[2]) > 1e-30 || Math.abs(U[3][j]) > 1e-30 || Math.abs(U[4][j]) > 1e-30 || Math.abs(U[5][j]) > 1e-30) {
        last = i;
        break;
      }
    }
    Ne = Math.min(N, last + 1 + 8);
    const f0=options.velocity2?.(t+1e-12) ?? 0;
    const amax = rhs(U, v0, h0, f0);
    let dt = (cfl * dx) / amax;
    const tFrame = (nextFrame * tEnd) / (nF - 1);
    // не перешагивать моменты включения/выключения импульсов и кадры
    for (const b of [...breakTimes, tFrame, tEnd]) if (b > t + 1e-12 && t + dt > b) dt = b - t;
    // SSP-RK2 (граничная скорость постоянна на шаге)
    const power1 = -v0 * boundaryT1 - f0 * boundaryT2 - h0 * boundaryT3;
    for (let k = 0; k < 6; k++) for (let i = G; i < G + Ne; i++) U1[k][i] = U[k][i] + dt * R[k][i];
    const [v1,h1]=continuousMotion ? continuousMotion(t+dt) : [v0,h0];
    const f1=options.velocity2?.(Math.max(t,t+dt-1e-12)) ?? 0;
    rhs(U1, v1, h1, f1);
    const power2 = -v1 * boundaryT1 - f1 * boundaryT2 - h1 * boundaryT3;
    for (let k = 0; k < 6; k++) for (let i = G; i < G + Ne; i++) U[k][i] = 0.5 * (U[k][i] + U1[k][i] + dt * R[k][i]);
    work += dt * 0.5 * (power1 + power2); // −σ11·v1 − σ31·v3
    ub3 += dt * ((h0+h1)/2);
    ub += dt * ((v0+v1)/2);
    t += dt;
    steps++;
    if (t >= tFrame - 1e-12 && nextFrame < nF) {
      snap();
      nextFrame++;
      onProgress?.(t / tEnd);
    }
  }
  let kin = 0;
  let kin3 = 0;
  for (let i = G; i < G + N; i++) { kin += (U[0][i] - F0[0]) * dx; kin3 += (U[2][i] - F0[2]) * dx; }
  return {
    N,
    dx,
    frames,
    kinematicError: kin + ub,
    shearKinematicError: kin3 + ub3,
    work,
    energyGain: energy(U),
    steps,
  };
}

/** Значения в ячейке i кадра. */
export function cell(frame: SeriesFrame, N: number, i: number): { F: Vec3; v: Vec3 } {
  const U = frame.U;
  return { F: [U[i], U[N + i], U[2 * N + i]], v: [U[3 * N + i], U[4 * N + i], U[5 * N + i]] };
}
