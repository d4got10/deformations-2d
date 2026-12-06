import { describe, expect, it } from 'vitest';
import { fitSlowFanShock, type State } from '../src/core/fronts.ts';
import { normalize } from '../src/core/material.ts';
import { traction, energy1d, type Vec3 } from '../src/core/material1d.ts';
import { MATERIAL_2 } from '../src/core/presets.ts';
import { planeAcoustic, slowShearFan } from '../src/core/shearFan.ts';

const m = normalize(MATERIAL_2);
const left: State = { F: [8.266134780348117e-6,4.5198094773694985e-5], v: [-5.04657595693986e-6,-2.4481796325492318e-5] };
const right: State = { F: [0.0005189415622720045,-0.00283766926113796], v: [-0.00028834845105859614,0.0015748152985250279] };
const reflect = (w: State): State => ({ F:w.F, v:[-w.v[0],-w.v[1]] });

describe('составная медленная волна у смены знака сдвига', () => {
  it('аналитическая матрица согласована с производной напряжений и однородностью материала', () => {
    for (const [p,s] of [[.18,-1],[.18,1],[0,1],[-1,0],[1,0]]) {
      const a = planeAcoustic(m,p,s)!;
      const small = planeAcoustic(m,p*1e-9,s*1e-9)!;
      const h = 1e-6;
      const tp = traction(m,[p+h,0,s]), tm = traction(m,[p-h,0,s]);
      const sp = traction(m,[p,0,s+h]), sm = traction(m,[p,0,s-h]);
      const fd = [(tp[0]-tm[0])/(2*h),(sp[0]-sm[0])/(2*h),(sp[2]-sm[2])/(2*h)];
      for (let k=0;k<3;k++) {
        expect(a[k]).toBeCloseTo(fd[k],8);
        expect(a[k]).toBeCloseTo(small[k],13);
      }
    }
    expect(planeAcoustic(m,0,0)).toBeNull();
    expect(slowShearFan(m,{ F:[0,0],v:[0,0] },5,12)).toBeNull();
  });

  it.each([1,-1] as const)('сопрягает непрерывный веер со скачком в направлении %s', dir => {
    const l=dir===1?left:reflect(right), r=dir===1?right:reflect(left);
    const q = fitSlowFanShock({m,continuousFans:true},l,r,dir,.00025)!;
    expect(q).not.toBeNull();
    const slow = dir===1?q.RS:q.LS;
    const fan = slow.pieces.slice(0,-1), shock = slow.pieces.at(-1)!;
    expect(fan.length).toBeGreaterThan(1);
    expect(fan.every(w=>w.kind==='simple' && dir*w.fanXi![0]>=dir*w.fanXi![1]-1e-13)).toBe(true);
    expect(shock.kind).toBe('shock');
    expect(Math.abs(fan.at(-1)!.fanXi![1]-shock.G)).toBeLessThan(1e-12);
    const inner = fan.at(-1)!.behind;
    const [a,b] = dir===1?[shock.behind,inner]:[inner,shock.behind];
    const fa:Vec3=[a.F[0],0,a.F[1]], fb:Vec3=[b.F[0],0,b.F[1]];
    const ta=traction(m,fa), tb=traction(m,fb);
    const df=b.F.map((v,k)=>v-a.F[k]);
    const rh = df.flatMap((v,k)=>[b.v[k]-a.v[k]+shock.G*v,tb[2*k]-ta[2*k]-shock.G**2*v]);
    expect(Math.hypot(...rh)).toBeLessThan(1e-14);
    const D=shock.G*(energy1d(m,fb)-energy1d(m,fa)-df.reduce((w,v,k)=>w+.5*(ta[2*k]+tb[2*k])*v,0));
    expect(D).toBeGreaterThan(0);
    expect(Math.abs(shock.G)).toBeCloseTo(.55475658,7);
    expect(q.checks.refinementSpeedError).toBeLessThan(1e-8);
  });
});
