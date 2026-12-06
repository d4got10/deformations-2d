/** Стабильный формат обмена воспроизводимыми расчётными случаями. */
import type { HybridResult } from './hybrid.ts';
import type { FrontsResult } from './fronts.ts';
import type { SeriesResult } from './fv1d.ts';

export const CASE_REPORT_VERSION = 1;
export const SOLVER_REVISION = 'semianalytic-sonic-continuation-7';

export interface CaseInput {
  method: 'semianalytic' | 'characteristics' | 'fronts' | 'hybrid' | 'fv';
  /** Именно эти параметры были отправлены решателю, а не текущие значения в форме. */
  problem: object;
  match?: object | null;
  materialInput: object;
}

export function caseReport(input: CaseInput, result: HybridResult | FrontsResult | SeriesResult | null, ms: number, error?: string) {
  const { frames, ...diagnostics } = result ?? { frames: [] };
  return {
    schema: 'deformations-2d/case',
    version: CASE_REPORT_VERSION,
    solverRevision: SOLVER_REVISION,
    createdAt: new Date().toISOString(),
    units: { t: 'L/c1', x: 'L', v: 'c1', F: 'dimensionless', materialInput: '10^3 MPa', material: 'normalized' },
    input,
    elapsedMs: ms,
    error: error || null,
    diagnostics,
    lastFrame: frames.at(-1) ?? null,
  };
}

/** Typed arrays должны быть обычными массивами JSON, NaN/Infinity — явно помечены. */
export function serializeCase(report: ReturnType<typeof caseReport>): string {
  return JSON.stringify(report, (_key, value: unknown) => {
    if (ArrayBuffer.isView(value) && !(value instanceof DataView)) return Array.from(value as Float64Array);
    if (typeof value === 'number' && !Number.isFinite(value)) return String(value);
    return value;
  }, 2);
}
