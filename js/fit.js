// Fitting chores around a work schedule. Pure functions (tests in tests/fit.test.mjs).
import * as S from './schedule.js';

// Chores that take real time. Anything else counts as quick unless someone sets it.
const BIG = /\b(clean|deep|scrub|mop|vacuum|gutters?|garage|bathrooms?|basement|attic|windows?|baseboards?|oven|organi[sz]e|closets?|carpets?|pressure|power wash|mow|yard|lawn|rake|leaves|weed|mulch|paint|wash (?:the )?cars?|detail|declutter|shampoo|grout|blinds|ceiling fans?|bedding|sheets|laundry)\b/i;
export const guessSize = (title) => (BIG.test(String(title || '')) ? 'big' : 'quick');
export const sizeOf = (c) => c.effort || guessSize(c.title);

/** How far a chore can move: a few days for weekly ones, a week for monthly, two weeks for anything longer. */
export function slackFor(c) {
  const n = S.intervalDays(c);
  return n <= 7 ? 2 : n <= 31 ? 7 : 14;
}

/**
 * A better day for a chore due on a busy day: the nearest free day (or, failing that, a light one)
 * from a few days before the due date to `slack` days after, never before today.
 * loadOf(date) -> 'busy' | 'light' | 'free' | 'unknown'. Returns a date or null.
 */
export function betterDay(due, today, slack, loadOf) {
  if (due < today || loadOf(due) !== 'busy') return null;
  const from = S.addDays(due, -3) > today ? S.addDays(due, -3) : today, to = S.addDays(due, slack);
  let best = null, bestScore = Infinity;
  for (let d = from; d <= to; d = S.addDays(d, 1)) {
    const l = loadOf(d);
    if (l !== 'free' && l !== 'light') continue;
    // Free beats light; then closest to the due date; ties go to the earlier day.
    const score = (l === 'free' ? 0 : 100) + Math.abs(S.diffDays(due, d)) * 2 + (d > due ? 1 : 0);
    if (score < bestScore) { best = d; bestScore = score; }
  }
  return best;
}

// How much chore work a day can hold, by how full it is. Big chores count 2, quick ones 1.
export const CAPACITY = { free: 5, light: 2, busy: 1, unknown: 3 };
const weightOf = (size) => (size === 'big' ? 2 : 1);

/**
 * Spread this week's chores across days by schedule instead of by weekday.
 * chores: [{ id, due, size: 'big'|'quick', slack }]  (due may be before today: overdue)
 * days:   [{ date, load: 'busy'|'light'|'free'|'unknown' }] in order, today first.
 * Big chores never go on busy days. Each chore stays on its due day if that day has room;
 * otherwise it moves to the nearest day (earlier first, never before today) within its slack that has room.
 * Overdue chores go to the first day with room. Returns [{ id, from, to }] for chores that should move.
 */
export function planWeek(chores, days, today) {
  if (!days.length) return [];
  const used = Object.fromEntries(days.map((d) => [d.date, 0]));
  const loadOf = Object.fromEntries(days.map((d) => [d.date, d.load]));
  const last = days[days.length - 1].date;
  const fits = (c, date) => {
    const l = loadOf[date];
    if (!l) return false;
    if (c.size === 'big' && l === 'busy') return false;
    return used[date] + weightOf(c.size) <= CAPACITY[l];
  };
  const moves = [];
  // Overdue first (oldest first), then by due date; big before quick on the same day so they claim the free days.
  const order = [...chores].sort((a, b) => a.due.localeCompare(b.due) || (weightOf(b.size) - weightOf(a.size)));
  for (const c of order) {
    const anchor = c.due < today ? today : c.due;
    let pick = null;
    if (c.due >= today && fits(c, c.due)) pick = c.due;
    else {
      const lo = c.due < today ? today : (S.addDays(c.due, -2) > today ? S.addDays(c.due, -2) : today);
      const hi = c.due < today ? last : (S.addDays(c.due, c.slack) < last ? S.addDays(c.due, c.slack) : last);
      const cands = [];
      for (let d = lo; d <= hi; d = S.addDays(d, 1)) if (fits(c, d)) cands.push(d);
      // Nearest to the anchor, with days off preferred over on-call or busy days; ties go earlier.
      const pen = { free: 0, unknown: 1, light: 2, busy: 3 };
      const late = c.due < today; // overdue: the earliest day with room, whatever kind of day it is
      const score = (d) => (late ? S.diffDays(d, today) : Math.abs(S.diffDays(d, anchor)) + pen[loadOf[d]]);
      cands.sort((x, y) => score(x) - score(y) || x.localeCompare(y));
      pick = cands[0] || null;
    }
    if (!pick) continue; // nowhere better: leave it where it is
    used[pick] += weightOf(c.size);
    if (pick !== c.due) moves.push({ id: c.id, from: c.due, to: pick });
  }
  return moves;
}
