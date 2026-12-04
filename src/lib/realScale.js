import { readParams } from './link.js';
import { realDefaults, realSpec } from './specs.js';

export const contourIntervals = [50, 100, 200, 500, 1000];

export const scalePresets = [5000, 10000, 15000, 20000, 25000, 50000];
export const coverageLimits = { min: 0.25, max: 25 };
const legacyCoverageSpec = { km: { name: 'sizeKm', min: 1, max: 12, step: 0.5 } };

// The footprint and coverage both measure the longest hexagon diagonal.
export function groundCoverageKm({ baseSize, horizontalScale }) {
  // Strip floating-point noise so old links keep exactly the same patch size.
  return Number((baseSize * horizontalScale / 1e6).toFixed(12));
}

export function supportsCoverage(km) {
  return km >= coverageLimits.min && km <= coverageLimits.max;
}

export function readRealSettings(search) {
  const parsed = readParams(realSpec, search);
  const settings = { ...realDefaults, ...parsed };
  if (!contourIntervals.includes(settings.contourInterval)) settings.contourInterval = realDefaults.contourInterval;
  if (parsed.horizontalScale === undefined) {
    const { sizeKm } = readParams(legacyCoverageSpec, search);
    if (sizeKm === undefined) return settings;
    settings.horizontalScale = sizeKm * 1e6 / settings.baseSize;
  }
  return settings;
}
