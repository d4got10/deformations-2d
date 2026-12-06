import { expect, it } from 'vitest';
import { solveHybrid } from '../src/core/hybrid.ts';
import { normalize } from '../src/core/material.ts';
import { MATERIAL_2 } from '../src/core/presets.ts';

it('слабый быстрый скачок у веера переживает второй короткий импульс', () => {
  // В старой версии этот вариант отчёта останавливался при t ≈ 0.24896.
  const result = solveHybrid({
    semianalytic: true, interactionMode: 'characteristic', smoothMethod: 'characteristics',
    material: normalize(MATERIAL_2), F0: [0, 0, 0], length: 2.5, tEnd: 0.3, frames: 61, cellsPerL: 400,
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
