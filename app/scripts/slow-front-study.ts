/** Recheck the frozen trace pair independently of the time history of a new run. */
import { readFileSync, writeFileSync } from 'node:fs';
import { fitSlowFanShock, type State } from '../src/core/fronts.ts';
import { SOLVER_REVISION } from '../src/core/caseReport.ts';

const result = (name: string) => new URL('../../docs/semianalytic-stages/results/'+name, import.meta.url);
const {problem} = JSON.parse(readFileSync(result('two-pulse-stop-case.json'),'utf8'));
const {t,x,left,right}: {t:number; x:number; left:State; right:State} =
  JSON.parse(readFileSync(result('slow-front-traces.json'),'utf8'));
const q = fitSlowFanShock({m:problem.material,continuousFans:true},left,right,1,problem.fanStep);
if (!q) throw new Error('Составная волна не найдена');
const tail = q.RS.pieces.at(-2)!.behind;
const jump = q.RS.pieces.at(-1)!;
const checks = {
  revision:SOLVER_REVISION,t,x,...q.checks,headState:q.RF.behind,sonicState:tail,behindShock:jump.behind,
  integrationSteps:q.RS.pieces.length-1,fanWidthAtTarget:(q.checks.head-q.checks.speed)*(problem.tEnd-t),
  shockStrength:Math.hypot(tail.F[0]-jump.behind.F[0],tail.F[1]-jump.behind.F[1]),
};
writeFileSync(result('slow-front-local.json'),JSON.stringify(checks,null,2)+'\n');
