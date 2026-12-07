/**
 * Воспроизводимый исследовательский набор. Запуск из app:
 * node scripts/semianalytic-study.ts [output-directory]
 */
import { mkdirSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalize } from '../src/core/material.ts';
import { MATERIAL_2,MATERIAL_1 } from '../src/core/presets.ts';
import { traction,type Vec3 } from '../src/core/material1d.ts';
import { solveHybrid,hybridStateAt,type HybridProblem,type HybridResult } from '../src/core/hybrid.ts';
import { trackFronts,stateAt } from '../src/core/fronts.ts';
import { simulate,cell,boundaryMotion,type Pulse } from '../src/core/fv1d.ts';
import { caseReport,serializeCase } from '../src/core/caseReport.ts';
import { planAnalytic } from '../src/core/semianalytic.ts';

const dir=process.argv[2]??'../docs/semianalytic-stages/results';
mkdirSync(dir,{recursive:true});
const mat=normalize(MATERIAL_2);
const common={material:mat,length:1.25,frames:61,cellsPerL:400,fanStep:2.5e-4};
const base:HybridProblem={...common,F0:[0,0,0],pulses:[0,.25,.5].map(start=>({start,duration:.08,d:.002})),tEnd:.92};
const shockFan:HybridProblem={...common,F0:[-.005,0,.001],pulses:[{start:0,duration:.08,d:.002}],tEnd:.24,semianalytic:true};
const fanFan:HybridProblem={...common,F0:[0,0,0],pulses:[{start:0,duration:.08,d:.002,h:.002}],tEnd:.19,semianalytic:true};
type W=[number,number,number,number];
const samples=(L:number,fn:(x:number)=>W)=>Array.from({length:2000},(_,i)=>fn((i+.5)*L/2000));
const hSample=(r:HybridResult,F0:Vec3)=>samples(r.xView,x=>{
  const q=hybridStateAt(r.frames.at(-1)!,F0,x);
  return [q.F[0],q.F[1],q.v[0],q.v[1]];
});
const error=(a:W[],b:W[],F0:Vec3)=>{
  let num=0,den=0;
  for(let i=0;i<a.length;i++){
    num+=Math.hypot(...a[i].map((v,k)=>v-b[i][k]));
    den+=Math.hypot(b[i][0]-F0[0],b[i][1]-F0[2],b[i][2],b[i][3]);
  }
  return num/Math.max(den,1e-30);
};
function timed<T>(fn:()=>T){const t=performance.now();const result=fn();return {result,ms:performance.now()-t};}
const compact=(r:HybridResult,ms:number)=>({
  ms,tEnd:r.tEnd,steps:r.steps,cells:r.N,events:r.events,maxFronts:r.maxFronts,
  kin:r.kinematicError,kin3:r.shearKinematicError,work:r.work,energyResidual:r.work-r.energyGain-r.shockDissipation,
  maxRH:r.frontChecks?.maxRHResidual,analyticUntil:r.analytic?.until,interaction:r.analytic?.interactionType,
  window:r.interactionWindow&&[r.interactionWindow.start,r.interactionWindow.end],cutDeviation:r.interactionWindow?.maxCutDeviation,
  externalWaves:(r.interactionWindow?.leftWaves.length??0)+(r.interactionWindow?.rightWaves.length??0),
  analyticInteractions:r.analytic?.interactions,reflections:r.analytic?.reflections,birthChecks:r.birthChecks,
  failure:r.failure?.reason??null,warnings:r.warnings,
});
const cx=Math.sqrt(-traction(mat,[-1,0,0])[0]);
const reference=samples(base.length!,x=>{
  const [d]=boundaryMotion(base.pulses,base.tEnd-x/cx);return [-d/cx,0,d,0];
});
const compare=[];
for(const name of ['semianalytic','characteristics','hybrid','fronts','fv'] as const){
  if(name==='fronts'){
    const {result:r,ms}=timed(()=>trackFronts({...base,xMax:base.length,untilQuiet:false,maxEvents:10000}));
    const sample=samples(base.length!,x=>{const q=stateAt(r.frames.at(-1)!,x);return [q.F[0],q.F[1],q.v[0],q.v[1]];});
    compare.push({method:name,ms,tEnd:r.tEnd,events:r.events,maxFronts:r.maxFronts,kin:r.kinematicError,
      kin3:r.shearKinematicError,energyResidual:r.work-r.energyGain-r.dissipation,error:error(sample,reference,base.F0),warnings:r.warnings});
  }else if(name==='fv'){
    const {result:r,ms}=timed(()=>simulate({...base,N:500}));
    const sample=samples(base.length!,x=>{const q=cell(r.frames.at(-1)!,r.N,Math.min(r.N-1,Math.floor(x/(base.length!/r.N))));return [q.F[0],q.F[2],q.v[0],q.v[2]];});
    compare.push({method:name,ms,tEnd:r.frames.at(-1)!.t,steps:r.steps,cells:r.N,kin:r.kinematicError,kin3:r.shearKinematicError,
      energyResidual:r.work-r.energyGain,error:error(sample,reference,base.F0)});
  }else{
    const {result:r,ms}=timed(()=>solveHybrid({...base,interactionMode:'fixed',smoothMethod:name==='hybrid'?'fv':'characteristics',semianalytic:name==='semianalytic'}));
    compare.push({method:name,...compact(r,ms),error:error(hSample(r,base.F0),reference,base.F0)});
  }
}
const convergence=[];
for(const [id,p] of [['shock-fan',shockFan],['fan-fan',fanFan]] as const){
  const runs=[];
  for(const density of [100,200,400,800]){
    const {result:r,ms}=timed(()=>solveHybrid({...p,interactionMode:'fixed',cellsPerL:density}));
    runs.push({density,r,ms});
  }
  const finest=runs.at(-1)!.r;
  const ref=hSample(finest,p.F0);
  const rows=runs.map(({density,r,ms})=>({density,...compact(r,ms),
    relativeL1ToFinest:r.failure||finest.failure?null:error(hSample(r,p.F0),ref,p.F0)}));
  const global=timed(()=>solveHybrid({...p,globalInteraction:true}));
  convergence.push({id,problem:p,rows,global400:compact(global.result,global.ms)});
}
const sweep=[];
for(const [materialName,material] of [['1',normalize(MATERIAL_1)],['2',mat]] as const){
  for(const F0 of [[0,0,0],[-.005,0,.001]] as Vec3[]){
    for(const [d,h] of [[.002,0],[.002,.002],[-.002,.001]]){
      const pulses:Pulse[]=[{start:0,duration:.08,d,h}];
      const p:HybridProblem={...common,material,F0,pulses,tEnd:.32,semianalytic:true};
      const plan=timed(()=>planAnalytic(p,p.length!));
      const a=plan.result.diagnostics;
      sweep.push({material:materialName,F0,pulses,tEnd:p.tEnd,until:a.until,reason:a.reason,type:a.interactionType??null,
        packets:a.launches,fans:a.fans,discontinuities:a.discontinuities,interactions:a.interactions,ms:plan.ms});
    }
  }
}
// Более длинный сложный случай — даже если не решён, сохраняем всю диагностику.
const long={...fanFan,tEnd:.5,cellsPerL:100,pulses:[{start:0,duration:.08,d:.002,h:.002},{start:.25,duration:.08,d:.002}]};
const difficult=timed(()=>solveHybrid({...long,interactionMode:'fixed'}));
writeFileSync(join(dir,'difficult-case-rerun.json'),serializeCase(caseReport({method:'semianalytic',problem:long,materialInput:MATERIAL_2},difficult.result,difficult.ms)));
const results={schema:'deformations/semianalytic-study-1',reference:'uniaxial retarded-boundary exact compression; 800 cells/L numerical reference for smooth interactions',
  comparisonProblem:base,compare,convergence,sweep,difficult:compact(difficult.result,difficult.ms)};
writeFileSync(join(dir,'study.json'),JSON.stringify(results,null,2)+'\n');
const exp=(v:number|undefined|null)=>v==null?'—':v.toExponential(3);
const out=['# Воспроизводимые результаты исследования','',
  'Запуск: `cd app && node scripts/semianalytic-study.ts`. Время — одно измерение в текущем окружении, зависит от JIT и нагрузки.','',
  '## Пять методов: независимый одноосный эталон','',
  '| Метод | Время, мс | Шаги | События | Отн. L1 | Кин. остаток | Энерг. остаток |','|---|---:|---:|---:|---:|---:|---:|',
];
for(const q of compare)out.push(`| ${q.method} | ${q.ms.toFixed(1)} | ${'steps' in q?q.steps:'—'} | ${'events' in q?q.events:'—'} | ${exp(q.error)} | ${exp(q.kin)} | ${exp(q.energyResidual)} |`);
for(const c of convergence){
  out.push('','## '+c.id,'','| Ячеек/L | Численных ячеек | Шаги | L1 к 800 | Энерг. остаток | Сбой |','|---:|---:|---:|---:|---:|---|');
  for(const q of c.rows)out.push(`| ${q.density} | ${q.cells} | ${q.steps} | ${exp(q.relativeL1ToFinest)} | ${exp(q.energyResidual)} | ${q.failure??'нет'} |`);
  out.push('',`Полный отрезок при 400 ячеек/L: ${c.global400.cells} ячеек, ${c.global400.steps} шагов. Эталон 800 — численный, не точный.`);
}
out.push('','## Поиск сложных структур','',`Классифицировано ${sweep.length} постановок. Полная выборка и параметры в study.json. Случай с длинным горизонтом: ${difficult.result.failure?.reason??'достигнут горизонт'}, файл difficult-case-rerun.json. Ни один незавершённый случай не считается точным решением.`);
writeFileSync(join(dir,'README.md'),out.join('\n')+'\n');
console.log(out.join('\n'));
