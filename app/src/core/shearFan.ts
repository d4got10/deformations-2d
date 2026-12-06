import type { Material } from './material.ts';
import type { State } from './fronts.ts';

/** Plane Hessian of W = λp²/2 + μr² + bpr + ap³/r, r²=p²+s²/2.
 * The strain magnitude cancels before differentiation, including near the origin. */
export function planeAcoustic(m: Material, p: number, s: number): [number, number, number] | null {
  const radius = Math.hypot(p, s / Math.SQRT2);
  if (!(radius > 0)) return null;
  const u = p / radius, v = (s / radius) / 2, u2 = u * u;
  const a = m.alpha - m.beta / 2, b = 1.5 * m.beta - m.nu;
  const dg = b - 3 * a * u2;
  return [
    m.lambda + 2 * m.mu + b*u*(3-u2) + a*u*(6-7*u2+3*u2*u2),
    v * dg * (1-u2),
    m.mu + u*(b-a*u2)/2 - u*v*v*dg,
  ];
}

export function slowShearTangent(m: Material, p: number, s: number) {
  const A = planeAcoustic(m, p, s);
  if (!A) return null;
  const [a, b, d] = A, gap = Math.hypot(a-d, 2*b);
  const low = (a+d-gap)/2;
  if (!(low > 0 && a-low > 1e-10*Math.max(Math.abs(a), Math.abs(d)))) return null;
  return { dpds: -b/(a-low), speed: Math.sqrt(low) };
}

/** Right-running slow integral curve, parameterized by shear on one side of zero.
 * Geometric steps resolve a sonic endpoint orders of magnitude below the initial shear. */
export function slowShearFan(m: Material, ahead: State, logRatio: number, perLog: number) {
  const start = ahead.F[1];
  if (!start || !(logRatio > 0 && logRatio <= 32) || !Number.isSafeInteger(perLog) || perLog < 1) return null;
  const count = Math.max(perLog, Math.ceil(logRatio * perLog));
  const pieces: { G: number; kind: 'simple'; behind: State; fanXi: [number, number] }[] = [];
  let current = ahead;
  for (let j = 1; j <= count; j++) {
    const [p, s] = current.F, next = start * Math.exp(-logRatio*j/count), ds = next-s;
    const k1 = slowShearTangent(m,p,s);
    if (!k1) return null;
    const k2 = slowShearTangent(m,p+ds*k1.dpds/2,s+ds/2);
    if (!k2) return null;
    const k3 = slowShearTangent(m,p+ds*k2.dpds/2,s+ds/2);
    if (!k3) return null;
    const k4 = slowShearTangent(m,p+ds*k3.dpds,next);
    if (!k4) return null;
    const dp = ds*(k1.dpds+2*k2.dpds+2*k3.dpds+k4.dpds)/6;
    const dv1 = -ds*(k1.speed*k1.dpds+2*k2.speed*k2.dpds+2*k3.speed*k3.dpds+k4.speed*k4.dpds)/6;
    const dv3 = -ds*(k1.speed+2*k2.speed+2*k3.speed+k4.speed)/6;
    const end = slowShearTangent(m,p+dp,next);
    if (!end || end.speed > k1.speed + 1e-13*k1.speed) return null;
    current = { F: [p+dp,next], v: [current.v[0]+dv1,current.v[1]+dv3] };
    pieces.push({ G: (k1.speed+end.speed)/2, behind: current, kind: 'simple', fanXi: [k1.speed,end.speed] });
  }
  return { pieces, behind: current, speed: pieces[pieces.length-1].fanXi[1] };
}
