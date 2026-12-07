/**
 * Характеристический поток: состояние в центре временного шага на грани
 * получается обратным трассированием четырёх характеристик, а не решением
 * задачи о распаде искусственного разрыва в каждом узле веера.
 *
 * w = (p, s, v1/c1, v3/c1), A = ∂T/∂F (в нормировке λ+2μ).
 * Для C = ±sqrt(λ_i(A)) и собственного вектора r_i:
 *       dx/dt = C,     r_i·(dv - C dF) = 0.
 * С замороженной в средней точке акустической матрицей это четыре линейных
 * соотношения; используем предиктор и один пересчёт A самосогласованно.
 * Поток f(w*) затем входит в консервативную схему с подвижными границами.
 */
export type CharState = [number, number, number, number];
export type AcousticMatrix = [number, number, number];

function modes(A: AcousticMatrix) {
  const [a, b, d] = A;
  const m = (a + d) / 2;
  const delta = Math.hypot((a - d) / 2, b);
  const slow = m - delta, fast = m + delta;
  if (!(slow > 0 && delta > 1e-8*Math.abs(m) && Number.isFinite(fast))) return null;
  const angle = 0.5 * Math.atan2(2 * b, a - d);
  const x = Math.cos(angle), y = Math.sin(angle);
  return [{ r: [x, y] as const, c: Math.sqrt(fast) }, { r: [-y, x] as const, c: Math.sqrt(slow) }];
}

/** sampleL/R(δx): реконструкция при t=t_n слева/справа от грани x. */
export function traceFace(
  A: AcousticMatrix,
  halfDt: number,
  sampleL: (offset: number) => CharState,
  sampleR: (offset: number) => CharState,
  leftWidth: number,
  rightWidth: number,
  acousticAt: (F: CharState) => AcousticMatrix,
): CharState | null {
  const trace = (matrix: AcousticMatrix): CharState | null => {
    const basis = modes(matrix);
    if (!basis) return null;
    const w: CharState = [0, 0, 0, 0];
    for (const { r: [rx, ry], c } of basis) {
      const dx = c * halfDt;
      // Не пересекать движущиеся стенки области и соседние ячейки.
      if (dx > Math.min(leftWidth, rightWidth) * (1 + 1e-12)) return null;
      const l = sampleL(-dx), r = sampleR(dx);
      const plus = rx * (l[2] - c * l[0]) + ry * (l[3] - c * l[1]);
      const minus = rx * (r[2] + c * r[0]) + ry * (r[3] + c * r[1]);
      const f = (minus - plus) / (2 * c);
      const v = (minus + plus) / 2;
      w[0] += rx * f; w[1] += ry * f;
      w[2] += rx * v; w[3] += ry * v;
    }
    return w.every(Number.isFinite) ? w : null;
  };
  const predictor = trace(A);
  if (!predictor) return null;
  // В свободном состоянии касательная матрица не определена однозначно.
  // Не выбирать фиктивное направление: вызывающий код использует устойчивый
  // консервативный поток, если возмущение проходит через эту особую область.
  if (Math.hypot(predictor[0], predictor[1]) < 1e-14) return null;
  return trace(acousticAt(predictor));
}
