import type { Material } from './material.ts';
import { planeAcoustic } from './shearFan.ts';
import { energy1d, traction } from './material1d.ts';
import type { WaveState } from './semianalytic.ts';

type SpectrumStatus = 'regular' | 'directional-origin' | 'coincident' | 'nonhyperbolic' | 'invalid';
export interface PlaneSpectrum {
  status: SpectrumStatus;
  eigenvalues?: [number, number];
  speeds?: [number, number, number, number];
}

/** The plane Hessian is homogeneous of degree zero. Evaluate at unit scale even
 * for tiny strains. At the exact origin only a quadratic plane law has a Hessian. */
export function planeSpectrum(m: Material, p: number, s: number): PlaneSpectrum {
  const scale = Math.max(Math.abs(p), Math.abs(s));
  if (!Number.isFinite(scale)) return { status: 'invalid' };
  if (scale === 0 && (m.alpha !== m.beta/2 || m.nu !== 1.5*m.beta)) return { status: 'directional-origin' };
  const [a,b,d] = planeAcoustic(m, scale ? p/scale : 1, scale ? s/scale : 0)!;
  const mean = (a+d)/2, gap = Math.hypot((a-d)/2,b);
  const eigenvalues: [number,number] = [mean-gap,mean+gap];
  if (!eigenvalues.every(Number.isFinite)) return { status:'invalid' };
  if (eigenvalues[0] <= 0) return { status:'nonhyperbolic', eigenvalues };
  if (gap <= 1e-8*Math.abs(mean)) return { status:'coincident', eigenvalues };
  const cs=Math.sqrt(eigenvalues[0]), cf=Math.sqrt(eigenvalues[1]);
  return {status:'regular', eigenvalues, speeds:[-cf,-cs,cs,cf]};
}

/** Signed residuals in [flux]-G[state] and in the independent energy jump. */
export function jumpDiagnostics(m: Material, l: WaveState, r: WaveState, G: number) {
  const L=traction(m,[l[0],0,l[1]]), R=traction(m,[r[0],0,r[1]]);
  const dp=r[0]-l[0], ds=r[1]-l[1], du=r[2]-l[2], dv=r[3]-l[3];
  const rh=[-du-G*dp,-dv-G*ds,L[0]-R[0]-G*du,L[2]-R[2]-G*dv];
  const dW=energy1d(m,[r[0],0,r[1]])-energy1d(m,[l[0],0,l[1]]);
  const work=((L[0]+R[0])*dp+(L[2]+R[2])*ds)/2;
  const dE=dW+((r[2]+l[2])*du+(r[3]+l[3])*dv)/2;
  const dQ=L[0]*l[2]+L[2]*l[3]-R[0]*r[2]-R[2]*r[3];
  return {G,rh,rhNorm:Math.hypot(...rh),dissipation:G*(dW-work),energyJump:G*dE-dQ,
    dissipationTolerance:1e-7*Math.abs(G*work)+1e-20,
    leftSpectrum:planeSpectrum(m,l[0],l[1]),rightSpectrum:planeSpectrum(m,r[0],r[1])};
}
