// node scripts/difficult-case-study.ts [--baseline <checkout with the archived or stage-15 solver>]
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { solveHybrid, type HybridProblem, type HybridResult } from '../src/core/hybrid.ts';
import { caseReport, serializeCase, SOLVER_REVISION } from '../src/core/caseReport.ts';
import { simulate } from '../src/core/fv1d.ts';
import { riemannProblem, type State } from '../src/core/fronts.ts';
import { analyticAverage, certifiedRiemannWaves, type WaveState } from '../src/core/semianalytic.ts';

const dir = new URL('../../docs/semianalytic-stages/results/', import.meta.url);
const file = (name: string) => new URL(name, dir);
const archive = JSON.parse(readFileSync(file('difficult-case.json'), 'utf8'));
const problem: HybridProblem = archive.input.problem;
const historicalTime: number = archive.diagnostics.failure.t;
const save = (name: string, data: unknown) => {
  const json = JSON.stringify(data, (_key, v) =>
    ArrayBuffer.isView(v) ? Array.from(v as Float64Array) : v, 2) + '\n';
  writeFileSync(file(name), name.endsWith('.gz') ? gzipSync(json) : json);
};

function bracket(result: HybridResult, time: number) {
  // Preserve distinct time slices even when the event coincides with an output frame.
  return {
    before: result.frames.filter(f => f.t < time - 1e-12).at(-1),
    at: result.frames.find(f => Math.abs(f.t-time) <= 1e-12),
    after: result.frames.find(f => f.t > time + 1e-12),
  };
}

function describe(result: HybridResult) {
  const { tEnd, steps, untracked, frontChecks, work, energyGain, shockDissipation,
    kinematicError, shearKinematicError, log, failure } = result;
  return { tEnd, steps, untracked, frontChecks, work, energyGain, shockDissipation,
    relativeEnergyResidual: (work-energyGain-shockDissipation)/work, kinematicError, shearKinematicError,
    finalFronts: result.frames.at(-1)!.fronts,
    failure: failure && { kind: failure.kind, t: failure.t, x: failure.x, reason: failure.reason,
      rejectedJump: failure.rejectedJump },
    untrackEvents: log.filter(e => e.type === 'untrack'), conversions: log.filter(e => e.fanConvergence) };
}

// Inspect the frozen root with the current local solver without evolving the mesh.
function waveEdges(result: HybridResult) {
  const f = result.failure;
  if (!f?.rejected) return;
  const {left,right} = f.rejected;
  const old = f.fronts.find(front => front.x === f.x);
  if (!old) return;
  const magnitude = Math.hypot(old.wp[0]-old.wm[0],old.wp[1]-old.wm[1]);
  const state = (s:State):WaveState => [...s.F,...s.v];
  return [problem.fanStep!, magnitude/64,magnitude/128].map(step => {
    const rp = riemannProblem({m:problem.material,continuousFans:true}, left,right,step);
    const waves = rp && certifiedRiemannWaves(problem.material,state(left),state(right),f.t,f.x,rp);
    return {step, solved:!!rp, certified:!!waves,
      edges:waves?.map(w => ({family:w.fam,kind:w.kind,lo:w.lo,hi:w.hi}))};
  });
}

async function replay(checkout: string) {
  const core = resolve(checkout, 'app/src/core');
  const { SOLVER_REVISION: revision } = await import(pathToFileURL(resolve(core,'caseReport.ts')).href);
  const original = revision === archive.solverRevision;
  assert(original || revision === 'semianalytic-special-states-11', 'Unexpected baseline revision');
  const prior = await import(pathToFileURL(resolve(core,'hybrid.ts')).href);
  const r: HybridResult = prior.solveHybrid(problem);
  assert(r.failure);
  if (original) {
    const old = archive.diagnostics.failure;
    assert.deepEqual(JSON.parse(JSON.stringify(r.failure)), old);
    assert.deepEqual(JSON.parse(JSON.stringify(r.log)), archive.diagnostics.log);
  }
  save('difficult-case-' + (original ? 'replay' : 'stage15') + '.json.gz', {
    revision, input: archive.input, ...describe(r), frozen: r.failure, log: r.log,
    aroundFailure: bracket(r,r.failure.t), aroundHistoricalTime: bracket(r,historicalTime),
    currentWaveEdges: waveEdges(r),
  });
}

function corrected() {
  const tic = performance.now();
  const r = solveHybrid(problem);
  const elapsed = performance.now()-tic;
  assert(!r.failure && r.tEnd === problem.tEnd && r.untracked === 0);
  const event = r.log.find(e => e.conversion === 'shock-to-fan');
  assert(event?.fanConvergence);
  writeFileSync(file('difficult-case-solved.json.gz'),
    gzipSync(serializeCase(caseReport(archive.input, r, elapsed))));

  const variations: [string, Partial<HybridProblem>][] = [
    ['grid200', {cellsPerL:200}], ['grid400', {cellsPerL:400}],
    ['frames121', {frames:121}], ['cfl020', {cfl:.2}],
    ...[.99,1.01].map((factor): [string, Partial<HybridProblem>] => [
      factor < 1 ? 'amplitudeMinus1pct' : 'amplitudePlus1pct',
      {pulses: problem.pulses.map((p,i) => i === 1 ? {...p,d:p.d*factor} : p)}]),
  ];
  const data = [{ id:'original', parameters:{}, result:describe(r), localTrials:waveEdges(r) }];
  const cases: {id:string; log:HybridResult['log']; frozen?:HybridResult['failure']}[] = [];
  for (const [id, parameters] of variations) {
    const result = solveHybrid({...problem,...parameters});
    data.push({id, parameters, result:describe(result), localTrials:waveEdges(result)});
    cases.push({id, log:result.log, frozen:result.failure});
  }
  const last = r.frames.at(-1)!;
  const nodes = Array.from(last.xs,(x,j) => ({x, w:Array.from(last.W.subarray(4*j,4*j+4)) as WaveState}));
  assert(problem.F0.every(v => v === 0)); // Stored W is the strain increment.
  const L = problem.length!, bins = Math.round(L*problem.cellsPerL!), dx = L/bins;
  const hybrid = Array.from({length:bins},(_,j) => analyticAverage(nodes, j*dx,(j+1)*dx));
  const references = [800,1600].map(cellsPerL => {
    const N = Math.round(cellsPerL*L), ratio = N/bins;
    const fv = simulate({...problem, N, frames:2});
    const end = fv.frames.at(-1)!;
    assert(end.t === problem.tEnd && end.U.every(Number.isFinite) && Number.isInteger(ratio));
    const means = hybrid.map((_,j) => [0,2,3,5].map(index => {
      let sum = 0;
      for(let k=0;k<ratio;k++) sum += end.U[index*N+j*ratio+k];
      return sum/ratio;
    }));
    const l1 = [0,1,2,3].map(k => dx*means.reduce((sum,row,j) => sum+Math.abs(row[k]-hybrid[j][k]),0));
    return {cellsPerL, means, l1};
  });
  save('difficult-case-verification.json', {revision:SOLVER_REVISION, input:archive.input,
    historicalTime, fieldOrder:['p','s','v1','v3'], runs:data,
    finiteVolume:references.map(({cellsPerL,l1})=>({cellsPerL,l1})), meanCellWidth:dx});
  save('difficult-case-snapshots.json.gz', {
    revision:SOLVER_REVISION, event, aroundHistoricalTime:bracket(r,historicalTime),
    aroundConversion:bracket(r,event.t), segments:r.segments,
    finalProfiles:{dx,hybrid,references}, variations:cases,
  });
}

if (process.argv[2] === '--baseline') await replay(process.argv[3]);
else corrected();
