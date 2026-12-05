import {describe,it,expect} from 'vitest';
import {scanShockBirth,splitConservedGrid,characteristicSpeeds} from '../src/core/shockBirth.ts';
import {normalize} from '../src/core/material.ts';
import {MATERIAL_2} from '../src/core/presets.ts';
import {solveImpact} from '../src/core/impact.ts';
import {riemannProblem} from '../src/core/fronts.ts';
import type {WaveState} from '../src/core/semianalytic.ts';
const material=normalize(MATERIAL_2);
const xs=Float64Array.from([0,.009,.02,.03,.041,.05,.062]);
const ex=solveImpact({material,F0:[-.005,0,.001],bc:{type:'velocity',d:.002}})!;
const w=ex.waves[0];
const toW=(z:typeof ex.zones[number]):WaveState=>[z.F[0],z.F[2],z.v[0],z.v[2]];
const l=toW(ex.zones[1]),r=toW(ex.zones[0]);
const asState=(q:WaveState)=>({F:[q[0],q[1]] as [number,number],v:[q[2],q[3]] as [number,number]});
describe('Диагностика рождения разрывов',()=>{
  it('синтетический сформированный физический скачок: распознавание, локальное решение и консервативное разделение',()=>{
    const U=Float64Array.from([...l,...l,...l,...r,...r,...r]);
    const scan=scanShockBirth(material,xs,U),q=scan.candidate!;
    expect(q).toBeDefined();expect(q.face).toBe(3);expect(q.family).toBe(3);
    expect(q.G).toBeCloseTo(w.xiFront,10);
    expect(q.relativeRH).toBeLessThan(1e-10);
    expect(q.dissipation).toBeGreaterThan(0);
    const rp=riemannProblem({m:material,continuousFans:true},asState(q.left),asState(q.right),2.5e-4)!;
    expect(rp).not.toBeNull();
    expect(rp.RF.pieces.some(pc=>pc.kind==='shock'&&Math.abs(pc.G-q.G)<1e-8)).toBe(true);
    const g=splitConservedGrid(xs,U,q.face);
    expect([...g.left.U,...g.right.U]).toEqual([...U]);
    const integral=(x:Float64Array,u:Float64Array)=>[0,1,2,3].map(k=>Array.from(x.slice(1)).reduce((s,v,i)=>s+(v-x[i])*u[4*i+k],0));
    const a=integral(xs,U),b=integral(g.left.xs,g.left.U),c=integral(g.right.xs,g.right.U);
    for(let k=0;k<4;k++)expect(a[k]).toBeCloseTo(b[k]+c[k],15);
  });
  it('гладкий сжимающий профиль не заменяется разрывом',()=>{
    const U=Float64Array.from(Array.from({length:6},(_,i)=>l.map((v,k)=>v+(r[k]-v)*i/5)).flat());
    expect(scanShockBirth(material,xs,U).candidate).toBeUndefined();
  });
  it('обратный (разрежающий) скачок, постоянные и вырожденные состояния не создают ложный фронт',()=>{
    const U=Float64Array.from([...r,...r,...r,...l,...l,...l]);
    expect(scanShockBirth(material,xs,U).candidate).toBeUndefined();
    expect(scanShockBirth(material,xs,Float64Array.from(Array.from({length:6},()=>l).flat())).candidate).toBeUndefined();
    expect(characteristicSpeeds(material,[0,0,0,0])).toBeNull();
  });
});
