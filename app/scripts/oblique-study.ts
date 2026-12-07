import { writeFileSync } from 'node:fs';
import { anchor, calibrate, transitionFactors, pointStudy, grids, fanSteps, T, length, studyVersion } from '../src/core/obliqueStudy.ts';

const baseline=anchor(),roots=transitionFactors(baseline.velocity);
const values=[...Array.from({length:21},(_,i)=>(i-8)/8),-.2,-.18,-.17,-.16,-.15,-.14,-.08,-.04,.0002,.001,.002,.005,.01,.04,.08];
const factors=[...new Set(values)].sort((a,b)=>a-b);
const points=factors.map(k=>{
  const row=pointStudy(k,baseline.velocity);
  console.log(k,row.semi.waves.map(w=>w.type).join('/'),row.fronts.at(-1)!.rays,row.fv.at(-1)!.errors[0]);
  return row;
});
const study={version:studyVersion,baseline,cle:calibrate(),roots,settings:{T,length,grids,fanSteps,cfl:.4,units:'x/L, tc1/L, v/c1',fields:['p','g','s','v1','v2','v3']},points};
const root=new URL('../public/studies/',import.meta.url);
writeFileSync(new URL('oblique-map.json',root),JSON.stringify(study));
const keys=['k','v1','v2','v3','moSlow','moFastSpeed','fanHead','fanTail','moWallP','cleWallP','frontFineL1p','moFvFineL1p','cleFvFineL1p','wallError'];
const records=points.map(r=>{
  const s=r.semi.waves.find(w=>w.family==='slow');
  return [r.k,...r.velocity,s?.type,r.semi.waves[0].front,s?.type==='fan'?s.front:'',s?.type==='fan'?s.back:'',
    r.semi.wall[0],r.cle.wall[0],r.fronts.at(-1)!.errors[0],r.fv.at(-1)!.errors[0],r.cleFV.at(-1)!.errors[0],r.semi.boundaryError];
});
writeFileSync(new URL('oblique-map.csv',root),[keys,...records].map(r=>r.join(',')).join('\n')+'\n');
