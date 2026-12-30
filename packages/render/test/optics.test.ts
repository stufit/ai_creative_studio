import { describe, expect, it } from 'vitest';
import { opticsDiagram, waterDropIssues, waterDropRays } from '../src';

describe('water-drop diagrams', () => {
  it('rejects a reflection vertex that drifts from the droplet boundary', () => {
    const kind = 'WATER_DROP_RAY_V1';
    const [ray] = waterDropRays(kind);
    expect(waterDropIssues(kind, [{ ...ray!, reflection: [ray!.reflection[0] - 18, ray!.reflection[1]] }])).toEqual(['OPTICS_SURFACE_CONTACT']);
    expect(waterDropIssues(kind, [{ ...ray!, end: [ray!.end[0] + 20, ray!.end[1]] }])).toEqual(['OPTICS_RAY_ANGLES']);
    expect(waterDropIssues(kind, [ray!])).toEqual([]);
  });

  it('rejects missing spectral bands and preserves distinct wavelengths in the caption-safe diagram', () => {
    const kind = 'WATER_DROP_DISPERSION_V1';
    const rays = waterDropRays(kind);
    expect(waterDropIssues(kind, rays.slice(0, -1))).toEqual(['OPTICS_RAY_COUNT']);
    expect(waterDropIssues(kind, rays.map((ray, i) => i === 5 ? { ...rays[4]! } : ray))).toEqual(['OPTICS_DISPERSION']);
    expect(new Set(rays.map((ray) => ray.color)).size).toBe(6);
    expect(Math.max(...rays.map((ray) => ray.end[1]))).toBeLessThan(1920 * 0.65);
    expect(opticsDiagram(kind).issues).toEqual([]);
    expect(opticsDiagram(kind).uri).toContain(opticsDiagram(kind).sha256);
  });
});
