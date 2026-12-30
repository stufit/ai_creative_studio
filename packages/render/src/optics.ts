import { sha256Hex, type OpticsDiagram } from '@acs/contracts';

type Point = readonly [number, number];
interface Ray {
  index: number;
  color: string;
  entrance: Point;
  reflection: Point;
  exit: Point;
  end: Point;
}

export const OPTICS_DROP = { center: [730, 520] as Point, radius: 225 };
const { center, radius } = OPTICS_DROP;
const offsets = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
const unit = (p: Point): Point => {
  const length = Math.hypot(...p);
  return [p[0] / length, p[1] / length];
};
const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1];
const cross = (a: Point, b: Point) => a[0] * b[1] - a[1] * b[0];

export function waterDropRays(kind: OpticsDiagram): Ray[] {
  // Relative ray height 0.73. Representative visible wavelengths in liquid water.
  const wavelengths: readonly (readonly [number, string])[] = kind === 'WATER_DROP_RAY_V1'
    ? [[1.333, '#fff4bc']]
    : [[1.331, '#ff575d'], [1.334, '#ffb254'], [1.337, '#f4ec65'], [1.340, '#62f196'], [1.343, '#60c9ff'], [1.346, '#ce9bff']];
  const incidence = Math.asin(0.73);
  const entranceAngle = Math.PI - incidence;
  const circle = (angle: number): Point => [center[0] + radius * Math.cos(angle), center[1] - radius * Math.sin(angle)];
  return wavelengths.map(([index, color]) => {
    const refraction = Math.asin(Math.sin(incidence) / index);
    const reflectionAngle = entranceAngle + Math.PI + 2 * refraction;
    const exitAngle = reflectionAngle + Math.PI + 2 * refraction;
    const exit = circle(exitAngle);
    const outgoing = exitAngle - incidence;
    return { index, color, entrance: circle(entranceAngle), reflection: circle(reflectionAngle), exit,
      end: [exit[0] + 720 * Math.cos(outgoing), exit[1] - 720 * Math.sin(outgoing)] };
  });
}

/** Verify both refractions, the specular reflection and the relative separation of the outgoing colours. */
export function waterDropIssues(kind: OpticsDiagram, rays: readonly Ray[]): string[] {
  if ((kind === 'WATER_DROP_RAY_V1' ? rays.length !== 1 : rays.length !== 6)) return ['OPTICS_RAY_COUNT'];
  for (const { index, entrance, reflection, exit, end } of rays) {
    if (![entrance, reflection, exit].every((p) => Math.abs(Math.hypot(...offsets(p, center)) - radius) < 0.05)) return ['OPTICS_SURFACE_CONTACT'];
    const incoming = [1, 0] as const;
    const inside = unit(offsets(reflection, entrance)), reflected = unit(offsets(exit, reflection)), outgoing = unit(offsets(end, exit));
    const entryNormal = unit(offsets(entrance, center)), reflectionNormal = unit(offsets(reflection, center)), exitNormal = unit(offsets(exit, center));
    if (!(dot(incoming, entryNormal) < 0 && dot(inside, entryNormal) < 0 && dot(inside, reflectionNormal) > 0 &&
          dot(reflected, reflectionNormal) < 0 && dot(reflected, exitNormal) > 0 && dot(outgoing, exitNormal) > 0 &&
          Math.abs(cross(entryNormal, incoming) - index * cross(entryNormal, inside)) < 1e-5 &&
          Math.abs(cross(reflectionNormal, inside) - cross(reflectionNormal, reflected)) < 1e-5 &&
          Math.abs(index * cross(exitNormal, reflected) - cross(exitNormal, outgoing)) < 1e-5)) return ['OPTICS_RAY_ANGLES'];
  }
  if (rays.some((ray, i) => i && (ray.index <= rays[i - 1]!.index || ray.end[0] >= rays[i - 1]!.end[0] || Math.hypot(...offsets(ray.end, rays[i - 1]!.end)) < 5))) return ['OPTICS_DISPERSION'];
  return [];
}

export function opticsDiagram(kind: OpticsDiagram) {
  const rays = waterDropRays(kind);
  const issues = waterDropIssues(kind, rays);
  const coord = (p: Point) => p.map((v) => v.toFixed(3)).join(',');
  const path = (points: Point[], color: string, width: number) =>
    `<polyline points="${points.map(coord).join(' ')}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linejoin="round" stroke-linecap="round"/>`;
  const first = rays[0]!;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 1920" width="1080" height="1920">
    <defs><radialGradient id="bg" cx="61%" cy="32%" r="76%">
      <stop stop-color="#263c58"/><stop offset="1" stop-color="#101729"/>
    </radialGradient><radialGradient id="water" cx="37%" cy="32%" r="72%">
      <stop stop-color="#304d6e"/><stop offset="1" stop-color="#1c293f"/>
    </radialGradient></defs>
    <path fill="url(#bg)" d="M0 0h1080v1920H0z"/>
    <circle cx="${center[0]}" cy="${center[1]}" r="${radius}" fill="url(#water)" stroke="#8cb7d8" stroke-width="4"/>
    ${path([[94, first.entrance[1]], first.entrance], '#fff8e2', 9)}
    ${rays.map((ray) => path([ray.entrance, ray.reflection, ray.exit, ray.end], ray.color, rays.length === 1 ? 9 : 4)).join('')}
    ${rays.length === 1 ? [first.entrance, first.reflection, first.exit].map((p) => `<circle cx="${p[0]}" cy="${p[1]}" r="8" fill="#fff4bc"/>`).join('') : ''}
  </svg>`;
  const sha256 = sha256Hex(new TextEncoder().encode(svg));
  return { svg, sha256, uri: `acs-optics://${kind}/${sha256}`, issues };
}
