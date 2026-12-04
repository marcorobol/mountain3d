// Shareable links and file names, built from one parameter spec per page.
//
// A spec maps a short URL key to its setting:
//   { name, min, max, step }   number, clamped and snapped when read
//   decimals                   round to n places when read and written
//   percent                    file names use whole percent (0.35 -> r35)
//   flag: true                 boolean, written as 1 / 0
//   file(value)                optional override for the file-name token
//
// Every key is ALWAYS written, even at its default, so a link keeps reproducing
// the exact model should the defaults ever change.

export function limitsOf(spec) {
  return Object.fromEntries(Object.values(spec).filter((def) => !def.flag).map((def) => [def.name, [def.min, def.max, def.step]]));
}

export function clampToStep(value, { min, max, step }) {
  const snapped = step ? min + Math.round((value - min) / step) * step : value;
  return Math.min(max, Math.max(min, snapped));
}

// Unknown, missing or out-of-range parameters are skipped, so a hand-edited
// link can never break the page: the defaults fill in.
export function readParams(spec, search) {
  const query = new URLSearchParams(search);
  const parsed = {};
  for (const [key, def] of Object.entries(spec)) {
    const raw = query.get(key);
    if (raw === null || raw.trim() === '') continue;
    if (def.flag) {
      const flag = raw.trim().toLowerCase();
      parsed[def.name] = flag === '1' || flag === 'true';
      continue;
    }
    if (!Number.isFinite(Number(raw))) continue;
    let value = clampToStep(Number(raw), def);
    if (def.decimals) value = Number(value.toFixed(def.decimals));
    parsed[def.name] = value;
  }
  return parsed;
}

export function writeValue(def, value) {
  if (def.flag) return value ? '1' : '0';
  return def.decimals ? Number(value).toFixed(def.decimals) : String(value);
}

export function writeParams(spec, values) {
  const query = new URLSearchParams();
  for (const [key, def] of Object.entries(spec)) query.set(key, writeValue(def, values[def.name]));
  return query.toString();
}

export function shareUrl(spec, values) {
  return `${window.location.origin}${window.location.pathname}?${writeParams(spec, values)}`;
}

// One filename-safe token per parameter, in spec order.
export function paramTokens(spec, values) {
  return Object.entries(spec).map(([key, def]) => {
    if (def.file) return def.file(values[def.name]);
    if (def.percent) return `${key}${Math.round(values[def.name] * 100)}`;
    return `${key}${writeValue(def, values[def.name])}`;
  });
}
