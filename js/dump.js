// Brain dump: turn typed or dictated text into separate items. Pure (tests in tests/dump.test.mjs).
//   "Buy diapers. Call the dentist\n- fix the gate"  ->  ['Buy diapers', 'Call the dentist', 'Fix the gate']

const ABBR = /^(dr|mr|mrs|ms|st|mt|jr|sr|vs|etc|e\.g|i\.e|no|approx|ave|rd)\.$/i;
const LINK = /https?:\/\/\S+/i;

// A line breaks into sentences after . ! ? ; unless the word is a title (Dr.) or a link.
function sentences(line) {
  const out = [];
  let cur = [];
  for (const w of line.split(/\s+/).filter(Boolean)) {
    cur.push(w);
    if (/[.!?;]$/.test(w) && !ABBR.test(w) && !LINK.test(w)) { out.push(cur.join(' ')); cur = []; }
  }
  if (cur.length) out.push(cur.join(' '));
  return out;
}

const tidy = (s) => {
  const t = s.replace(/^\s*(?:[-*•·–]|\d+[.)]|\[\s?\])\s+/, '').replace(/[.!;,]+$/, '').trim();
  return (t.charAt(0).toUpperCase() + t.slice(1)).slice(0, 120);
};

export function splitDump(text) {
  const seen = new Set(), out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    for (const s of sentences(line.replace(/^\s*(?:[-*•·–]|\d+[.)]|\[\s?\])\s+/, ''))) {
      const t = tidy(s);
      const key = t.toLowerCase();
      if (t && !seen.has(key)) { seen.add(key); out.push(t); }
    }
  }
  return out;
}

// A recipe idea: the words become its name; a link is kept with it.
export function ideaOf(line, kind = 'Recipe') {
  const m = String(line).match(LINK);
  const url = m ? m[0] : null;
  let title = String(line).replace(LINK, '').replace(/[\s\-–—:|,]+$/, '').replace(/^[\s\-–—:|,]+/, '').trim();
  if (!title && url) { try { title = `${kind} from ${new URL(url).hostname.replace(/^www\./, '')}`; } catch { title = `${kind} idea`; } }
  return { title: (title.charAt(0).toUpperCase() + title.slice(1)).slice(0, 120), url };
}
