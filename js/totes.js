// Storage totes: pure helpers for numbering, merging contents, searching, and reading the #/tote/N hash.
// (tests in tests/totes.test.mjs)

export function nextNum(totes) {
  const used = new Set((totes || []).map((t) => t.num));
  let n = 1;
  while (used.has(n)) n++;
  return n;
}

export function contentLines(contents) {
  return String(contents || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

// Existing lines first; new lines are added unless already there (ignoring case and trailing . , ; !).
export function mergeContents(existing, lines) {
  const seen = new Set(), out = [];
  for (const raw of [...contentLines(existing), ...(lines || [])]) {
    const line = String(raw).trim().replace(/[.,;!]+$/, '').trim();
    const key = line.toLowerCase();
    if (line && !seen.has(key)) { seen.add(key); out.push(line); }
  }
  return out.join('\n');
}

const RANK = { contents: 0, place: 1, notes: 2 };

export function findTotes(totes, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const live = (totes || []).filter((t) => !t.deleted_at);
  const numQ = q.match(/^(?:tote\s+)?(\d+)$/);
  if (numQ) {
    const n = Number(numQ[1]);
    return live.filter((t) => t.num === n).map((tote) => ({ tote, hits: [], where: 'place' }));
  }
  const words = q.split(/\s+/);
  const all = (text) => { const s = String(text || '').toLowerCase(); return words.every((w) => s.includes(w)); };
  const out = [];
  for (const tote of live) {
    const hits = contentLines(tote.contents).filter(all);
    if (hits.length) out.push({ tote, hits, where: 'contents' });
    else if (all(tote.place)) out.push({ tote, hits: [], where: 'place' });
    else if (all(tote.notes)) out.push({ tote, hits: [], where: 'notes' });
  }
  return out.sort((a, b) => RANK[a.where] - RANK[b.where] || a.tote.num - b.tote.num);
}

export function parseToteHash(hash) {
  const m = String(hash || '').match(/^#\/tote\/(\d+)$/);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= 999 ? n : null;
}
