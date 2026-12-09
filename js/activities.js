// Kids activities: the materials each one needs, and one running list for the days ahead.
// Pure (tests in tests/activities.test.mjs). Dates are YYYY-MM-DD strings.

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// "flour, salt\n- ribbon" -> ['Flour', 'Salt', 'Ribbon']
export function materialsOf(text) {
  return String(text || '')
    .split(/\r?\n|,/)
    .map((s) => s.replace(/^\s*(?:[-*•·–]|\d+[.)]\s|\[\s?\])\s*/, '').trim())
    .filter(Boolean)
    .map((s) => cap(s).slice(0, 80));
}

// Same thing to buy, ignoring an amount in front: "2 cups flour" and "Flour" match.
const keyOf = (s) => s.toLowerCase().replace(/^[\d\s/.½¼¾⅓⅔]+(?:(?:cups?|tbsp|tsp|oz|lbs?|packs?|bags?|boxes|box|sheets?|rolls?|pieces?|pcs)\b\.?)?\s*(?:of\s+)?/, '').trim();

const addDays = (d, n) => { const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };

// Materials for activities planned from today through the next `days` days (not done),
// soonest first, each listed once with the activities that need it.
export function materialsNeeded(acts, today, days = 14) {
  const end = addDays(today, days);
  const soon = (acts || [])
    .filter((a) => a && a.on_date && !a.done_at && !a.deleted_at && a.on_date >= today && a.on_date < end)
    .sort((a, b) => a.on_date.localeCompare(b.on_date) || String(a.title).localeCompare(String(b.title)));
  const out = [], seen = new Map();
  for (const a of soon) {
    for (const name of materialsOf(a.materials)) {
      const k = keyOf(name) || name.toLowerCase();
      if (seen.has(k)) { const m = seen.get(k); if (!m.for.includes(a.title)) m.for.push(a.title); continue; }
      const m = { name, for: [a.title], date: a.on_date };
      seen.set(k, m); out.push(m);
    }
  }
  return out;
}
