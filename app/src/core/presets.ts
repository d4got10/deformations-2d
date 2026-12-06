/**
 * Материалы и расчётные случаи главы 2 диссертации.
 * Модули — в 10^3 МПа.
 */
import type { Material } from './material.ts';
import type { Vec3 } from './material1d.ts';

/** Материал 1 (стр. 106): ν < 0, α + β < ν. */
export const MATERIAL_1: Material = { lambda: 38.7, mu: 34.8, nu: -4.8, alpha: -2.3, beta: -3.3 };

/** Материал 2 (стр. 109): ν > 0, α + β < ν. */
export const MATERIAL_2: Material = { lambda: 4.8, mu: 4.7, nu: 2.1, alpha: 1.2, beta: -0.3 };

// ---------------------------------------------------------------------------
// Глава 2: удар по границе (одномерные автомодельные задачи)
// ---------------------------------------------------------------------------


export interface ImpactPreset {
  material: Material;
  F0: Vec3;
  bc: { type: 'velocity'; d: number } | { type: 'strain'; F: Vec3 };
  note: string;
}

export const IMPACT_PRESETS: Record<string, ImpactPreset> = {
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
} as const;

/** Проверенная демонстрация локального взаимодействия двух непрерывных вееров. */
export const RESEARCH_DEMO = {
  materialName: 'Материал 2 — демонстрационный (p0 = s0 = 0)',
  pulseName: 'Демонстрация метода: встреча двух непрерывных вееров',
  material: MATERIAL_2,
  F0: [0,0,0] as Vec3,
  pulses: [{ start: 0, duration: 0.08, d: 0.002, h: 0.002 }],
  tEnd: 0.19,
  cellsPerL: 400,
  fanStep: 2.5e-4,
  /** Только начальное окно визуализации, не граница расчётной области. */
  viewDepth: 0.235,
};

/** Проверенная демонстрация появления и исчезновения постоянного промежутка. */
export const TOPOLOGY_DEMO = {
  ...RESEARCH_DEMO,
  pulseName: 'Демонстрация метода: разделение и слияние областей',
  pulses: [...RESEARCH_DEMO.pulses, {start:.185,duration:.004,d:.001,h:0}],
  tEnd:.21,
};

/** Проверенный случай восстановления регулярной квазипродольной простой
 * волны после взаимодействия разрыва с веером. */
export const FAN_RECOVERY_DEMO = {
  ...RESEARCH_DEMO,
  materialName:'Материал 2 (ν > 0), как в §2.3',
  pulseName:'Демонстрация метода: восстановление простой волны',
  F0:[-.005,0,.001] as Vec3,
  pulses:[{start:0,duration:.08,d:.002,h:0}],
  tEnd:.24,
  cellsPerL:800,
  viewDepth:.29,
};

/** Long two-pulse case with an admissible subcell slow fan/shock. */
export const SLOW_COMPOUND_DEMO = {
  ...TOPOLOGY_DEMO,
  pulseName: 'Два импульса — перестройка медленного фронта',
  tEnd: 2,
  viewDepth: 2.5,
};

export const CONTINUATION_DEMO = {
  ...FAN_RECOVERY_DEMO,
  pulseName: 'Продолжение восстановленной простой волны',
  tEnd: 0.28,
  viewDepth: 0.32,
};

export const ADAPTIVE_BLOCKS_DEMO = {
  ...CONTINUATION_DEMO,
  pulseName: 'Подвижные границы восстановленной волны',
  tEnd: .35,
  viewDepth: .34,
};
