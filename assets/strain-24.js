// Adapted from feature/semianalytic app/src/core/{newton,material1d,presets,impact}.ts. Strain boundary only.
/** Плотная линейная алгебра и демпфированный метод Ньютона для небольших систем. */

/** Решение A x = b методом Гаусса с выбором ведущего элемента. Возвращает null, если матрица вырождена. */
export function solveLinear(A            , b          )                  {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-300) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      if (f === 0) continue;
      for (let j = c; j <= n; j++) M[r][j] -= f * M[c][j];
    }
  }
  const x = new Array        (n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let j = r + 1; j < n; j++) s -= M[r][j] * x[j];
    x[r] = s / M[r][r];
  }
  return x.every(Number.isFinite) ? x : null;
}

export function norm(v          )         {
  return Math.sqrt(v.reduce((s, x) => s + x * x, 0));
}

/** Якобиан центральными разностями. */
export function jacobian(F                           , x          , scale          )             {
  const n = x.length;
  const J             = [];
  const cols             = [];
  for (let j = 0; j < n; j++) {
    const h = 1e-6 * scale[j];
    const xp = [...x];
    const xm = [...x];
    xp[j] += h;
    xm[j] -= h;
    const fp = F(xp);
    const fm = F(xm);
    cols.push(fp.map((v, i) => (v - fm[i]) / (2 * h)));
  }
  for (let i = 0; i < cols[0].length; i++) J.push(cols.map((c) => c[i]));
  return J;
}

                                                                            

                                                                          

/** Метод Ньютона с дроблением шага по норме невязки. */
export function newton(F                           , x0          , opt                = {})               {
  const tol = opt.tol ?? 1e-13;
  const maxIter = opt.maxIter ?? 60;
  const scale = opt.scale ?? x0.map((v) => Math.max(Math.abs(v), 1e-3));
  const ok = opt.admissible ?? (() => true);
  const safeF = (x          )                  => {
    if (!ok(x)) return null;
    try {
      const f = F(x);
      return f.every(Number.isFinite) ? f : null;
    } catch {
      return null;
    }
  };
  let x = [...x0];
  let f = safeF(x);
  if (!f) return { x, residual: Infinity, iterations: 0, converged: false };
  let r = norm(f);
  for (let it = 1; it <= maxIter; it++) {
    if (r < tol) return { x, residual: r, iterations: it - 1, converged: true };
    let J            ;
    try {
      J = jacobian((y) => safeF(y) ?? y.map(() => NaN), x, scale);
    } catch {
      return { x, residual: r, iterations: it, converged: false };
    }
    if (!J.every((row) => row.every(Number.isFinite))) return { x, residual: r, iterations: it, converged: false };
    const dx = solveLinear(J, f.map((v) => -v));
    if (!dx) return { x, residual: r, iterations: it, converged: false };
    let t = 1;
    let accepted = false;
    for (let k = 0; k < 30; k++) {
      const xn = x.map((v, i) => v + t * dx[i]);
      const fn = safeF(xn);
      if (fn) {
        const rn = norm(fn);
        if (rn < r * (1 - 1e-4 * t) || rn < tol) {
          x = xn;
          f = fn;
          r = rn;
          accepted = true;
          break;
        }
      }
      t *= 0.5;
    }
    if (!accepted) return { x, residual: r, iterations: it, converged: r < tol };
  }
  return { x, residual: r, iterations: maxIter, converged: r < tol };
}

/**
 * Модель Мясникова–Олейникова для одномерной деформации (глава 2):
 * перемещения зависят только от x1 и t, но все три компоненты ненулевые.
 * Состояние — вектор F = (p, g, s) = (u1,1, u2,1, u3,1).
 *
 * Тензор малых деформаций: e11 = p, e12 = g/2, e13 = s/2, остальные 0.
 * Напряжения — общая формула (1.10): σ = A·δ + B·e + C·e²,
 *   A = λJ1 − ν√J2 + 3αφJ1,  B = 2μ − νφ − αφ³ − βη,  C = 3β/√J2.
 */

/**
 * Коэффициенты закона (1.10). В ненапряжённом состоянии (J2 = 0) потенциал (1.9) не гладок
 * (однороден второй степени, «конус»), но непрерывен вместе с напряжениями: W(0) = 0, T(0) = 0 —
 * тогда возвращается null, и вызывающие функции дают нули. Жёсткость в нуле зависит от направления
 * (сжатие и растяжение — разные модули), её дают секущие (см. acousticAt в fronts.ts/hybrid.ts).
 */
function coeffs(m          , F      ) {
  const [p, g, s] = F;
  // Масштабирование: инварианты считаются для F/M (M = max|компоненты|), иначе при очень малых
  // деформациях (численные «предвестники» ~1e-100 перед фронтом в ненапряжённой среде) J3 и J2^{3/2}
  // уходят в машинный ноль и η = 0/0. Коэффициенты A, B однородны (A — первой степени, B — нулевой),
  // а C = 3β/√J2 входит только в произведения с квадратичными по F величинами: C·Q = (3β/r')·(Q/M).
  const M = Math.max(Math.abs(p), Math.abs(g), Math.abs(s));
  if (!(M > 0)) return null;
  const P = p / M;
  const q = (g / M) ** 2 + (s / M) ** 2;
  const J2s = P * P + q / 2;
  const rs = Math.sqrt(J2s);
  const phi = P / rs;
  const eta = (P * P * P + 0.75 * P * q) / (rs * rs * rs);
  const r = M * rs;
  return {
    A: m.lambda * p - m.nu * r + 3 * m.alpha * phi * p,
    B: 2 * m.mu - m.nu * phi - m.alpha * phi ** 3 - m.beta * eta,
    /** C·Q для квадратичной по F величины Q. */
    CQ: (Q        ) => ((3 * m.beta) / rs) * (Q / M),
    /** C·p (безразмерно). */
    Cp: (3 * m.beta * P) / rs,
    J1: p,
    r,
    M,
    P,
    q,
    rs,
  };
}

/** Все компоненты тензора напряжений. */
export function stress3(m          , F      )          {
  const [p, g, s] = F;
  const c = coeffs(m, F);
  if (!c) return { s11: 0, s12: 0, s13: 0, s22: 0, s33: 0, s23: 0 };
  const { A, B, CQ, Cp } = c;
  return {
    s11: A + B * p + CQ(p * p + (g * g + s * s) / 4),
    s12: (B * g) / 2 + (Cp * g) / 2,
    s13: (B * s) / 2 + (Cp * s) / 2,
    s22: A + CQ(g * g) / 4,
    s33: A + CQ(s * s) / 4,
    s23: CQ(g * s) / 4,
  };
}

/** Вектор напряжений на площадке x1 = const: T = (σ11, σ21, σ31) = ∂W/∂F. */
export function traction(m          , F      )       {
  const [p, g, s] = F;
  const c = coeffs(m, F);
  if (!c) return [0, 0, 0];
  const { A, B, CQ, Cp } = c;
  const k = (B + Cp) / 2;
  return [A + B * p + CQ(p * p + (g * g + s * s) / 4), k * g, k * s];
}

/**
 * Сдвиговая жёсткость Φ: (σ21, σ31) = Φ·(g, s). При одномерной деформации изотропной среды
 * касательное напряжение всегда коллинеарно сдвигу. Φ — квадрат скорости нейтральной волны
 * (волны поворота) в единицах c1², если модули нормированы на λ+2μ.
 */
export function shearStiffness(m          , F      )         {
  const c = coeffs(m, F);
  // в нуле сдвиговая жёсткость зависит от направления; берём предел вдоль чистого сдвига (p = 0)
  if (!c) return m.mu;
  return (c.B + c.Cp) / 2;
}

/** Упругий потенциал (1.9). */
export function energy1d(m          , F      )         {
  const c = coeffs(m, F);
  if (!c) return 0;
  // W однороден второй степени: W(F) = M²·W(F/M)
  const { M, P, q, rs } = c;
  const J2s = P * P + q / 2;
  const J3s = P * P * P + 0.75 * P * q;
  return M * M * (0.5 * m.lambda * P * P + m.mu * J2s - m.nu * P * rs + (m.alpha * P ** 3) / rs + (m.beta * J3s) / rs);
}

/**
 * Явные формулы (2.29) диссертации для σ11, σ21, σ31 при p < 0 (k = −1), θ = (g² + s²)/(2p²).
 * signFix = +1 — как напечатано (… + (ν + 3β/2)θ в σ21), −1 — как следует из (1.9) и (1.59).
 */
export function traction229(m          , F      , signFix         = 1)       {
  const [p, g, s] = F;
  const th = (g * g + s * s) / (2 * p * p);
  const d = Math.sqrt((1 + th) ** 3);
  const s11 = (m.lambda + 2 * m.mu + ((m.nu - m.alpha - m.beta) * (2 + 3 * th) + (m.nu - 1.5 * m.beta) * th * th) / d) * p;
  const k = m.mu + (0.5 * (m.nu + m.alpha - 2 * m.beta + (m.nu + signFix * 1.5 * m.beta) * th)) / d;
  return [s11, k * g, k * s];
}

/**
 * Материалы и расчётные случаи главы 2 диссертации.
 * Модули — в 10^3 МПа.
 */

/** Материал 1 (стр. 106): ν < 0, α + β < ν. */
export const MATERIAL_1           = { lambda: 38.7, mu: 34.8, nu: -4.8, alpha: -2.3, beta: -3.3 };

/** Материал 2 (стр. 109): ν > 0, α + β < ν. */
export const MATERIAL_2           = { lambda: 4.8, mu: 4.7, nu: 2.1, alpha: 1.2, beta: -0.3 };

// ---------------------------------------------------------------------------
// Глава 2: удар по границе (одномерные автомодельные задачи)
// ---------------------------------------------------------------------------

export const IMPACT_PRESETS                               = {
  '§2.3 нормальный удар, материал 1 (рис. 11)': {
    material: MATERIAL_1,
    F0: [-0.00005, 0, 0.001],
    bc: { type: 'velocity', d: 0.001 },
    note: 'Граница движется вглубь со скоростью v1* = c1·d*. Стр. 69–70.',
  },
  '§2.3 нормальный удар, материал 2 (рис. 13)': {
    material: MATERIAL_2,
    F0: [-0.005, 0, 0.001],
    bc: { type: 'velocity', d: 0.001 },
    note: 'p0 = −0.005 по тексту (стр. 72); подписи оси p на рис. 13 соответствуют −0.0005 — вероятно, опечатка рисунка.',
  },
  '§2.4.1 косой удар, материал 1 (рис. 16)': {
    material: MATERIAL_1,
    F0: [-0.00005, 0, 0.001],
    bc: { type: 'strain', F: [-0.01, 0.005, 0.005] },
    note: 'На границе заданы деформации p*, g*, s* (⇔ напряжения σ*_i1). Стр. 81–82.',
  },
  '§2.4.2 косой удар, материал 2 (рис. 18)': {
    material: MATERIAL_2,
    F0: [-0.006, 0, 0.001],
    bc: { type: 'strain', F: [-0.01, 0.006, 0.005] },
    note: 'Модули как напечатаны (β = −0.3). Структура волн совпадает с рис. 18, скорости — нет. Стр. 87–88.',
  },
  '§2.4.2, материал 2 с β = +0.3 (гипотеза)': {
    material: { ...MATERIAL_2, beta: 0.3 },
    F0: [-0.006, 0, 0.001],
    bc: { type: 'strain', F: [-0.01, 0.006, 0.005] },
    note: 'С β = +0.3 скорости волн совпадают с рис. 18 до ~0.001 — вероятно, автор считал с этим знаком.',
  },
};

/** Числа из текста/рисунков главы 2. */
export const DISSERTATION_CH2 = {
  fig11: { xi1: 1.0067, xi2: 0.5671 },
  fig13: { xi1: 1.08, xi2: 0.6799 },
  fig16text: { xi1: 1.0068, xi2: 0.5664, xi3: 0.5663 },
  fig16figure: { xi1: 1.0069, xi2: 0.5654, xi3: 0.5653 },
  fig18: { xi1: 1.0424, xi3: 0.6532, fanFront: 0.6526, fanBack: 0.6142 },
  /** Рис. 12д,е и 14д,е: диапазоны M1(d2), M2(d2) при d2 ∈ [0.001; 0.01], считано с осей. */
  fig12: { M1: [1.0066, 1.0069], M2: [0.564, 0.567] },
  fig14: { M1: [1.08004, 1.08008], M2: [0.679, 0.683] },
}         ;
/**
 * Глава 2. Одномерные автомодельные задачи об ударе по границе x1 = 0 предварительно
 * деформированного разномодульного полупространства x1 > 0.
 *
 * Всё зависит от ξ = x1/(c1 t). Состояние: F = (p, g, s) = (u1,1, u2,1, u3,1),
 * скорость v̂ = v/c1 = (d, f, h). Напряжения отнесены к λ+2μ, скорости волн — к c1.
 *
 * Волны (по убыванию скорости от фронта к границе):
 *  - квазипродольная (fast): меняет p и величину сдвига |τ|, направление сдвига сохраняет;
 *  - квазипоперечная (slow): то же, но несёт в основном сдвиг;
 *  - нейтральная (волна поворота): поворачивает вектор сдвига (g, s), сохраняя p и |τ|
 *    ([p] = 0, [g² + s²] = 0, стр. 79); скорость ξ² = Φ(p, |τ|).
 * Квазипродольная и квазипоперечная волны бывают ударными (условия (2.40)–(2.42):
 * [T] = ξ²[F], [v̂] = −ξ[F]) или простыми (центрированный веер: ξ² — собственное значение
 * акустического тензора, (2.35)). Тип выбирается по допустимости (условие Лакса), а не задаётся.
 *
 * Граничные условия:
 *  - 'velocity' (§2.3): граница движется со скоростью v* = c1·(d*, 0, h*) — при h*=0 нормальный удар;
 *  - 'strain'   (§2.4): на границе заданы деформации (p*, g*, s*) ⇔ напряжения σ*_i1 — косой удар.
 */

                                       

                                            

                                                                                                                    

                                                                                            

                                                                                                  

                                                                       

                                                          

                                                     

                                                                 

                                                                      

                                                                                             

                                                                                                     

// ---------- вспомогательные функции в плоскости поляризации ----------

                                                             

const to3 = (P       , X      )       => [X[0], X[1] * P.e[0], X[1] * P.e[1]];

function T2(P       , X      )       {
  const T = P.law(P.m, to3(P, X));
  return [T[0], T[1] * P.e[0] + T[2] * P.e[1]];
}

/** Акустическая матрица ∂T/∂X (2×2) и её собственные пары: [медленная, быстрая]. */
function eig(P       , X      )                                   {
  const H             = [
    [0, 0],
    [0, 0],
  ];
  for (let j = 0; j < 2; j++) {
    const h = 1e-7 * Math.max(Math.abs(X[j]), 1e-3);
    const xp = [...X]        ;
    const xm = [...X]        ;
    xp[j] += h;
    xm[j] -= h;
    const tp = T2(P, xp);
    const tm = T2(P, xm);
    for (let i = 0; i < 2; i++) H[i][j] = (tp[i] - tm[i]) / (2 * h);
  }
  const a = H[0][0];
  const d = H[1][1];
  const b = 0.5 * (H[0][1] + H[1][0]);
  const tr = (a + d) / 2;
  const disc = Math.sqrt(((a - d) / 2) ** 2 + b * b);
  const l1 = tr - disc;
  const l2 = tr + disc;
  const vecFor = (l        )       => {
    const v       = Math.abs(b) > 1e-14 ? [b, l - a] : Math.abs(l - a) < Math.abs(l - d) ? [1, 0] : [0, 1];
    const n = Math.hypot(v[0], v[1]);
    return [v[0] / n, v[1] / n];
  };
  return { lam: [l1, l2], vec: [vecFor(l1), vecFor(l2)] };
}

const famIdx = (f        ) => (f === 'slow' ? 0 : 1);
export const speed = (lam        ) => Math.sqrt(Math.max(lam, 0));

/**
 * Простая волна: интегральная кривая семейства fam от состояния впереди Xa в направлении
 * убывания собственного значения (к границе ξ уменьшается), длина дуги σ ≥ 0.
 */
function fan(P       , Xa      , fam        , sigma        , n = 160)                                                                    {
  const k = famIdx(fam);
  const e0 = eig(P, Xa);
  let dir = e0.vec[k];
  // направление, в котором λ убывает
  const h = 1e-6;
  const lp = eig(P, [Xa[0] + h * dir[0], Xa[1] + h * dir[1]]).lam[k];
  if (lp > e0.lam[k]) dir = [-dir[0], -dir[1]];
  const field = (X      , prev      )                           => {
    const E = eig(P, X);
    let r = E.vec[k];
    if (r[0] * prev[0] + r[1] * prev[1] < 0) r = [-r[0], -r[1]];
    return { dX: r, xi: speed(E.lam[k]) };
  };
  let X       = [...Xa];
  let dv       = [0, 0];
  const ds = sigma / n;
  const prof = [{ xi: speed(e0.lam[k]), X: [...X]        , dv: [0, 0]         }];
  for (let i = 0; i < n; i++) {
    const k1 = field(X, dir);
    const k2 = field([X[0] + 0.5 * ds * k1.dX[0], X[1] + 0.5 * ds * k1.dX[1]], k1.dX);
    const k3 = field([X[0] + 0.5 * ds * k2.dX[0], X[1] + 0.5 * ds * k2.dX[1]], k2.dX);
    const k4 = field([X[0] + ds * k3.dX[0], X[1] + ds * k3.dX[1]], k3.dX);
    const dX       = [
      (ds / 6) * (k1.dX[0] + 2 * k2.dX[0] + 2 * k3.dX[0] + k4.dX[0]),
      (ds / 6) * (k1.dX[1] + 2 * k2.dX[1] + 2 * k3.dX[1] + k4.dX[1]),
    ];
    // dv = −ξ dX (непрерывность скорости в веере)
    const xiAvg = (k1.xi + 2 * k2.xi + 2 * k3.xi + k4.xi) / 6;
    dv = [dv[0] - xiAvg * dX[0], dv[1] - xiAvg * dX[1]];
    X = [X[0] + dX[0], X[1] + dX[1]];
    dir = k4.dX;
    prof.push({ xi: speed(eig(P, X).lam[k]), X: [...X]        , dv: [...dv]         });
  }
  return { Xb: X, dv, prof };
}

// ---------- решение цепочки «квазипродольная + квазипоперечная» ----------

                                                     

function evalChain(P       , X0      , pattern        , x          ) {
  let i = 0;
  let Xa = X0;
  const res           = [];
  const states         = [X0];
  const dvs         = [];
  const waves                       = [];
  for (const [w, fam] of [
    [pattern[0], 'fast'],
    [pattern[1], 'slow'],
  ]                      ) {
    if (w === 'S') {
      const Xb       = [x[i], x[i + 1]];
      const xi = x[i + 2];
      i += 3;
      const Ta = T2(P, Xa);
      const Tb = T2(P, Xb);
      res.push(Ta[0] - Tb[0] - xi * xi * (Xa[0] - Xb[0]), Ta[1] - Tb[1] - xi * xi * (Xa[1] - Xb[1]));
      dvs.push([xi * (Xa[0] - Xb[0]), xi * (Xa[1] - Xb[1])]);
      waves.push({ fam, kind: 'shock', xiFront: xi, xiBack: xi });
      Xa = Xb;
    } else {
      const sigma = x[i];
      i += 1;
      if (!(sigma > 0)) throw new Error('fan: σ ≤ 0');
      const f = fan(P, Xa, fam, sigma);
      dvs.push(f.dv);
      waves.push({ fam, kind: 'fan', xiFront: f.prof[0].xi, xiBack: f.prof.at(-1) .xi, prof: f.prof });
      Xa = f.Xb;
    }
    states.push(Xa);
  }
  return { res, states, dvs, waves };
}

function solveChain(P       , X0      , end                                   , guess                                                                          , pattern        )                     {
  const x0           = [];
  const scale           = [];
  if (pattern[0] === 'S') x0.push(guess.X1[0], guess.X1[1], guess.xi1), scale.push(1e-3, 1e-3, 1);
  else x0.push(guess.s1), scale.push(1e-3);
  if (pattern[1] === 'S') x0.push(guess.X2[0], guess.X2[1], guess.xi2), scale.push(1e-3, 1e-3, 1);
  else x0.push(guess.s2), scale.push(1e-3);
  const F = (x          ) => {
    const c = evalChain(P, X0, pattern, x);
    const dvT       = [c.dvs[0][0] + c.dvs[1][0], c.dvs[0][1] + c.dvs[1][1]];
    return [...c.res, ...end(c.states[2], dvT)];
  };
  const r = newton(F, x0, { scale, tol: 1e-15, maxIter: 80 });
  // Веер интегрируется численно (RK4 + разностный акустический тензор), поэтому невязку
  // ниже ~1e-14 получить нельзя; 1e-11 соответствует относительной точности ~1e-8.
  if (!r.converged && !(r.residual < 1e-11)) return null;
  const c = evalChain(P, X0, pattern, r.x);
  return { pattern, x: r.x, residual: r.residual, X: c.states                      , dv: c.dvs                , waves: c.waves };
}

function admissible(P       , ch             )           {
  const issues           = [];
  ch.waves.forEach((w, i) => {
    const k = famIdx(w.fam);
    if (w.kind === 'shock') {
      const la = eig(P, ch.X[i]).lam[k];
      const lb = eig(P, ch.X[i + 1]).lam[k];
      const x2 = w.xiFront ** 2;
      if (!(la < x2 + 1e-12 && x2 < lb + 1e-12)) issues.push(`${w.fam}: Лакс нарушен`);
      if (!(w.xiFront > 0)) issues.push(`${w.fam}: ξ ≤ 0`);
    } else if (!(w.xiFront > w.xiBack)) issues.push(`${w.fam}: веер вырожден`);
  });
  if (!(ch.waves[0].xiBack >= ch.waves[1].xiFront - 1e-12)) issues.push('порядок волн нарушен');
  return issues;
}

// ---------- сборка полного решения ----------

const norm2 = (v      ) => Math.hypot(v[0], v[1]);

export function solveImpact(prob               , forcePattern         )                        {
  if (prob.bc.type !== 'strain') throw Error('Требуются деформации');
  const m = prob.material;
  const law = prob.stressLaw === 'printed229' ? (mm          , F      ) => traction229(mm, F, 1) : traction;
  const F0 = prob.F0;
  const tau0v       = [F0[1], F0[2]];
  const tau0 = norm2(tau0v);
  let eStar              = null;
  let tauStar = 0;
  if (prob.bc.type === 'strain') {
    const tv       = [prob.bc.F[1], prob.bc.F[2]];
    tauStar = norm2(tv);
    if (tauStar > 0) eStar = [tv[0] / tauStar, tv[1] / tauStar];
  }
  const e0       = tau0 > 0 ? [tau0v[0] / tau0, tau0v[1] / tau0] : (eStar ?? [0, 1]);
  const P        = { m, e: e0, law };
  const X0       = [F0[0], tau0];

  let end                              ;
  let target              = null;
  if (prob.bc.type === 'strain') {
    target = [prob.bc.F[0], tauStar];
    const t = target;
    end = (X2) => [X2[0] - t[0], X2[1] - t[1]];
  } else {
    // у границы v = v0 + Δv = (d, 0, h); в плоскости поляризации: (v_n, v_τ)
    const d = prob.bc.d;
    const v0 = prob.v0 ?? [0, 0, 0];
    const h = prob.bc.type === 'velocity' ? prob.bc.h ?? 0 : 0;
    const need       = [d - v0[0], h * e0[1] - (v0[1] * e0[0] + v0[2] * e0[1])];
    if (Math.abs(h * e0[0]) > 1e-12 || Math.abs(v0[1] * e0[1] - v0[2] * e0[0]) > 1e-12)
      throw new Error('Скорости среды впереди и границы должны лежать в плоскости предварительного сдвига');
    end = (_X2, dv) => [dv[0] - need[0], dv[1] - need[1]];
  }

  // Начальное приближение — линеаризация у X0
  const E0 = eig(P, X0);
  const rs = E0.vec[0];
  const rf = E0.vec[1];
  const xf = speed(E0.lam[1]);
  const xs = speed(E0.lam[0]);
  let A        ;
  let B        ;
  if (target) {
    const dX       = [target[0] - X0[0], target[1] - X0[1]];
    const det = rf[0] * rs[1] - rs[0] * rf[1];
    A = (dX[0] * rs[1] - rs[0] * dX[1]) / det;
    B = (rf[0] * dX[1] - dX[0] * rf[1]) / det;
  } else {
    // Δv = −ξf A rf − ξs B rs (правило Крамера)
    const d = (prob.bc                 ).d;
    const v0 = prob.v0 ?? [0, 0, 0];
    const h = prob.bc.type === 'velocity' ? prob.bc.h ?? 0 : 0;
    const need       = [d - v0[0], h * e0[1] - (v0[1] * e0[0] + v0[2] * e0[1])];
    const a11 = -xf * rf[0];
    const a12 = -xs * rs[0];
    const a21 = -xf * rf[1];
    const a22 = -xs * rs[1];
    const det = a11 * a22 - a12 * a21;
    A = (need[0] * a22 - a12 * need[1]) / det;
    B = (a11 * need[1] - need[0] * a21) / det;
  }
  const X1g       = [X0[0] + A * rf[0], X0[1] + A * rf[1]];
  const X2g       = target ?? [X1g[0] + B * rs[0], X1g[1] + B * rs[1]];
  const guess = { X1: X1g, X2: X2g, xi1: xf, xi2: xs, s1: Math.abs(A), s2: Math.abs(B) };

  const patterns = forcePattern ? [forcePattern] : ['SS', 'SR', 'RS', 'RR'];
  let best                                               = null;
  for (const pat of patterns) {
    let ch                     = null;
    try {
      ch = solveChain(P, X0, end, guess, pat);
    } catch {
      ch = null;
    }
    if (!ch) continue;
    const issues = admissible(P, ch);
    if (!best || (best.issues.length > 0 && issues.length === 0)) best = { ch, issues };
    if (issues.length === 0) break;
  }
  if (!best) return null;
  return assemble(prob, P, X0, eStar, best.ch, best.issues);
}

function assemble(prob               , P       , X0      , eStar             , ch             , issues          )                 {
  const m = P.m;
  const law = P.law;
  const zones         = [];
  const waves         = [];
  const warnings = issues.map((s) => `Решение неполностью допустимо: ${s}.`);
  const mk = (name        , F      , v      )       => ({ name, F, v, T: law(m, F) });
  const e0 = P.e;
  const to3e = (X      , e      )       => [X[0], X[1] * e[0], X[1] * e[1]];
  const dv3 = (dv      , e      )       => [dv[0], dv[1] * e[0], dv[1] * e[1]];
  const add = (a      , b      )       => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const romans = ['0', 'I', 'II', 'III', 'IV'];

  // Нужна ли нейтральная волна и где она стоит
  let rot                                       = 'none';
  let angle = 0;
  if (eStar && prob.bc.type === 'strain') {
    angle = Math.atan2(e0[0] * eStar[1] - e0[1] * eStar[0], e0[0] * eStar[0] + e0[1] * eStar[1]);
    if (Math.abs(angle) > 1e-12) {
      const xiA = speed(shearStiffness(m, to3e(ch.X[2], e0))); // у границы
      const xiB = speed(shearStiffness(m, to3e(ch.X[1], e0))); // между Σ1 и квазипоперечной
      const slowBack = ch.waves[1].xiBack;
      const slowFront = ch.waves[1].xiFront;
      if (xiA <= slowBack + 1e-12) rot = 'after-slow';
      else if (xiB >= slowFront - 1e-12 && xiB <= ch.waves[0].xiBack + 1e-12) rot = 'after-fast';
      else {
        rot = xiA - slowBack < slowFront - xiB ? 'after-slow' : 'after-fast';
        warnings.push('Нейтральная волна не укладывается между соседними волнами — порядок волн не согласован.');
      }
    }
  }

  let F       = prob.F0;
  let v       = prob.v0 ? [...prob.v0] : [0, 0, 0];
  let e = e0;
  zones.push(mk('0', F, v));
  const pushZone = () => zones.push(mk(romans[zones.length] ?? String(zones.length), F, v));
  const lawLam = (Pp       , X      , k       ) => eig(Pp, X).lam[k];

  const addRotation = (X      ) => {
    const Fa = F;
    const va = v;
    const xi = speed(shearStiffness(m, Fa));
    const Fb = to3e(X, eStar );
    const vb = add(va, [xi * (Fa[0] - Fb[0]), xi * (Fa[1] - Fb[1]), xi * (Fa[2] - Fb[2])]);
    F = Fb;
    v = vb;
    e = eStar ;
    waves.push({ kind: 'rotation', family: 'neutral', label: 'Σ3', xiFront: xi, xiBack: xi, dissipation: dissipation(m, law, mk('a', Fa, va), mk('b', Fb, vb), xi) });
    pushZone();
  };

  ch.waves.forEach((w, i) => {
    const Pe        = { ...P, e };
    const Fa = F;
    const va = v;
    if (w.kind === 'shock') {
      F = to3e(ch.X[i + 1], e);
      v = add(va, dv3(ch.dv[i], e));
      const k = famIdx(w.fam);
      const la = lawLam(Pe, ch.X[i], k         );
      const lb = lawLam(Pe, ch.X[i + 1], k         );
      waves.push({
        kind: 'shock',
        family: w.fam,
        label: w.fam === 'fast' ? 'Σ1' : 'Σ2',
        xiFront: w.xiFront,
        xiBack: w.xiBack,
        dissipation: dissipation(m, law, mk('a', Fa, va), mk('b', F, v), w.xiFront),
        // волна нулевой амплитуды (например, квазипоперечная при s = 0) условию не подлежит
        lax: { ahead: speed(la), behind: speed(lb), ok: (la < w.xiFront ** 2 + 1e-12 && w.xiFront ** 2 < lb + 1e-12) || Math.hypot(ch.X[i + 1][0] - ch.X[i][0], ch.X[i + 1][1] - ch.X[i][1]) < 1e-12 },
      });
    } else {
      const prof = w.prof .map((q) => ({ xi: q.xi, F: to3e(q.X, e), v: add(va, dv3(q.dv, e)) }));
      F = prof.at(-1) .F;
      v = prof.at(-1) .v;
      waves.push({ kind: 'fan', family: w.fam, label: 'простая волна', xiFront: w.xiFront, xiBack: w.xiBack, profile: prof, dissipation: 0 });
      // Невыпуклость: если скорость внутри веера не убывает монотонно, настоящее решение —
      // составная волна (веер + примыкающая ударная), а не веер по всей интегральной кривой.
      if (prof.some((q, j) => j > 0 && q.xi > prof[j - 1].xi + 1e-9))
        warnings.push(
          `Скорость внутри простой волны (${w.fam === 'fast' ? 'квазипродольной' : 'квазипоперечной'}) немонотонна — семейство невыпукло; точное решение здесь — составная волна «веер + ударная» (её строит метод фронтов на вкладке «Серия ударов»).`,
        );
    }
    pushZone();
    if (i === 0 && rot === 'after-fast') addRotation(ch.X[1]);
  });
  if (rot === 'after-slow') addRotation(ch.X[2]);

  for (const w of waves) if (w.kind === 'shock' && w.dissipation < -1e-13) warnings.push(`На ${w.label} нарушено термодинамическое условие (2.45): D = ${w.dissipation.toExponential(2)}.`);
  if (prob.bc.type === 'strain') {
    const Fb = zones.at(-1) .F;
    const err = Math.hypot(Fb[0] - prob.bc.F[0], Fb[1] - prob.bc.F[1], Fb[2] - prob.bc.F[2]);
    if (err > 1e-10) warnings.push(`Граничное условие выполнено с погрешностью ${err.toExponential(1)}.`);
  }
  return { problem: prob, zones, waves, pattern: ch.pattern, residual: ch.residual, warnings };
}

/** Диссипация на разрыве (2.45): D = [T·v̂] + ξ[W + ½|v̂|²], [·] = впереди − позади. */
function dissipation(m          , _law                                , a      , b      , xi        )         {
  const flux = (z      ) => z.T[0] * z.v[0] + z.T[1] * z.v[1] + z.T[2] * z.v[2];
  const E = (z      ) => energy1d(m, z.F) + 0.5 * (z.v[0] ** 2 + z.v[1] ** 2 + z.v[2] ** 2);
  return flux(a) - flux(b) + xi * (E(a) - E(b));
}
