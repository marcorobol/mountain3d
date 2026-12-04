// Parameter specs of the two pages: the single source of truth for the
// sliders' ranges, the shareable links and the export file names.

// Invented mountain (index page).
export const inventedSpec = {
  s: { name: 'baseSize', min: 200, max: 500, step: 10 },
  h: { name: 'mountainHeight', min: 50, max: 220, step: 2 },
  f: { name: 'facetCount', min: 6, max: 1200, step: 1 },
  v: { name: 'randomSeed', min: 1, max: 9999, step: 1 },
  r: { name: 'roughness', min: 0, max: 0.8, step: 0.05, decimals: 2, percent: true },
  w: { name: 'shellThickness', min: 5, max: 150, step: 1 },
  p: { name: 'secondarySummits', min: 0, max: 3, step: 1 },
  d: { name: 'summitSeparation', min: 45, max: 110, step: 1 },
  solid: { name: 'fullyFilled', flag: true },
};

// Real terrain (real.html). `scale` is the horizontal denominator; `x` is
// vertical exaggeration relative to that scale.
const hemisphere = (value, positive, negative) => `${Math.abs(value).toFixed(4)}${value >= 0 ? positive : negative}`;

export const realSpec = {
  lat: { name: 'lat', min: -85, max: 85, step: 0.0001, decimals: 4, file: (value) => hemisphere(value, 'N', 'S') },
  lon: { name: 'lon', min: -180, max: 180, step: 0.0001, decimals: 4, file: (value) => hemisphere(value, 'E', 'W') },
  scale: { name: 'horizontalScale', min: 1, max: 1000000 },
  x: { name: 'verticalScale', min: 1, max: 3, step: 0.1, decimals: 1 },
  s: { name: 'baseSize', min: 50, max: 500, step: 10 },
  f: { name: 'facetCount', min: 14, max: 1200, step: 2 },
  w: { name: 'shellThickness', min: 5, max: 150, step: 1 },
  solid: { name: 'fullyFilled', flag: true },
  compass: { name: 'compassEngraving', flag: true },
  contours: { name: 'showContours', flag: true },
  ci: { name: 'contourInterval', min: 50, max: 1000, step: 50 },
};

export const realDefaults = {
  lat: 45.9763,
  lon: 7.6586,
  horizontalScale: 4000000 / 300,
  verticalScale: 1,
  baseSize: 300,
  facetCount: 30,
  shellThickness: 10,
  fullyFilled: false,
  compassEngraving: false,
  showContours: false,
  contourInterval: 100,
};
