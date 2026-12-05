import type { WaveState } from './semianalytic.ts';

export interface ConstantRecovery {
  state:WaveState;variation:number;traceMismatch:number;
}
/** Строгий численный критерий восстановления постоянной области.
 * Сохраняется взвешенный интеграл, а не произвольное значение в узле.
 * Не распознаёт веера и не является доказательством гладкости. */
export function recoverConstant(xs:Float64Array,U:Float64Array,traces:WaveState[],relativeTol=1e-10):ConstantRecovery|null{
  const n=xs.length-1,length=xs[n]-xs[0];
  if(!(n>0&&length>0&&U.length===4*n)||!U.every(Number.isFinite))return null;
  const q:WaveState=[0,0,0,0];
  for(let j=0;j<n;j++){
    const dx=xs[j+1]-xs[j];
    if(!(dx>0))return null;
    for(let k=0;k<4;k++)q[k]+=dx*U[4*j+k]/length;
  }
  let variation=0,traceMismatch=0;
  for(let j=0;j<n;j++)variation=Math.max(variation,Math.hypot(...q.map((v,k)=>v-U[4*j+k])));
  for(const w of traces)traceMismatch=Math.max(traceMismatch,Math.hypot(...q.map((v,k)=>v-w[k])));
  const tol=relativeTol*Math.max(1e-6,Math.hypot(...q),...traces.map(w=>Math.hypot(...w)));
  if(variation>tol||traceMismatch>tol)return null;
  return {state:q,variation,traceMismatch};
}
