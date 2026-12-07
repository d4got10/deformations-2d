import { describe, it, expect } from 'vitest';
import { anchor, initial, material, inputFor, transitionFactors, calibrate, pointStudy, cleFlux } from '../src/core/obliqueStudy.ts';
import { simulate } from '../src/core/fv1d.ts';
import { clePacket, cleTraction, cleEnergy, obliquePacket, jumpChecks } from '../src/core/oblique.ts';

describe('косое нагружение с двумя касательными компонентами',()=>{
  const base=anchor();
  it('восстанавливает исходное граничное состояние и нейтральную волну рисунка 18',()=>{
    const s=obliquePacket(material,initial,base.velocity);
    expect(s.bands.map(w=>w.kind)).toEqual(['shock','rotation','fan']);
    const expected=[-.01,.006,.005];
    expected.forEach((f,i)=>expect(s.wall.F[i]).toBeCloseTo(f,9));
    expect(jumpChecks(material,s.bands).rh).toBeLessThan(1e-10);
    expect(s.boundaryError).toBeLessThan(1e-10);
  });
  it('оба численных представления подтверждают смену медленной волны по обе стороны двух независимых корней',()=>{
    const roots=transitionFactors(base.velocity);
    expect(roots[0]).toBeCloseTo(-.158421,5); expect(roots[1]).toBeCloseTo(.000592,5);
    for(const k of [-.16,-.15,.0002,.001])for(const step of [undefined,.0000625]){
      const s=obliquePacket(material,initial,inputFor(k,base.velocity),step);
      const slow=s.bands.find(w=>w.family==='slow')!;
      const fan=k<roots[0]||k>roots[1];
      expect(slow.kind).toBe(fan?(step?'ray':'fan'):'shock');
      expect(s.warnings).toEqual([]);
    }
  });
  it('CLE имеет одну продольную историю для всех k и правильные производные энергии на обеих ветвях',()=>{
    const cle=calibrate(),a=clePacket(cle,initial,inputFor(-1,base.velocity));
    expect(a.wall.F[0]).toBe(clePacket(cle,initial,inputFor(1.5,base.velocity)).wall.F[0]);
    for(const p of [-.005,.005]){
      const F:[number,number,number]=[p,.001,-.002],sigma=cleTraction(cle,...F);
      for(let i=0;i<3;i++){
        const plus:[number,number,number]=[...F],minus:[number,number,number]=[...F];
        plus[i]+=1e-7;minus[i]-=1e-7;
        expect((cleEnergy(cle,plus)-cleEnergy(cle,minus))/2e-7).toBeCloseTo(sigma[i],9);
      }
    }
    expect(()=>clePacket(cle,initial,[-.1,0,0])).toThrow();
  });
  it('независимый FV даёт одинаковые p и v₁ во всех ячейках при изменении обеих касательных скоростей CLE',()=>{
    const field=(k:number)=>{
      const v=inputFor(k,base.velocity);
      return simulate({material,F0:initial,pulses:[{start:0,duration:1,d:v[0],h:v[2]}],N:120,length:.5,tEnd:.4,frames:2},
        undefined,undefined,{law:cleFlux(calibrate()),velocity2:()=>v[1]}).frames.at(-1)!.U;
    };
    const a=field(-1),b=field(1.5);
    expect(a.slice(0,120)).toEqual(b.slice(0,120));
    expect(a.slice(360,480)).toEqual(b.slice(360,480));
    expect(a.slice(120,240)).not.toEqual(b.slice(120,240));
  });
  it('на трёх сетках уточняется независимый шестикомпонентный профиль поля и сохраняется движение границы',()=>{
    const r=pointStudy(1,base.velocity);
    for(const list of [r.fv,r.cleFV]){
      list[0].errors.forEach((_,j)=>expect(list[2].errors[j]).toBeLessThan(list[0].errors[j]));
      expect(Math.max(...list[2].kin.map(Math.abs))).toBeLessThan(1e-7);
    }
    expect(r.fronts[2].errors[0]).toBeLessThan(r.fronts[0].errors[0]);
  },20000);
});
