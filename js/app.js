import * as api from './api.js';
import { startParticles } from './particles.js';
import { startRealtime } from './realtime.js';
import * as S from './schedule.js';
import * as D from './day.js';
import * as M from './meals.js';
import * as F from './fit.js';
import * as C from './cheer.js';
import * as A from './aisles.js';
import * as R from './routines.js';
import { parseStock } from './stock.js';
import { splitDump, ideaOf } from './dump.js';
import { materialsOf, materialsNeeded } from './activities.js';
import { nextNum, mergeContents, contentLines, findTotes, parseToteHash, askPrompt } from './totes.js';

const VERSION = '51';
const T = window.homeosTheme;
const Q = new URLSearchParams(location.search);
const PREVIEW = T.isPreview ? Q.get('preview') : null; // local screenshots only
const $app = document.getElementById('app');
const K = { profiles: 'homeos-profiles', queue: 'homeos-queue', rows: 'homeos-rows', loc: 'homeos-kitchen-loc', later: 'homeos-partner-later', stores: 'homeos-store-memory', choreTab: 'homeos-chore-tab', lists: 'homeos-task-lists', who: 'homeos-chore-who', debug: 'homeos-debug', ktab: 'homeos-kitchen-tab', calapp: 'homeos-cal-app', seen: 'homeos-cheer-seen', gstore: 'homeos-grocery-store', backup: 'homeos-last-backup', notable: 'homeos-missing-tables' };
const TABLES = ['grocery_items', 'staples', 'pantry_items', 'tasks', 'task_events',
  'calendar_events', 'calendar_sync', 'day_settings', 'day_overrides', 'kid_items', 'recipes', 'meal_plan', 'cheers', 'routines', 'house_info', 'kid_activities', 'storage_totes'];
// Tables keyed by something other than id.
const PK = { calendar_events: 'uid', calendar_sync: 'source', day_settings: 'id', day_overrides: 'date', meal_plan: 'slot' };
const pkOf = (t) => PK[t] || 'id';
// Newer tables: if one isn't set up yet, keep going without it instead of failing the whole sync.
const OPTIONAL = new Set(['calendar_events', 'calendar_sync', 'day_settings', 'day_overrides', 'kid_items', 'recipes', 'meal_plan', 'cheers', 'routines', 'house_info', 'kid_activities', 'storage_totes']);
// What each table pulls. History (task_events) is add-only: the most recent stretch is enough on a phone.
const TABLE_Q = {
  task_events: 'task_events?select=*&order=at.desc&limit=800',
  calendar_events: 'calendar_events?select=uid,kind,title,shift_type,site,all_day,start_date,end_date,starts_at,ends_at&removed_at=is.null&order=start_date.asc&limit=3000',
  calendar_sync: 'calendar_sync?select=*',
  day_settings: 'day_settings?select=*',
  day_overrides: 'day_overrides?select=*&order=date.desc&limit=120',
  meal_plan: 'meal_plan?select=*&order=date.desc&limit=400'
};
const tableQuery = (t) => TABLE_Q[t] || `${t}?select=*&deleted_at=is.null&order=created_at.asc`;

const ls = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { if (PREVIEW) return; try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} }
};

const emptyRows = () => ({ grocery_items: [], staples: [], pantry_items: [], tasks: [], task_events: [], calendar_events: [], calendar_sync: [], day_settings: [], day_overrides: [], kid_items: [], recipes: [], meal_plan: [], cheers: [], routines: [], house_info: [], kid_activities: [], storage_totes: [] });
const state = {
  profiles: ls.get(K.profiles, []),
  rows: { ...emptyRows(), ...ls.get(K.rows, {}) },
  queue: ls.get(K.queue, []),
  storeMemory: ls.get(K.stores, {}), // item name -> store it was last bought at
  noTable: ls.get(K.notable, ['kid_activities', 'storage_totes']), // optional tables not set up yet in Supabase (their feature stays hidden)
  members: [], // household user IDs (so a chore can be assigned before the partner signs in)
  member: true,
  fetched: false,
  flushing: false,
  netFail: false,
  error: null
};
// Screen-only state (not synced).
const ui = { gstore: ls.get(K.gstore, 'all'), sheet: null, edit: false, newGroup: null, loc: ls.get(K.loc, 'fridge'), choreTab: ls.get(K.choreTab, 'chores'), who: ls.get(K.who, 'all'), showLater: false, showDone: false, howto: null, taskCat: 'House', resetCount: null, calTab: 'week', ktab: ls.get(K.ktab, 'stock'), week: 0, ingr: {}, ingrDays: null, plan: null, planErr: null, findQ: '' };

/* ---------- constants ---------- */
const STORES = [['costco', 'Costco'], ['wegmans', 'Wegmans'], ['publix', 'Publix'], ['harris_teeter', 'Harris Teeter']];
const storeName = (k) => (STORES.find((s) => s[0] === k) || [null, 'Unsorted'])[1];
const LOCS = [['fridge', 'Fridge'], ['freezer', 'Freezer'], ['pantry', 'Pantry'], ['garage_freezer', 'Garage freezer']];
const locName = (k) => (LOCS.find((l) => l[0] === k) || [null, k])[1];
const LOC_SOON = null; // a location that's shown but not usable yet (none right now)
const LOC_SHORT = { garage_freezer: 'Garage' }; // fits the tab bar
const COSTCO_GROUPS = ['Fridge', 'Freezer', 'Pantry', 'Household', 'Kids', 'Other'];

/* ---------- local preview (screenshots only, sample data, no network) ---------- */
if (PREVIEW) {
  api.setPreviewSession(PREVIEW === 'signin' ? null : { user: { id: 'me' } });
  state.profiles = [{ user_id: 'me', display_name: 'Sam' }];
  if (Q.get('partner') === '1') state.profiles.push({ user_id: 'p', display_name: 'Riley' });
  state.queue = [];
  state.fetched = true;
  const r = (name, o = {}) => ({ id: 'x' + Math.random().toString(36).slice(2), name, ...o });
  const now = new Date().toISOString();
  const eggs = r('Eggs', { location: 'fridge', status: 'out' }), milk = r('Milk', { location: 'fridge', status: 'out' });
  state.rows = {
    ...emptyRows(),
    grocery_items: [
      r('Paper towels'), r('Birthday candles'),
      r('Eggs', { store: 'costco', note: '2 dozen' }), r('Bananas', { store: 'costco' }), r('Coffee beans', { store: 'costco' }),
      r('Sourdough bread', { store: 'wegmans' }), r('Fresh basil', { store: 'wegmans' }),
      r('Milk', { store: 'costco', checked_at: now, pantry_item_id: milk.id }), r('Yogurt', { checked_at: now }), r('Apples', { checked_at: now })
    ].filter((g) => !(g.name === 'Eggs' && Q.get('preview') === 'kitchen')),
    staples: [
      r('Eggs', { list: 'costco', category: 'Fridge', store: 'costco' }), r('Shredded cheese', { list: 'costco', category: 'Fridge', store: 'costco' }), r('Butter', { list: 'costco', category: 'Fridge', store: 'costco' }),
      r('Frozen berries', { list: 'costco', category: 'Freezer', store: 'costco' }), r('Chicken thighs', { list: 'costco', category: 'Freezer', store: 'costco' }),
      r('Coffee beans', { list: 'costco', category: 'Pantry', store: 'costco' }), r('Olive oil', { list: 'costco', category: 'Pantry', store: 'costco' }),
      r('Milk', { list: 'staples', store: 'costco' }), r('Bananas', { list: 'staples', store: 'costco' }), r('Bread', { list: 'staples', store: 'wegmans' }), r('Dish soap', { list: 'staples' })
    ],
    pantry_items: [milk, eggs, r('Chicken thighs', { location: 'freezer', status: 'have' }), r('Butter', { location: 'fridge', status: 'low' }), r('Shredded cheese', { location: 'fridge', status: 'have' }),
      r('Yogurt', { location: 'fridge', status: 'have' }), r('Hot sauce', { location: 'fridge', status: 'have' }),
      r('Frozen peas', { location: 'freezer', status: 'have' }), r('Rice', { location: 'pantry', status: 'low' })]
  };
  const today = S.localToday(T.now());
  const ch = (title, o) => ({ id: 'c' + Math.random().toString(36).slice(2), kind: 'chore', title, active: true, repeat_mode: 'after', every: 1, unit: 'week', week_of_month: null, weekday: null, months: null, assignee: null, priority: false, howto: null, ...o });
  const filt = ch('Change the air filter', { repeat_mode: 'fixed', unit: 'month', week_of_month: 4, assignee: 'me', due_date: S.addDays(today, -6), howto: 'Turn off the unit at the switch.\nSlide the old filter out; note the arrow.\nSlide the new one in, arrow toward the unit.' });
  state.rows.tasks = [
    ch('Wipe down the fridge', { every: 2, due_date: S.addDays(today, -2) }), filt,
    ch('Water the plants', { every: 3, unit: 'day', due_date: S.addDays(today, -1) }),
    ch('Take out recycling', { repeat_mode: 'fixed', every: 2, weekday: 2, assignee: 'p', due_date: S.addDays(today, 2) }),
    ch('Clean the bathrooms', { due_date: S.addDays(today, 2), assignee: 'me' }), ch('Wash the bedding', { due_date: S.addDays(today, 5) }),
    ch('Clean the gutters', { repeat_mode: 'fixed', every: 6, unit: 'month', week_of_month: 2, months: [4, 10], due_date: S.addDays(today, 60) }),
    ch('Test smoke alarms', { repeat_mode: 'fixed', every: 3, unit: 'month', week_of_month: 1, months: [3, 6, 9, 12], due_date: S.addDays(today, 25) }),
    { id: 't1', kind: 'task', title: 'Fix the squeaky door', category: 'House', priority: true, due_date: S.addDays(today, 2), active: true, repeat_mode: 'once' },
    { id: 't2', kind: 'task', title: 'Call about the gutters', category: 'House', priority: true, active: true, repeat_mode: 'once' },
    { id: 't3', kind: 'task', title: 'Hang the hallway shelf', category: 'House', active: true, repeat_mode: 'once' },
    { id: 't4', kind: 'task', title: 'Sign the field trip form', category: 'Kids', due_date: S.addDays(today, 3), active: true, repeat_mode: 'once' },
    { id: 't5', kind: 'task', title: 'Order winter boots', category: 'Kids', active: true, repeat_mode: 'once' },
    { id: 't6', kind: 'task', title: 'Return the library books', category: 'Errands', due_date: S.addDays(today, 5), active: true, repeat_mode: 'once' }
  ];
  state.rows.task_events = [
    { id: 'e1', task_id: filt.id, kind: 'done', due_date: S.addDays(today, -34), at: S.addDays(today, -34) + 'T15:00:00Z', by_user: 'me' },
    { id: 'e2', task_id: filt.id, kind: 'skip', due_date: S.addDays(today, -62), at: S.addDays(today, -62) + 'T15:00:00Z', by_user: 'me' }
  ];
  state.members = ['me', 'p'];
  // calendar sample (made up)
  const at = (d, h, m = 0) => { const x = new Date(S.parse(S.addDays(today, d))); x.setUTCHours(h + 5, m); return x.toISOString(); }; // EST
  const ev = (uid, o) => ({ uid, all_day: false, ...o });
  state.rows.calendar_events = [
    ev('s1', { kind: 'shift', shift_type: 'working', site: 'Main ED', title: 'Main ED', starts_at: at(0, 7), ends_at: at(0, 19), start_date: today, end_date: today }),
    ev('s2', { kind: 'shift', shift_type: 'on_call', all_day: true, start_date: S.addDays(today, 1), end_date: S.addDays(today, 1) }),
    ev('s3', { kind: 'shift', shift_type: 'working', site: 'Main ED', title: 'Main ED', starts_at: at(2, 19), ends_at: at(3, 7), start_date: S.addDays(today, 2), end_date: S.addDays(today, 3) }),
    ev('s4', { kind: 'shift', shift_type: 'working', site: 'Urgent care', title: 'Urgent care', starts_at: at(5, 8), ends_at: at(5, 16), start_date: S.addDays(today, 5), end_date: S.addDays(today, 5) }),
    ev('m1', { kind: 'meeting', title: null, starts_at: at(0, 9), ends_at: at(0, 9, 30), start_date: today, end_date: today }),
    ev('m2', { kind: 'meeting', title: null, starts_at: at(4, 10), ends_at: at(4, 11), start_date: S.addDays(today, 4), end_date: S.addDays(today, 4) }),
    ev('g1', { kind: 'event', title: 'Soccer practice', starts_at: at(3, 18), ends_at: at(3, 19), start_date: S.addDays(today, 3), end_date: S.addDays(today, 3) }),
    ev('e1', { kind: 'event_shift', title: 'City FC vs. Sample United', starts_at: at(1, 17, 30), ends_at: at(1, 22, 30), start_date: S.addDays(today, 1), end_date: S.addDays(today, 1) }),
    ev('e2', { kind: 'event_shift', title: 'City FC vs. River Town', starts_at: at(-12, 17), ends_at: at(-12, 22), start_date: S.addDays(today, -12), end_date: S.addDays(today, -12) }),
    ev('e3', { kind: 'event_shift', title: 'Fall concert series', starts_at: at(-30, 16), ends_at: at(-30, 23), start_date: S.addDays(today, -30), end_date: S.addDays(today, -30) })
  ];
  state.rows.calendar_sync = Q.get('calerr')
    ? [{ source: 'google', last_ok_at: new Date(Date.now() - 6 * 3600000).toISOString(), last_error: null }, { source: 'outlook', last_ok_at: new Date(Date.now() - 6 * 3600000).toISOString(), last_error: 'Feed returned 404' }]
    : [{ source: 'google', last_ok_at: new Date(Date.now() - 20 * 60000).toISOString() }, { source: 'outlook', last_ok_at: new Date(Date.now() - 20 * 60000).toISOString() }];
  state.rows.day_settings = [{ id: 1, nap_start: '13:00', nap_end: '16:00', nap_minutes: 120, dinner: '18:00', bed: '20:00', post_call_hours: 10, appliances: ['stove', 'oven', 'microwave', 'air_fryer', 'pressure_cooker', 'slow_cooker'] }];
  if (Q.get('nap')) state.rows.day_overrides = [{ date: today, nap_start: Q.get('nap'), nap_end: (() => { const [h, m] = Q.get('nap').split(':').map(Number); return `${String(h + 2).padStart(2, '0')}:${String(m).padStart(2, '0')}`; })() }];
  state.rows.kid_items = [
    { id: 'k1', kind: 'appointment', title: 'Pediatrician', starts_at: at(0, 16, 30), location: '100 Sample Street, Springfield' },
    { id: 'k7', kind: 'appointment', title: 'Swim lesson', starts_at: at(2, 20) },
    { id: 'k2', kind: 'appointment', title: 'Dentist checkup', starts_at: at(12, 10) },
    { id: 'k3', kind: 'supply', title: 'Diapers', status: 'low' }, { id: 'k4', kind: 'supply', title: 'Wipes', status: 'have' },
    { id: 'k5', kind: 'supply', title: 'Formula', status: 'have' }, { id: 'k6', kind: 'supply', title: 'Kids’ Tylenol', status: 'out' }
  ];
  const rc = (id, title, ingredients, o = {}) => ({ id, title, ingredients, steps: null, source_url: null, notes: null, created_at: now, ...o });
  state.rows.recipes = [
    rc('r1', 'Chicken tacos', '1.5 lb chicken thighs\n8 small tortillas\n1 cup shredded cheese\n2 limes\n1 onion\nTaco seasoning',
      { favorite: true, quick: true, kid_friendly: true, method: 'stove', source_url: 'https://example.com/chicken-tacos', steps: 'Season the chicken and sear 6 minutes a side.\nRest, then slice thin.\nWarm the tortillas; top with chicken, cheese, onion, and lime.', notes: 'Kids like it without onion.' }),
    rc('r2', 'Sheet pan salmon', '4 salmon fillets\n1 lb green beans\n2 tbsp olive oil\n1 lemon\nSalt', { quick: true, favorite: true, method: 'sheet_pan' }),
    rc('r3', 'Slow cooker chili', '1 lb ground beef\n1 (15 oz) can black beans\n1 (15 oz) can kidney beans\n1 can crushed tomatoes\n1 onion\n2 tbsp chili powder\nShredded cheese', { method: 'slow_cooker' }),
    rc('r4', 'Pasta with peas', '1 lb pasta\n2 cups frozen peas\n2 tbsp butter\nParmesan'),
    rc('r5', 'Lemon orzo soup', null), rc('r6', 'Recipe from example.com', null, { source_url: 'https://www.example.com/reel/abc/' })
  ];
  // Kids activities and storage totes: hide them with &noact=1 / &notote=1 to see the app before their tables are set up.
  state.noTable = [...(Q.get('noact') ? ['kid_activities'] : []), ...(Q.get('notote') ? ['storage_totes'] : [])];
  // Storage totes (made up). &find= fills the Find it box.
  const tt = (id, num, place, contents, o = {}) => ({ id, num, place, contents, notes: null, created_at: now, updated_at: now, deleted_at: null, ...o });
  state.rows.storage_totes = [
    tt('tt1', 1, 'Garage, top shelf', 'Christmas lights\nTree skirt\nOrnament hooks\nStockings\nAdvent calendar'),
    tt('tt2', 2, 'Garage, top shelf', 'Beach towels\nSand toys\nCooler bags'),
    tt('tt3', 3, 'Attic', 'Baby clothes 6–12m\nSwaddles\nBaby monitor'),
    tt('tt4', 4, 'Basement closet', 'Patio string lights\nExtension cords\nZip ties', { notes: 'Heavy, lift with two' })
  ];
  if (Q.get('find')) ui.findQ = Q.get('find');
  const ka = (id, title, o = {}) => ({ id, title, on_date: null, materials: null, link: null, notes: null, done_at: null, created_at: now, ...o });
  state.rows.kid_activities = [
    ka('a1', 'Paper snowflakes', { on_date: today, materials: 'White paper, Kid scissors' }),
    ka('a2', 'Salt dough ornaments', { on_date: S.addDays(today, 3), materials: 'Flour\nSalt\nRibbon\nPaint' }),
    ka('a3', 'Blanket fort'), ka('a4', 'Bird feeder', { link: 'https://www.example.com/bird-feeder', materials: 'Pinecones\nPeanut butter\nBirdseed' }),
    ka('a5', 'Cookie decorating', { on_date: S.addDays(today, -2), done_at: now })
  ];
  const wk0 = M.weekStart(today), mp = (d, meal, o) => ({ slot: M.slotOf(S.addDays(wk0, d), meal), date: S.addDays(wk0, d), meal, recipe_id: null, text: null, ...o });
  state.rows.meal_plan = [mp(0, 'dinner', { recipe_id: 'r1' }), mp(1, 'dinner', { text: 'Leftovers' }), mp(2, 'dinner', { recipe_id: 'r2' }), mp(4, 'dinner', { text: 'Pizza night' }), mp(5, 'dinner', { recipe_id: 'r3' })];
  const sd = S.weekdayOf(today) === 0 ? 6 : S.weekdayOf(today) - 1; // today's slot gets a dinner too
  if (![0, 1, 2, 4, 5].includes(sd)) state.rows.meal_plan.push(mp(sd, 'dinner', { recipe_id: 'r4' }));
  const tm = S.addDays(today, 1);
  if (!state.rows.meal_plan.some((m) => m.date === tm)) state.rows.meal_plan.push({ slot: M.slotOf(tm), date: tm, meal: 'dinner', recipe_id: 'r1', text: null });
  state.rows.meal_plan.push(mp(-6, 'dinner', { recipe_id: 'r3' }), mp(-3, 'dinner', { recipe_id: 'r2' }));
  if (Q.get('lunch')) { state.rows.day_settings[0].lunch_plan = true; state.rows.meal_plan.push(mp(sd, 'lunch', { text: 'Turkey sandwiches' })); }
  if (Q.get('ktab')) ui.ktab = Q.get('ktab');
  if (Q.get('msheet') === 'plan') {
    ui.plan = { slots: [
      { date: S.addDays(wk0, 3), meal: 'dinner', title: 'Sheet pan gnocchi', cur: '', on: true },
      { date: S.addDays(wk0, 4), meal: 'dinner', title: 'Pasta with peas', cur: 'Pizza night', on: false },
      { date: S.addDays(wk0, 6), meal: 'dinner', title: 'Chicken tacos', cur: '', on: true }],
      recipes: [{ title: 'Sheet pan gnocchi', method: 'sheet_pan', ingredients: '1 lb gnocchi\n1 pint cherry tomatoes\n1 red onion\n2 tbsp olive oil\nItalian sausage', steps: 'Heat the oven to 425.\nToss everything on a sheet pan.\nRoast 20 minutes.', notes: null, source_url: null, on: true }] };
  }
  if (Q.get('msheet') === 'ingrsoon') { ui.ingrDays = [0, 1, 2].map((i) => S.addDays(today, i)); ui.sheet = { type: 'ingr' }; }
  else if (Q.get('msheet') === 'kid') ui.sheet = { type: 'kid', id: 'k1' };
  else if (Q.get('msheet') === 'addcal') ui.sheet = { type: 'addcal', id: 'k1' };
  else if (Q.get('msheet') === 'dumpk') ui.sheet = { type: 'dump', k: 'kitchen' };
  else if (Q.get('msheet') === 'dumpreview') { ui.dump = splitDump('Lemon pasta from Sarah. Sheet pan gnocchi\nhttps://www.example.com/reel/abc/').map((l) => ({ ...ideaOf(l), on: true })); ui.dump[1].on = false; ui.dump[1].dup = true; ui.sheet = { type: 'dumpreview', k: 'kitchen' }; }
  else if (Q.get('msheet') === 'staple') ui.sheet = { type: 'staple', tab: 'staples' };
  else if (Q.get('msheet')) ui.sheet = Q.get('msheet') === 'recipe' ? { type: 'recipe', id: 'r1' } : Q.get('msheet') === 'meal' ? { type: 'meal', slot: M.slotOf(S.addDays(today, 1)) } : { type: Q.get('msheet') };
  state.rows.routines = [{ id: 'w1', title: 'Music class', who: 'kids', weekdays: [1, 3, 5], start_time: '09:00', end_time: '13:00', breaks: [] }, { id: 'w2', title: 'Study group', who: 'p', weekdays: [3], start_time: '09:00', end_time: '12:00', breaks: [{ from: S.addDays(today, 20), to: S.addDays(today, 40), label: 'Winter break' }] }];
  if (Q.get('msheet') === 'routine') ui.sheet = { type: 'routine', id: 'w2' };
  if (Q.get('msheet') === 'sayall') { ui.sayText = 'Fridge: milk, eggs, shredded cheese is low. Freezer: chicken thighs and frozen peas. Pantry: rice, we\'re out of olive oil.'; ui.sheet = { type: 'sayall' }; }
  if (Q.get('msheet') === 'sayreview') { ui.say = parseStock('Fridge: milk, eggs, shredded cheese is low. Freezer: chicken thighs and frozen peas. Pantry: rice, we\'re out of olive oil.', 'fridge').map((x) => ({ ...x, on: true, existing: state.rows.pantry_items.find((q) => q.name.toLowerCase() === x.name.toLowerCase())?.id || null })); ui.sheet = { type: 'sayreview' }; }
  state.rows.pantry_items.push({ id: 'lo1', name: 'Leftover chili', location: 'fridge', status: 'have', made_on: S.addDays(today, -3) });
  state.rows.cheers = [{ id: 'n1', to_user: 'me', created_by: 'p', text: 'I love you. Thank you for everything you do.', created_at: now }, { id: 'n2', to_user: 'p', created_by: 'me', text: 'You make this house a home.', created_at: now }];
  if (Q.get('cheer')) setTimeout(() => cheer(Q.get('cheer'), true), 600);
  if (Q.get('undo')) setTimeout(() => offerUndo('Done: Water the plants', () => {}), 600);
  if (Q.get('union')) state.rows.day_overrides.push({ date: today, union_day: true });
  if (Q.get('owner')) state.rows.day_settings[0].calendar_owner = Q.get('owner'); // 'me' or 'p' (see it as the partner)
  if (Q.get('cal')) ui.calTab = Q.get('cal');
  // Stress-test views: tonight's overnight shift, and the day after one.
  if (Q.get('shift') === 'night') state.rows.calendar_events[0] = ev('s1', { kind: 'shift', shift_type: 'working', site: 'Main ED', title: 'Main ED', starts_at: at(0, 19), ends_at: at(1, 7), start_date: today, end_date: S.addDays(today, 1) });
  if (Q.get('shift') === 'post') state.rows.calendar_events[0] = ev('s1', { kind: 'shift', shift_type: 'working', site: 'Main ED', title: 'Main ED', starts_at: at(-1, 19), ends_at: at(0, 7), start_date: S.addDays(today, -1), end_date: today });
  if (Q.get('oncall')) state.rows.calendar_events[0] = ev('s1', { kind: 'shift', shift_type: 'on_call', all_day: true, start_date: today, end_date: today });
  if (Q.get('tab')) ui.choreTab = Q.get('tab');
  if (Q.get('howto')) ui.howto = filt.id;
  if (Q.get('edit')) ui.sheet = { type: 'chore', id: filt.id };
  if (Q.get('sheet')) ui.sheet = { type: 'addfrom', tab: Q.get('sheet') };
  if (Q.get('preview') === 'kitchen') state.rows.grocery_items = state.rows.grocery_items.filter((g) => g.name !== 'Eggs');
  // Screen check (tools/screencheck.mjs): any sheet by type, with &sid= or the first sample row.
  if (ui.sheet && Q.get('sid')) ui.sheet.id = Q.get('sid');
  if (/^act[ctg]$/.test(Q.get('msheet') || '')) { const k = Q.get('msheet')[3]; ui.sheet = { type: 'act', k, id: (k === 'g' ? state.rows.grocery_items[0] : state.rows.tasks.find((x) => (k === 'c') === (x.kind === 'chore')))?.id }; }
  if (Q.get('rq')) ui.rq = Q.get('rq');
  if (Q.get('rchip')) ui.rchip = Q.get('rchip');
  const firstOf = { gitem: 'grocery_items', pitem: 'pantry_items', house: 'house_info', chore: 'tasks', task: 'tasks', kid: 'kid_items', routine: 'routines', recipe: 'recipes', staple: 'staples', activity: 'kid_activities', tote: 'storage_totes' };
  if (ui.sheet && !ui.sheet.id && firstOf[ui.sheet.type]) ui.sheet.id = state.rows[firstOf[ui.sheet.type]][0]?.id;
  if (ui.sheet && !ui.sheet.date) ui.sheet.date = today;
}

/* ---------- helpers ---------- */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const I = {
  home: '<path d="M3.5 11 12 3.8l8.5 7.2"/><path d="M5.5 9.6V20h13V9.6"/><path d="M10 20v-5.5h4V20"/>',
  set: '<path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="17" r="2"/>',
  ppl: '<circle cx="9" cy="8.5" r="3.3"/><path d="M3 19.5c.8-3.3 3.2-5 6-5s5.2 1.7 6 5"/><circle cx="17" cy="9.5" r="2.4"/><path d="M16.5 14.6c2.3.1 3.9 1.6 4.5 4.4"/>',
  moon: '<path d="M19.5 14.6A7.8 7.8 0 1 1 9.4 4.5a6.2 6.2 0 0 0 10.1 10.1z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.8v2M12 19.2v2M2.8 12h2M19.2 12h2M5.5 5.5l1.4 1.4M17.1 17.1l1.4 1.4M5.5 18.5l1.4-1.4M17.1 6.9l1.4-1.4"/>',
  chev: '<path d="M9 5.5 15.5 12 9 18.5"/>',
  back: '<path d="M15 5.5 8.5 12 15 18.5"/>',
  mic: '<rect x="9" y="3.5" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5"/>',
  arr: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  check: '<path d="M5 12.5 10 17.5 19 7"/>',
  cart: '<path d="M3 4.5h2.4l2.1 10.2h10.4l2-7.4H6.6"/><circle cx="9.5" cy="19" r="1.4"/><circle cx="16.5" cy="19" r="1.4"/>',
  box: '<rect x="4" y="3.5" width="16" height="17" rx="3"/><path d="M4 10h16M8 6.8v.4M8 13v3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  star: '<path d="m12 4 2.4 5 5.4.6-4 3.7 1.1 5.3L12 16l-4.9 2.6 1.1-5.3-4-3.7 5.4-.6z"/>',
  bag: '<path d="M5.5 8h13l-1 12h-11z"/><path d="M9 8V6.5a3 3 0 0 1 6 0V8"/>',
  x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  chore: '<path d="M5 12.5 9 16.5 19 6.5"/><path d="M5 19.5h14"/>',
  q: '<circle cx="12" cy="12" r="8.5"/><path d="M9.8 9.6a2.3 2.3 0 0 1 4.4.9c0 1.6-2.2 2-2.2 3.4M12 16.8v.1"/>',
  flag: '<path d="M6 20.5V4.5M6 5h10.5l-2 3.8 2 3.8H6"/>',
  reset: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9"/><path d="M4.5 4.5V9H9"/>',
  cal: '<rect x="4" y="5" width="16" height="15" rx="3"/><path d="M4 10h16M9 3v4M15 3v4"/>',
  kid: '<circle cx="12" cy="7.5" r="3"/><path d="M6.5 20c.6-4 2.8-6 5.5-6s4.9 2 5.5 6"/>',
  warn: '<path d="M12 4 21 19.5H3z"/><path d="M12 10v4.5M12 17v.1"/>',
  snow: '<path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9"/><path d="M9.5 4.5 12 6.5l2.5-2M9.5 19.5 12 17.5l2.5 2"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="3"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>'
};
const ic = (k, c = 'i') => `<svg class="${c}" viewBox="0 0 24 24" aria-hidden="true">${I[k]}</svg>`;
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => ((Math.random() * 16) | 0).toString(16)));
// Escape text, then make web links tappable (they open in a new tab). Only http(s) links.
const linkify = (t) => esc(t).replace(/https?:\/\/[^\s<]+[^\s<.,)]/g, (u) => `<a class="hlink2" href="${u}" target="_blank" rel="noopener">${u.replace(/^https?:\/\/(www\.)?/, '').slice(0, 38)}${u.length > 46 ? '…' : ''}</a>`);
const norm = (s) => String(s || '').trim().toLowerCase();
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

const THEMES = {
  blush: { name: 'Blush', group: 'Cozy', long: 'Cozy, blush and plum', sw: ['#FBEFF1', '#4A2141', '#EE9CB7'] },
  roast: { name: 'Roast', group: 'Cozy', long: 'Cozy, hojicha and oat', sw: ['#4A3F38', '#D9D1C3', '#00DDE8'] },
  night: { name: 'Night Shift', group: 'Dense', long: 'Night Shift', sw: ['#272D3F', '#DDD8CB', '#1FE6A0'] },
  bloom: { name: 'Bloom', group: 'Dense', long: 'Navy and mist', sw: ['#082856', '#D4DCE9', '#0864E6'] },
  horizon: { name: 'Horizon', group: 'Dense', long: 'Cocoa and sand', sw: ['#281710', '#E2D0C1', '#19D3C5'] },
  summit: { name: 'Summit', group: 'Dense', long: 'Storm and sky', sw: ['#2C3548', '#D5E0E9', '#FFD23F'] },
  solar: { name: 'Solar', group: 'Dense', long: 'Onyx and silver', sw: ['#121214', '#D1D4D9', '#FF5A1F'] },
  saffron: { name: 'Saffron', group: 'Cozy', long: 'Porcelain and onyx', sw: ['#ECEAE6', '#16181D', '#F2A23A'] },
  glacier: { name: 'Glacier', group: 'Cozy', long: 'Frost and fjord', sw: ['#DCEEEF', '#1F2E3D', '#FFB020'] }
};
const swatch = (a) => `<span class="sw" aria-hidden="true">${a.map((c) => `<i style="background:${c}"></i>`).join('')}</span>`;
const cozy = () => THEMES[T.apply().theme]?.group === 'Cozy';

const myId = () => api.getSession()?.user?.id;
const profileOf = (id) => state.profiles.find((p) => p.user_id === id);
const myName = () => (profileOf(myId())?.display_name || '').trim();
const partner = () => state.profiles.find((p) => p.user_id !== myId() && (p.display_name || '').trim());
const installed = () => (PREVIEW ? Q.get('installed') !== '0' : matchMedia('(display-mode: standalone)').matches || navigator.standalone === true);

function greeting() {
  const h = T.now().getHours();
  return h >= 5 && h < 12 ? 'Good morning' : h >= 12 && h < 17 ? 'Good afternoon' : 'Good evening';
}
const today = () => T.now().toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

/* ---------- rows: live views over the local copy ---------- */
const live = (t) => state.rows[t].filter((r) => !r.deleted_at);
const groceryOpen = () => live('grocery_items').filter((g) => !g.checked_at);
const groceryDone = () => live('grocery_items').filter((g) => g.checked_at).sort((a, b) => String(b.checked_at).localeCompare(String(a.checked_at)));
const onGrocery = (name, pantryId) => groceryOpen().find((g) => (pantryId && g.pantry_item_id === pantryId) || norm(g.name) === norm(name));
const pantry = () => live('pantry_items');
const outNotListed = () => pantry().filter((p) => p.status === 'out' && p.location !== LOC_SOON && !onGrocery(p.name, p.id));
const findRow = (t, id) => state.rows[t].find((r) => r[pkOf(t)] === id);

/* ---------- sync badge (real connection + queue state) ---------- */
function syncStatus() {
  if (PREVIEW) {
    const s = Q.get('sync');
    if (s === 'off') return { k: 'off', t: 'Offline · 1 waiting' };
    if (s === 'err') return { k: 'err', t: 'Sync error' };
    return { k: 'ok', t: 'Synced' };
  }
  const n = state.queue.length;
  if (!navigator.onLine || state.netFail) return { k: 'off', t: n ? `Offline · ${n} waiting` : 'Offline' };
  if (state.error) return { k: 'err', t: 'Sync error' };
  if (state.flushing || n || !state.fetched) return { k: 'busy', t: n ? 'Saving' : 'Syncing' };
  return { k: 'ok', t: 'Synced' };
}
let lastSync = '';
const badgeHtml = () => {
  const s = syncStatus();
  const just = lastSync === 'busy' && s.k === 'ok'; // a save just landed
  lastSync = s.k;
  return `<button class="sync s-${s.k} press${just ? ' just' : ''}" data-act="sync" aria-live="polite"><i></i><span>${s.t}</span></button>`;
};
function updateBadge() { document.querySelectorAll('[data-act="sync"]').forEach((b) => { b.outerHTML = badgeHtml(); }); }

/* ---------- local changes: optimistic, queued, synced in order ---------- */
function saveRows() { ls.set(K.rows, state.rows); }
function saveQueue() { ls.set(K.queue, state.queue); }

function insertRow(table, data, { conflict = null } = {}) {
  const now = new Date().toISOString();
  const row = { id: uid(), created_at: now, updated_at: now, ...data };
  state.rows[table].push(row);
  saveRows();
  if (!PREVIEW) { state.queue.push({ kind: 'row', op: 'insert', table, id: row.id, data: row, conflict }); saveQueue(); flush(); }
  return row;
}

function updateRow(table, id, patch) {
  const row = findRow(table, id);
  if (!row) return;
  Object.assign(row, patch, { updated_at: new Date().toISOString() });
  const j = justSaved.get(id); if (j) Object.assign(j.data, patch); // e.g. removed right after adding stays removed
  saveRows();
  if (PREVIEW) return;
  // Fold into a change that hasn't been sent yet, so the queue stays short.
  const pending = state.queue.find((o) => o.kind === 'row' && o.table === table && o.id === id && !o.sending);
  if (pending) Object.assign(pending.data, patch);
  else state.queue.push({ kind: 'row', op: 'update', table, id, data: { ...patch } });
  saveQueue();
  flush();
}
const removeRow = (table, id) => updateRow(table, id, { deleted_at: new Date().toISOString() });
// Bring back a soft-deleted row, even if a refresh already dropped it from this phone.
function restoreRow(table, snap) {
  if (!snap) return;
  if (!findRow(table, snap.id)) { state.rows[table].push({ ...snap }); }
  updateRow(table, snap.id, { deleted_at: null });
}

/* ---------- undo: a few seconds to take back a tap ---------- */
let undoTimer = 0;
function offerUndo(label, fn) {
  document.querySelector('.undo')?.remove();
  const el = document.createElement('div');
  el.className = 'undo';
  el.setAttribute('role', 'status');
  el.innerHTML = `<span>${esc(label)}</span><button type="button" class="press">Undo</button>`;
  const close = () => { el.classList.add('out'); document.body.classList.remove('has-undo'); setTimeout(() => el.remove(), 170); };
  el.querySelector('button').addEventListener('click', () => { clearTimeout(undoTimer); fn(); close(); document.querySelector('.cheer')?.remove(); render({ soft: true, keepFocus: '__none' }); });
  document.body.appendChild(el);
  document.body.classList.add('has-undo');
  clearTimeout(undoTimer);
  undoTimer = setTimeout(close, 6000);
}
// Undo a chore or task check-off: put its date back and mark the history entry as taken back.
function undoClose(c, prev, ev) {
  updateRow('tasks', c.id, prev);
  if (ev) updateRow('task_events', ev.id, { undone_at: new Date().toISOString() });
}

/** Save fields on a row keyed by its natural key (a date, an event uid), creating it if needed. */
function saveKeyed(table, key, patch) {
  const pk = pkOf(table);
  let row = findRow(table, key);
  if (!row) { row = { [pk]: key }; state.rows[table].push(row); }
  Object.assign(row, patch);
  saveRows();
  if (PREVIEW) return row;
  const pending = state.queue.find((o) => o.kind === 'keyed' && o.table === table && o.key === key && !o.sending);
  if (pending) Object.assign(pending.data, patch);
  else state.queue.push({ kind: 'keyed', table, key, data: { ...patch } });
  saveQueue();
  flush();
  return row;
}

/* ---------- server sync ---------- */
let pulling = null;
async function pull() {
  if (PREVIEW || !api.getSession()) return;
  if (pulling) return pulling;
  pulling = (async () => {
    try {
      const members = await api.rest('household_members?select=user_id');
      state.member = !!members && members.some((m) => m.user_id === myId());
      state.members = (members || []).map((m) => m.user_id);
      if (!state.member) {
        state.error = "This account isn't in the household yet. Add its user ID to household_members (README, step 4).";
      } else {
        const [profiles, history, ...tables] = await Promise.all([
          api.rest('profiles?select=user_id,display_name,updated_at&deleted_at=is.null'),
          // Where each item was bought before, including cleared ones: new adds go to that store.
          api.rest('grocery_items?select=name,store&store=not.is.null&order=updated_at.desc&limit=500'),
          ...TABLES.map((t) => (OPTIONAL.has(t) ? api.rest(tableQuery(t)).catch((e) => { if (e.network || e.signedOut) throw e; return null; }) : api.rest(tableQuery(t))))
        ]);
        const mem = {};
        for (const h of history) if (!(norm(h.name) in mem)) mem[norm(h.name)] = h.store;
        state.storeMemory = mem;
        ls.set(K.stores, mem);
        state.profiles = profiles;
        TABLES.forEach((t, i) => { if (tables[i]) state.rows[t] = tables[i]; });
        state.noTable = TABLES.filter((t, i) => OPTIONAL.has(t) && !tables[i]); ls.set(K.notable, state.noTable);
        overlayQueue();
        ls.set(K.profiles, state.profiles);
        saveRows();
        if (state.error && !state.queue.length) state.error = null;
      }
      state.fetched = true;
      state.netFail = false;
    } catch (e) { onErr(e); }
    render({ soft: true });
    flush();
  })();
  try { await pulling; } finally { pulling = null; }
}

// Rows saved in the last few seconds: a refresh that started before the save finished won't have them yet.
const justSaved = new Map();
// Server rows plus local changes that haven't synced yet, so nothing flickers back.
function overlayQueue() {
  const now = Date.now();
  for (const [id, j] of justSaved) {
    if (j.until < now) { justSaved.delete(id); continue; }
    const rows = state.rows[j.table];
    if (!rows.some((r) => r.id === id)) rows.push({ ...j.data });
  }
  for (const o of state.queue) {
    if (o.kind === 'profile') {
      const me = profileOf(myId());
      if (me) me.display_name = o.data.display_name; else state.profiles.push({ user_id: myId(), display_name: o.data.display_name });
      continue;
    }
    if (o.kind === 'keyed') {
      const rows = state.rows[o.table], row = rows.find((r) => r[pkOf(o.table)] === o.key);
      if (row) Object.assign(row, o.data); else rows.push({ [pkOf(o.table)]: o.key, ...o.data });
      continue;
    }
    const rows = state.rows[o.table], row = rows.find((r) => r.id === o.id);
    if (row) Object.assign(row, o.data);
    else if (o.op === 'insert') rows.push({ ...o.data });
  }
}

async function flush() {
  if (PREVIEW || state.flushing || !state.queue.length || !navigator.onLine || !api.getSession() || !state.member) return updateBadge();
  state.flushing = true; updateBadge();
  try {
    while (state.queue.length) {
      const op = state.queue[0];
      op.sending = true;
      try {
        if (op.kind === 'profile') {
          const rows = await api.rest('profiles?on_conflict=user_id', {
            method: 'POST',
            prefer: 'resolution=merge-duplicates,return=representation',
            body: { user_id: myId(), display_name: op.data.display_name }
          });
          if (rows && rows[0]) upsertProfile(rows[0]);
        } else if (op.kind === 'keyed') {
          const pk = pkOf(op.table);
          await api.rest(`${op.table}?on_conflict=${pk}`, { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: { [pk]: op.key, ...op.data } });
        } else if (op.op === 'insert') {
          const { created_at, updated_at, ...body } = op.data; // server sets the clocks
          if (op.table === 'task_events') { delete body.created_at; }
          // A conflict target means "record once": the other phone may already have written it.
          await api.rest(`${op.table}?on_conflict=${op.conflict || 'id'}`, { method: 'POST', prefer: `resolution=${op.conflict ? 'ignore' : 'merge'}-duplicates,return=minimal`, body });
          justSaved.set(op.id, { table: op.table, data: op.data, until: Date.now() + 15000 });
        } else {
          const { updated_at, ...body } = op.data;
          await api.rest(`${op.table}?id=eq.${encodeURIComponent(op.id)}`, { method: 'PATCH', prefer: 'return=minimal', body });
        }
      } catch (e) {
        op.sending = false;
        // A change the server rejects outright would block everything behind it: drop it and say so.
        if (!e.network && !e.signedOut && e.status >= 400 && e.status < 500 && ![401, 408, 429].includes(e.status)) {
          state.queue.shift(); saveQueue();
          state.error = `A change couldn't be saved: ${e.message}`;
          continue;
        }
        throw e;
      }
      state.queue.shift();
      saveQueue();
    }
    if (!state.error || state.error.startsWith('Something')) state.error = null;
    state.netFail = false;
  } catch (e) { onErr(e); }
  state.flushing = false;
  updateBadge();
}

function onErr(e) {
  if (e.signedOut) { resetLocal(); render(); return; }
  if (e.network) { state.netFail = true; return; }
  state.error = e.message || 'Something went wrong';
}

function upsertProfile(row) {
  const i = state.profiles.findIndex((p) => p.user_id === row.user_id);
  if (i < 0) state.profiles.push(row); else state.profiles[i] = { ...state.profiles[i], ...row };
  ls.set(K.profiles, state.profiles);
}

function saveName(name) {
  name = name.trim().slice(0, 40);
  if (!name || name === myName()) return;
  upsertProfile({ user_id: myId(), display_name: name });
  if (PREVIEW) return render({ soft: true });
  state.queue = state.queue.filter((o) => o.kind !== 'profile' || o.sending);
  state.queue.push({ kind: 'profile', data: { display_name: name }, at: new Date().toISOString() });
  saveQueue();
  updateBadge();
  flush();
}

function resetLocal() {
  state.storeMemory = {}; ls.del(K.stores);
  state.profiles = []; state.rows = emptyRows(); state.queue = []; state.fetched = false; state.error = null; state.netFail = false; state.member = true;
  ls.del(K.profiles); ls.del(K.rows); ls.del(K.queue);
}

/* ---------- actions ---------- */
function addGrocery(name, extra = {}) {
  name = name.trim().slice(0, 80);
  if (!name) return null;
  const dup = onGrocery(name, extra.pantry_item_id);
  if (dup) return dup;
  // Pick the store: where it was last bought, else its staple or Costco list entry, else Unsorted.
  if (!('store' in extra)) {
    const s = live('staples').find((x) => norm(x.name) === norm(name) && x.store);
    extra.store = state.storeMemory[norm(name)] || (s ? s.store : null);
  }
  return insertRow('grocery_items', { name, store: null, note: null, pantry_item_id: null, checked_at: null, ...extra });
}

function toggleGrocery(id) {
  const g = findRow('grocery_items', id);
  if (!g) return;
  const checked = !g.checked_at;
  updateRow('grocery_items', id, { checked_at: checked ? new Date().toISOString() : null });
  // Bought it: the kitchen has it again.
  if (checked) {
    const p = (g.pantry_item_id && findRow('pantry_items', g.pantry_item_id)) || pantry().find((x) => norm(x.name) === norm(g.name) && x.status !== 'have');
    if (p && p.status !== 'have') updateRow('pantry_items', p.id, { status: 'have' });
  }
}

function sendToGrocery(p) { return addGrocery(p.name, { pantry_item_id: p.id }); }

/* ---------- screens ---------- */
let destroyFx = null;

function signinView() {
  const ready = api.configured || PREVIEW;
  return `<canvas class="fx" aria-hidden="true"></canvas>
  <main class="si">
    <div class="si-in">
      <div class="mark rise">${ic('home')}</div>
      <h1 class="rise d1">Home</h1>
      <p class="sub rise d1">Your household, on both phones.</p>
      <form class="form rise d2" data-form="signin" novalidate>
        <label class="lbl" for="em">Email</label>
        <input class="in" id="em" name="email" type="email" autocomplete="username" inputmode="email" autocapitalize="off" spellcheck="false" required>
        <label class="lbl" for="pw">Password</label>
        <input class="in" id="pw" name="password" type="password" autocomplete="current-password" required>
        <p class="err" id="err" role="alert" hidden></p>
        <button class="pri press" type="submit" ${ready ? '' : 'disabled'}>Sign in ${ic('arr')}</button>
        <p class="foot">${ready ? 'Stays signed in on this phone.' : 'Setup needed: add the project URL and key to config.js.'}</p>
      </form>
    </div>
  </main>`;
}

function steps() {
  return [
    { done: !!myName(), title: 'Add your name', body: 'So the app shows your name, not your email.', go: '#/settings' },
    { done: installed(), title: 'Add Home to your home screen', body: 'In Safari, tap Share, then Add to Home Screen. It opens full screen and stays signed in.' },
    { done: !!partner() || ls.get(K.later, false), title: 'Get your partner signed in', body: 'Open Home on their phone, add it to the home screen, and sign in.', later: true }
  ];
}

function phoneLine(th) {
  if (th.theme !== 'night') return THEMES[th.theme].long;
  if (th.dimmed) return 'Night Shift, dimmed until 6 AM';
  return th.dimOn ? 'Night Shift, dims at 10 PM' : 'Night Shift';
}

// Pages you reach from a link get a back button to where they came from.
const BACK = { events: ['#/settings', 'Settings'], calendar: ['#/home', 'Today'], kids: ['#/home', 'Today'], reset: ['#/chores', 'Chores'], house: ['#/settings', 'Settings'], storage: ['#/settings', 'Settings'], tote: ['#/storage', 'Storage'] };
function header(eyebrow, title) {
  const b = BACK[route()];
  const back = b ? `<a class="back press" href="${b[0]}" aria-label="Back to ${b[1]}">${ic('back')}${b[1]}</a>` : '';
  return `<header class="hd">${back}<div class="top"><p class="eyebrow">${eyebrow}</p>${badgeHtml()}</div><h1>${title}</h1></header>`;
}

function dock(on) {
  const b = (k, label, icon) => `<a class="press${on === k ? ' on' : ''}" href="#/${k}" ${on === k ? 'aria-current="page"' : ''}>${ic(icon)}${label}</a>`;
  return `<nav class="dockwrap" aria-label="Main"><div class="dock">${b('home', 'Today', 'home')}${b('grocery', 'Grocery', 'cart')}${b('kitchen', 'Kitchen', 'box')}${b('chores', 'Chores', 'chore')}${b('settings', 'Settings', 'set')}</div></nav>`;
}

function resetCard() {
  const today = todayStr();
  if (S.weekdayOf(today) !== 0) return '';
  const n = missed(today).filter(S.resetsWeekly).length;
  return n ? `<a class="card press rise d1" href="#/reset"><div class="ic">${ic('reset')}</div><div><b>Sunday reset</b><small>${plural(n, 'chore')} to start fresh</small></div></a>` : '';
}

/* --- grocery --- */
const sec = (a, b = '') => `<div class="sec"><b>${a}</b><span>${b}</span></div>`;
const cbx = (on, id) => `<button class="cb${on ? ' on' : ''} press" data-act="gcheck" data-id="${id}" role="checkbox" aria-checked="${on}" aria-label="${on ? 'Uncheck' : 'Check off'}">${on ? ic('check') : ''}</button>`;

function groceryRow(g) {
  const done = !!g.checked_at;
  return `<div class="it${done ? ' done' : ''}">${cbx(done, g.id)}
    <button class="nm" data-act="gitem" data-id="${g.id}">${esc(g.name)}${g.note ? `<small>${esc(g.note)}</small>` : ''}</button>
    ${!done && !g.store ? `<button class="tag press" data-act="gitem" data-direct="1" data-id="${g.id}">Tag store</button>` : ''}</div>`;
}

// Store mode: the aisle each item is in, using its Costco-list category as a hint.
const aisleFor = (g) => A.aisleOf(g.name, live('staples').find((x) => norm(x.name) === norm(g.name))?.category);
const byAisle = (a, b) => (A.aisleRank(aisleFor(a)) - A.aisleRank(aisleFor(b))) || a.name.localeCompare(b.name);
function groceryView() {
  const open = groceryOpen(), done = groceryDone();
  const groups = [['none', 'No store yet'], ...STORES].map(([k, label]) => [k, label, open.filter((g) => (k === 'none' ? !g.store : g.store === k))]).filter(([, , items]) => items.length);
  const openKey = groups.some(([k]) => k === ui.gstore) ? ui.gstore : ui.gstore === 'closed' ? null : groups[0]?.[0];
  const body = (k, items) => {
    const byA = A.AISLES.map((a) => [a, items.filter((g) => aisleFor(g) === a).sort((x, y) => x.name.localeCompare(y.name))]).filter(([, its]) => its.length);
    return byA.length > 1 ? byA.map(([a, its]) => `<p class="aisle">${esc(a)}</p><div class="list instore">${its.map(groceryRow).join('')}</div>`).join('') : `<div class="list instore">${items.sort(byAisle).map(groceryRow).join('')}</div>`;
  };
  const acc = groups.map(([k, label, items]) => {
    const on = k === openKey;
    return `<section class="acc${on ? ' on' : ''}"><button class="acch press" data-act="gacc" data-v="${k}" aria-expanded="${on}" aria-controls="acc-${k}"><b>${esc(label)}</b><span class="n">${items.length}</span>${ic('chev')}</button>${on ? `<div class="accb" id="acc-${k}">${body(k, items)}</div>` : ''}</section>`;
  }).join('');
  return `${header(open.length ? `${open.length} to get` : 'All set', 'Grocery')}
  <main>
    <form class="qa rise" data-form="gadd" autocomplete="off">
      <div class="row"><input class="fld" name="name" type="text" placeholder="${cozy() ? 'What do we need?' : 'Add an item'}" maxlength="80" enterkeyhint="done" aria-label="Add an item">
      <button class="add press" type="submit" aria-label="Add">${ic('plus')}<span>Add</span></button></div>
      <div class="chips"><button type="button" class="chip press" data-act="addfrom" data-tab="staples">${ic('star')}Staples</button><button type="button" class="chip press" data-act="addfrom" data-tab="costco">${ic('bag')}Buy at Costco</button></div>
    </form>
    ${!open.length && !done.length ? `<p class="empty">Nothing on the list. Add things as you think of them, or tap Staples.</p>` : ''}
    ${acc ? `<div class="accs rise d1">${acc}</div>` : ''}
    ${done.length ? `<div class="sec"><b>Got it</b><button class="clear press" data-act="gclear">Clear ${done.length}</button></div><div class="list">${done.map(groceryRow).join('')}</div>` : ''}
  </main>
  ${dock('grocery')}`;
}

/* --- kitchen --- */
function hlo(p) {
  const b = (s, label) => `<button class="${p.status === s ? s[0] : ''}" data-act="pstat" data-id="${p.id}" data-s="${s}" aria-pressed="${p.status === s}">${label}</button>`;
  return `<span class="hlo" role="group" aria-label="${esc(p.name)} status">${b('have', 'Have')}${b('low', 'Low')}${b('out', 'Out')}</span>`;
}

function pantryRow(p) {
  let sub = '';
  if (p.status === 'out') {
    sub = onGrocery(p.name, p.id)
      ? `<span class="onlist">${ic('check')}On grocery</span>`
      : `<span class="send press" data-act="psend" data-id="${p.id}" role="button">${ic('plus')}Grocery</span>`;
  }
  const age = p.made_on ? `<span class="age${ageDays(p) >= 3 ? ' old' : ''}">${esc(ageLabel(p))}</span>` : '';
  return `<div class="it"><div class="nm"><button class="nmb" data-act="pitem" data-id="${p.id}">${esc(p.name)}</button>${age}${sub}</div>${hlo(p)}</div>`;
}

function stockView() {
  const loc = ui.loc;
  const here = pantry().filter((p) => p.location === loc).sort((a, b) => a.name.localeCompare(b.name));
  const need = outNotListed();
  const seg = LOCS.map(([k, label]) => k === LOC_SOON
    ? `<span class="soon" aria-disabled="true">Garage<br>soon</span>`
    : `<button class="${k === loc ? 'on' : ''}" data-act="loc" data-loc="${k}" aria-pressed="${k === loc}" aria-label="${label}">${LOC_SHORT[k] || label}</button>`).join('');
  const hero = need.length ? `<div class="stack rise" style="margin:14px 0 26px"><section class="hero sum">
      <p class="eyebrow">Out</p>
      <h2>${esc(need[0].name)}${need.length > 1 ? ` and ${plural(need.length - 1, 'more', 'more')}` : ''}</h2>
      <p>${need.length > 1 ? 'Out, and not on the grocery list yet.' : `Out${need[0].location !== loc ? ` in the ${locName(need[0].location).toLowerCase()}` : ''}, and not on the grocery list yet.`}</p>
      <button class="pri press" data-act="psendall">${ic('cart')}${need.length > 1 ? `Add ${need.length} to grocery` : 'Add to grocery'}</button>
    </section></div>` : '';
  const block = (s, label) => { const items = here.filter((p) => p.status === s); return items.length ? `${sec(label, items.length)}<div class="list">${items.map(pantryRow).join('')}</div>` : ''; };
  return `${header(`${locName(loc)} · ${plural(here.length, 'item')}`, 'Kitchen')}
  <main>
    ${kseg()}
    <div class="seg rise" role="group" aria-label="Location">${seg}</div>
    ${hero}
    <form class="qa slim rise" data-form="padd" autocomplete="off"><div class="row">
      <input class="fld" name="name" type="text" placeholder="Add to ${locName(loc).toLowerCase()}" maxlength="80" enterkeyhint="done" aria-label="Add to ${locName(loc).toLowerCase()}">
      <button class="add press" type="submit" aria-label="Add">${ic('plus')}</button></div>
      <div class="chips"><button type="button" class="chip press" data-act="sayall">${ic('mic')}Say it all</button>${loc === 'fridge' ? `<button type="button" class="chip press" data-act="leftover">${ic('plus')}Leftovers</button>` : ''}</div></form>
    ${!here.length ? `<p class="empty">Nothing in the ${locName(loc).toLowerCase()} yet. Add what you keep here, then mark it Low or Out when it runs down.</p>` : ''}
    ${block('out', 'Out')}${block('low', 'Low')}${block('have', 'Have')}
  </main>
  ${dock('kitchen')}`;
}

/* --- meals and recipes (Kitchen tab: Stock | Meals | Recipes) --- */
const KTABS = [['stock', 'Stock'], ['meals', 'Meals'], ['recipes', 'Recipes']];
const kseg = () => `<div class="seg ktabs rise" role="group" aria-label="Kitchen">${KTABS.map(([k, l]) => `<button class="${ui.ktab === k ? 'on' : ''}" data-act="ktab" data-v="${k}" aria-pressed="${ui.ktab === k}">${l}</button>`).join('')}</div>`;
function kitchenView() { return ui.ktab === 'meals' ? mealsView() : ui.ktab === 'recipes' ? recipesView() : stockView(); }

const recipes = () => live('recipes').sort((a, b) => (!!a.never_again - !!b.never_again) || (!!b.favorite - !!a.favorite) || a.title.localeCompare(b.title)); // starred first, never-again last
const lunchOn = () => !!daySet().lunch_plan;
const autoGrocery = () => daySet().auto_grocery !== false; // on unless turned off
// Plan a meal. When a recipe goes on a day (today or later), what it needs that the kitchen doesn't have goes on the
// grocery list, tagged with the day. Clearing or swapping the meal takes back what it added that isn't bought yet.
function setMeal(slot, { recipe_id = null, text = null }) {
  const [date, meal] = slot.split(':');
  const w0 = M.weekStart(date), wk = [0, 1, 2, 3, 4, 5, 6].map((i) => M.slotOf(S.addDays(w0, i)));
  const fullBefore = wk.every((x) => mealOf(x));
  const before = findRow('meal_plan', slot);
  if (before && before.recipe_id !== recipe_id) unplanGrocery(slot);
  saveKeyed('meal_plan', slot, { date, meal, recipe_id, text });
  if (recipe_id && autoGrocery() && date >= todayStr()) addForMeal(slot);
  if (before && before.recipe_id && before.recipe_id !== recipe_id) topUpGrocery();
  if (!fullBefore && meal === 'dinner' && wk.every((x) => mealOf(x))) setTimeout(() => cheer('meals', true), 300);
}
function addForMeal(slot) {
  const m = mealOf(slot), r = m && m.recipe_id ? findRow('recipes', m.recipe_id) : null;
  if (!r || r.deleted_at) return 0;
  const have = pantry().filter((p) => p.status === 'have').map((p) => p.name);
  const need = M.missingFor(r.ingredients, have, groceryOpen().map((g) => g.name));
  for (const x of need) addGrocery(x.name, { note: [x.qty, `for ${r.title}`].filter(Boolean).join(' · ').slice(0, 120), from_slot: slot });
  return need.length;
}
function unplanGrocery(slot) { groceryOpen().filter((g) => g.from_slot === slot).forEach((g) => removeRow('grocery_items', g.id)); }
// After taking items back, re-add anything another planned meal still needs.
function topUpGrocery() {
  if (!autoGrocery()) return;
  const td = todayStr(), end = S.addDays(td, 14);
  live('meal_plan').filter((m) => m.recipe_id && m.date >= td && m.date <= end).forEach((m) => addForMeal(m.slot));
}
const GEAR = [['stove', 'Stove'], ['oven', 'Oven'], ['microwave', 'Microwave'], ['air_fryer', 'Air fryer'], ['pressure_cooker', 'Pressure cooker'], ['slow_cooker', 'Slow cooker'], ['grill', 'Grill']];
const gear = () => (Array.isArray(daySet().appliances) ? daySet().appliances : []);
const mealOf = (slot) => { const m = findRow('meal_plan', slot); return m && (m.recipe_id || m.text) ? m : null; };
function mealTitle(m) {
  if (!m) return '';
  if (!m.recipe_id) return m.text || '';
  const r = findRow('recipes', m.recipe_id);
  return r && !r.deleted_at ? r.title : m.text || 'Recipe removed';
}
const shortDay = (d, o) => new Date(S.parse(d)).toLocaleDateString(undefined, { timeZone: 'UTC', ...o });
const weekDays = () => { const w0 = S.addDays(M.weekStart(todayStr()), ui.week * 7); return [0, 1, 2, 3, 4, 5, 6].map((i) => S.addDays(w0, i)); };
const weekRange = (days) => `${shortDay(days[0], { month: 'short', day: 'numeric' })} – ${shortDay(days[6], days[0].slice(5, 7) === days[6].slice(5, 7) ? { day: 'numeric' } : { month: 'short', day: 'numeric' })}`;
const ingCount = (r) => M.ingredientLines(r && r.ingredients).length;
const awayOn = (d) => D.awayAtDinner(d, calRows(), activations(), { dinner: hm(daySet().dinner), tz: TZ });
const onCallOn = (d) => statusOf(d).type === 'on_call' && !awayOn(d);
// The last day a recipe was on the plan, before today.
function lastHad(id) {
  const td = todayStr();
  return live('meal_plan').filter((m) => m.recipe_id === id && m.date < td).reduce((a, m) => (m.date > a ? m.date : a), '');
}
const hadLine = (r) => { const d = lastHad(r.id); return d ? `had ${M.agoLabel(d, todayStr())}` : 'not had yet'; };
const tagLine = (r) => [r.never_again && 'Not again', M.methodLabel(r.method), r.quick && 'Quick', r.kid_friendly && 'Kids like it'].filter(Boolean).join(' · ');
// Freezer items needed for a day's planned meals: [{ item, recipe }].
function thawFor(date) {
  const frozen = pantry().filter((p) => (p.location === 'freezer' || p.location === 'garage_freezer') && p.status !== 'out');
  const out = [];
  for (const meal of ['lunch', 'dinner']) {
    const m = mealOf(M.slotOf(date, meal)), r = m && m.recipe_id ? findRow('recipes', m.recipe_id) : null;
    if (!r || r.deleted_at) continue;
    const hits = M.freezerHits(r.ingredients, frozen.map((p) => p.name));
    for (const p of frozen.filter((x) => hits.includes(x.name))) if (!out.some((o) => o.item.id === p.id)) out.push({ item: p, recipe: r });
  }
  return out;
}
// The next three days, for shopping ahead.
const soonDays = () => [0, 1, 2].map((i) => S.addDays(todayStr(), i));
function shopCard() {
  const groups = ingrGroups(soonDays()), need = groups.flatMap((g) => g.items.filter((x) => !x.listed && !x.kit));
  if (!need.length) return '';
  const titles = groups.filter((g) => g.items.some((x) => !x.listed && !x.kit)).map((g) => g.r.title);
  return `<button class="card press rise d1 cardbtn" data-act="shopsoon"><div class="ic">${ic('cart')}</div><div><b>Shop for the next few days</b><small>${plural(need.length, 'thing')} for ${esc(titles.length > 2 ? `${titles.slice(0, 2).join(', ')} and more` : titles.join(' and '))} ${need.length === 1 ? 'isn’t' : 'aren’t'} on the list yet.</small></div>${ic('chev')}</button>`;
}
function planNextCard(td) {
  const wd = S.weekdayOf(td);
  if (!(wd >= 4 || wd === 0)) return ''; // Thursday through Sunday
  const w0 = S.addDays(M.weekStart(td), 7), days = [0, 1, 2, 3, 4, 5, 6].map((i) => S.addDays(w0, i));
  const n = days.filter((d) => mealOf(M.slotOf(d))).length;
  if (n >= 4) return '';
  return `<button class="card press rise d1 cardbtn" data-act="plannext"><div class="ic">${ic('cal')}</div><div><b>Plan next week’s dinners</b><small>${n ? `${n} of 7 planned` : 'Nothing planned yet'} for ${weekRange(days)}. Plan early so there’s time to shop.</small></div>${ic('chev')}</button>`;
}
function thawCard(td) {
  const morning = +nowHM().slice(0, 2) < 14;
  const today = morning ? thawFor(td) : [], tom = thawFor(S.addDays(td, 1));
  const all = [...today.map((x) => ({ ...x, when: 'tonight’s' })), ...tom.map((x) => ({ ...x, when: 'tomorrow’s' }))];
  if (!all.length) return '';
  const names = all.map((x) => x.item.name), first = all[0];
  const what = names.length > 2 ? `${names.slice(0, -1).join(', ')}, and ${names.at(-1)}` : names.join(' and ');
  return `<div class="card thaw rise d1"><div class="ic">${ic('snow')}</div><div><b>${today.length ? 'Thaw now' : 'Thaw tonight'}</b><small>Move ${esc(what.toLowerCase())} to the fridge for ${first.when} ${esc(first.recipe.title)}.</small></div><button class="mini press go" data-act="thawed" data-ids="${all.map((x) => x.item.id).join(',')}">Moved it</button></div>`;
}

// Planned meals that "Clear the week" would clear: today on (past days stay, for "last had").
const clearable = () => { const td = todayStr(), days = weekDays().filter((d) => d >= td); return live('meal_plan').filter((m) => days.includes(m.date) && (m.recipe_id || m.text)); };
function mealsView() {
  const days = weekDays(), td = todayStr(), lunch = lunchOn();
  const planned = days.filter((d) => mealOf(M.slotOf(d))).length;
  const line = (d, meal) => {
    const slot = M.slotOf(d, meal), m = mealOf(slot);
    const r = m && m.recipe_id ? findRow('recipes', m.recipe_id) : null, n = ingCount(r);
    const tag = meal === 'lunch' ? '<span class="ml">Lunch</span>' : '';
    return m
      ? `<button class="m press${meal === 'lunch' ? ' lu' : ''}" data-act="mslot" data-slot="${slot}">${tag}<span>${r && r.favorite ? `<span class="favi">${ic('star')}</span>` : ''}${esc(mealTitle(m))}</span>${r ? `<small>${esc(M.methodLabel(r.method) || 'Recipe')}${n ? ` · ${plural(n, 'ingredient')}` : ''}</small>` : ''}</button>`
      : `<button class="m open press${meal === 'lunch' ? ' lu' : ''}" data-act="mslot" data-slot="${slot}">+ ${meal === 'lunch' ? 'Lunch' : awayOn(d) ? 'Plan a smaller dinner' : 'Plan dinner'}</button>`;
  };
  const rows = days.map((d) => `<div class="pday${d === td ? ' today' : ''}${d < td ? ' past' : ''}"><span class="d"><b>${shortDay(d, { weekday: 'short' })}</b>${shortDay(d, { month: 'short', day: 'numeric' })}${awayOn(d) ? '<i class="dtag">Shift</i>' : onCallOn(d) ? '<i class="dtag">On call</i>' : ''}</span><div class="ms">${line(d, 'dinner')}${lunch ? line(d, 'lunch') : ''}</div></div>`).join('');
  const nav = `<div class="wk"><button class="press" data-act="wk" data-v="-1" aria-label="Last week">‹ Last</button><button class="press wkn" data-act="wk" data-v="0"><b>${weekRange(days)}</b>${ui.week ? '<small>Back to this week</small>' : ''}</button><button class="press" data-act="wk" data-v="1" aria-label="Next week">Next ›</button></div>`;
  return `${header(`${planned} of 7 dinners planned`, 'Meals')}
  <main>
    ${kseg()}${nav}
    <div class="list plan rise d1">${rows}</div>
    <div class="two rise d2"><button class="pri press" data-act="iopen">${ic('cart')}Ingredients to grocery</button><button class="ghost press" data-act="aiopen">${ic('copy')}Copy for AI</button></div>
    <button class="more press rise d2" data-act="planopen">${ic('plus')}Paste the AI’s plan</button>
    ${clearable().length ? `<button class="clear wkclear press" data-act="wkclear">${ic('x')}Clear ${ui.week ? 'that week' : 'the rest of this week'} (${plural(clearable().length, 'meal')})</button>` : ''}
  </main>
  ${dock('kitchen')}`;
}

const star = (r) => `<button class="flag fav press${r.favorite ? ' on' : ''}" data-act="rfav" data-id="${r.id}" aria-pressed="${!!r.favorite}" aria-label="${r.favorite ? 'Unstar' : 'Star'} ${esc(r.title)}">${ic('star')}</button>`;
function recipesView() {
  const rs = recipes();
  // An idea is a recipe with just a name (and maybe a link): no ingredients or steps yet.
  const isIdea = (r) => !ingCount(r) && !String(r.steps || '').trim();
  const ideas = rs.filter(isIdea), full = rs.filter((r) => !isIdea(r));
  const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
  const RCHIPS = [['all', 'All'], ['fav', 'Starred'], ['quick', 'Quick'], ['kids', 'Kids like it'], ['ideas', 'Ideas']];
  const row = (r) => { const n = ingCount(r); return `<div class="it"><button class="nm" data-act="ritem" data-id="${r.id}">${esc(r.title)}<small>${[tagLine(r), n ? plural(n, 'ingredient') : isIdea(r) ? (r.source_url ? `Idea · ${esc(host(r.source_url))}` : 'Idea, no recipe yet') : 'No ingredients yet', isIdea(r) ? '' : hadLine(r)].filter(Boolean).join(' · ')}</small></button>${star(r)}</div>`; };
  return `${header(rs.length ? plural(rs.length, 'recipe') : 'Recipe box', 'Recipes')}
  <main>
    ${kseg()}
    <form class="qa slim rise" data-form="radd" autocomplete="off"><div class="row">
      <input class="fld" name="name" type="text" placeholder="Add a recipe" maxlength="120" enterkeyhint="done" aria-label="Recipe name">
      <button class="add press" type="submit" aria-label="Add">${ic('plus')}</button></div></form>
    <button class="more press rise d1" data-act="pasteopen">${ic('copy')}Paste a whole recipe</button>
    <button class="more press rise d1" data-act="dumpopen" data-k="kitchen">${ic('mic')}Brain dump recipe ideas</button>
    ${rs.length > 3 ? `<form class="qa slim rise d1 rsearch" data-form="rfind" role="search" autocomplete="off"><label class="lbl" for="rq">Search recipes</label><div class="row"><input class="fld" id="rq" name="q" type="search" value="${esc(ui.rq || '')}" placeholder="Name or ingredient" enterkeyhint="search" maxlength="60" autocapitalize="off" spellcheck="false"></div></form>
    <div class="fchips rise d1" role="group" aria-label="Filter recipes">${RCHIPS.map(([k, l]) => `<button class="fchip press${(ui.rchip || 'all') === k ? ' on' : ''}" data-act="rchip" data-v="${k}" aria-pressed="${(ui.rchip || 'all') === k}">${(ui.rchip || 'all') === k ? ic('check') : ''}${l}</button>`).join('')}</div>` : ''}
    <div id="rres">${recipeResults(ideas, full, row)}</div>
    ${rs.length ? '' : '<p class="empty">No recipes yet. Add one by name, paste a whole recipe, or brain dump ideas and fill them in later.</p>'}
  </main>
  ${dock('kitchen')}`;
}

// The recipe list under the search box: filtered by the chip and the typed words (name or ingredients).
function recipeResults(ideas, full, row) {
  const q = norm(ui.rq || ''), c = ui.rchip || 'all';
  const ok = (r) => (!q || norm(`${r.title} ${r.ingredients || ''}`).includes(q))
    && (c === 'all' || (c === 'fav' && r.favorite) || (c === 'quick' && r.quick) || (c === 'kids' && r.kid_friendly) || (c === 'ideas' && ideas.includes(r)));
  const i2 = ideas.filter(ok), f2 = full.filter(ok);
  if ((q || c !== 'all') && !i2.length && !f2.length) return `<p class="empty">No recipes match. Try fewer words, or tap All.</p>`;
  return `${i2.length ? `${sec('Ideas', i2.length)}<div class="list rise d1">${i2.map(row).join('')}</div>` : ''}${f2.length ? `${i2.length ? sec('Recipes', f2.length) : ''}<div class="list rise d1">${f2.map(row).join('')}</div>` : ''}`;
}
const WANTS = ['Lighter', 'Comfort food', 'Quick', 'Pasta', 'Chicken', 'Mexican', 'Asian', 'Soup', 'Kid favorite', 'Something new'];
function mealSheet(slot) {
  const [date, meal] = String(slot).split(':');
  if (!date || !meal) return '';
  const m = findRow('meal_plan', slot) || {};
  const rs = recipes();
  const favs = rs.filter((r) => r.favorite && r.id !== m.recipe_id).sort((a, b) => lastHad(a.id).localeCompare(lastHad(b.id))); // longest ago first
  return `<h2>${shortDay(date, { weekday: 'short', month: 'short', day: 'numeric' })} · ${meal === 'lunch' ? 'Lunch' : 'Dinner'}<button class="lnk" data-act="close">Done</button></h2>
    <form class="qa slim" data-form="mtext" autocomplete="off" style="margin:0 0 6px"><div class="row">
      <input class="fld" name="name" type="text" placeholder="Type it (leftovers, pizza night…)" value="${esc(m.recipe_id ? '' : m.text || '')}" maxlength="120" enterkeyhint="done" aria-label="Meal">
      <button class="add press" type="submit" aria-label="Save">${ic('check')}</button></div></form>
    <div class="scroll">
      ${favs.length ? `${sec('Swap with a favorite')}<div class="gear favs">${favs.map((r) => `<button class="pick press" data-act="mpick" data-slot="${slot}" data-id="${r.id}"><span class="favi">${ic('star')}</span>${esc(r.title)}</button>`).join('')}</div>` : ''}
      ${date >= todayStr() ? `${sec('Or ask AI for something else')}
      <form class="swap" data-form="swap" autocomplete="off">
        <p class="hint" style="margin:0 4px 8px">Tell the AI what kind of meal you want: tap a few, or type your own.</p>
        <div class="gear wants">${WANTS.map((w) => `<button type="button" class="pick press" data-act="wantadd" data-v="${w}">${w}</button>`).join('')}</div>
        <input class="in" name="want" type="text" placeholder="What sounds good? Lighter, Mexican, pasta…" maxlength="160" enterkeyhint="done" aria-label="What sounds good">
        <div class="two"><button type="button" class="pri press" data-act="swapcopy" data-slot="${slot}">${ic('copy')}Copy for AI</button><button type="button" class="ghost press" data-act="planopen">${ic('plus')}Paste the reply</button></div></form>` : ''}
      ${rs.length ? `${sec('Or pick a recipe', rs.length)}<div class="list opts">${rs.map((r) => `<button class="opt press${m.recipe_id === r.id ? ' on' : ''}" data-act="mpick" data-slot="${slot}" data-id="${r.id}"><span>${r.favorite ? `<span class="favi">${ic('star')}</span>` : ''}${esc(r.title)}<small>${[tagLine(r), hadLine(r)].filter(Boolean).join(' · ')}</small></span>${m.recipe_id === r.id ? ic('check') : ''}</button>`).join('')}</div>`
        : '<p class="empty">No recipes yet. Add them under Recipes, or type a meal above.</p>'}
      ${m.recipe_id || m.text ? `<button class="ghost press" data-act="mclear" data-slot="${slot}">Clear ${meal}</button>` : ''}
    </div>`;
}

function recipeSheet(r) {
  if (!r || r.deleted_at) return '';
  const n = ingCount(r);
  const link = r.source_url && /^https?:\/\//i.test(r.source_url) ? `<a class="src press" href="${esc(r.source_url)}" target="_blank" rel="noopener">${ic('link')}Open the recipe page</a>` : '';
  return `<h2><input class="ttl" data-rf="title" data-id="${r.id}" value="${esc(r.title)}" maxlength="120" aria-label="Recipe name" enterkeyhint="done">${star(r)}<button class="lnk" data-act="close">Done</button></h2>
    <div class="scroll">
      ${sec('How to cook')}
      <div class="gear meth">${M.METHODS.map(([k, l]) => `<button class="pick press${r.method === k ? ' on' : ''}" data-act="rmethod" data-k="${k}" data-id="${r.id}" aria-pressed="${r.method === k}">${l}</button>`).join('')}</div>
      <div class="list frm">
        <button class="frow swr" role="switch" aria-checked="${!!r.quick}" data-act="rtag" data-k="quick" data-id="${r.id}">Quick (30 minutes or less)<span class="tg" aria-hidden="true"></span></button>
        <button class="frow swr" role="switch" aria-checked="${!!r.kid_friendly}" data-act="rtag" data-k="kid_friendly" data-id="${r.id}">Kids like it<span class="tg" aria-hidden="true"></span></button>
        <button class="frow swr" role="switch" aria-checked="${!!r.never_again}" data-act="rtag" data-k="never_again" data-id="${r.id}">Never again<span class="tg" aria-hidden="true"></span></button>
      </div>
      ${sec('Plan it', hadLine(r))}
      <div class="picks2 again">${[0, 1, 2, 3, 4, 5, 6].map((i) => { const d = S.addDays(todayStr(), i), on = findRow('meal_plan', M.slotOf(d))?.recipe_id === r.id; return `<button class="pick press${on ? ' on' : ''}" data-act="ragain" data-id="${r.id}" data-date="${d}" aria-pressed="${on}">${i === 0 ? 'Tonight' : shortDay(d, { weekday: 'short' })}</button>`; }).join('')}</div>
      <div class="list frm" style="margin-top:12px"><label class="frow">Link<input class="txt" type="url" inputmode="url" autocapitalize="off" data-rf="source_url" data-id="${r.id}" value="${esc(r.source_url || '')}" placeholder="Optional" maxlength="500"></label></div>
      ${link}
      ${sec('Ingredients', n ? `${n} · one per line` : 'One per line')}
      <textarea class="ta" data-rf="ingredients" data-id="${r.id}" rows="7" placeholder="1 lb chicken thighs&#10;8 tortillas">${esc(r.ingredients || '')}</textarea>
      ${sec('Steps')}
      <textarea class="ta" data-rf="steps" data-id="${r.id}" rows="7" placeholder="One step per line">${esc(r.steps || '')}</textarea>
      ${sec('Notes')}
      <textarea class="ta" data-rf="notes" data-id="${r.id}" rows="2" placeholder="Optional">${esc(r.notes || '')}</textarea>
      <button class="ghost press hold del" data-act="rdel" data-id="${r.id}" style="margin-top:14px">Hold to delete recipe</button>
    </div>`;
}

// Ingredients from the recipes planned for the rest of the shown week (the whole week if it's ahead).
function ingrGroups(only) {
  const td = todayStr();
  const days = only || ui.ingrDays || weekDays().filter((d) => ui.week > 0 || d >= td);
  const have = pantry().filter((p) => p.status === 'have').map((p) => p.name);
  const low = pantry().filter((p) => p.status === 'low').map((p) => p.name);
  const seen = new Set(), groups = [];
  for (const d of days) for (const meal of ['dinner', 'lunch']) {
    const m = mealOf(M.slotOf(d, meal));
    if (!m || !m.recipe_id || seen.has(m.recipe_id)) continue;
    const r = findRow('recipes', m.recipe_id);
    if (!r || r.deleted_at) continue;
    seen.add(r.id);
    const items = M.ingredientLines(r.ingredients).map((line, i) => {
      const p = M.parseIngredient(line), key = `${r.id}|${i}`;
      p.name = p.name.charAt(0).toUpperCase() + p.name.slice(1);
      const listed = !!onGrocery(p.name), kit = M.inKitchen(p.name, have), lo = !kit && M.inKitchen(p.name, low);
      return { key, ...p, listed, kit, lo, on: key in ui.ingr ? ui.ingr[key] : !listed && !kit };
    });
    if (items.length) groups.push({ r, items });
  }
  return groups;
}

function ingrSheet() {
  const groups = ingrGroups();
  const n = groups.reduce((t, g) => t + g.items.filter((x) => x.on).length, 0);
  const why = (x) => (x.listed ? 'On grocery' : x.kit ? 'Kitchen has it' : x.lo ? 'Low in the kitchen' : '');
  const row = (x) => `<div class="it ing" data-act="itog" data-k="${x.key}" role="checkbox" aria-checked="${x.on}"><span class="cb${x.on ? ' on' : ''}">${x.on ? ic('check') : ''}</span><span class="nm">${esc(x.name)}${x.qty ? `<small>${esc(x.qty)}</small>` : ''}${why(x) ? `<span class="have${x.lo ? ' lo' : ''}">${why(x)}</span>` : ''}</span></div>`;
  if (!groups.length) return `<h2>Add to grocery<button class="lnk" data-act="close">Done</button></h2>
    <p class="empty">No recipes planned ${ui.week > 0 ? 'that week' : ui.week < 0 ? 'that week from today on' : 'for the rest of this week'}. Typed meals, like “pizza night”, don’t have ingredients.</p>`;
  return `<h2>Add to grocery<button class="lnk" data-act="close">Cancel</button></h2>
    <p class="hint" style="margin-top:0">From ${plural(groups.length, 'recipe')} ${ui.ingrDays ? 'in the next few days' : ui.week > 0 ? 'that week' : 'this week'}. Uncheck anything you already have.</p>
    <div class="scroll">${groups.map((g) => `${sec(esc(g.r.title), g.items.length)}<div class="list">${g.items.map(row).join('')}</div>`).join('')}</div>
    <div class="foot2"><button class="pri press" data-act="iadd"${n ? '' : ' disabled'}>${ic('cart')}${n ? `Add ${n} to grocery` : 'Nothing checked'}</button></div>`;
}

// What every AI message shares: the kitchen, recent dinners before `from`, saved recipes, appliances.
function aiContext(from) {
  const names = (f) => pantry().filter(f).map((p) => p.name).sort((a, b) => a.localeCompare(b));
  const kitchen = {};
  for (const [k, l] of LOCS) kitchen[l] = names((p) => p.location === k && p.status === 'have');
  return {
    kitchen, low: names((p) => p.status === 'low'), out: names((p) => p.status === 'out'),
    recent: [...new Set(live('meal_plan').filter((m) => m.meal === 'dinner' && m.date < from && m.date >= S.addDays(from, -14)).sort((a, b) => b.date.localeCompare(a.date)).map((m) => mealTitle(m)).filter(Boolean))],
    recipes: recipes().filter((r) => !r.never_again).slice(0, 40),
    avoid: recipes().filter((r) => r.never_again).map((r) => r.title),
    gear: GEAR.filter(([k]) => gear().includes(k)).map(([, l]) => l.toLowerCase())
  };
}
function aiPrompt() {
  const days = weekDays();
  return M.buildPrompt({
    ...aiContext(days[0]), range: weekRange(days), lunch: lunchOn(),
    days: days.map((d) => ({ label: shortDay(d, { weekday: 'short' }), dinner: mealTitle(mealOf(M.slotOf(d))) || null, lunch: mealTitle(mealOf(M.slotOf(d, 'lunch'))) || null, away: awayOn(d), onCall: onCallOn(d) }))
  });
}
function swapPrompt(slot, want) {
  const [date, meal] = slot.split(':');
  return M.buildSwapPrompt({ ...aiContext(date), day: shortDay(date, { weekday: 'short' }), meal, current: mealTitle(mealOf(slot)) || null, want, away: meal === 'dinner' && awayOn(date) });
}
async function copySwap(slot, want, btn) {
  const text = swapPrompt(slot, want);
  try { await navigator.clipboard.writeText(text); btn.classList.add('jelly'); btn.innerHTML = `${ic('check')}Copied`; }
  catch { prompt('Copy this:', text); }
}

function aiSheet() {
  return `<h2>Copy for AI<button class="lnk" data-act="close">Done</button></h2>
    <p class="hint" style="margin-top:0">One message with your kitchen, recipes, and ${ui.week ? 'that' : 'this'} week’s plan. Paste it into Claude or ChatGPT, then save any idea you like as a recipe.</p>
    <div class="scroll"><pre class="prompt">${esc(aiPrompt())}</pre></div>
    <div class="two foot2"><button class="pri press" data-act="aicopy">${ic('copy')}Copy</button><button class="ghost press" data-act="planopen">${ic('plus')}Paste the reply</button></div>`;
}

// Paste the AI's reply: read its PLAN lines and RECIPE blocks, preview, then fill the week in one tap.
function planPasteSheet() {
  return `<h2>Paste the AI’s plan<button class="lnk" data-act="close">Cancel</button></h2>
    <p class="hint" style="margin-top:0">Paste the whole reply. The app reads the PLAN lines (“Thu: Sheet pan gnocchi”) and any RECIPE parts for ${ui.week ? 'that' : 'this'} week, then shows you what it will fill.</p>
    ${ui.planErr ? `<p class="hint warnt">${esc(ui.planErr)}</p>` : ''}
    <div class="scroll"><textarea class="ta" id="planbox" rows="12" placeholder="PLAN&#10;Thu: Sheet pan gnocchi&#10;Sun: Chicken tacos&#10;&#10;RECIPE: Sheet pan gnocchi&#10;Ingredients&#10;…"></textarea></div>
    <div class="foot2"><button class="pri press" data-act="planread">${ic('arr')}Preview</button></div>`;
}

function readPlan(text) {
  const { slots, recipes: fresh } = M.parsePlan(text, weekDays());
  const saved = recipes();
  const rs = fresh.filter((r) => !saved.some((x) => M.sameTitle(x.title, r.title))).map((r) => ({ ...r, on: true }));
  const ss = slots.map((x) => {
    const cur = mealTitle(mealOf(M.slotOf(x.date, x.meal)));
    const keep = cur && M.sameTitle(cur, x.title);
    return { ...x, cur: keep ? '' : cur, on: !cur && !keep, same: keep };
  }).filter((x) => !x.same && (x.meal === 'dinner' || lunchOn()));
  if (ss.length === 1) ss[0].on = true; // a one-meal swap means "replace it"
  return { slots: ss, recipes: rs };
}

function planSheet() {
  const p = ui.plan;
  if (!p) return '';
  const saved = recipes();
  const kind = (x) => {
    if (saved.some((r) => M.sameTitle(r.title, x.title))) return 'Saved recipe';
    const n = p.recipes.find((r) => M.sameTitle(r.title, x.title));
    return n ? (n.on ? 'New recipe' : 'Typed meal (recipe not saved)') : 'Typed meal';
  };
  const n = p.slots.filter((x) => x.on).length, nr = p.recipes.filter((r) => r.on).length;
  const row = (on, act, i, title, sub) => `<div class="it ing" data-act="${act}" data-i="${i}" role="checkbox" aria-checked="${on}"><span class="cb${on ? ' on' : ''}">${on ? ic('check') : ''}</span><span class="nm">${title}${sub}</span></div>`;
  return `<h2>Fill the week<button class="lnk" data-act="close">Cancel</button></h2>
    <p class="hint" style="margin-top:0">Days you’ve already planned start unchecked.</p>
    <div class="scroll">
      ${sec('Meals', p.slots.length)}<div class="list">${p.slots.map((x, i) => row(x.on, 'ptog', i, `${shortDay(x.date, { weekday: 'short' })}${x.meal === 'lunch' ? ' lunch' : ''} · ${esc(x.title)}`, `<small>${kind(x)}</small>${x.cur ? `<span class="have lo">Replaces ${esc(x.cur)}</span>` : ''}`)).join('')}</div>
      ${p.recipes.length ? `${sec('New recipes', p.recipes.length)}<div class="list">${p.recipes.map((r, i) => row(r.on, 'rtog', i, esc(r.title), `<small>${r.method ? `${M.methodLabel(r.method)} · ` : ''}${plural(ingCount(r), 'ingredient')}${r.steps ? ` · ${plural(r.steps.split('\n').length, 'step')}` : ''}</small>`)).join('')}</div>` : ''}
    </div>
    <div class="foot2"><button class="pri press" data-act="planapply"${n || nr ? '' : ' disabled'}>${ic('check')}${n ? `Fill ${plural(n, 'meal')}` : nr ? `Save ${plural(nr, 'recipe')}` : 'Nothing checked'}</button></div>`;
}

function applyPlan() {
  const p = ui.plan;
  if (!p) return;
  const made = p.recipes.filter((r) => r.on).map(({ on, ...r }) => insertRow('recipes', fitRecipe(r)));
  for (const x of p.slots.filter((s2) => s2.on)) {
    const r = [...recipes(), ...made].find((y) => M.sameTitle(y.title, x.title));
    setMeal(M.slotOf(x.date, x.meal), { recipe_id: r ? r.id : null, text: r ? null : x.title });
  }
}

function pasteSheet() {
  return `<h2>Paste a recipe<button class="lnk" data-act="close">Cancel</button></h2>
    <p class="hint" style="margin-top:0">Paste the whole thing. The first line becomes the title, and lines under “Ingredients” and “Steps” go in their own boxes. You can fix anything after.</p>
    <div class="scroll"><textarea class="ta" id="pastebox" rows="12" placeholder="Lemon chicken&#10;Ingredients&#10;4 chicken thighs&#10;2 lemons&#10;Steps&#10;1. Heat the pan…"></textarea></div>
    <div class="foot2"><button class="pri press" data-act="pastesave">${ic('check')}Save recipe</button></div>`;
}

// Keep pasted recipes inside the database's size limits so a long one isn't turned away.
const fitRecipe = (r) => ({ ...r, title: String(r.title || 'New recipe').slice(0, 120), ingredients: r.ingredients ? r.ingredients.slice(0, 8000) : null,
  steps: r.steps ? r.steps.slice(0, 12000) : null, notes: r.notes ? r.notes.slice(0, 2000) : null, source_url: r.source_url ? r.source_url.slice(0, 500) : null });

async function copyPrompt(btn) {
  const text = aiPrompt();
  try { await navigator.clipboard.writeText(text); btn.classList.add('jelly'); btn.innerHTML = `${ic('check')}Copied`; }
  catch { prompt('Copy this:', text); }
}

/* --- chores and tasks --- */
const todayStr = () => S.localToday(T.now());
const choresAll = () => live('tasks').filter((t) => t.kind === 'chore');
const tasksAll = () => live('tasks').filter((t) => t.kind === 'task');
const partnerId = () => state.members.find((id) => id !== myId()) || partner()?.user_id || null;
const userName = (id) => { const n = (profileOf(id)?.display_name || '').trim(); return n || (id === myId() ? 'You' : 'Partner'); };
const whoKey = (t) => (!t.assignee ? 'either' : t.assignee === myId() ? 'me' : 'partner');
const whoInitial = (t) => (!t.assignee ? 'E' : (userName(t.assignee)[0] || '?').toUpperCase());
const whoLine = (t) => (!t.assignee ? 'Either' : userName(t.assignee));
// Whose it is: an initial in a circle. Yours gets an accent ring, so it doesn't rely on color alone.
const WHO_GROUP = { either: ['E', 'Either of you'], both: ['B', 'Both of you'], kids: ['K', 'Kids'], family: ['F', 'Family'] };
function avatar(who) {
  const [i, label] = WHO_GROUP[who] || [(userName(who)[0] || '?').toUpperCase(), who === myId() ? 'You' : userName(who)];
  return `<span class="who${who && who === myId() ? ' me' : ''}" role="img" aria-label="For ${esc(label)}" title="${esc(label)}">${esc(i)}</span>`;
}
const passWho = (t) => ui.who === 'all' || whoKey(t) === ui.who;
const missed = (today) => choresAll().filter((c) => c.active && S.isOverdue(c, today));
const TASK_LISTS = ['House', 'Kids', 'Errands'];
const taskLists = () => [...new Set([...TASK_LISTS, ...tasksAll().map((t) => t.category).filter(Boolean), ...ls.get(K.lists, [])])];
const eventsOf = (id) => live('task_events').filter((e) => e.task_id === id && !e.undone_at).sort((a, b) => String(b.at).localeCompare(String(a.at)));

function recordEvent(t, kind, due) {
  // Done again after an Undo: the database keeps one entry per instance, so bring the undone one back.
  const undone = state.rows.task_events.find((e) => e.task_id === t.id && e.kind === kind && e.due_date === due && e.undone_at);
  if (undone) { updateRow('task_events', undone.id, { undone_at: null }); return undone; }
  return insertRow('task_events', { task_id: t.id, kind, due_date: due, at: new Date().toISOString(), by_user: myId() }, { conflict: 'task_id,kind,due_date' });
}

// Done or skip closes the open instance and schedules the next one. One open instance per chore, never a stack.
function closeChore(c, kind) {
  const today = todayStr();
  if (c.kind === 'task' || c.repeat_mode === 'once') {
    if (kind === 'done') { const ev = recordEvent(c, 'done', c.due_date || today); updateRow('tasks', c.id, { done_at: new Date().toISOString() }); return ev; }
    return null;
  }
  const ev = recordEvent(c, kind, c.due_date || today);
  updateRow('tasks', c.id, { due_date: S.nextDue(c, today) });
  return ev;
}

// Sunday reset: frequent misses start fresh; monthly-or-longer ones and tasks stay until done. History is kept.
function resetWeek() {
  const today = todayStr();
  let n = 0;
  for (const c of missed(today)) {
    if (!S.resetsWeekly(c)) continue;
    const next = S.resetDue(c, today);
    if (next && next !== c.due_date) { recordEvent(c, 'reset', c.due_date); updateRow('tasks', c.id, { due_date: next }); n++; }
  }
  return n;
}

function newChore() {
  const today = todayStr();
  const c = { kind: 'chore', title: 'New chore', category: null, assignee: null, priority: false, notes: null, howto: null, active: true,
    repeat_mode: 'after', every: 1, unit: 'week', week_of_month: null, weekday: null, months: null };
  c.anchor_date = c.due_date = S.initialDue(c, today);
  return insertRow('tasks', c);
}

// How full a day is, from the calendar owner's schedule.
function loadOf(d) {
  const st = statusOf(d);
  if (['working', 'activated', 'post_call', 'union'].includes(st.type) || st.union || calRows().some((r) => r.kind === 'event_shift' && r.start_date === d)) return 'busy';
  if (st.type === 'on_call') return 'light';
  if (st.type === 'no_shift') return 'free';
  return 'unknown'; // schedule not posted: don't send chores there
}
// A big chore of the calendar owner's (or an Either chore, on their phone) that's due on a busy day gets a better day.
function fitFor(c, today = todayStr()) {
  if (!calOwner() || !c.active || !c.due_date || F.sizeOf(c) !== 'big') return null;
  if (!(c.assignee === calOwner() || (!c.assignee && calOwner() === myId()))) return null;
  const due = S.shownDue(c, today), d = F.betterDay(due, today, F.slackFor(c), loadOf);
  return d ? { date: d, why: loadOf(d) === 'free' ? 'day off' : 'on call', busy: chipText(statusOf(due)) } : null;
}
const dayShort = (d) => (d === todayStr() ? 'today' : d === S.addDays(todayStr(), 1) ? 'tomorrow' : shortDay(d, { weekday: 'long' }));
const fitRow = (c, f) => `<div class="fitrow"><span>${esc(f.busy)} that day. Better ${esc(dayShort(f.date))} (${f.why}).</span><button class="mini press" data-act="cmove" data-id="${c.id}" data-date="${f.date}">Move</button></div>`;

// "Fit this week": spread this week's chores (mine and Either) across days by how full each day is.
function weekFit() {
  const td = todayStr(), end = S.addDays(td, 6);
  const mineOrEither = (c) => !c.assignee || c.assignee === myId();
  const cs = choresAll().filter((c) => c.active && c.due_date && mineOrEither(c) && S.intervalDays(c) >= 5 && S.shownDue(c, td) <= end);
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => { const d = S.addDays(td, i); return { date: d, load: loadOf(d) }; });
  const moves = F.planWeek(cs.map((c) => ({ id: c.id, due: c.due_date < td ? c.due_date : S.shownDue(c, td), size: F.sizeOf(c), slack: F.slackFor(c) })), days, td);
  return moves.map((m) => ({ ...m, on: true }));
}
const loadWord = (d) => ({ free: 'day off', light: 'on call', busy: 'busy', unknown: 'not posted' }[loadOf(d)]);
function fitWeekSheet() {
  const xs = ui.fitw || [];
  if (!xs.length) return `<h2>Fit this week<button class="lnk" data-act="close">Done</button></h2><p class="empty">This week already fits your schedule. Nothing needs to move.</p>`;
  const n = xs.filter((x) => x.on).length, td = todayStr();
  const label = (d) => (d < td ? S.dueLabel(d, td) : `${dayShort(d).charAt(0).toUpperCase()}${dayShort(d).slice(1)}`);
  const row = (x, i) => { const c = findRow('tasks', x.id); return c ? `<div class="it ing" data-act="fwtog" data-i="${i}" role="checkbox" aria-checked="${x.on}"><span class="cb${x.on ? ' on' : ''}">${x.on ? ic('check') : ''}</span><span class="nm">${esc(c.title)}<small>${esc(label(x.from))} → ${esc(dayShort(x.to))} (${loadWord(x.to)})${F.sizeOf(c) === 'big' ? ' · Big' : ''}</small></span></div>` : ''; };
  return `<h2>Fit this week<button class="lnk" data-act="close">Cancel</button></h2>
    <p class="hint" style="margin-top:0">Big chores go to your days off, a few small ones fit on call days, and busy days stay light. Uncheck anything you’d rather keep.</p>
    <div class="scroll"><div class="list">${xs.map(row).join('')}</div></div>
    <div class="foot2"><button class="pri press" data-act="fwapply"${n ? '' : ' disabled'}>${ic('check')}${n ? `Move ${plural(n, 'chore')}` : 'Nothing checked'}</button></div>`;
}

/* House info: the things everyone says to write down once. Shared by both phones. */
const HOUSE_SUGGEST = ['Main water shut-off', 'Breaker panel', 'HVAC filter size', 'Fridge water filter', 'Water heater', 'Paint colors', 'Trash and recycling days'];
function houseView() {
  const rows = live('house_info').sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  const missing = HOUSE_SUGGEST.filter((l) => !rows.some((r) => norm(r.label) === norm(l)));
  return `${header('Shared by both phones', 'House info')}
  <main>
    <p class="rs-sum">Where things are and what size to buy, written down once. Don’t store passwords or account numbers here.</p>
    ${rows.length ? `<div class="list rise">${rows.map((r) => `<div class="it"><button class="nm" data-act="hiitem" data-id="${r.id}">${esc(r.label)}<small>${r.value ? esc(r.value).replace(/\n/g, '<br>') : 'Tap to fill in'}</small></button></div>`).join('')}</div>` : ''}
    ${missing.length ? `${sec('Add')}<div class="gear">${missing.map((l) => `<button class="pick press" data-act="hiadd" data-v="${esc(l)}">${ic('plus')}${esc(l)}</button>`).join('')}</div>` : ''}
    <form class="qa slim" data-form="hinew" autocomplete="off"><div class="row"><input class="fld" name="name" type="text" placeholder="Something else (sprinkler shut-off, gate code…)" maxlength="60" enterkeyhint="done" aria-label="New item"><button class="add press" type="submit" aria-label="Add">${ic('plus')}</button></div></form>
  </main>
  ${dock('settings')}`;
}
function houseSheet(r) {
  if (!r || r.deleted_at) return '';
  return `<h2><input class="ttl" data-hf="label" data-id="${r.id}" value="${esc(r.label)}" maxlength="60" aria-label="Name" enterkeyhint="done"><button class="lnk" data-act="close">Done</button></h2>
    <div class="scroll"><textarea class="ta" data-hf="value" data-id="${r.id}" rows="5" placeholder="Where it is, size, model, notes…">${esc(r.value || '')}</textarea>
    <button class="ghost press hold del" data-act="hidel" data-id="${r.id}" style="margin-top:14px">Hold to delete</button></div>`;
}

/* ---------- storage totes: a number on the label, a place, and what's inside. Shared by both phones. ---------- */
const totesOn = () => !state.noTable.includes('storage_totes');
const totes = () => live('storage_totes').sort((a, b) => a.num - b.num);
const toteByNum = (n) => live('storage_totes').find((t) => t.num === n);
// #/tote/7, or in preview &tote=7.
const toteNum = () => parseToteHash(location.hash) ?? (PREVIEW && !location.hash ? parseToteHash(`#/tote/${Q.get('tote')}`) : null);
// What's going in a tote, typed or dictated: sentences and lines (splitDump), and a spoken list's commas too ("lights, tree skirt").
const toteLines = (text) => splitDump(text).flatMap((l) => l.split(/,\s+/)).map((x) => x.trim()).filter(Boolean).map((x) => x.charAt(0).toUpperCase() + x.slice(1));
// Escape text and mark each word of the search in it.
function hl(text, words) {
  const s = String(text || ''), low = s.toLowerCase(), on = new Array(s.length).fill(false);
  for (const w of words) for (let i = w ? low.indexOf(w) : -1; i >= 0; i = low.indexOf(w, i + w.length)) for (let j = i; j < i + w.length; j++) on[j] = true;
  let out = '', open = false;
  for (let i = 0; i < s.length; i++) { if (on[i] !== open) { out += on[i] ? '<mark>' : '</mark>'; open = on[i]; } out += esc(s[i]); }
  return open ? out + '</mark>' : out;
}
function toteResults() {
  const q = (ui.findQ || '').trim().toLowerCase();
  if (!q) {
    const all = totes();
    if (!all.length) return '<p class="empty">No totes yet. Set one up, then write its number on the label.</p>';
    return `<div class="list">${all.map((t) => { const ls3 = contentLines(t.contents), more = ls3.length > 3 ? ` and ${ls3.length - 3} more` : '';
      return `<div class="it"><a class="nm" href="#/tote/${t.num}">Tote ${t.num}<small>${esc(t.place || 'No place yet')}</small>${ls3.length ? `<small>${esc(ls3.slice(0, 3).join(', '))}${more}</small>` : ''}</a></div>`; }).join('')}</div>`;
  }
  const found = findTotes(state.rows.storage_totes, q);
  if (!found.length) return '<p class="empty">Not in any tote yet.</p>';
  const words = /^(?:tote\s+)?\d+$/.test(q) ? [] : q.split(/\s+/);
  return `<div class="list">${found.map(({ tote: t, hits, where }) => `<div class="it"><a class="nm" href="#/tote/${t.num}">Tote ${t.num}${t.place ? ` · ${hl(t.place, words)}` : ''}${hits.map((h) => `<small>${hl(h, words)}</small>`).join('')}${where === 'notes' ? `<small>${hl(t.notes, words)}</small>` : ''}</a></div>`).join('')}</div>`;
}
function storageView() {
  const n = totes().length;
  return `${header(n ? plural(n, 'tote') : 'Shared by both phones', 'Storage')}
  <main>
    <form class="qa slim rise" data-form="tfind" role="search" autocomplete="off"><div class="row"><input class="fld" name="q" type="text" value="${esc(ui.findQ || '')}" placeholder="Find it" enterkeyhint="search" maxlength="80" autocapitalize="off" spellcheck="false" aria-label="Find it"></div></form>
    <div id="tres" class="rise d1" aria-live="polite">${toteResults()}</div>
    <button class="more press rise d2" data-act="tnew">+ New tote</button>
    <button class="ghost press rise d2" data-act="askclaude" style="margin-top:18px">${ic('copy')}Ask Claude</button>
    <p class="upd">Copies your totes and kitchen list, then opens Claude. Paste and send.</p>
  </main>
  ${dock('settings')}`;
}
function toteView() {
  const n = toteNum();
  if (n == null) return storageView();
  const t = toteByNum(n);
  if (!t) {
    const looking = !PREVIEW && !state.fetched && !state.netFail && !state.error; // just signed in: the first sync hasn't come back yet
    return `${header('Shared by both phones', `Tote ${n}`)}
  <main>
    <p class="empty rise">${looking ? `Looking for Tote ${n}…` : `Tote ${n} isn't set up yet`}</p>
    ${looking ? '' : `<button class="pri press rise d1" data-act="tset" data-n="${n}">${ic('plus')}Set it up</button>`}
  </main>
  ${dock('settings')}`;
  }
  const lines = contentLines(t.contents);
  const note = t.notes && t.notes.length > 40 ? `${t.notes.slice(0, 40).trim()}…` : t.notes;
  return `${header(lines.length ? plural(lines.length, 'thing') + ' inside' : 'Empty', `<button class="tname press" data-act="tedit" data-id="${t.id}" aria-label="Tote ${n}: change its place and notes">Tote ${n}</button>`)}
  <main>
    <div class="grp rise tplace">
      <button class="fl press" data-act="tedit" data-id="${t.id}">Place<span class="v">${esc(t.place || 'Add a place')} ${ic('chev')}</span></button>
      ${t.notes ? `<button class="fl press" data-act="tedit" data-id="${t.id}">Notes<span class="v">${esc(note)}</span></button>` : ''}
    </div>
    ${sec('Inside', lines.length ? 'Tap to take out' : '')}
    ${lines.length ? `<div class="list rise d1">${lines.map((l, i) => `<div class="it"><button class="nm" data-act="tline" data-id="${t.id}" data-i="${i}" data-v="${esc(l)}">${esc(l)}</button><button class="plus press" data-act="tline" data-id="${t.id}" data-i="${i}" data-v="${esc(l)}" aria-label="Take out ${esc(l)}">${ic('x')}</button></div>`).join('')}</div>` : '<p class="empty">Nothing in it yet. Type or say what goes in.</p>'}
    <form class="qa slim" data-form="tput" autocomplete="off"><div class="row"><textarea class="fld" name="lines" rows="1" placeholder="Add what's in it" maxlength="2000" autocapitalize="sentences" aria-label="Add to Tote ${n}"></textarea><button class="add press" type="submit" aria-label="Add">${ic('plus')}</button></div></form>
    <button class="more press" data-act="dumpopen" data-k="tote" data-id="${t.id}">${ic('mic')}Say what's inside</button>
    ${lines.length ? `<button class="ghost press" data-act="tempty" data-id="${t.id}" style="margin-top:18px">Empty it</button>` : ''}
    <button class="ghost press hold del" data-act="totedel" data-id="${t.id}" style="margin-top:${lines.length ? 10 : 18}px">Hold to delete tote</button>
  </main>
  ${dock('settings')}`;
}
function toteSheet(t) {
  if (!t || t.deleted_at) return '';
  return `<h2>Tote ${t.num}<button class="lnk" data-act="close">Done</button></h2>
    <div class="list frm"><label class="frow">Place<input class="txt" data-tf="place" data-id="${t.id}" value="${esc(t.place || '')}" placeholder="Garage, top shelf" maxlength="80" enterkeyhint="done"></label></div>
    ${sec('Notes')}<textarea class="ta" data-tf="notes" data-id="${t.id}" rows="3" maxlength="1000" placeholder="Optional">${esc(t.notes || '')}</textarea>`;
}
// A new tote goes straight to the server (not the offline queue): its number must be free on both phones.
let creatingTote = false;
async function createTote(num) {
  const go = () => { const h = `#/tote/${num}`; if (location.hash !== h) location.replace(h); else render({ soft: true, keepFocus: '__none' }); };
  if (PREVIEW) { insertRow('storage_totes', { num, place: null, contents: null, notes: null }); return go(); }
  if (creatingTote) return;
  if (!navigator.onLine) { alert('Needs a connection.'); return; }
  creatingTote = true;
  const now = new Date().toISOString();
  const row = { id: uid(), num, place: null, contents: null, notes: null, created_at: now, updated_at: now };
  try {
    const got = await api.rest('storage_totes', { method: 'POST', body: row, prefer: 'return=representation' });
    const saved = (Array.isArray(got) ? got[0] : got) || row;
    state.rows.storage_totes.push(saved);
    justSaved.set(saved.id, { table: 'storage_totes', data: saved, until: Date.now() + 15000 });
    saveRows();
    go();
  } catch (e) {
    if (e.network) alert('Needs a connection.');
    else if (e.signedOut) onErr(e);
    else if (e.status === 409 || /duplicate key/i.test(e.message || '')) { await pull(); alert(`Tote ${num} is already set up`); go(); }
    else alert(`Couldn't set up Tote ${num}. ${e.message || ''}`.trim());
  } finally { creatingTote = false; }
}

function choreRow(c, today) {
  const fit = fitFor(c, today);
  const due = S.shownDue(c, today), late = S.isOverdue(c, today);
  const open = ui.howto === c.id && c.howto;
  return `<div class="it${late ? ' late' : ''}">${`<button class="cb press" data-act="cdone" data-id="${c.id}" role="checkbox" aria-checked="false" aria-label="Done: ${esc(c.title)}"></button>`}
    <button class="nm" data-act="citem" data-id="${c.id}">${esc(c.title)}<span class="meta"><b>${S.dueLabel(due, today)}</b> · ${esc(S.repeatLabel(c))}</span></button>
    ${c.howto ? `<button class="qbtn press" data-act="howto" data-id="${c.id}" aria-expanded="${!!open}" aria-label="How to">${ic('q')}</button>` : ''}
    ${avatar(c.assignee || 'either')}</div>
    ${fit ? fitRow(c, fit) : ''}
    ${open ? `<div class="howto"><ol>${c.howto.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => `<li>${linkify(l.replace(/^\d+[.)]\s*/, ''))}</li>`).join('')}</ol></div>` : ''}`;
}

function choresView() {
  const today = todayStr(), weekEnd = S.addDays(today, 6);
  const tabs = `<div class="seg rise" role="group" aria-label="Chores or tasks"><button class="${ui.choreTab === 'chores' ? 'on' : ''}" data-act="ctab" data-v="chores">Chores</button><button class="${ui.choreTab === 'tasks' ? 'on' : ''}" data-act="ctab" data-v="tasks">Tasks</button></div>`;
  if (ui.choreTab === 'tasks') return tasksView(tabs);
  const all = choresAll().filter((c) => c.active && c.due_date);
  const list = all.filter(passWho).map((c) => ({ c, due: S.shownDue(c, today) })).sort((a, b) => a.due.localeCompare(b.due) || a.c.title.localeCompare(b.c.title));
  const over = list.filter((x) => S.isOverdue(x.c, today));
  const hero = over[0] || list.find((x) => x.due === today);
  const rest = list.filter((x) => x !== hero);
  const groups = [
    ['Overdue', rest.filter((x) => S.isOverdue(x.c, today))],
    ['Today', rest.filter((x) => x.due === today && !S.isOverdue(x.c, today))],
    ['This week', rest.filter((x) => x.due > today && x.due <= weekEnd)]
  ];
  const later = rest.filter((x) => x.due > weekEnd);
  const off = choresAll().filter((c) => !c.active && passWho(c));
  const overAll = all.filter((c) => S.isOverdue(c, today)).length;
  const weekAll = all.filter((c) => { const d = S.shownDue(c, today); return d >= today && d <= weekEnd; }).length;
  const chip = (k, label) => `<button class="fchip press${ui.who === k ? ' on' : ''}" data-act="cwhof" data-v="${k}">${esc(label)}</button>`;
  const heroHtml = hero ? `<div class="stack rise" style="margin:12px 0 26px"><section class="hero chore">
      <p class="eyebrow">${S.isOverdue(hero.c, today) ? `Overdue · ${plural(-S.diffDays(hero.c.due_date, today), 'day')}` : 'Due today'}</p>
      <h2>${esc(hero.c.title)}</h2><p>${esc(S.repeatLabel(hero.c))} · ${esc(whoLine(hero.c))}${F.sizeOf(hero.c) === 'big' ? ' · Big' : ''}</p>
      ${fitFor(hero.c, today) ? `<p class="pcl">Busy day. Better ${esc(dayShort(fitFor(hero.c, today).date))} (${fitFor(hero.c, today).why}). <button class="lnk2 press" data-act="cmove" data-id="${hero.c.id}" data-date="${fitFor(hero.c, today).date}">Move it</button></p>` : ''}
      <div class="acts"><button class="pri press" data-act="cdonehero" data-id="${hero.c.id}">${ic('check')}Done</button><button class="skipb press" data-act="cskip" data-id="${hero.c.id}">Skip</button></div>
    </section></div>` : '';
  const sections = groups.filter(([, xs]) => xs.length).map(([label, xs]) => `${sec(label, xs.length)}<div class="list">${xs.map((x) => choreRow(x.c, today)).join('')}</div>`).join('');
  const laterHtml = later.length ? (ui.showLater
    ? `${sec('Later', later.length)}<div class="list">${later.map((x) => choreRow(x.c, today)).join('')}</div>`
    : `<button class="more press" data-act="clater">Show ${plural(later.length, 'later chore')}</button>`) : '';
  const offHtml = ui.showLater && off.length ? `${sec('Switched off', off.length)}<div class="list">${off.map((c) => `<div class="it off"><span class="cb ghosted"></span><button class="nm" data-act="citem" data-id="${c.id}">${esc(c.title)}<span class="meta">${esc(S.repeatLabel(c))}</span></button></div>`).join('')}</div>` : '';
  const pName = partnerId() ? userName(partnerId()) : null;
  return `${header(overAll || weekAll ? [overAll && `${overAll} overdue`, weekAll && `${weekAll} this week`].filter(Boolean).join(' · ') : 'All caught up', 'Chores')}
  <main>
    ${tabs}
    <div class="fchips rise">${chip('all', 'Everyone')}${chip('me', myName() || 'Me')}${pName ? chip('partner', pName) : ''}${chip('either', 'Either')}</div>
    ${heroHtml}
    ${!list.length && !off.length ? `<p class="empty">${choresAll().length ? 'Nothing for this filter.' : 'No chores yet. Import your list in Settings, or add one below.'}</p>` : ''}
    ${sections}${laterHtml}${offHtml}
    ${calOwner() && calOwner() === myId() ? `<button class="more press fitw" data-act="fitweek">${ic('cal')}Fit this week to my schedule</button>` : ''}
    <div class="crow"><button class="more press" data-act="cnew">${ic('plus')}New chore</button><a class="more press" href="#/reset">${ic('reset')}Sunday reset</a></div>
  </main>
  ${dock('chores')}`;
}

function tasksView(tabs) {
  const today = todayStr();
  const open = tasksAll().filter((t) => !t.done_at);
  const done = tasksAll().filter((t) => t.done_at).sort((a, b) => String(b.done_at).localeCompare(String(a.done_at))).slice(0, 30);
  const sort = (a, b) => (b.priority - a.priority) || String(a.due_date || '9999').localeCompare(String(b.due_date || '9999')) || String(a.created_at || '').localeCompare(String(b.created_at || ''));
  const lists = taskLists();
  const cat = lists.includes(ui.taskCat) ? ui.taskCat : lists[0];
  const row = (t) => `<div class="it${t.done_at ? ' done' : ''}">
      <button class="cb${t.done_at ? ' on' : ''} press" data-act="tdone" data-id="${t.id}" role="checkbox" aria-checked="${!!t.done_at}" aria-label="${t.done_at ? 'Not done' : 'Done'}: ${esc(t.title)}">${t.done_at ? ic('check') : ''}</button>
      <button class="nm" data-act="titem" data-id="${t.id}">${esc(t.title)}${t.due_date && !t.done_at ? `<span class="meta">${S.isOverdue(t, today) ? `<b>${S.dueLabel(t.due_date, today)}</b>` : `Due ${S.dueLabel(t.due_date, today)}`}</span>` : ''}</button>
      ${t.done_at ? '' : `<button class="flag press${t.priority ? ' on' : ''}" data-act="tflag" data-id="${t.id}" aria-pressed="${t.priority}" aria-label="Priority">${ic('flag')}</button>`}</div>`;
  const flagged = open.filter((t) => t.priority).length;
  const byList = lists.map((l) => [l, open.filter((t) => (t.category || 'House') === l).sort(sort)]).filter(([, xs]) => xs.length);
  return `${header(open.length ? `${open.length} open${flagged ? ` · ${flagged} flagged` : ''}` : 'All done', 'Tasks')}
  <main>
    ${tabs}
    <form class="qa rise" data-form="tadd" autocomplete="off" style="margin-top:12px">
      <div class="row"><input class="fld" name="name" type="text" placeholder="${cozy() ? 'What needs doing?' : 'Add a task'}" maxlength="120" enterkeyhint="done" aria-label="Add a task">
      <button class="add press" type="submit" aria-label="Add">${ic('plus')}<span>Add</span></button></div>
      <div class="chips">${lists.map((l) => `<button type="button" class="chip press${l === cat ? ' on' : ''}" data-act="tcat" data-v="${esc(l)}" aria-pressed="${l === cat}">${esc(l)}</button>`).join('')}<button type="button" class="chip press" data-act="tnewcat">${ic('plus')}List</button></div>
    </form>
    <button class="more press rise d1" data-act="dumpopen" data-k="todo">${ic('mic')}Brain dump</button>
    ${!open.length ? `<p class="empty">Nothing open. Add things as they come up; flag the ones that matter most.</p>` : ''}
    ${byList.map(([l, xs]) => `${sec(esc(l), xs.length)}<div class="list">${xs.map(row).join('')}</div>`).join('')}
    ${done.length ? (ui.showDone ? `${sec('Done', done.length)}<div class="list">${done.map(row).join('')}</div>` : `<button class="more press" data-act="tshowdone">Show ${plural(done.length, 'done task')}</button>`) : ''}
  </main>
  ${dock('chores')}`;
}

function resetView() {
  const today = todayStr();
  const miss = missed(today).sort((a, b) => a.due_date.localeCompare(b.due_date));
  const fresh = miss.filter(S.resetsWeekly), stay = miss.filter((c) => !S.resetsWeekly(c));
  const row = (c, next) => `<div class="it"><span class="pill">${esc(S.repeatLabel(c).split(',')[0].split(' · ')[0])}</span><span class="nm">${esc(c.title)}<span class="meta">${S.dueLabel(c.due_date, today)} · ${next}</span></span></div>`;
  const doneMsg = ui.resetCount != null ? `<div class="hero sum rise" style="margin-bottom:14px"><p class="eyebrow">Done</p><h2>Week reset</h2><p>${ui.resetCount ? `${plural(ui.resetCount, 'chore')} start${ui.resetCount === 1 ? 's' : ''} fresh.` : 'Nothing needed resetting.'} History is kept.</p></div>` : '';
  const dateLine = new Date(S.parse(today)).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `${header(dateLine, 'Sunday reset')}
  <main class="has-big">
    ${doneMsg}
    ${miss.length ? `<p class="rs-sum">${plural(miss.length, 'thing was', 'things were')} missed. ${fresh.length ? 'The weekly ones start fresh; ' : ''}${stay.length ? 'the rest stay until they’re done.' : ''}</p>` : (ui.resetCount == null ? `<p class="empty">Nothing missed. Nice week.</p>` : '')}
    ${fresh.length ? `${sec('Starts fresh', fresh.length)}<div class="list">${fresh.map((c) => row(c, `next ${S.dueLabel(S.resetDue(c, today), today)}`)).join('')}</div>` : ''}
    ${stay.length ? `${sec('Stays until done', stay.length)}<div class="list">${stay.map((c) => row(c, 'still due')).join('')}</div>` : ''}
  </main>
  ${fresh.length ? `<div class="bigbtn"><button class="pri press" data-act="resetweek">${ic('reset')}Reset week</button></div>` : ''}
  ${dock('chores')}`;
}

function choreSheet(c) {
  if (!c || c.deleted_at) return '';
  const today = todayStr();
  const pid = partnerId();
  const seg = (act, opts, cur) => `<div class="seg sm">${opts.map(([v, l]) => `<button class="${v === cur ? 'on' : ''}" data-act="${act}" data-id="${c.id}" data-v="${v}" aria-pressed="${v === cur}">${esc(l)}</button>`).join('')}</div>`;
  const sel = (field, opts, cur) => `<select class="sel" data-field="${field}" data-id="${c.id}">${opts.map(([v, l]) => `<option value="${v}"${String(v) === String(cur ?? '') ? ' selected' : ''}>${l}</option>`).join('')}</select>`;
  const monthly = c.unit === 'month' || c.unit === 'year';
  const hist = eventsOf(c.id).slice(0, 6).map((e) => `${S.dueLabel(S.localToday(new Date(e.at)), today)} · ${e.kind === 'done' ? `done by ${esc(userName(e.by_user))}` : e.kind === 'skip' ? 'skipped' : 'reset on Sunday'}`).join('<br>');
  const months = c.months && c.months.length ? c.months : [];
  return `<h2><input class="ttl" data-field="title" data-id="${c.id}" value="${esc(c.title)}" maxlength="120" aria-label="Chore name" enterkeyhint="done"><button class="lnk" data-act="close">Done</button></h2>
    <div class="scroll">
      <div class="acts2"><button class="pri press" data-act="cdone" data-id="${c.id}">${ic('check')}Mark done</button><button class="ghost press" data-act="cskip" data-id="${c.id}">Skip</button></div>
      <div class="list frm">
        <div class="frow">Who${seg('cwho', [['me', myName() || 'Me'], ...(pid ? [['partner', userName(pid)]] : []), ['either', 'Either']], whoKey(c))}</div>
        <label class="frow">Next due<input type="date" class="dt" data-field="due_date" data-id="${c.id}" value="${c.due_date || ''}"></label>
        <div class="frow">Repeats<span class="pair"><span class="evl">Every</span><input type="number" class="num" min="1" max="365" inputmode="numeric" data-field="every" data-id="${c.id}" value="${c.every || 1}" aria-label="Every">${sel('unit', [['day', c.every > 1 ? 'days' : 'day'], ['week', c.every > 1 ? 'weeks' : 'week'], ['month', c.every > 1 ? 'months' : 'month'], ['year', c.every > 1 ? 'years' : 'year']], c.unit)}</span></div>
        ${monthly ? `<div class="frow">Week of the month${sel('week_of_month', [['', 'Any'], ['1', 'Week 1'], ['2', 'Week 2'], ['3', 'Week 3'], ['4', 'Week 4']], c.week_of_month)}</div>` : ''}
        ${c.unit === 'week' || (monthly && c.week_of_month) ? `<div class="frow">Day${sel('weekday', [['', 'Any'], ...S.WEEKDAYS.map((d, i) => [String(i), d])], c.weekday)}</div>` : ''}
        <div class="frow">Size${seg('csize', [['quick', 'Quick'], ['big', 'Big']], F.sizeOf(c))}</div>
        <div class="frow">Count from${seg('cmode', [['after', 'Last done'], ['fixed', 'Schedule']], c.repeat_mode === 'fixed' ? 'fixed' : 'after')}</div>
      </div>
      <p class="hint">${esc(S.repeatLabel(c))}. ${c.repeat_mode === 'fixed' ? 'Stays on the calendar even when it’s done late.' : 'The next one is counted from the day it’s done.'}</p>
      ${sec('Only in these months', months.length ? `${months.length} of 12` : 'All year')}
      <div class="months">${S.MONTHS.map((m, i) => `<button class="press${!months.length || months.includes(i + 1) ? ' on' : ''}" data-act="cmonth" data-id="${c.id}" data-m="${i + 1}" aria-pressed="${!months.length || months.includes(i + 1)}">${m}</button>`).join('')}</div>
      ${sec('How-to', 'One step per line')}
      <textarea class="ta" data-field="howto" data-id="${c.id}" rows="4" placeholder="Steps for anything unusual">${esc(c.howto || '')}</textarea>
      ${sec('Notes')}
      <textarea class="ta" data-field="notes" data-id="${c.id}" rows="2" placeholder="Optional">${esc(c.notes || '')}</textarea>
      <div class="list frm" style="margin-top:12px">
        <label class="frow">Group<input class="txt" data-field="category" data-id="${c.id}" value="${esc(c.category || '')}" placeholder="Optional" maxlength="40"></label>
        <button class="frow swr" role="switch" aria-checked="${c.active}" data-act="cactive" data-id="${c.id}">Switched on<span class="tg" aria-hidden="true"></span></button>
      </div>
      ${hist ? `${sec('History')}<div class="hist">${hist}</div>` : ''}
      <button class="ghost press hold del" data-act="cdel" data-id="${c.id}" style="margin-top:14px">Hold to delete chore</button>
    </div>`;
}

function taskSheet(t) {
  if (!t || t.deleted_at) return '';
  const lists = taskLists();
  return `<h2><input class="ttl" data-field="title" data-id="${t.id}" value="${esc(t.title)}" maxlength="120" aria-label="Task" enterkeyhint="done"><button class="lnk" data-act="close">Done</button></h2>
    <div class="list frm">
      <label class="frow">List<select class="sel" data-field="category" data-id="${t.id}">${lists.map((l) => `<option${l === (t.category || 'House') ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
      <label class="frow">Due<input type="date" class="dt" data-field="due_date" data-id="${t.id}" value="${t.due_date || ''}"></label>
      <button class="frow swr" role="switch" aria-checked="${!!t.priority}" data-act="tflag" data-id="${t.id}">Priority<span class="tg" aria-hidden="true"></span></button>
    </div>
    ${sec('Notes')}
    <textarea class="ta" data-field="notes" data-id="${t.id}" rows="3" placeholder="Optional">${esc(t.notes || '')}</textarea>
    <button class="ghost press hold del" data-act="tdel" data-id="${t.id}" style="margin-top:14px">Hold to delete task</button>`;
}

/* --- today, calendar, kids, event shifts --- */
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const FN_URL = `${(window.HOMEOS_CONFIG?.supabaseUrl || '').replace(/\/+$/, '')}/functions/v1/calendar-sync`;
const daySet = () => ({ nap_start: '13:00', nap_end: '16:00', nap_minutes: 120, dinner: '18:00', bed: '20:00', post_call_hours: 10, union_start: '09:00', union_end: '17:00', ...(state.rows.day_settings[0] || {}) });
const nowHM = () => hhmmOf(T.now().toISOString()); // preview clock aware
const hm = (t) => String(t || '').slice(0, 5);
function clock(t, withAp = true) { // '13:30' -> '1:30 PM'
  const [h, m] = hm(t).split(':').map(Number);
  if (Number.isNaN(h)) return '';
  const ap = h >= 12 ? 'PM' : 'AM', h12 = h % 12 || 12;
  return `${h12}${m ? `:${String(m).padStart(2, '0')}` : ''}${withAp ? ` ${ap}` : ''}`;
}
function span(a, b) { // '13:00','15:00' -> '1–3 PM'
  const pa = +hm(a).slice(0, 2) >= 12, pb = +hm(b).slice(0, 2) >= 12;
  return pa === pb ? `${clock(a, false)}–${clock(b)}` : `${clock(a)} – ${clock(b)}`;
}
const addMin = (t, n) => { const [h, m] = hm(t).split(':').map(Number); const x = (h * 60 + m + n + 1440) % 1440; return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
const timeOf = (iso) => new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).format(new Date(iso)).replace(':00', '');
const hhmmOf = (iso) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
const calRows = () => state.rows.calendar_events;
const activations = () => state.rows.day_overrides.filter((o) => o.activated_from).map((o) => ({ ...o, date: o.date }));
function calSync() {
  const rows = state.rows.calendar_sync;
  if (!rows.length) return { setup: false, ok: false };
  const err = rows.find((r) => r.last_error);
  const lastOk = rows.map((r) => r.last_ok_at).filter(Boolean).sort().pop() || null;
  const stale = !lastOk || Date.now() - Date.parse(lastOk) > 2 * 3600000;
  return { setup: true, ok: !err && !stale, err, stale, lastOk, rows };
}
// A union day: a non-clinical day at the union EMS office during office hours. Marked by hand, shared.
const unionOn = (date) => !!findRow('day_overrides', date)?.union_day;
const baseStatus = (date) => D.dayStatus(date, calRows(), activations(), { tz: TZ, postCallHours: daySet().post_call_hours, syncOk: calSync().ok });
const hourOf = (t) => { const [h, m] = hm(t).split(':').map(Number); return h + (m || 0) / 60; };
// Union days: weekdays with no shift, or only a short evening shift (a 5 PM–2 AM). Not overnight days
// (a 7p–7a, a 9p–6a) and not post call, when there's sleep to catch up on.
function canUnion(date) {
  const wd = S.weekdayOf(date);
  if (wd === 0 || wd === 6) return false;
  const st = baseStatus(date);
  if (['unknown', 'post_call', 'activated'].includes(st.type) || st.postCall) return false;
  const ue = hourOf(daySet().union_end);
  const ok = (r) => {
    if (r.all_day || D.localDateOf(Date.parse(r.starts_at), TZ) !== date) return true;
    const start = D.localHourOf(Date.parse(r.starts_at), TZ);
    const nextDay = D.localDateOf(Date.parse(r.ends_at), TZ) > date, end = D.localHourOf(Date.parse(r.ends_at), TZ);
    return start >= ue && (!nextDay || end <= 3); // starts after the office closes, done by 3 AM
  };
  return calRows().filter((r) => r.kind === 'shift' && r.shift_type === 'working').every(ok);
}
const unionHours = () => `${clock(daySet().union_start)} – ${clock(daySet().union_end)}`;
function statusOf(date) {
  const st = baseStatus(date);
  if (!unionOn(date) || !canUnion(date)) return st;
  if (st.type === 'working' || st.type === 'activated') return { ...st, union: true }; // union by day, shift at night
  return { ...st, type: 'union', label: 'Union day', was: st.type, hours: span(daySet().union_start, daySet().union_end), hoursLong: unionHours() };
}
// Whose calendar this is. Their phone shows everything; the other phone gets a slim version.
const calOwner = () => daySet().calendar_owner || null;
const mine = () => !calOwner() || calOwner() === myId();
const ownerName = () => (calOwner() ? userName(calOwner()) : 'Partner');
const CHIP = { union: 'union', working: 'work', activated: 'work', on_call: 'call', post_call: 'sleep', no_shift: 'none', not_posted: 'np', unknown: 'np' };
function chipText(st) {
  if (st.type === 'working') return `Working ${st.hours}`;
  if (st.type === 'activated') return `Activated ${st.hours}`;
  if (st.type === 'post_call') return `Post call ${st.hours}`;
  if (st.type === 'union') return `Union ${st.hours}`;
  return st.label;
}
function chipTextU(st) { return st.union ? `${chipText(st)} + union` : chipText(st);
}
const eventsOn = (date) => calRows().filter((r) => r.kind !== 'shift' && (r.all_day ? r.start_date <= date && date <= r.end_date : r.start_date === date));
const kidsAll = () => live('kid_items');
// Appointments and the calendar owner's work. An appointment that overlaps a shift, an event shift, or an activation
// is "at work": the other parent takes it unless someone picks otherwise.
const APPT_MS = 3600000;
function atWork(k) {
  if (!calOwner() || !k.starts_at) return false;
  const a = Date.parse(k.starts_at), b = a + APPT_MS;
  const hit = (from, to) => from && Date.parse(from) < b && (to ? Date.parse(to) : Date.parse(from) + 12 * 3600000) > a;
  return calRows().some((r) => !r.all_day && ((r.kind === 'shift' && r.shift_type === 'working') || r.kind === 'event_shift') && hit(r.starts_at, r.ends_at))
    || activations().some((x) => hit(x.activated_from, x.activated_to));
}
const otherParent = () => state.members.find((id) => id !== calOwner()) || null;
const takerOf = (k) => k.taker || (atWork(k) ? otherParent() : null); // a user id, 'both', or null (not decided)
function takerLine(k) {
  const t = takerOf(k);
  if (!t) return '';
  if (t === 'both') return 'Both going';
  return t === myId() ? 'You’re taking it' : `${userName(t)}’s taking it`;
}
// On the owner's phone, an appointment they can't make drops to a quiet line instead of their timeline.
const quietForMe = (k) => !!calOwner() && calOwner() === myId() && atWork(k) && takerOf(k) !== myId() && takerOf(k) !== 'both';
// Weekly routines: preschool, a study group. Shared; each says who it's for.
const routinesOn = (date) => live('routines').filter((r) => R.occursOn(r, date)).sort((a, b) => hm(a.start_time).localeCompare(hm(b.start_time)));
function routineWho(r) {
  if (!r.who || r.who === 'kids') return 'Kids';
  if (r.who === 'family') return 'Family';
  return r.who === myId() ? 'You' : userName(r.who);
}
const apptsOn = (date) => kidsAll().filter((k) => k.kind === 'appointment' && k.starts_at && D.localDateOf(Date.parse(k.starts_at), TZ) === date);

// Ask the server to re-read the calendars (at most every few minutes from this phone), then refresh.
let lastKick = 0;
async function kickCalendar(force = false) {
  if (PREVIEW || !api.getSession() || !api.configured || !navigator.onLine) return;
  if (!force && Date.now() - lastKick < 5 * 60000) return;
  lastKick = Date.now();
  try {
    const r = await fetch(`${FN_URL}${force ? '?force=1' : ''}`, { method: 'POST', headers: { apikey: window.HOMEOS_CONFIG.supabaseKey, 'Content-Type': 'application/json' }, body: '{}' });
    const j = await r.json().catch(() => ({}));
    if (r.ok) await pull();
    return r.ok && j.ok !== false;
  } catch { return false; }
}
// Settings "Sync now": spinner, then a check with the time (or a plain "Couldn't sync").
async function syncNow() {
  if (ui.calSyncing) return;
  ui.calSyncing = 'busy'; render({ soft: true, keepFocus: '__none' });
  const started = Date.now();
  const ok = PREVIEW ? true : await kickCalendar(true);
  await new Promise((r) => setTimeout(r, Math.max(0, 700 - (Date.now() - started)))); // long enough to see it
  ui.calSyncing = ok ? 'ok' : 'err'; ui.calSyncedAt = new Date().toISOString();
  render({ soft: true, keepFocus: '__none', fx: [['[data-act="calsync"] .v', 'pop']] });
  setTimeout(() => { ui.calSyncing = null; render({ soft: true, keepFocus: '__none' }); }, 4000);
}

function timeline(date) {
  const ds = daySet(), ov = findRow('day_overrides', date) || {};
  const napSet = !!ov.nap_start;
  const nap = napSet ? [ov.nap_start, ov.nap_end] : [ds.nap_start, ds.nap_end];
  const items = [];
  for (const e of eventsOn(date)) {
    if (e.all_day) continue;
    const mins = Math.round((Date.parse(e.ends_at) - Date.parse(e.starts_at)) / 60000);
    const dur = mins >= 60 ? `${+(mins / 60).toFixed(1)} hr${mins === 60 ? '' : 's'}` : `${mins} min`;
    items.push({ k: hhmmOf(e.starts_at), t: timeOf(e.starts_at), w: e.kind === 'meeting' ? 'Work meeting' : e.title || 'Busy', sub: e.kind === 'event_shift' ? `${D.hoursLabel(e.starts_at, e.ends_at, TZ, true)}` : dur, tag: e.kind === 'event_shift' ? 'Event shift' : '', cls: 'ev', who: calOwner() });
  }
  if (unionOn(date) && canUnion(date)) items.push({ k: hm(daySet().union_start), t: span(daySet().union_start, daySet().union_end), w: 'Union office', sub: 'Union EMS', cls: 'ev', who: calOwner() });
  for (const r of routinesOn(date)) items.push({ k: hm(r.start_time), t: span(r.start_time, r.end_time), w: r.title, sub: routineWho(r), cls: 'ev', who: r.who || 'kids' });
  for (const a of apptsOn(date)) if (!quietForMe(a)) items.push({ k: hhmmOf(a.starts_at), t: timeOf(a.starts_at), w: a.title, sub: ['Kids', takerLine(a)].filter(Boolean).join(' · '), tag: !mine() && atWork(a) ? `${ownerName()}’s working` : '', cls: 'ev', go: '#/kids', who: takerOf(a) });
  items.push(napSet
    ? { k: hm(nap[0]), t: span(nap[0], nap[1]), w: 'Nap', sub: '', nap: true, who: 'kids' }
    : { k: hm(nap[0]), t: span(nap[0], nap[1]), w: 'Nap', sub: `About ${napLen(ds.nap_minutes)}`, nap: true, window: true, who: 'kids' });
  const withHow = (m) => { const t = mealTitle(m), r = m && m.recipe_id ? findRow('recipes', m.recipe_id) : null, k = r && M.methodLabel(r.method); return t && k ? `${t} · ${k}` : t; };
  const din = withHow(mealOf(M.slotOf(date))), lun = lunchOn() ? withHow(mealOf(M.slotOf(date, 'lunch'))) : '';
  if (lun) items.push({ k: '12:00', t: clock('12:00'), w: 'Lunch', sub: lun });
  items.push({ k: hm(ds.dinner), t: clock(ds.dinner), w: 'Dinner', sub: din });
  items.push({ k: hm(ds.bed), t: clock(ds.bed), w: 'Bed' });
  items.sort((a, b) => a.k.localeCompare(b.k));
  const allDay = eventsOn(date).filter((e) => e.all_day);
  return { items, allDay, napSet, nap };
}

function tlHtml(date, withNapBtn) {
  const { items, allDay, napSet, nap } = timeline(date);
  const now = nowHM();
  const row = (x) => {
    let btn = '';
    if (x.nap && withNapBtn) {
      const asleep = napSet && now >= hm(nap[0]) && now < hm(nap[1]);
      btn = napSet
        ? `<button class="mini press" data-act="${asleep ? 'napup' : 'napedit'}" data-date="${date}">${asleep ? 'Up' : 'Change'}</button>`
        : `<button class="mini press go" data-act="napnow" data-date="${date}">Down now</button><button class="mini press" data-act="napedit" data-date="${date}" aria-label="Pick a nap time">${ic('chev')}</button>`;
    }
    const cur = withNapBtn && x.nap && napSet && now >= hm(nap[0]) && now < hm(nap[1]);
    return `<div class="r ${x.cls || ''}${cur ? ' now' : ''}"><span class="t">${esc(x.t)}</span><span class="w">${esc(x.w)}${x.tag ? `<span class="tag2">${esc(x.tag)}</span>` : ''}${x.sub ? `<small>${esc(x.sub)}</small>` : ''}</span>${btn}${x.who && !btn ? avatar(x.who) : ''}</div>`;
  };
  return `${allDay.length ? `<div class="alld">${allDay.map((e) => `<span>${esc(e.title || 'Busy')}</span>`).join('')}</div>` : ''}<div class="tl rise d1">${items.map(row).join('')}</div>`;
}

// Today's shift card, and the next six days beside it: swipe sideways for the week.
function daySub(d, st) {
  return st.type === 'union' ? `Union EMS office${st.was === 'on_call' ? ' · on call too' : st.was === 'post_call' ? ' · post call that morning' : ''}`
    : st.type === 'working' ? esc(st.site || '') : st.type === 'on_call' ? 'Not working unless called in' : st.type === 'post_call' ? 'Rest after the overnight'
    : st.type === 'not_posted' ? 'Nothing posted yet' : st.type === 'unknown' ? 'Can’t tell until the calendar updates' : st.type === 'no_shift' ? 'Day off' : '';
}
// On the other phone: a day card about their day (dinner, their routines, appointments they're taking), swipeable like the shift card.
function myDayHero(today) {
  const card = (d, i) => {
    const m = mealOf(M.slotOf(d)), r = m && m.recipe_id ? findRow('recipes', m.recipe_id) : null;
    const items = [
      ...routinesOn(d).filter((x) => x.who === myId() || x.who === 'kids' || x.who === 'family' || !x.who).map((x) => ({ k: hm(x.start_time), t: `${span(x.start_time, x.end_time)} · ${x.title}` })),
      ...apptsOn(d).filter((a) => { const tk = takerOf(a); return !tk || tk === myId() || tk === 'both'; }).map((a) => ({ k: hhmmOf(a.starts_at), t: `${timeOf(a.starts_at)} · ${a.title}` }))
    ].sort((a, b) => a.k.localeCompare(b.k));
    const when = i === 0 ? 'Your day' : i === 1 ? 'Tomorrow' : shortDay(d, { weekday: 'long', month: 'short', day: 'numeric' });
    return `<a class="hero shift press dcard" href="#/kitchen" data-ktab="meals" aria-label="${esc(when)}">
      <p class="eyebrow">${when}</p>
      <div class="row2"><h2>${m ? esc(mealTitle(m)) : 'Dinner not planned'}</h2><span class="big">${m ? clock(daySet().dinner) : ''}</span></div>
      <p>${m ? `Dinner${r && r.method ? ` · ${esc(M.methodLabel(r.method))}` : ''}` : 'Tap to plan it'}</p>
      ${items.length ? `<ul class="dlist">${items.slice(0, 3).map((x) => `<li>${esc(x.t)}</li>`).join('')}${items.length > 3 ? `<li>+${items.length - 3} more</li>` : ''}</ul>` : `<p class="pcl">Nothing else on the calendar</p>`}
    </a>`;
  };
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => S.addDays(today, i));
  return `<div class="dayswipe-wrap rise" style="margin:0 0 22px"><div class="dayswipe" aria-label="Your week, swipe for more days">${days.map(card).join('')}</div>
    <div class="ddots" aria-hidden="true">${days.map((_, i) => `<i class="${i ? '' : 'on'}"></i>`).join('')}</div></div>`;
}

function shiftHero(today, readOnly = false) {
  const cs = calSync();
  if (!cs.setup) return `<a class="card press rise" href="#/settings"><div class="ic">${ic('cal')}</div><div><b>Calendar</b><small>Not connected yet. Your shifts will show here.</small></div></a>`;
  const st = statusOf(today);
  const asOf = !cs.ok && cs.lastOk ? ` · as of ${timeOf(cs.lastOk)}` : '';
  const actBtn = st.type === 'on_call' || st.was === 'on_call' ? `<button class="actb press" data-act="actopen" data-date="${today}">I got activated</button>`
    : st.type === 'activated' ? `<button class="actb press" data-act="actopen" data-date="${today}">Edit activation</button>` : '';
  const unionBtn = unionOn(today) && canUnion(today) ? `<button class="actb press" data-act="union" data-date="${today}">Not a union day</button>`
    : canUnion(today) ? `<button class="actb press" data-act="union" data-date="${today}">Union day</button>` : '';
  const act = readOnly ? '' : [actBtn, unionBtn].filter(Boolean).join('');
  const card = (d, i) => {
    const s2 = i ? statusOf(d) : st;
    const pc = s2.postCall && s2.type !== 'post_call' ? `<p class="pcl">Post call until ${timeOf(s2.postCall.until)}</p>` : '';
    const quiet = !readOnly && apptsOn(d).some(quietForMe) ? `<p class="pcl">While you’re at work: ${apptsOn(d).filter(quietForMe).map((a) => `${esc(a.title)} ${timeOf(a.starts_at)}`).join(', ')}</p>` : '';
    const when = i === 0 ? `${readOnly ? `${esc(ownerName())}’s day` : 'Your day'}${asOf}` : i === 1 ? 'Tomorrow' : shortDay(d, { weekday: 'long', month: 'short', day: 'numeric' });
    const sub = daySub(d, s2);
    return `<a class="hero shift press dcard${s2.type === 'unknown' ? ' unknown' : ''}" href="#/calendar" aria-label="${esc(when)}: ${esc(s2.label)}">
      <p class="eyebrow">${when}</p>
      <div class="row2"><h2>${esc(s2.label)}</h2><span class="big">${esc(s2.hoursLong || (s2.type === 'post_call' ? s2.hours : '') || '')}</span></div>
      ${sub ? `<p>${sub}</p>` : ''}${quiet}${s2.union ? `<p class="pcl">Union office ${unionHours()}</p>` : ''}${pc}
    </a>`;
  };
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => S.addDays(today, i));
  return `<div class="dayswipe-wrap rise" style="margin:0 0 22px"><div class="dayswipe" aria-label="Your week, swipe for more days">${days.map(card).join('')}</div>
    <div class="ddots" aria-hidden="true">${days.map((_, i) => `<i class="${i ? '' : 'on'}"></i>`).join('')}</div>
    ${act ? `<div class="actrow${actBtn && unionBtn ? ' two2' : ''}">${act}</div>` : ''}</div>`;
}

function syncWarn() {
  const cs = calSync();
  if (!cs.setup || cs.ok) return '';
  const bad = cs.rows.filter((r) => r.last_error).map((r) => (r.source === 'google' ? 'Google' : 'Outlook'));
  const ago = cs.lastOk ? `Last updated ${S.dueLabel(D.localDateOf(Date.parse(cs.lastOk), TZ), todayStr()).toLowerCase() === 'today' ? `at ${timeOf(cs.lastOk)}` : `on ${new Date(cs.lastOk).toLocaleDateString()}`}.` : 'It hasn’t updated yet.';
  return `<button class="warn press" data-act="calforce">${ic('warn')}<span><b>${bad.length ? `${bad.join(' and ')} calendar couldn’t update` : 'Calendar is out of date'}</b>${ago} Shifts may be out of date. Tap to try again.</span></button>`;
}

function calFooter() {
  const cs = calSync();
  if (!cs.setup) return '';
  const mark = (src) => { const r = cs.rows.find((x) => x.source === src); return r ? `${src === 'google' ? 'Google' : 'Outlook'} ${r.last_error ? '✕' : '✓'}` : ''; };
  return `<p class="upd">${cs.lastOk ? `Calendar updated ${timeOf(cs.lastOk)}` : 'Calendar not updated yet'} · ${[mark('google'), mark('outlook')].filter(Boolean).join(' · ')}</p>`;
}

function todayCards(today) {
  const cards = [];
  const kidsLow = kidsAll().filter((k) => k.kind === 'supply' && (k.status === 'low' || k.status === 'out')).length;
  const nextAppt = kidsAll().filter((k) => k.kind === 'appointment' && k.starts_at && Date.parse(k.starts_at) > Date.now()).sort((a, b) => a.starts_at.localeCompare(b.starts_at))[0];
  const kidLine = [nextAppt && `${nextAppt.title} ${S.dueLabel(D.localDateOf(Date.parse(nextAppt.starts_at), TZ), today).toLowerCase()}`, kidsLow && `${kidsLow} supplies low`].filter(Boolean).join(' · ');
  cards.push(`<a class="card press rise d1" href="#/kids"><div class="ic">${ic('kid')}</div><div><b>Kids</b><small>${esc(kidLine || 'Appointments and supplies')}</small></div></a>`);
  const toGet = groceryOpen().length; if (toGet) cards.push(`<a class="card press rise d2" href="#/grocery"><div class="ic">${ic('cart')}</div><div><b>Grocery</b><small>${plural(toGet, 'thing')} to get</small></div></a>`);
  const nextShift = eventShifts().filter((e) => e.start_date >= today).pop();
  if (nextShift && mine()) cards.push(`<a class="card press rise d2" href="#/events"><div class="ic">${ic('cal')}</div><div><b>Event shifts</b><small>Next: ${esc(nextShift.title)} ${S.dueLabel(nextShift.start_date, today).toLowerCase()}</small></div></a>`);
  return cards.join('');
}

/* ---------- cheers: a little encouragement when things get done ---------- */
const notesForMe = () => live('cheers').filter((n) => n.to_user === myId()).map((n) => ({ id: n.id, text: n.text, from: userName(n.created_by) }));
const myNotes = () => live('cheers').filter((n) => n.created_by === myId()).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
let cheerTimer = 0;
function cheer(kind, force = false, text = null) {
  if (!force && !C.shouldCheer(kind, Math.random())) return;
  const pn = partnerId() ? userName(partnerId()) : '';
  const c = text ? { text, from: null, noteId: null } : C.pickCheer(kind, { partner: pn === 'Partner' ? '' : pn, notes: notesForMe(), seen: ls.get(K.seen, []) });
  if (c.noteId) ls.set(K.seen, [...new Set([...ls.get(K.seen, []), c.noteId])].slice(-200));
  document.querySelector('.cheer')?.remove();
  const el = document.createElement('div');
  el.className = `cheer${kind === 'allDone' ? ' big' : ''}`;
  el.setAttribute('role', 'status');
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const bits = kind === 'allDone' && !still ? `<div class="confetti" aria-hidden="true">${Array.from({ length: 22 }, (_, i) => `<i style="--x:${(i * 37) % 100}%;--d:${(i % 5) * 0.08}s;--r:${(i * 53) % 360}deg"></i>`).join('')}</div>` : '';
  el.innerHTML = `${bits}<p>${esc(c.text)}</p>${c.from ? `<small>from ${esc(c.from)} ♥</small>` : ''}`;
  el.addEventListener('click', () => el.remove());
  document.body.appendChild(el);
  clearTimeout(cheerTimer);
  cheerTimer = setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 250); }, kind === 'allDone' || c.from ? 6000 : 3800);
}
// After checking something off: everything for today done is the big one; otherwise a small cheer.
function cheerAfterDone(kind) {
  const { mine, myTasks } = todoToday(todayStr());
  if (!mine.length && !myTasks.length) cheer('allDone', true); else cheer(kind);
}

// To do today: chores and tasks due today or late, for me (and Either), with checkboxes right here.
function todoToday(td) {
  const mineOrEither = (c) => !c.assignee || c.assignee === myId();
  const chores = choresAll().filter((c) => c.active && c.due_date && S.shownDue(c, td) <= td);
  const tasks = tasksAll().filter((t) => !t.done_at && t.active !== false && ((t.due_date && t.due_date <= td) || (!t.due_date && t.priority)));
  const mine = chores.filter(mineOrEither).sort((a, b) => S.shownDue(a, td).localeCompare(S.shownDue(b, td)) || a.title.localeCompare(b.title));
  const theirs = chores.filter((c) => !mineOrEither(c)).length;
  const myTasks = tasks.filter((t) => !t.assignee || t.assignee === myId()).sort((a, b) => (b.priority - a.priority) || String(a.due_date || '9').localeCompare(String(b.due_date || '9')));
  const doneToday = live('task_events').filter((e) => e.kind === 'done' && !e.undone_at && e.by_user === myId() && D.localDateOf(Date.parse(e.at), TZ) === td).length;
  return { mine, myTasks, theirs, doneToday };
}
function taskRowToday(t, td) {
  return `<div class="it"><button class="cb press" data-act="tdone" data-id="${t.id}" role="checkbox" aria-checked="false" aria-label="Done: ${esc(t.title)}"></button>
    <button class="nm" data-act="titem" data-id="${t.id}">${esc(t.title)}<span class="meta">${t.due_date ? (S.isOverdue(t, td) ? `<b>${S.dueLabel(t.due_date, td)}</b>` : 'Due today') : 'Flagged'} · Task</span></button>
    <button class="flag press${t.priority ? ' on' : ''}" data-act="tflag" data-id="${t.id}" aria-pressed="${!!t.priority}" aria-label="Priority">${ic('flag')}</button>${avatar(t.assignee || 'either')}</div>`;
}
// Today: kitchen things that are low or out, out first. Mark them or send them to grocery right here.
function lowHtml() {
  const items = pantry().filter((p) => p.status === 'out' || p.status === 'low')
    .sort((a, b) => (a.status === b.status ? 0 : a.status === 'out' ? -1 : 1) || a.name.localeCompare(b.name));
  if (!items.length) return '';
  const shown = items.slice(0, 4), more = items.length - shown.length;
  return `${sec('Running low', items.length)}<div class="list rise d1">${shown.map(pantryRow).join('')}</div>${more ? `<a class="clear press moreh" href="#/kitchen">${plural(more, 'more')} in Kitchen</a>` : ''}`;
}
function todoHtml(td) {
  const { mine, myTasks, theirs, doneToday } = todoToday(td);
  const n = mine.length + myTasks.length;
  const pn = partnerId() ? userName(partnerId()) : 'your partner';
  const foot = theirs ? `${theirs} more for ${pn}` : ''; // the progress bar already shows what's done
  if (!n) return `${sec('To do today')}${doneToday ? `<div class="card alldone rise d1"><div class="ic">${ic('star')}</div><div><b>All done for today</b><small>${plural(doneToday, 'thing')} checked off. Go put your feet up.</small></div></div>` : `<div class="list todo rise d1"><p class="empty" style="margin:16px 4px">Nothing due today.</p></div>`}${theirs ? `<p class="upd">${theirs} more for ${esc(pn)}</p>` : ''}`;
  const tot = n + doneToday, pct = tot ? Math.round((doneToday / tot) * 100) : 0;
  const prog = doneToday ? `<div class="todo-prog rise" role="img" aria-label="${doneToday} of ${tot} done today"><div class="trk"><b style="width:${pct}%"></b></div><span>${doneToday} of ${tot} done</span></div>` : '';
  return `${sec('To do today', n)}${prog}<div class="list todo rise d1">${mine.map((c) => choreRow(c, td)).join('')}${myTasks.map((t) => taskRowToday(t, td)).join('')}</div>${foot ? `<p class="upd">${esc(foot)}</p>` : ''}`;
}

// After 7 PM: tomorrow at a glance, so the next day gets planned the night before.
function tomorrowHtml(td) {
  if (nowHM() < '19:00') return '';
  const tm = S.addDays(td, 1), st = statusOf(tm);
  const din = mealOf(M.slotOf(tm)), r = din && din.recipe_id ? findRow('recipes', din.recipe_id) : null;
  const shift = calSync().setup && mine() ? `You: ${esc(chipTextU(st))}` : '';
  const dinner = din ? `Dinner: ${esc(mealTitle(din))}${r && r.method ? ` · ${esc(M.methodLabel(r.method))}` : ''}` : 'No dinner planned yet';
  return `${sec('Tomorrow', shortDay(tm, { weekday: 'long' }))}<a class="card press rise d1" href="#/calendar"><div class="ic">${ic('cal')}</div><div><b>${shift || shortDay(tm, { weekday: 'long', month: 'short', day: 'numeric' })}</b><small>${dinner}</small></div></a>${tlHtml(tm, false)}`;
}

// Time-sensitive nudges, gathered into one slim list instead of a stack of big cards.
// Tonight (after 7:30 PM) or last night's dinner, until someone rates it.
function rateRow(td) {
  const d = nowHM() >= '19:30' ? td : S.addDays(td, -1);
  const m = mealOf(M.slotOf(d));
  if (!m || m.rating) return '';
  const b = (v, l) => `<button class="mini press" data-act="rate" data-slot="${m.slot}" data-v="${v}">${l}</button>`;
  return `<div class="card rate"><div class="ic">${ic('star')}</div><div><b>How was ${esc(mealTitle(m))}?</b><small>${d === td ? 'Tonight' : 'Last night'}. It helps plan meals you’ll actually eat.</small><div class="rbtns">${b('loved', 'Loved it')}${b('fine', 'Fine')}${b('never', 'Never again')}</div></div></div>`;
}
// Leftovers: food-safety guidance is 3 to 4 days in the fridge.
const ageDays = (p) => (p.made_on ? S.diffDays(todayStr(), p.made_on) : null);
function ageLabel(p) {
  const n = ageDays(p);
  if (n == null) return '';
  const base = n <= 0 ? 'Made today' : n === 1 ? '1 day old' : `${n} days old`;
  return n >= 5 ? `${base} · toss it` : n >= 3 ? `${base} · eat soon` : base;
}
function leftoverRows() {
  return pantry().filter((p) => p.made_on && ageDays(p) >= 3).sort((a, b) => a.made_on.localeCompare(b.made_on)).map((p) =>
    `<div class="card"><div class="ic">${ic('box')}</div><div><b>${esc(p.name)}</b><small>${esc(ageLabel(p))}.</small></div><button class="mini press go" data-act="lodone" data-id="${p.id}" data-v="ate">Ate it</button><button class="mini press" data-act="lodone" data-id="${p.id}" data-v="tossed">Tossed</button></div>`).join('');
}
// Sunday (and Monday morning): what the two of you got done this week.
function weekCounts(td) {
  const from = S.addDays(td, -6);
  const inWeek = (iso) => { const d = D.localDateOf(Date.parse(iso), TZ); return d >= from && d <= td; };
  const done = live('task_events').filter((e) => e.kind === 'done' && !e.undone_at && inWeek(e.at));
  const kindOf = (e) => findRow('tasks', e.task_id)?.kind;
  const chores = done.filter((e) => kindOf(e) !== 'task').length, tasks = done.filter((e) => kindOf(e) === 'task').length;
  const dinners = live('meal_plan').filter((m) => m.meal === 'dinner' && (m.recipe_id || m.text) && m.date >= from && m.date <= td).length;
  return { chores, tasks, dinners, total: chores + tasks + dinners };
}
function recapRow(td) {
  const wd = S.weekdayOf(td);
  if (!(wd === 0 || (wd === 1 && nowHM() < '12:00'))) return '';
  const end = wd === 0 ? td : S.addDays(td, -1), c = weekCounts(end);
  if (!c.total) return '';
  const parts = [c.chores && plural(c.chores, 'chore'), c.tasks && plural(c.tasks, 'task'), c.dinners && plural(c.dinners, 'dinner')].filter(Boolean).join(' · ');
  return `<button class="card press cardbtn" data-act="recap" data-n="${c.total}"><div class="ic">${ic('star')}</div><div><b>This week together: ${plural(c.total, 'thing')}</b><small>${parts}. Teamwork.</small></div>${ic('chev')}</button>`;
}
// A monthly nudge to save a copy of everything.
function backupRow() {
  const last = ls.get(K.backup, null);
  if (last && Date.now() - Date.parse(last) < 30 * 86400000) return '';
  if (!live('recipes').length && !choresAll().length) return '';
  return `<div class="card"><div class="ic">${ic('box')}</div><div><b>Save a backup</b><small>${last ? `Last one ${new Date(last).toLocaleDateString()}` : 'No backup yet'}. One file with your recipes, chores, and lists.</small></div><button class="mini press go" data-act="backup">Back up</button></div>`;
}

function headsUp(td) {
  // Most urgent first; only three show until you ask for the rest (fewer choices, less noise).
  const rows = [activityCard(td), thawCard(td), rateRow(td), leftoverRows(), shopCard(), planNextCard(td), recapRow(td), resetCard(), backupRow()].filter(Boolean)
    .flatMap((h) => h.split(/(?=<(?:div|a|button) class="card)/).filter((x) => x.trim()));
  if (!rows.length) return '';
  const shown = ui.allHeads ? rows : rows.slice(0, 3), more = rows.length - shown.length;
  return `${sec('Heads up', rows.length)}<div class="list heads rise d1">${shown.join('')}</div>${more ? `<button class="clear press moreh" data-act="moreheads">Show ${more} more</button>` : ui.allHeads && rows.length > 3 ? `<button class="clear press moreh" data-act="moreheads">Show less</button>` : ''}`;
}

function homeView() {
  const td = todayStr();
  const name = myName();
  const s = steps();
  const next = s.find((x) => !x.done);
  const doneCount = s.filter((x) => x.done).length;
  const setup = next ? `<div class="stack rise">
      <${next.go ? `a href="${next.go}"` : 'section'} class="hero${next.go ? ' press' : ''}">
        <p class="eyebrow">Next up</p>
        <h2>${esc(next.title)}${next.go ? ic('chev', 'i hchev') : ''}</h2>
        <p>${esc(next.body)}</p>
        <div class="prog" role="img" aria-label="${doneCount} of ${s.length} setup steps done"><div class="trk"><b style="width:${(doneCount / s.length) * 100}%"></b></div><span>${doneCount} of ${s.length}</span></div>
        ${next.later ? `<button class="later press" data-act="later">Later</button>` : ''}
      </${next.go ? 'a' : 'section'}></div>` : '';
  return `${header(today(), name ? `${greeting()},<br>${esc(name)}` : greeting())}
  <main>
    ${syncWarn()}
    ${setup}
    ${mine() ? shiftHero(td) : myDayHero(td)}
    ${todoHtml(td)}
    ${lowHtml()}
    ${tomorrowHtml(td)}
    ${headsUp(td)}
    ${sec('Today')}${tlHtml(td, true)}
    <div class="tiles2 rise d2">${todayCards(td)}</div>
    <a class="more press" href="#/calendar">${ic('cal')}Week and month</a>
    ${calFooter()}
  </main>
  ${dock('home')}`;
}

function calendarView() {
  const today = todayStr();
  const days = ui.calTab === 'month' ? 35 : 7;
  const seg = `<div class="seg seg3 rise"><a class="${''}" href="#/home">Today</a><button class="${ui.calTab !== 'month' ? 'on' : ''}" data-act="caltab" data-v="week">Week</button><button class="${ui.calTab === 'month' ? 'on' : ''}" data-act="caltab" data-v="month">Month</button></div>`;
  const cards = [];
  for (let i = 0; i < days; i++) {
    const d = S.addDays(today, i), st = statusOf(d);
    const dt = new Date(S.parse(d));
    const dn = dt.toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' }), dd = dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const evs = [...eventsOn(d).map((e) => ({ k: e.all_day ? '00:00' : hhmmOf(e.starts_at), t: e.all_day ? 'All day' : timeOf(e.starts_at), w: e.kind === 'meeting' ? 'Work meeting' : e.title || 'Busy', es: e.kind === 'event_shift' })),
      ...routinesOn(d).map((r) => ({ k: hm(r.start_time), t: clock(r.start_time), w: `${r.title} (${routineWho(r)})` })),
      ...apptsOn(d).map((a) => ({ k: hhmmOf(a.starts_at), t: timeOf(a.starts_at), w: a.title, quiet: quietForMe(a), tag: quietForMe(a) ? 'At work' : !mine() && atWork(a) ? `${ownerName()}’s working` : '' }))].sort((a, b) => a.k.localeCompare(b.k));
    const pc = st.postCall && st.type !== 'post_call' ? `<span class="sc sleep">Post call until ${timeOf(st.postCall.until)}</span>` : '';
    const list = ui.calTab === 'month' ? (evs.length ? `<div class="el">${evs.slice(0, 2).map((e) => `<b>${esc(e.t)}</b>${esc(e.w)}`).join('<br>')}${evs.length > 2 ? `<br>+${evs.length - 2} more` : ''}</div>` : '')
      : (evs.length ? `<div class="el">${evs.map((e) => `<span class="${e.quiet ? 'qt' : ''}"><b>${esc(e.t)}</b>${esc(e.w)}${e.es ? '<span class="tag2">Event shift</span>' : ''}${e.tag ? `<span class="tag2">${esc(e.tag)}</span>` : ''}</span>`).join('<br>')}</div>` : '');
    cards.push(`<div class="day${d === today ? ' today' : ''}"><div class="dh"><span class="dn">${dn}<small>${dd}</small></span><span class="chips2"><span class="sc ${CHIP[st.type]}">${esc(chipText(st))}</span>${pc}${st.union ? `<span class="sc union">Union ${esc(span(daySet().union_start, daySet().union_end))}</span>` : ''}${!mine() || ui.calTab === 'month' || !canUnion(d) ? '' : unionOn(d) ? `<button class="sc uadd press" data-act="union" data-date="${d}" aria-label="Not a union day">${ic('x')}</button>` : `<button class="sc uadd press" data-act="union" data-date="${d}">+ Union</button>`}</span></div>${st.type === 'working' && st.site ? `<div class="el site">${esc(st.site)}</div>` : ''}${list}</div>`);
  }
  const end = new Date(S.parse(S.addDays(today, days - 1))).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const start = new Date(S.parse(today)).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `${header(`${start} – ${end}`, ui.calTab === 'month' ? 'Next 5 weeks' : 'This week')}
  <main>${syncWarn()}${seg}${cards.join('')}${calFooter()}</main>
  ${dock('home')}`;
}

const napLen = (m) => { m = +m || 120; const h = m / 60; return Number.isInteger(h) ? `${h} hour${h === 1 ? '' : 's'}` : `${Math.floor(h)}½ hours`; };
function napSheet(date) {
  const ds = daySet(), ov = findRow('day_overrides', date) || {};
  const picks = [];
  for (let t = hm(ds.nap_start); t < hm(ds.nap_end) && picks.length < 8; t = addMin(t, 30)) picks.push(t);
  return `<h2>Toddler nap<button class="lnk" data-act="close">Done</button></h2>
    <p class="hint" style="margin-top:0">Usually ${span(ds.nap_start, ds.nap_end)}, about ${napLen(ds.nap_minutes)}. Shared with both phones.</p>
    <p class="gt">Went down at</p>
    <div class="picks2">${picks.map((t) => `<button class="pick press${ov.nap_start && hm(ov.nap_start) === t ? ' on' : ''}" data-act="napset" data-date="${date}" data-t="${t}">${clock(t)}</button>`).join('')}</div>
    <div class="list frm" style="margin-top:10px">
      <label class="frow">Down<input type="time" class="dt sm" data-nap="nap_start" data-date="${date}" value="${hm(ov.nap_start) || ''}"></label>
      <label class="frow">Up<input type="time" class="dt sm" data-nap="nap_end" data-date="${date}" value="${hm(ov.nap_end) || ''}"></label>
    </div>
    ${ov.nap_start ? `<button class="ghost press" data-act="napclear" data-date="${date}" style="margin-top:12px">No nap today / clear</button>` : ''}`;
}

/* kids */
function kidsView() {
  const appts = kidsAll().filter((k) => k.kind === 'appointment').sort((a, b) => String(a.starts_at).localeCompare(String(b.starts_at)));
  const upcoming = appts.filter((a) => !a.starts_at || Date.parse(a.starts_at) > Date.now() - 2 * 3600000);
  const supplies = kidsAll().filter((k) => k.kind === 'supply').sort((a, b) => a.title.localeCompare(b.title));
  const today = todayStr();
  const apptRow = (a) => `<div class="it appt${quietForMe(a) ? ' qt' : ''}"><button class="nm" data-act="kitem" data-id="${a.id}">${esc(a.title)}<span class="when">${a.starts_at ? `${S.dueLabel(D.localDateOf(Date.parse(a.starts_at), TZ), today)} · ${timeOf(a.starts_at)}` : 'No time set'}${takerLine(a) ? ` · ${esc(takerLine(a))}` : ''}${quietForMe(a) ? ' · you’re at work' : ''}</span>${a.location ? `<span class="when">${esc(a.location)}</span>` : ''}</button>${a.starts_at && !quietForMe(a) ? addBtn(a) : ''}</div>`;
  const hloK = (k) => { const b = (s2, label) => `<button class="${k.status === s2 ? s2[0] : ''}" data-act="kstat" data-id="${k.id}" data-s="${s2}" aria-pressed="${k.status === s2}">${label}</button>`; return `<span class="hlo">${b('have', 'Have')}${b('low', 'Low')}${b('out', 'Out')}</span>`; };
  const supRow = (k) => {
    const sub = k.status === 'out' || k.status === 'low' ? (onGrocery(k.title) ? `<span class="onlist">${ic('check')}On grocery</span>` : `<span class="send press" data-act="ksend" data-id="${k.id}" role="button">${ic('plus')}Grocery</span>`) : '';
    return `<div class="it"><div class="nm"><button class="nmb" data-act="kitem" data-id="${k.id}">${esc(k.title)}</button>${sub}</div>${hloK(k)}</div>`;
  };
  const lowN = supplies.filter((k) => k.status !== 'have').length;
  return `${header('Both kids', 'Kids')}
  <main>
    <form class="qa slim rise" data-form="kappt" autocomplete="off" style="margin-top:0">
      <div class="row"><input class="fld" name="name" type="text" placeholder="Add an appointment" maxlength="120" enterkeyhint="next" aria-label="Appointment"><button class="add press" type="submit" aria-label="Add">${ic('plus')}</button></div>
      <div class="row when2"><input class="dt" name="when" type="datetime-local" aria-label="When"></div>
    </form>
    ${upcoming.length ? `${sec('Appointments', upcoming.length)}<div class="list">${upcoming.map(apptRow).join('')}</div>` : `<p class="empty">No appointments coming up.</p>`}
    ${actsOn() ? activitiesBlock(today) : ''}
    ${sec('Every week', live('routines').length || '')}
    ${live('routines').length ? `<div class="list">${live('routines').sort((a, b) => a.title.localeCompare(b.title)).map((r) => { const br = R.breakOn(r, today), nb = R.nextBreak(r, today); return `<div class="it"><button class="nm" data-act="rtitem" data-id="${r.id}">${esc(r.title)}<span class="when">${esc(R.daysLabel(r.weekdays))} · ${esc(span(r.start_time, r.end_time))} · ${esc(routineWho(r))}</span>${br ? `<span class="when">On break until ${esc(shortDay(br.to, { month: 'short', day: 'numeric' }))}</span>` : nb ? `<span class="when">Next break ${esc(shortDay(nb.from, { month: 'short', day: 'numeric' }))}</span>` : ''}</button></div>`; }).join('')}</div>` : ''}
    <button class="more press" data-act="rtnew">${ic('plus')}Add something weekly (preschool, a class…)</button>
    ${sec('Supplies', lowN ? `${lowN} low or out` : '')}
    <form class="qa slim" data-form="ksup" autocomplete="off" style="margin:0 0 8px"><div class="row"><input class="fld" name="name" type="text" placeholder="Add a supply (diapers, wipes…)" maxlength="120" enterkeyhint="done" aria-label="Supply"><button class="add press" type="submit" aria-label="Add">${ic('plus')}</button></div></form>
    ${supplies.length ? `<div class="list">${supplies.map(supRow).join('')}</div>` : ''}
  </main>
  ${dock('home')}`;
}

/* ---------- kids activities: ideas, a day for each, and one running list of materials ---------- */
const actsOn = () => !state.noTable.includes('kid_activities');
function activitiesBlock(today) {
  const all = live('kid_activities');
  const planned = all.filter((a) => a.on_date && !a.done_at && a.on_date >= today).sort((a, b) => a.on_date.localeCompare(b.on_date));
  const ideas = all.filter((a) => !a.done_at && (!a.on_date || a.on_date < today)).sort((a, b) => a.title.localeCompare(b.title));
  const done = all.filter((a) => a.done_at).sort((a, b) => String(b.done_at).localeCompare(String(a.done_at)));
  const need = materialsNeeded(all, today, 14);
  const row = (a) => { const n = materialsOf(a.materials).length; return `<div class="it"><button class="nm" data-act="aitem" data-id="${a.id}">${esc(a.title)}<small>${[a.done_at ? 'Done' : a.on_date && a.on_date >= today ? S.dueLabel(a.on_date, today) : 'Idea', n ? plural(n, 'material') : '', a.link ? 'Link' : ''].filter(Boolean).join(' · ')}</small></button></div>`; };
  const mrow = (m) => `<div class="it"><span class="nm">${esc(m.name)}<small>For ${esc(m.for.join(', '))}</small></span>${onGrocery(m.name) ? `<span class="onlist">${ic('check')}On list</span>` : `<button class="plus press" data-act="agro" data-name="${esc(m.name)}" aria-label="Add ${esc(m.name)} to the grocery list">${ic('plus')}</button>`}</div>`;
  const shownIdeas = ui.allIdeas ? ideas : ideas.slice(0, 5);
  return `${sec('Activities', planned.length ? `${planned.length} planned` : '')}
    <form class="qa slim" data-form="aadd" autocomplete="off" style="margin:0 0 8px"><div class="row"><input class="fld" name="name" type="text" placeholder="Add an activity idea" maxlength="120" enterkeyhint="done" aria-label="Activity"><button class="add press" type="submit" aria-label="Add">${ic('plus')}</button></div></form>
    <button class="more press" data-act="dumpopen" data-k="activity">${ic('mic')}Brain dump activities</button>
    ${planned.length ? `<div class="list">${planned.map(row).join('')}</div>` : ''}
    ${need.length ? `${sec('Materials needed', 'Next 2 weeks')}<div class="list">${need.map(mrow).join('')}</div>` : ''}
    ${ideas.length ? `${sec('Activity ideas', ideas.length)}<div class="list">${shownIdeas.map(row).join('')}</div>${ideas.length > 5 ? `<button class="clear press moreh" data-act="moreideas">${ui.allIdeas ? 'Show less' : `Show ${ideas.length - 5} more`}</button>` : ''}` : ''}
    ${done.length ? (ui.showActDone ? `${sec('Done', done.length)}<div class="list">${done.slice(0, 20).map(row).join('')}</div>` : `<button class="clear press moreh" data-act="actdone">Show ${plural(done.length, 'done activity', 'done activities')}</button>`) : ''}
    ${!all.length ? '<p class="empty">Add activity ideas, then give one a day and the materials it needs.</p>' : ''}`;
}
function activitySheet(a) {
  if (!a || a.deleted_at) return '';
  const link = a.link && /^https?:\/\//i.test(a.link) ? `<a class="src press" href="${esc(a.link)}" target="_blank" rel="noopener">${ic('link')}Open the link</a>` : '';
  return `<h2><input class="ttl" data-af="title" data-id="${a.id}" value="${esc(a.title)}" maxlength="120" aria-label="Name" enterkeyhint="done"><button class="lnk" data-act="close">Done</button></h2>
    <div class="scroll">
      <div class="list frm">
        <label class="frow">Day<input type="date" class="dt" data-af="on_date" data-id="${a.id}" value="${a.on_date || ''}" aria-label="Day"></label>
        <label class="frow">Link<input class="txt" data-af="link" data-id="${a.id}" value="${esc(a.link || '')}" placeholder="Optional" maxlength="500" inputmode="url" autocapitalize="off"></label>
      </div>
      ${link}
      ${sec('Materials', 'One per line')}<textarea class="ta" data-af="materials" data-id="${a.id}" rows="4" placeholder="Flour&#10;Salt&#10;Ribbon">${esc(a.materials || '')}</textarea>
      ${sec('Notes')}<textarea class="ta" data-af="notes" data-id="${a.id}" rows="3" placeholder="Optional">${esc(a.notes || '')}</textarea>
      <button class="ghost press" data-act="adone" data-id="${a.id}" style="margin-top:14px">${a.done_at ? 'Do it again' : 'Mark done'}</button>
      <button class="ghost press hold del" data-act="adel" data-id="${a.id}" style="margin-top:10px">Hold to delete</button>
    </div>`;
}
// Today: an activity planned for today, with what it needs.
function activityCard(td) {
  if (!actsOn()) return '';
  return live('kid_activities').filter((a) => a.on_date === td && !a.done_at).map((a) => {
    const ms = materialsOf(a.materials);
    return `<div class="card"><div class="ic">${ic('kid')}</div><div><b>${esc(a.title)}</b><small>Activity today${ms.length ? `. You need ${esc(ms.slice(0, 4).join(', ').toLowerCase())}${ms.length > 4 ? ` and ${ms.length - 4} more` : ''}` : ''}.</small></div><button class="mini press go" data-act="adone" data-id="${a.id}">Done</button></div>`;
  }).join('');
}

function routineSheet(r) {
  if (!r || r.deleted_at) return '';
  const days = r.weekdays || [], who = !r.who ? 'kids' : r.who;
  const whoOpts = [['kids', 'Kids'], [myId(), myName() || 'Me'], ...(partnerId() ? [[partnerId(), userName(partnerId())]] : []), ['family', 'Family']];
  const today = todayStr();
  return `<h2><input class="ttl" data-rtf="title" data-id="${r.id}" value="${esc(r.title)}" maxlength="80" aria-label="Name" enterkeyhint="done"><button class="lnk" data-act="close">Done</button></h2>
    <div class="scroll">
      <div class="list frm">
        <div class="frow">For<span class="seg sm">${whoOpts.map(([v, l]) => `<button class="${who === v ? 'on' : ''}" data-act="rtwho" data-id="${r.id}" data-v="${v}">${esc(l)}</button>`).join('')}</span></div>
        <div class="frow">Time<span class="pair"><input type="time" class="dt sm" data-rtf="start_time" data-id="${r.id}" value="${hm(r.start_time)}" aria-label="Starts"><span class="evl">to</span><input type="time" class="dt sm" data-rtf="end_time" data-id="${r.id}" value="${hm(r.end_time)}" aria-label="Ends"></span></div>
      </div>
      ${sec('Days')}
      <div class="months days7">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => `<button class="press${days.includes(i) ? ' on' : ''}" data-act="rtday" data-id="${r.id}" data-d="${i}" aria-pressed="${days.includes(i)}">${d}</button>`).join('')}</div>
      ${sec('Breaks', 'Holidays, summer')}
      ${(r.breaks || []).length ? `<div class="list">${r.breaks.map((b, i) => `<div class="it"><span class="nm">${esc(b.label || 'Break')}<span class="when">${esc(shortDay(b.from, { month: 'short', day: 'numeric' }))} – ${esc(shortDay(b.to, { month: 'short', day: 'numeric', year: 'numeric' }))}${b.to < today ? ' · over' : ''}</span></span><button class="plus press" data-act="rtbrkdel" data-id="${r.id}" data-i="${i}" aria-label="Remove break">${ic('x')}</button></div>`).join('')}</div>` : '<p class="hint">No breaks yet. Add the dates it doesn’t happen, like winter break or summer.</p>'}
      <form class="brk" data-form="rtbrk" data-id="${r.id}" autocomplete="off">
        <input class="in" name="label" type="text" placeholder="Break name (Winter break)" maxlength="40">
        <div class="pair2"><label>From<input class="dt" name="from" type="date" required></label><label>To<input class="dt" name="to" type="date" required></label></div>
        <button class="ghost press" type="submit">${ic('plus')}Add break</button>
      </form>
      <button class="ghost press hold del" data-act="rtdel" data-id="${r.id}" style="margin-top:14px">Hold to delete</button>
    </div>`;
}

function kidSheet(k) {
  if (!k || k.deleted_at) return '';
  const local = k.starts_at ? `${D.localDateOf(Date.parse(k.starts_at), TZ)}T${hhmmOf(k.starts_at)}` : '';
  return `<h2><input class="ttl" data-kf="title" data-id="${k.id}" value="${esc(k.title)}" maxlength="120" aria-label="Name" enterkeyhint="done"><button class="lnk" data-act="close">Done</button></h2>
    <div class="list frm">${k.kind === 'appointment' ? `<label class="frow">When<input type="datetime-local" class="dt" data-kf="starts_at" data-id="${k.id}" value="${local}"></label>
      <label class="frow">Address<input class="txt" data-kf="location" data-id="${k.id}" value="${esc(k.location || '')}" placeholder="Optional" maxlength="200" autocomplete="street-address"></label>
      <div class="frow">Who’s taking it<span class="seg sm">${[...state.members.map((id) => [id, id === myId() ? (myName() || 'Me') : userName(id)]), ['both', 'Both']].map(([v, l]) => `<button class="${takerOf(k) === v ? 'on' : ''}" data-act="ktaker" data-id="${k.id}" data-v="${v}" aria-pressed="${takerOf(k) === v}">${esc(l)}</button>`).join('')}</span></div>` : ''}</div>
    ${k.kind === 'appointment' && k.location ? `<a class="src press" href="${mapsLink(k.location)}" target="_blank" rel="noopener">${ic('arr')}Directions in ${calApp() === 'apple' ? 'Apple' : 'Google'} Maps</a>` : ''}
    ${k.kind === 'appointment' && atWork(k) ? `<p class="hint">${calOwner() === myId() ? 'You’re working then' : `${esc(ownerName())}’s working then`}${k.taker ? '' : `, so ${esc(userName(otherParent()) || 'the other parent')} is set to take it`}.</p>` : ''}
    ${sec('Notes')}<textarea class="ta" data-kf="notes" data-id="${k.id}" rows="3" placeholder="Optional">${esc(k.notes || '')}</textarea>
    ${k.kind === 'appointment' && k.starts_at && !quietForMe(k) ? `<div class="acts2" style="margin-top:12px">${calButtons(k)}</div>` : ''}
    <button class="ghost press hold del" data-act="kdel" data-id="${k.id}" style="margin-top:12px">Hold to delete</button>`;
}

// Which calendar "Add" opens on this phone: 'google', 'apple', or null (ask each time). Per phone.
const calApp = () => (PREVIEW ? Q.get('calapp') || null : ls.get(K.calapp, null));
function addBtn(k) {
  if (calApp() === 'google') return `<a class="cal press" target="_blank" rel="noopener" href="${gcalLink(k)}">${ic('cal')}Add</a>`;
  if (calApp() === 'apple') return `<button class="cal press" data-act="ics" data-id="${k.id}">${ic('cal')}Add</button>`;
  return `<button class="cal press" data-act="addcal" data-id="${k.id}">${ic('cal')}Add</button>`;
}
function calButtons(k) {
  const g = (cls) => `<a class="${cls} press" target="_blank" rel="noopener" href="${gcalLink(k)}">${ic('cal')}Google Calendar</a>`;
  const a = (cls) => `<button class="${cls} press" data-act="ics" data-id="${k.id}">${ic('cal')}Apple Calendar</button>`;
  return calApp() === 'apple' ? a('pri') + g('ghost') : g('pri') + a('ghost');
}
// Backup: one file with everything this phone has (no calendar links or passwords are stored here).
// On phones it opens the share sheet (Save to Files); it only counts once the file is saved or sent.
function downloadBackup() {
  const data = { app: 'home', version: VERSION, saved_at: new Date().toISOString(), profiles: state.profiles, ...Object.fromEntries(TABLES.filter((t) => t !== 'calendar_sync').map((t) => [t, state.rows[t]])) };
  const name = `home-backup-${todayStr()}.json`, blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
  const done = () => { ls.set(K.backup, new Date().toISOString()); render({ soft: true, keepFocus: '__none' }); };
  const file = typeof File === 'function' ? new File([blob], name, { type: 'application/json' }) : null;
  if (file && navigator.canShare?.({ files: [file] })) {
    // Called straight from the tap, so the share sheet is allowed to open. Closing it without saving doesn't count.
    navigator.share({ files: [file], title: 'Home backup' }).then(done, (e) => { if (e?.name !== 'AbortError') alert('That didn’t save. Try again.'); });
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  done();
}
const icsStamp = (iso) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
function gcalLink(k) {
  const end = new Date(Date.parse(k.starts_at) + 3600000).toISOString();
  return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(k.title)}&dates=${icsStamp(k.starts_at)}/${icsStamp(end)}${k.location ? `&location=${encodeURIComponent(k.location)}` : ''}`;
}
// Directions in the maps app that matches this phone's calendar choice.
function mapsLink(addr) {
  return calApp() === 'apple' ? `https://maps.apple.com/?q=${encodeURIComponent(addr)}` : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(addr)}`;
}
function downloadIcs(k) {
  const end = new Date(Date.parse(k.starts_at) + 3600000).toISOString();
  const icsEsc = (t) => String(t).replace(/[\\,;]/g, (c) => `\\${c}`).replace(/\n/g, '\\n');
  const body = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Home//EN', 'BEGIN:VEVENT', `UID:${k.id}@home`, `DTSTAMP:${icsStamp(new Date().toISOString())}`,
    `DTSTART:${icsStamp(k.starts_at)}`, `DTEND:${icsStamp(end)}`, `SUMMARY:${icsEsc(k.title)}`, ...(k.location ? [`LOCATION:${icsEsc(k.location)}`] : []),
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEsc(k.title)}`, 'TRIGGER:-PT1H', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([body], { type: 'text/calendar' }));
  a.download = `${k.title.replace(/[^\w -]+/g, '').slice(0, 40) || 'appointment'}.ics`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/* event medicine shifts: a list from the calendar, ready to copy for checking against the pay email */
const eventShifts = () => calRows().filter((r) => r.kind === 'event_shift').sort((a, b) => String(b.starts_at || b.start_date).localeCompare(String(a.starts_at || a.start_date)));
const shiftHours = (e) => (e.starts_at && e.ends_at ? Math.round(((Date.parse(e.ends_at) - Date.parse(e.starts_at)) / 3600000) * 4) / 4 : 0);
const fmtHrs = (h) => `${+h.toFixed(2)} hr${h === 1 ? '' : 's'}`;
const shiftDay = (e) => new Date(S.parse(e.start_date)).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

function eventsView() {
  const today = todayStr();
  const next = eventShifts().filter((e) => e.start_date >= today).reverse(); // soonest first
  const row = (e) => `<div class="it"><span class="nm">${esc(e.title)}<span class="meta"><b>${esc(S.dueLabel(e.start_date, today) === 'Today' ? 'Today' : shiftDay(e).replace(/, \d{4}$/, ''))}</b> · ${e.starts_at ? D.hoursLabel(e.starts_at, e.ends_at, TZ) : 'All day'} · ${fmtHrs(shiftHours(e))}</span></span></div>`;
  return `${header(next.length ? `${plural(next.length, 'shift')} coming up` : 'Event medicine', 'Event shifts')}
  <main>
    <p class="rs-sum">Upcoming “Event Physician” entries from your calendar.</p>
    ${next.length ? `<div class="list">${next.map(row).join('')}</div>` : `<p class="empty">No event shifts coming up. New ones show up here once they’re on your calendar.</p>`}
  </main>
  ${dock('home')}`;
}


/* activation */
function activationSheet(date) {
  const ov = findRow('day_overrides', date) || {};
  const local = (iso) => (iso ? `${D.localDateOf(Date.parse(iso), TZ)}T${hhmmOf(iso)}` : '');
  const nowLocal = `${todayStr()}T${hhmmOf(new Date().toISOString())}`;
  return `<h2>Activated<button class="lnk" data-act="close">Done</button></h2>
    <p class="hint" style="margin-top:0">Shared with both phones. If it runs overnight, the next day shows Post call for ${daySet().post_call_hours} hours after you get back.</p>
    <div class="list frm">
      <label class="frow">Went in<input type="datetime-local" class="dt" data-af="activated_from" data-date="${date}" value="${local(ov.activated_from) || nowLocal}"></label>
      <label class="frow">Got back<input type="datetime-local" class="dt" data-af="activated_to" data-date="${date}" value="${local(ov.activated_to)}"></label>
    </div>
    <div class="acts2" style="margin-top:12px">${ov.activated_from ? '' : `<button class="pri press" data-act="actsave" data-date="${date}">${ic('check')}I’m going in</button>`}${ov.activated_from ? `<button class="ghost press" data-act="actclear" data-date="${date}">Not activated after all</button>` : ''}</div>`;
}

/* --- bottom sheets --- */
function sheetView() {
  const s = ui.sheet;
  if (!s) return '';
  let body = '';
  if (s.type === 'addfrom') body = addFromSheet(s.tab);
  else if (s.type === 'gitem') body = groceryItemSheet(findRow('grocery_items', s.id));
  else if (s.type === 'act') body = actionSheet(s.k, s.id);
  else if (s.type === 'pitem') body = pantryItemSheet(findRow('pantry_items', s.id));
  else if (s.type === 'chore') body = choreSheet(findRow('tasks', s.id));
  else if (s.type === 'task') body = taskSheet(findRow('tasks', s.id));
  else if (s.type === 'kid') body = kidSheet(findRow('kid_items', s.id));
  else if (s.type === 'activation') body = activationSheet(s.date);
  else if (s.type === 'nap') body = napSheet(s.date);
  else if (s.type === 'meal') body = mealSheet(s.slot);
  else if (s.type === 'recipe') body = recipeSheet(findRow('recipes', s.id));
  else if (s.type === 'ingr') body = ingrSheet();
  else if (s.type === 'ai') body = aiSheet();
  else if (s.type === 'paste') body = pasteSheet();
  else if (s.type === 'planpaste') body = planPasteSheet();
  else if (s.type === 'routine') body = routineSheet(findRow('routines', s.id));
  else if (s.type === 'sayall') body = sayAllSheet();
  else if (s.type === 'staple') body = stapleSheet(findRow('staples', s.id));
  else if (s.type === 'dump') body = dumpSheet();
  else if (s.type === 'activity') body = activitySheet(findRow('kid_activities', s.id));
  else if (s.type === 'dumpreview') body = dumpReviewSheet();
  else if (s.type === 'fitweek') body = fitWeekSheet();
  else if (s.type === 'house') body = houseSheet(findRow('house_info', s.id));
  else if (s.type === 'tote') body = toteSheet(findRow('storage_totes', s.id));
  else if (s.type === 'sayreview') body = sayReviewSheet();
  else if (s.type === 'plan') body = planSheet();
  else if (s.type === 'addcal') { const k = findRow('kid_items', s.id); body = k && k.starts_at ? `<h2>${esc(k.title)}</h2><div class="list opts"><a class="opt press" target="_blank" rel="noopener" href="${gcalLink(k)}">Google Calendar${ic('chev')}</a><button class="opt press" data-act="ics" data-id="${k.id}">Apple Calendar, with a 1 hour alert${ic('chev')}</button></div><p class="hint">To skip this step, pick your calendar in Settings.</p>` : ''; }
  if (!body) { ui.sheet = null; return ''; }
  return `<div class="scrim" data-act="close"></div><div class="bs${['addfrom', 'chore', 'meal', 'recipe', 'ingr', 'ai', 'paste', 'planpaste', 'plan', 'routine', 'sayall', 'sayreview', 'fitweek', 'dump', 'dumpreview', 'activity'].includes(s.type) ? '' : ' short'}" role="dialog" aria-modal="true">
    <div class="grab" data-act="close"></div>${body}</div>`;
}

// The action sheet: what you can do to one chore, task, or grocery item. Edit opens the full sheet.
function actionSheet(k, id) {
  const x = findRow(k === 'g' ? 'grocery_items' : 'tasks', id);
  if (!x || x.deleted_at) return '';
  const name = k === 'g' ? x.name : x.title;
  const done = k === 'g' ? !!x.checked_at : k === 't' && !!x.done_at;
  const row = (act, label, icon, extra = '') => `<button class="opt aopt press" data-act="${act}" data-k="${k}" data-id="${id}"${extra}>${ic(icon)}<span>${label}</span></button>`;
  const who = k === 'g' ? '' : (() => {
    const cur = !x.assignee ? 'either' : x.assignee === myId() ? 'me' : 'partner';
    const b = (v, l) => `<button class="${cur === v ? 'on' : ''}" data-act="cwho" data-id="${id}" data-v="${v}" aria-pressed="${cur === v}">${cur === v ? ic('check') : ''}${esc(l)}</button>`;
    return `<p class="gt">Reassign</p><div class="seg sm actwho" role="group" aria-label="Whose it is">${b('me', 'Me')}${partnerId() ? b('partner', userName(partnerId())) : ''}${b('either', 'Either')}</div>`;
  })();
  return `<h2 class="acth">${esc(name)}</h2>
    <div class="list opts">
      ${done ? '' : row('adone', k === 'g' ? 'Got it' : 'Mark done', 'check')}
      ${k === 'g' ? row('aedit', x.store ? 'Change store' : 'Pick a store', 'bag') : row('asnooze', 'Snooze to tomorrow', 'cal')}
      ${k === 'g' ? '' : row('aedit', 'Edit', 'chev')}
    </div>
    ${who}
    <button class="ghost press hold del actdel" data-act="${{ c: 'cdel', t: 'tdel', g: 'gdel' }[k]}" data-id="${id}">Hold to delete</button>
    <button class="ghost press" data-act="close" style="margin-top:10px">Cancel</button>`;
}

function addFromSheet(tab) {
  const list = live('staples').filter((x) => (x.list || 'staples') === tab).sort((a, b) => (a.sort - b.sort) || a.name.localeCompare(b.name));
  const groups = tab === 'costco'
    ? COSTCO_GROUPS.map((c) => [c, list.filter((x) => (COSTCO_GROUPS.includes(x.category) ? x.category : 'Other') === c)])
    : [...STORES.map(([k, l]) => [l, list.filter((x) => x.store === k)]), ['Any store', list.filter((x) => !x.store)]];
  const row = (x) => {
    const on = !!onGrocery(x.name);
    const right = ui.edit
      ? `<button class="plus press" data-act="delstaple" data-id="${x.id}" aria-label="Remove ${esc(x.name)}">${ic('x')}</button>`
      : on ? `<span class="onlist" data-sid="${x.id}">${ic('check')}On list</span>` : `<button class="plus press" data-act="addstaple" data-id="${x.id}" aria-label="Add ${esc(x.name)}">${ic('plus')}</button>`;
    return `<div class="it">${ui.edit ? `<span class="nm">${esc(x.name)}</span>` : `<button class="nm" data-act="sitem" data-id="${x.id}">${esc(x.name)}</button>`}${right}</div>`;
  };
  const choices = tab === 'costco' ? COSTCO_GROUPS : [...STORES.map((x) => x[1]), 'Any store'];
  const pick = ui.newGroup && choices.includes(ui.newGroup) ? ui.newGroup : choices[0];
  const addForm = `<form class="newst" data-form="sadd" autocomplete="off">
      <div class="row"><input class="fld2" name="name" type="text" placeholder="${tab === 'costco' ? 'Add to the Costco list' : 'Add a staple'}" maxlength="80" enterkeyhint="done">
      <button class="add press" type="submit" aria-label="Add">${ic('plus')}</button></div>
      <div class="picks">${choices.map((c) => `<button type="button" class="pick${c === pick ? ' on' : ''}" data-act="newgroup" data-g="${esc(c)}">${esc(c)}</button>`).join('')}</div>
    </form>`;
  const empty = !list.length ? `<p class="empty">${tab === 'costco'
    ? 'No Costco list yet. Add items above, or import it from Settings.'
    : 'No staples yet. Add the things you buy every time, and pick where you get them.'}</p>` : '';
  return `<h2>${ui.edit ? 'Edit list' : 'Add from'}<button class="lnk" data-act="edit">${ui.edit ? 'Done' : 'Edit'}</button></h2>
    <div class="seg"><button class="${tab === 'staples' ? 'on' : ''}" data-act="addfrom" data-tab="staples">Staples</button><button class="${tab === 'costco' ? 'on' : ''}" data-act="addfrom" data-tab="costco">Buy at Costco</button></div>
    <div class="scroll">${addForm}${empty}${groups.filter(([, items]) => items.length).map(([label, items]) => `${sec(esc(label))}<div class="list">${items.map(row).join('')}</div>`).join('')}</div>`;
}

// The Staples-list entry for an item (by name), if it has one.
const stapleOf = (name) => live('staples').find((x) => (x.list || 'staples') === 'staples' && norm(x.name) === norm(name));
function groceryItemSheet(g) {
  if (!g || g.deleted_at) return '';
  const opt = (k, label) => `<button class="opt press${(g.store || null) === k ? ' on' : ''}" data-act="gstore" data-id="${g.id}" data-store="${k || ''}">${label}${(g.store || null) === k ? ic('check') : ''}</button>`;
  const st = stapleOf(g.name);
  return `<h2>${esc(g.name)}<button class="lnk" data-act="close">Done</button></h2>
    <div class="list opts"><button class="frow swr" role="switch" aria-checked="${!!st}" data-act="gstaple" data-id="${g.id}">${g.store ? `${storeName(g.store)} staple` : 'Staple'}<span class="tg" aria-hidden="true"></span></button></div>
    <p class="hint" style="margin:-6px 4px 14px">${st ? `On your Staples list${st.store ? ` for ${storeName(st.store)}` : ''}, ready to add again with one tap.` : 'Turn on to keep it on your Staples list, under the store you pick.'}</p>
    <p class="gt">Store</p>
    <div class="list opts">${STORES.map(([k, l]) => opt(k, l)).join('')}${opt(null, 'No store yet')}</div>
    <button class="ghost press hold del" data-act="gdel" data-id="${g.id}">Hold to remove</button>`;
}

/* "Say it all": dictate the whole kitchen, review, then save. */
// One staple: which store it's from (or which group, on the Costco list), or remove it.
function stapleSheet(x) {
  if (!x || x.deleted_at) return '';
  const costco = x.list === 'costco';
  const cur = costco ? (COSTCO_GROUPS.includes(x.category) ? x.category : 'Other') : x.store || null;
  const opts = costco ? COSTCO_GROUPS.map((c) => [c, c]) : [...STORES, [null, 'Any store']];
  return `<h2>${esc(x.name)}<button class="lnk" data-act="sback">Done</button></h2>
    <p class="gt">${costco ? 'Group' : 'Get it at'}</p>
    <div class="list opts">${opts.map(([k, l]) => `<button class="opt press${cur === k ? ' on' : ''}" data-act="sset" data-id="${x.id}" data-v="${k || ''}">${l}${cur === k ? ic('check') : ''}</button>`).join('')}</div>
    <button class="ghost press hold del" data-act="sdel" data-id="${x.id}">Hold to remove from ${costco ? 'the Costco list' : 'Staples'}</button>`;
}

/* ---------- brain dump: type or dictate everything, each line or sentence becomes its own item ---------- */
const dumpKind = () => (['kitchen', 'activity', 'tote'].includes(ui.sheet?.k) ? ui.sheet.k : 'todo');
function dumpSheet() {
  const k = dumpKind();
  const lists = taskLists(), cat = lists.includes(ui.dumpCat) ? ui.dumpCat : (lists.includes(ui.taskCat) ? ui.taskCat : lists[0]);
  return `<h2>Brain dump<button class="lnk" data-act="close">Cancel</button></h2>
    <p class="hint" style="margin-top:0">${k === 'kitchen'
      ? 'Recipe names, ideas, links from Instagram or anywhere. Type or tap the 🎤. Each line becomes a recipe idea; add the real recipe later, or never.'
      : k === 'activity' ? 'Things to do with the kids, and links from Instagram or Pinterest. Type or tap the 🎤. Each line becomes an activity idea; give it a day and materials later.'
      : k === 'tote' ? "Say what's going in this tote."
      : 'Type or tap the 🎤 and say everything on your mind. Each line or sentence becomes its own to-do.'}</p>
    ${k === 'todo' ? `<div class="picks" style="padding:0 0 10px">${lists.map((l) => `<button type="button" class="pick press${l === cat ? ' on' : ''}" data-act="dumpcat" data-v="${esc(l)}">${esc(l)}</button>`).join('')}</div>` : ''}
    <div class="scroll"><textarea class="ta" id="dumpbox" rows="9" placeholder="${k === 'kitchen' ? 'Lemon pasta from Sarah…' : k === 'activity' ? 'Salt dough ornaments…' : k === 'tote' ? 'Christmas lights…' : 'Call the dentist…'}" autocapitalize="sentences">${esc(ui.dumpText || '')}</textarea></div>
    <div class="foot2"><button class="pri press" data-act="dumpread">${ic('arr')}Review</button></div>`;
}
function dumpReviewSheet() {
  const xs = ui.dump || [], k = dumpKind();
  if (!xs.length) return '';
  const n = xs.filter((x) => x.on).length;
  const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return 'link'; } };
  const sub = (x) => k === 'tote' ? (x.dup ? 'Already in it' : '') : k !== 'todo' ? [x.url ? `Link: ${host(x.url)}` : '', x.dup ? 'Already saved' : ''].filter(Boolean).join(' · ') : esc(ui.dumpCat || '');
  const row = (x, i) => `<div class="it ing" data-act="dumptog" data-i="${i}" role="checkbox" aria-checked="${x.on}"><span class="cb${x.on ? ' on' : ''}">${x.on ? ic('check') : ''}</span><span class="nm">${esc(x.title)}${sub(x) ? `<small>${sub(x)}</small>` : ''}</span></div>`;
  const word = k === 'todo' ? 'to-do' : k === 'tote' ? 'thing' : 'idea';
  return `<h2>Check the list<button class="lnk" data-act="dumpback">Edit</button></h2>
    <p class="hint" style="margin-top:0">Uncheck anything that isn't right. You can change names after.</p>
    <div class="scroll"><div class="list">${xs.map(row).join('')}</div></div>
    <div class="foot2"><button class="pri press" data-act="dumpsave"${n ? '' : ' disabled'}>${ic('check')}${n ? `Add ${plural(n, word)}` : 'Nothing checked'}</button></div>`;
}

function sayAllSheet() {
  return `<h2>Say it all<button class="lnk" data-act="close">Cancel</button></h2>
    <p class="hint" style="margin-top:0">Tap the 🎤 on your keyboard and talk through the house. Name each place, and say “low” or “out of” where it fits.</p>
    <p class="hint say-ex">“Fridge: milk, eggs, cheese is low. Freezer: chicken thighs, frozen peas. Pantry: rice, we’re out of olive oil.”</p>
    <div class="scroll"><textarea class="ta" id="saybox" rows="9" placeholder="Fridge: …" autocapitalize="sentences">${esc(ui.sayText || '')}</textarea></div>
    <div class="foot2"><button class="pri press" data-act="sayread">${ic('arr')}Review</button></div>`;
}
function sayReviewSheet() {
  const xs = ui.say || [];
  if (!xs.length) return '';
  const n = xs.filter((x) => x.on).length;
  const row = (x, i) => `<div class="it ing" data-act="saytog" data-i="${i}" role="checkbox" aria-checked="${x.on}"><span class="cb${x.on ? ' on' : ''}">${x.on ? ic('check') : ''}</span><span class="nm">${esc(x.name)}<small>${esc(locName(x.location))}${x.status !== 'have' ? ` · ${x.status === 'low' ? 'Low' : 'Out'}` : ''}${x.existing ? ' · updates what’s there' : ''}</small></span></div>`;
  const places = LOCS.map(([k, l]) => [l, xs.map((x, i) => [x, i]).filter(([x]) => x.location === k)]).filter(([, g]) => g.length);
  return `<h2>Check the list<button class="lnk" data-act="sayback">Edit</button></h2>
    <p class="hint" style="margin-top:0">Uncheck anything it heard wrong. You can fix places and amounts in the Kitchen after.</p>
    <div class="scroll">${places.map(([l, g]) => `${sec(esc(l), g.length)}<div class="list">${g.map(([x, i]) => row(x, i)).join('')}</div>`).join('')}</div>
    <div class="foot2"><button class="pri press" data-act="saysave"${n ? '' : ' disabled'}>${ic('check')}${n ? `Save ${plural(n, 'item')}` : 'Nothing checked'}</button></div>`;
}

function pantryItemSheet(p) {
  if (!p || p.deleted_at) return '';
  const opt = ([k, label]) => k === LOC_SOON
    ? `<span class="opt soon">${label}<small>Coming soon</small></span>`
    : `<button class="opt press${p.location === k ? ' on' : ''}" data-act="ploc" data-id="${p.id}" data-loc="${k}">${label}${p.location === k ? ic('check') : ''}</button>`;
  return `<h2>${esc(p.name)}</h2>
    <p class="gt">Kept in</p>
    <div class="list opts">${LOCS.map(opt).join('')}</div>
    <button class="ghost press hold del" data-act="pdel" data-id="${p.id}">Hold to remove from kitchen</button>`;
}

/* --- settings --- */
function settingsView() {
  const th = T.apply();
  const p = partner();
  const tile = (k) => {
    const t = THEMES[k], sel = th.theme === k;
    return `<button class="tile press${sel ? ' sel' : ''}" role="radio" aria-checked="${sel}" data-theme="${k}">
      ${swatch(t.sw)}<span><small>${t.group}</small>${t.name}</span></button>`;
  };
  const costco = live('staples').filter((x) => x.list === 'costco').length;
  return `${header('Theme is per phone', 'Settings')}
  <main>
    <p class="gt">Names</p>
    <div class="grp rise">
      <label class="fl" for="nm">You<input id="nm" type="text" value="${esc(myName())}" placeholder="Add your name" maxlength="40" autocomplete="nickname" enterkeyhint="done"></label>
      <div class="fl">Partner<span class="v">${p ? esc(p.display_name) : 'Not signed in yet'}</span></div>
    </div>
    <p class="gt">This phone</p>
    <div class="grp rise d1">
      <div class="fl">Add to calendar<span class="seg sm">${[['google', 'Google'], ['apple', 'Apple'], ['', 'Ask']].map(([v, l]) => `<button class="${(calApp() || '') === v ? 'on' : ''}" data-act="calapp" data-v="${v}" aria-pressed="${(calApp() || '') === v}">${l}</button>`).join('')}</span></div>
    </div>
    <p class="gt">Theme</p>
    <div class="grp rise d1">
      <div class="tiles" role="radiogroup" aria-label="Theme">${Object.keys(THEMES).map(tile).join('')}</div>
      ${th.theme === 'night' ? `<button class="fl swr" role="switch" aria-checked="${th.dimOn}" data-act="dim">Dim 10 PM to 6 AM<span class="tg" aria-hidden="true"></span></button>` : ''}
    </div>
    <p class="gt">Day</p>
    <div class="grp rise d1">
      <label class="fl">Nap window<span class="pair"><input type="time" class="dt sm" data-dset="nap_start" value="${hm(daySet().nap_start)}" aria-label="Nap window starts"><span class="evl">to</span><input type="time" class="dt sm" data-dset="nap_end" value="${hm(daySet().nap_end)}" aria-label="Nap window ends"></span></label>
      <label class="fl">Nap length<select class="sel" data-dset="nap_minutes">${[60, 90, 120, 150, 180].map((m) => `<option value="${m}"${+daySet().nap_minutes === m ? ' selected' : ''}>${napLen(m)}</option>`).join('')}</select></label>
      <label class="fl">Dinner<input type="time" class="dt sm" data-dset="dinner" value="${hm(daySet().dinner)}"></label>
      <label class="fl">Bed<input type="time" class="dt sm" data-dset="bed" value="${hm(daySet().bed)}"></label>
      <button class="fl swr" role="switch" aria-checked="${lunchOn()}" data-act="lunchplan">Plan lunch too<span class="tg" aria-hidden="true"></span></button>
      <button class="fl swr" role="switch" aria-checked="${autoGrocery()}" data-act="autogro">Add what meals need to grocery<span class="tg" aria-hidden="true"></span></button>
      ${mine() ? `<label class="fl">Union hours<span class="pair"><input type="time" class="dt sm" data-dset="union_start" value="${hm(daySet().union_start)}" aria-label="Union office opens"><span class="evl">to</span><input type="time" class="dt sm" data-dset="union_end" value="${hm(daySet().union_end)}" aria-label="Union office closes"></span></label>
      <label class="fl">Post call<span class="pair"><input type="number" class="num" min="0" max="24" inputmode="numeric" data-dset="post_call_hours" value="${daySet().post_call_hours}"><span class="evl">hours</span></span></label>` : ''}
    </div>
    <p class="gt" style="margin-top:18px">Cooking with</p>
    <div class="grp rise d1"><div class="gear">${GEAR.map(([k, l]) => `<button class="pick press${gear().includes(k) ? ' on' : ''}" data-act="gear" data-v="${k}" aria-pressed="${gear().includes(k)}">${l}</button>`).join('')}</div>
      <p class="hint" style="margin:0 0 14px">Shared. Copy for AI only suggests ways to cook that you have.</p></div>
    <p class="gt" style="margin-top:18px">Calendar</p>
    <div class="grp rise d1">
      ${calOwner() && !ui.ownerEdit
        ? `<div class="fl">Shifts belong to<span class="v">${esc(calOwner() === myId() ? `${myName() || 'You'} (you)` : ownerName())}<button class="lnk2 press" data-act="ownerchange" style="margin-left:10px">Change</button></span></div><p class="hint" style="margin:0 0 12px">Shared by both phones: it’s whose work schedule the calendar reads.</p>`
        : `<div class="fl">Shifts belong to<span class="seg sm"><button class="${calOwner() === myId() ? 'on' : ''}" data-act="calowner" data-v="me" aria-pressed="${calOwner() === myId()}">${esc(myName() || 'Me')}</button>${partnerId() ? `<button class="${calOwner() && calOwner() === partnerId() ? 'on' : ''}" data-act="calowner" data-v="partner" aria-pressed="${calOwner() === partnerId()}">${esc(userName(partnerId()))}</button>` : ''}</span></div><p class="hint" style="margin:0 0 12px">Pick whose work schedule the calendar reads. This is shared by both phones.</p>`}
      ${!mine() ? `<p class="hint" style="margin:0 0 12px">You see ${esc(ownerName())}’s calendar. The activation and union buttons are only on their phone.</p>` : ''}
      ${!mine() ? '' : calSync().setup ? calSync().rows.map((r) => `<div class="fl">${r.source === 'google' ? 'Google' : 'Outlook'}<span class="v">${r.last_error ? esc(r.last_error) : r.last_ok_at ? `Updated ${timeOf(r.last_ok_at)}` : 'Waiting'}</span></div>`).join('') : '<div class="fl">Not connected<span class="v">See README, step 10</span></div>'}
      ${mine() ? `<button class="fl press${ui.calSyncing === 'busy' ? ' busy' : ''}" data-act="calsync" aria-live="polite">Sync now<span class="v">${ui.calSyncing === 'busy' ? '<i class="spin" aria-hidden="true"></i>Syncing' : ui.calSyncing === 'ok' ? `${ic('check')}Updated ${timeOf(ui.calSyncedAt)}` : ui.calSyncing === 'err' ? 'Couldn’t sync' : ic('reset')}</span></button>
      <a class="fl press" href="#/events">Event shifts<span class="v">${ic('chev')}</span></a>` : ''}
    </div>
    ${partnerId() ? `<p class="gt">Notes for ${esc(userName(partnerId()))}</p>
    <div class="grp rise d1 notes">
      <p class="hint" style="margin:12px 0 8px">Little notes that pop up for ${esc(userName(partnerId()))} now and then when they finish something. They won’t see this list.</p>
      <form class="qa slim" data-form="cheeradd" autocomplete="off" style="margin:0 0 10px"><div class="row"><input class="fld" name="name" type="text" placeholder="I love you. Thanks for everything you do." maxlength="200" enterkeyhint="done" aria-label="Note"><button class="add press" type="submit" aria-label="Add">${ic('plus')}</button></div></form>
      ${myNotes().map((n) => `<div class="fl note"><span>${esc(n.text)}</span><button class="plus press" data-act="cheerdel" data-id="${n.id}" aria-label="Remove note">${ic('x')}</button></div>`).join('')}
      <button class="fl press" data-act="cheertry">Preview a cheer<span class="v">${ic('star')}</span></button>
    </div>` : ''}
    <a class="fl press grp rise d1 hlink" href="#/house">House info<span class="v">${live('house_info').length ? plural(live('house_info').length, 'item') : 'Water shut-off, filters…'} ${ic('chev')}</span></a>
    ${totesOn() ? `<a class="fl press grp rise d1 hlink" href="#/storage">Storage<span class="v">${live('storage_totes').length ? plural(live('storage_totes').length, 'tote') : "Find what's in which tote"} ${ic('chev')}</span></a>` : ''}
    <p class="gt">Lists</p>
    <div class="grp rise d1">
      <label class="fl press">Import Costco list<span class="v">${costco ? `${costco} items` : 'CSV file'}</span><input class="hide" type="file" accept=".csv,text/csv" data-act="costcocsv"></label>
      <button class="fl press" data-act="backup">Back up everything<span class="v">${ls.get(K.backup, null) ? new Date(ls.get(K.backup, null)).toLocaleDateString() : 'Never'}</span></button>
      <label class="fl press">Import chores<span class="v">${choresAll().length ? `${choresAll().length} chores` : 'CSV file'}</span><input class="hide" type="file" accept=".csv,text/csv" data-act="chorescsv"></label>
    </div>
    <button class="ghost press rise d2" data-act="signout">Sign out</button>
    <p class="ver" data-act="ver">Version ${VERSION}</p>
  </main>
  ${dock('settings')}`;
}

/* ---------- Costco CSV import (columns: name, category, store, good_to_freeze) ---------- */
function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}

async function importCostco(file) {
  const rows = parseCsv(await file.text());
  const head = (rows.shift() || []).map(norm);
  const col = (n) => head.indexOf(n);
  if (col('name') < 0) { alert('That file needs a "name" column.'); return; }
  const have = new Set(live('staples').filter((x) => x.list === 'costco').map((x) => norm(x.name)));
  let added = 0;
  rows.forEach((r, i) => {
    const name = (r[col('name')] || '').trim().slice(0, 80);
    if (!name || have.has(norm(name))) return;
    const cat = (r[col('category')] || '').trim();
    insertRow('staples', { list: 'costco', name, store: 'costco', category: COSTCO_GROUPS.find((g) => norm(g) === norm(cat)) || 'Other', sort: i });
    have.add(norm(name)); added++;
  });
  alert(added ? `Added ${plural(added, 'item')} to the Costco list.` : 'Everything in that file is already on the list.');
  render({ soft: true });
}

/* ---------- chores CSV import ----------
   columns: name, group, repeat_mode (fixed | after_completion | once), every, unit, week_of_month,
   months (Mar;Jun), day (Tue), owner (Me | Either), active (yes | no), notes, howto, start_date */
async function importChores(file) {
  const rows = parseCsv(await file.text());
  const head = (rows.shift() || []).map(norm);
  const col = (n) => head.indexOf(n);
  const get = (r, n) => (col(n) < 0 ? '' : (r[col(n)] || '').trim());
  if (col('name') < 0) { alert('That file needs a "name" column.'); return; }
  const today = todayStr();
  const have = new Set(live('tasks').map((t) => norm(t.title)));
  let chores = 0, tasks = 0, off = 0;
  for (const r of rows) {
    const title = get(r, 'name').slice(0, 120);
    if (!title || have.has(norm(title))) continue;
    const mode = norm(get(r, 'repeat_mode'));
    const base = { title, notes: get(r, 'notes') || null, howto: get(r, 'howto') || null, priority: false, done_at: null };
    if (mode === 'once') {
      insertRow('tasks', { ...base, kind: 'task', category: 'House', priority: true, active: true, repeat_mode: 'once', every: 1, unit: 'week', due_date: get(r, 'start_date') || null });
      tasks++; have.add(norm(title)); continue;
    }
    const day = get(r, 'day').slice(0, 3).toLowerCase();
    const months = get(r, 'months').split(/[;,]/).map((m) => S.MONTHS.findIndex((x) => x.toLowerCase() === m.trim().slice(0, 3).toLowerCase()) + 1).filter((m) => m > 0);
    const unit = ['day', 'week', 'month', 'year'].includes(norm(get(r, 'unit'))) ? norm(get(r, 'unit')) : 'week';
    const c = {
      ...base, kind: 'chore', category: get(r, 'group') || null,
      assignee: norm(get(r, 'owner')) === 'me' ? myId() : null,
      active: norm(get(r, 'active')) !== 'no',
      repeat_mode: mode === 'fixed' ? 'fixed' : 'after',
      every: Math.max(1, parseInt(get(r, 'every'), 10) || 1), unit,
      week_of_month: parseInt(get(r, 'week_of_month'), 10) || null,
      weekday: day ? S.WEEKDAYS.findIndex((d) => d.toLowerCase() === day) : null,
      months: months.length && months.length < 12 ? months : null,
      start_date: get(r, 'start_date') || null
    };
    if (c.weekday < 0) c.weekday = null;
    c.anchor_date = c.due_date = S.initialDue(c, today);
    delete c.start_date;
    insertRow('tasks', c);
    chores++; if (!c.active) off++; have.add(norm(title));
  }
  alert(chores || tasks ? `Added ${plural(chores, 'chore')}${off ? ` (${off} switched off)` : ''}${tasks ? ` and ${plural(tasks, 'task')}` : ''}.` : 'Everything in that file is already here.');
  render({ soft: true });
}

/* ---------- render + events ---------- */
let current = '';
const scrollMem = {}; // per screen, so Back lands where you were
const ROUTES = ['home', 'grocery', 'kitchen', 'chores', 'reset', 'settings', 'calendar', 'kids', 'events', 'house', 'storage'];
function route() {
  if (!api.getSession()) return 'signin';
  if (PREVIEW && PREVIEW !== 'signin' && !location.hash) return PREVIEW;
  // A scanned label (#/tote/7). Until the first sync says the table exists, show the page anyway (it says it's looking).
  const tote = /^#\/tote(\/|$)/.test(location.hash);
  if (tote || location.hash === '#/storage') {
    if (!totesOn() && state.fetched) return 'home';
    return tote && parseToteHash(location.hash) != null ? 'tote' : 'storage'; // #/tote/0, #/tote/abc: the Storage page
  }
  const h = location.hash.replace('#/', '');
  return ROUTES.includes(h) ? h : 'home';
}

const VIEWS = { signin: signinView, home: homeView, grocery: groceryView, kitchen: kitchenView, chores: choresView, reset: resetView, settings: settingsView, calendar: calendarView, kids: kidsView, events: eventsView, house: houseView, storage: storageView, tote: toteView };

function render({ soft = false, keepFocus = null, fx = null } = {}) {
  const r = route();
  // Never lose what someone is typing. The name field just waits; add boxes keep their text and focus across a redraw.
  const act = $app.contains(document.activeElement) && ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName) && document.activeElement.type !== 'file' ? document.activeElement : null;
  if (soft && !keepFocus && r === current && act && (act.id === 'nm' || act.tagName === 'TEXTAREA' || act.dataset.rf)) return updateBadge();
  const typing = soft && !keepFocus && r === current && act && act.form?.dataset.form
    ? { sel: `[data-form="${act.form.dataset.form}"] input[name="${act.name}"]`, value: act.value, start: act.selectionStart, end: act.selectionEnd }
    : null;
  if (destroyFx) { destroyFx(); destroyFx = null; }
  const prevTop = $app.scrollTop;
  const scroll = r === current ? prevTop : 0; // the whole page scrolls now, title included
  const sScroll = r === current ? $app.querySelector('.bs .scroll')?.scrollTop || 0 : 0;
  $app.className = `scr-${r}${(soft && r === current) || PREVIEW ? ' still' : ''}`;
  $app.innerHTML = VIEWS[r]() + (r === 'signin' ? '' : sheetView());
  if (r === current) {
    $app.scrollTop = scroll;
    const ss = $app.querySelector('.bs .scroll'); if (ss) ss.scrollTop = sScroll;
  }
  if (r !== current) {
    scrollMem[current] = prevTop;
    const back = BACK[current] && BACK[current][0] === `#/${r}`; // going up to the screen you came from
    $app.scrollTop = back ? scrollMem[r] || 0 : 0;
  }
  current = r;
  if (keepFocus) $app.querySelector(keepFocus)?.focus();
  if (typing) {
    const el = $app.querySelector(typing.sel);
    if (el) { el.value = typing.value; el.focus(); try { el.setSelectionRange(typing.start, typing.end); } catch {} }
    syncAddButton(el);
  }
  // One-shot motion on whatever just changed (jelly on a check, pop on a new row).
  if (fx) for (const [sel, cls] of fx) { const el = sel && $app.querySelector(sel); if (el) el.classList.add(cls); }
  // A toggle that was just tapped slides its knob across (the screen was redrawn, so CSS can't transition it).
  if (flipSel) { $app.querySelector(flipSel)?.querySelector('.tg')?.classList.add('flip'); flipSel = null; }
  if (r === 'signin') destroyFx = startParticles($app.querySelector('canvas.fx'));
  const sw = $app.querySelector('.dayswipe');
  if (sw) sw.addEventListener('scroll', () => {
    const i = Math.round(sw.scrollLeft / (sw.firstElementChild?.offsetWidth + 10 || 1));
    sw.parentElement.querySelectorAll('.ddots i').forEach((d, j) => d.classList.toggle('on', j === i));
  }, { passive: true });
  debugReadout();
}

$app.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, kind = f.dataset.form;
  if (kind === 'tfind') { f.q.blur(); return; } // it filters as you type; Search just closes the keyboard
  if (kind === 'tput') {
    const tt = toteByNum(toteNum()), lines = toteLines(f.lines.value);
    if (!tt || !lines.length) return;
    const merged = mergeContents(tt.contents, lines);
    if (merged.length > 4000) { alert(`Tote ${tt.num} is full. Take something out first.`); return; }
    updateRow('storage_totes', tt.id, { contents: merged || null });
    f.lines.value = '';
    render({ soft: true, keepFocus: '[data-form="tput"] .fld' });
    return;
  }
  if (kind === 'aadd') {
    const name = f.name.value.trim();
    if (!name) return;
    const x = ideaOf(name, 'Activity'), a = insertRow('kid_activities', { title: x.title, on_date: null, materials: null, link: x.url, notes: null, done_at: null });
    render({ soft: true, keepFocus: '[data-form="aadd"] .fld', fx: [[`.it:has([data-id="${a.id}"])`, 'pop']] });
    return;
  }
  if (kind === 'kappt' || kind === 'ksup') {
    const name = f.name.value.trim();
    if (!name) return;
    let starts = null;
    if (kind === 'kappt' && f.when.value) starts = new Date(f.when.value).toISOString(); // local time typed -> UTC
    const k = insertRow('kid_items', kind === 'kappt' ? { kind: 'appointment', title: name.slice(0, 120), starts_at: starts, status: null } : { kind: 'supply', title: name.slice(0, 120), status: 'have' });
    render({ soft: true, keepFocus: `[data-form="${kind}"] .fld`, fx: [[`.it:has([data-id="${k.id}"])`, 'pop']] });
    return;
  }
  if (kind === 'rtbrk') {
    const r = findRow('routines', f.dataset.id); if (!r) return;
    let from = f.from.value, to = f.to.value;
    if (!from || !to) return;
    if (to < from) [from, to] = [to, from];
    updateRow('routines', r.id, { breaks: [...(r.breaks || []), { from, to, label: f.label.value.trim().slice(0, 40) || 'Break' }].sort((a, b) => a.from.localeCompare(b.from)) });
    render({ soft: true, keepFocus: '__none' });
    return;
  }
  if (kind === 'hinew') {
    const label = f.name.value.trim().slice(0, 60);
    if (!label) return;
    const r = insertRow('house_info', { label, value: null });
    ui.sheet = { type: 'house', id: r.id };
    render({ soft: true, keepFocus: '__none' });
    return;
  }
  if (kind === 'cheeradd') {
    const text = f.name.value.trim().slice(0, 200);
    if (!text || !partnerId()) return;
    insertRow('cheers', { to_user: partnerId(), created_by: myId(), text });
    render({ soft: true, keepFocus: '[data-form="cheeradd"] .fld' });
    return;
  }
  if (kind === 'radd') {
    const name = f.name.value.trim();
    if (!name) return;
    const r = insertRow('recipes', { title: name.slice(0, 120), ingredients: null, steps: null, source_url: null, notes: null });
    ui.sheet = { type: 'recipe', id: r.id };
    render({ soft: true, keepFocus: '.bs [data-rf="ingredients"]' });
    return;
  }
  if (kind === 'swap') { const b = f.querySelector('[data-act="swapcopy"]'); if (b) copySwap(b.dataset.slot, f.want.value, b); return; }
  if (kind === 'mtext') {
    const slot = ui.sheet?.slot, text = f.name.value.trim().slice(0, 120);
    if (!slot) return;
    setMeal(slot, { text: text || null });
    ui.sheet = null;
    render({ soft: true, keepFocus: '__none', fx: [[`[data-slot="${slot}"]`, 'pop']] });
    return;
  }
  if (kind === 'tadd') {
    const name = f.name.value.trim();
    if (!name) return;
    const lists = taskLists(), cat = lists.includes(ui.taskCat) ? ui.taskCat : lists[0];
    const t = insertRow('tasks', { kind: 'task', title: name.slice(0, 120), category: cat, priority: false, active: true, repeat_mode: 'once', every: 1, unit: 'week', due_date: null, done_at: null });
    render({ soft: true, keepFocus: '[data-form="tadd"] .fld', fx: [[`.it:has([data-id="${t.id}"])`, 'pop']] });
    return;
  }
  if (kind === 'gadd' || kind === 'padd' || kind === 'sadd') {
    const name = f.name.value.trim();
    if (!name) return;
    let added = null;
    if (kind === 'gadd') added = addGrocery(name);
    else if (kind === 'padd') added = insertRow('pantry_items', { name: name.slice(0, 80), location: ui.loc, status: 'have' });
    else {
      const tab = ui.sheet?.tab || 'staples';
      const choices = tab === 'costco' ? COSTCO_GROUPS : [...STORES.map((x) => x[1]), 'Any store'];
      const g = ui.newGroup && choices.includes(ui.newGroup) ? ui.newGroup : choices[0];
      const store = tab === 'costco' ? 'costco' : (STORES.find((s) => s[1] === g) || [null])[0];
      insertRow('staples', { list: tab, name: name.slice(0, 80), store, category: tab === 'costco' ? g : null, sort: 1000 });
    }
    // Stay in the field for the next item.
    const rowSel = added ? `[data-id="${added.id}"]` : null;
    render({ soft: true, keepFocus: kind === 'sadd' ? '.newst .fld2' : `[data-form="${kind}"] .fld`, fx: rowSel ? [[`.it:has(${rowSel})`, 'pop']] : null });
    return;
  }
  if (PREVIEW) return;
  const btn = f.querySelector('button[type=submit]'), err = f.querySelector('#err');
  const email = f.email.value.trim(), password = f.password.value;
  // A label scanned before signing in (Safari, first run): land on that tote, not Today.
  const after = parseToteHash(location.hash) != null || location.hash === '#/storage' ? location.hash : '#/home';
  err.hidden = true;
  if (!email || !password) { err.textContent = 'Enter your email and password.'; err.hidden = false; return; }
  btn.classList.add('ld'); btn.setAttribute('aria-busy', 'true');
  try {
    await api.signIn(email, password);
    btn.classList.add('ok');
    await new Promise((r) => setTimeout(r, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 520));
    resetLocal();
    location.hash = after;
    render();
    pull();
    rt.wake();
  } catch (x) {
    err.textContent = x.network ? "Can't reach the server. Check your connection." : x.status === 400 ? "That email and password don't match." : x.message;
    err.hidden = false; btn.classList.remove('ld', 'ok'); btn.removeAttribute('aria-busy');
  }
});

$app.addEventListener('click', (e) => {
  // In-app links swap the screen without stacking history, so a back-swipe doesn't jump between tabs.
  const link = e.target.closest('a[href^="#/"]');
  if (link && link.dataset.ktab) { ui.ktab = link.dataset.ktab; ls.set(K.ktab, ui.ktab); ui.week = 0; }
  if (link) { e.preventDefault(); if (location.hash !== link.getAttribute('href')) location.replace(link.getAttribute('href')); return; }
  const t = e.target.closest('[data-theme],[data-act]');
  if (!t || t.tagName === 'INPUT') return;
  if (t.classList.contains('hold') && !t.dataset.held && e.detail !== 0) { holdHint(t); return; }
  if (t.dataset.theme) { T.setTheme(t.dataset.theme); render({ soft: true }); return; }
  const a = t.dataset.act, id = t.dataset.id;
  const soft = (fx) => render({ soft: true, keepFocus: '__none', fx });
  switch (a) {
    case 'later': ls.set(K.later, true); return soft();
    case 'dim': T.setDim(t.getAttribute('aria-checked') !== 'true'); return soft();
    case 'sync':
      if (state.error) alert(state.error);
      state.error = null; state.netFail = false; updateBadge(); pull(); rt.wake(); return;
    case 'signout': {
      const n = state.queue.length;
      if (n && !confirm(`${n} change${n > 1 ? 's haven’t' : ' hasn’t'} synced yet. Sign out anyway?`)) return;
      api.signOut(); resetLocal(); ui.sheet = null; location.hash = ''; render(); return;
    }
    case 'ver':
      verTaps = (verTaps || 0) + 1;
      clearTimeout(verTimer); verTimer = setTimeout(() => (verTaps = 0), 1500);
      if (verTaps >= 5) { verTaps = 0; ls.set(K.debug, !ls.get(K.debug, false)); debugReadout(); }
      return;
    // grocery
    case 'gcheck': { const was = groceryOpen().length; toggleGrocery(id); if (was > 0 && !groceryOpen().length) setTimeout(() => cheer('grocery', true), 300); return soft([[`[data-act="gcheck"][data-id="${id}"]`, 'jelly']]); }
    case 'gacc': { const v = t.dataset.v; ui.gstore = t.getAttribute('aria-expanded') === 'true' ? 'closed' : v; ls.set(K.gstore, ui.gstore); return soft(); }
    case 'gclear': { const gone = groceryDone().map((g) => ({ ...g })); gone.forEach((g) => removeRow('grocery_items', g.id)); offerUndo(`Cleared ${plural(gone.length, 'item')}`, () => gone.forEach((g) => restoreRow('grocery_items', g))); return soft(); }
    case 'gitem': ui.sheet = t.dataset.direct ? { type: 'gitem', id } : { type: 'act', k: 'g', id }; return soft();
    case 'aedit': ui.sheet = { type: { c: 'chore', t: 'task', g: 'gitem' }[t.dataset.k], id }; return soft();
    case 'adone': {
      const k = t.dataset.k; ui.sheet = null;
      if (k === 'g') { const was = groceryOpen().length; toggleGrocery(id); if (was > 0 && !groceryOpen().length) setTimeout(() => cheer('grocery', true), 300); return soft(); }
      const x = findRow('tasks', id); if (!x) return soft();
      if (k === 'c') { const prev = { due_date: x.due_date, done_at: x.done_at || null }, ev = closeChore(x, 'done'); offerUndo(`Done: ${x.title}`, () => undoClose(x, prev, ev)); cheerAfterDone('chore'); }
      else if (!x.done_at) { const ev = recordEvent(x, 'done', x.due_date || todayStr()); updateRow('tasks', id, { done_at: new Date().toISOString() }); offerUndo(`Done: ${x.title}`, () => undoClose(x, { done_at: null }, ev)); setTimeout(() => cheerAfterDone('task'), 250); }
      return soft();
    }
    case 'asnooze': {
      const x = findRow('tasks', id); if (!x) return;
      const old = x.due_date || null; ui.sheet = null;
      updateRow('tasks', id, { due_date: S.addDays(todayStr(), 1) });
      offerUndo(`Moved to tomorrow: ${x.title}`, () => updateRow('tasks', id, { due_date: old }));
      return soft();
    }
    case 'gstore': {
      const g = findRow('grocery_items', id), store = t.dataset.store || null;
      updateRow('grocery_items', id, { store });
      if (g && store) { state.storeMemory[norm(g.name)] = store; ls.set(K.stores, state.storeMemory); } // next time it goes straight there
      const st = g && stapleOf(g.name);
      if (st && st.store !== store) updateRow('staples', st.id, { store }); // its staple moves with it
      ui.sheet = null; return soft();
    }
    case 'gstaple': {
      const g = findRow('grocery_items', id); if (!g) return;
      const st = stapleOf(g.name);
      if (st) removeRow('staples', st.id);
      else insertRow('staples', { list: 'staples', name: g.name.slice(0, 80), store: g.store || null, category: null, sort: 1000 });
      return soft();
    }
    case 'gdel': { const g = { ...findRow('grocery_items', id) }; removeRow('grocery_items', id); offerUndo(`Removed ${g.name}`, () => restoreRow('grocery_items', g)); ui.sheet = null; return soft(); }
    // add-from sheet
    case 'addfrom': ui.sheet = { type: 'addfrom', tab: t.dataset.tab }; ui.newGroup = null; return soft();
    case 'edit': ui.edit = !ui.edit; return soft();
    case 'newgroup': ui.newGroup = t.dataset.g; return soft();
    case 'addstaple': { const x = findRow('staples', id); if (x) addGrocery(x.name, { store: x.store || (x.list === 'costco' ? 'costco' : null) }); return soft([[`[data-sid="${id}"]`, 'pop']]); }
    case 'delstaple': removeRow('staples', id); return soft();
    case 'sitem': ui.sheet = { type: 'staple', id, tab: ui.sheet?.tab || 'staples' }; return soft();
    case 'sback': ui.sheet = { type: 'addfrom', tab: ui.sheet?.tab || 'staples' }; return soft();
    case 'sset': {
      const x = findRow('staples', id); if (!x) return;
      updateRow('staples', id, x.list === 'costco' ? { category: t.dataset.v } : { store: t.dataset.v || null });
      ui.sheet = { type: 'addfrom', tab: ui.sheet?.tab || 'staples' }; return soft();
    }
    case 'sdel': { const x = { ...findRow('staples', id) }; removeRow('staples', id); offerUndo(`Removed ${x.name}`, () => restoreRow('staples', x)); ui.sheet = { type: 'addfrom', tab: ui.sheet?.tab || 'staples' }; return soft(); }
    // brain dump
    // kids activities
    case 'aitem': ui.sheet = { type: 'activity', id }; return soft();
    case 'agro': { const n = t.dataset.name; if (n) addGrocery(n); return soft([[`.it:has([data-name="${CSS.escape(n)}"]) .nm`, 'pop']]); }
    case 'moreideas': ui.allIdeas = !ui.allIdeas; return soft();
    case 'actdone': ui.showActDone = !ui.showActDone; return soft();
    case 'adone': {
      const a = findRow('kid_activities', id); if (!a) return;
      if (a.done_at) { updateRow('kid_activities', id, { done_at: null, on_date: null }); ui.sheet = null; offerUndo('Back in your ideas', () => updateRow('kid_activities', id, { done_at: a.done_at, on_date: a.on_date })); return soft(); }
      updateRow('kid_activities', id, { done_at: new Date().toISOString() });
      ui.sheet = null; offerUndo(`Done: ${a.title}`, () => updateRow('kid_activities', id, { done_at: null }));
      return soft();
    }
    case 'adel': { const a = { ...findRow('kid_activities', id) }; removeRow('kid_activities', id); offerUndo(`Deleted ${a.title}`, () => restoreRow('kid_activities', a)); ui.sheet = null; return soft(); }
    case 'dumpopen': ui.sheet = { type: 'dump', k: t.dataset.k, id }; ui.dumpText = ''; ui.dump = null; return soft();
    case 'dumpcat': ui.dumpCat = t.dataset.v; { const b = $app.querySelector('#dumpbox'); if (b) ui.dumpText = b.value; } return soft();
    case 'dumpread': {
      const box = $app.querySelector('#dumpbox'), text = box ? box.value : '';
      ui.dumpText = text;
      const k = dumpKind();
      const lines = k === 'tote' ? toteLines(text) : splitDump(text);
      if (!lines.length) { box?.focus(); return; }
      if (k === 'todo') { const lists = taskLists(); ui.dumpCat = lists.includes(ui.dumpCat) ? ui.dumpCat : (lists.includes(ui.taskCat) ? ui.taskCat : lists[0]); }
      if (k === 'tote') {
        const have = new Set(contentLines(findRow('storage_totes', ui.sheet?.id)?.contents).map((l) => norm(l.replace(/[.,;!]+$/, ''))));
        const seen = new Set();
        ui.dump = lines.filter((l) => { const key = norm(l); return !seen.has(key) && seen.add(key); }).map((l) => { const dup = have.has(norm(l)); return { title: l, dup, on: !dup }; });
        ui.sheet = { type: 'dumpreview', k, id: ui.sheet?.id }; return soft();
      }
      const have = new Set((k === 'activity' ? live('kid_activities') : recipes()).map((r) => norm(r.title)));
      ui.dump = lines.map((l) => { if (k === 'todo') return { title: l, on: true }; const x = ideaOf(l, k === 'activity' ? 'Activity' : 'Recipe'); const dup = have.has(norm(x.title)); return { ...x, dup, on: !dup }; });
      ui.sheet = { type: 'dumpreview', k }; return soft();
    }
    case 'dumpback': ui.sheet = { type: 'dump', k: ui.sheet?.k, id: ui.sheet?.id }; return soft();
    case 'dumptog': { const x = ui.dump?.[+t.dataset.i]; if (x) x.on = !x.on; return soft([[`[data-act="dumptog"][data-i="${t.dataset.i}"] .cb`, 'jelly']]); }
    case 'dumpsave': {
      if (t.disabled) return;
      const k = dumpKind(), xs = (ui.dump || []).filter((x) => x.on);
      if (k === 'tote') {
        const tt = findRow('storage_totes', ui.sheet?.id);
        if (tt && !tt.deleted_at && xs.length) {
          const old = tt.contents ?? null;
          const merged = mergeContents(old, xs.map((x) => x.title));
          if (merged.length > 4000) { alert(`Tote ${tt.num} is full. Take something out first.`); return; }
          updateRow('storage_totes', tt.id, { contents: merged || null });
          offerUndo(`Added ${plural(xs.length, 'thing')}`, () => updateRow('storage_totes', tt.id, { contents: old }));
        }
        ui.dump = null; ui.dumpText = ''; ui.sheet = null;
        return soft();
      }
      const made = xs.map((x) => k === 'kitchen'
        ? insertRow('recipes', { title: x.title, ingredients: null, steps: null, source_url: x.url, notes: null })
        : k === 'activity' ? insertRow('kid_activities', { title: x.title, on_date: null, materials: null, link: x.url, notes: null, done_at: null })
        : insertRow('tasks', { kind: 'task', title: x.title, category: ui.dumpCat, priority: false, active: true, repeat_mode: 'once', every: 1, unit: 'week', due_date: null, done_at: null }));
      const table = k === 'kitchen' ? 'recipes' : k === 'activity' ? 'kid_activities' : 'tasks';
      offerUndo(`Added ${plural(made.length, k === 'todo' ? 'to-do' : 'idea')}`, () => made.forEach((r) => removeRow(table, r.id)));
      ui.dump = null; ui.dumpText = ''; ui.sheet = null;
      return soft();
    }
    case 'close': ui.sheet = null; ui.edit = false; ui.ingrDays = null; return soft();
    // storage totes
    case 'tnew': createTote(nextNum(live('storage_totes'))); return;
    case 'askclaude': {
      // Copy first, inside the tap, then open Claude. Nothing personal goes in the link.
      const q = $app.querySelector('[data-form="tfind"] [name="q"]')?.value || ui.findQ || '';
      const text = askPrompt({ totes: live('storage_totes'), pantry: live('pantry_items'), question: q });
      const ok = () => { t.classList.add('jelly'); t.innerHTML = `${ic('check')}Copied. Paste it in Claude`; };
      if (!navigator.clipboard?.writeText) { prompt('Copy this, then paste it in Claude:', text); return; }
      navigator.clipboard.writeText(text).then(ok, () => prompt('Copy this, then paste it in Claude:', text));
      if (!PREVIEW) window.open('https://claude.ai/new', '_blank', 'noopener');
      return;
    }
    case 'tset': createTote(+t.dataset.n); return;
    case 'tedit': ui.sheet = { type: 'tote', id }; return soft();
    case 'tline': {
      const tt = findRow('storage_totes', id); if (!tt) return;
      const lines = contentLines(tt.contents);
      const i = lines.indexOf(t.dataset.v); if (i < 0) return soft();
      const item = lines[i], old = tt.contents;
      lines.splice(i, 1);
      updateRow('storage_totes', id, { contents: lines.join('\n') || null });
      offerUndo(`Took out ${item}`, () => updateRow('storage_totes', id, { contents: old }));
      return soft();
    }
    case 'tempty': {
      const tt = findRow('storage_totes', id); if (!tt) return;
      const old = tt.contents;
      updateRow('storage_totes', id, { contents: null });
      offerUndo(`Emptied Tote ${tt.num}`, () => updateRow('storage_totes', id, { contents: old }));
      return soft();
    }
    case 'totedel': {
      const tt = findRow('storage_totes', id); if (!tt) return;
      const snap = { ...tt };
      removeRow('storage_totes', id);
      offerUndo(`Deleted Tote ${snap.num}`, () => {
        // The other phone (or this one) may have set up a new tote with this number since.
        if (live('storage_totes').some((x) => x.num === snap.num && x.id !== snap.id)) { alert(`Tote ${snap.num} is in use now`); return; }
        restoreRow('storage_totes', snap);
      });
      ui.sheet = null;
      if (location.hash !== '#/storage') location.replace('#/storage'); else soft();
      return;
    }
    // kitchen
    case 'loc': ui.loc = t.dataset.loc; ls.set(K.loc, ui.loc); return soft();
    case 'pstat': updateRow('pantry_items', id, { status: t.dataset.s }); return soft([[`[data-act="pstat"][data-id="${id}"][data-s="${t.dataset.s}"]`, 'jelly']]);
    case 'psend': { const p = findRow('pantry_items', id); if (p) sendToGrocery(p); return soft([[`[data-id="${id}"] ~ .onlist, .it:has([data-id="${id}"]) .onlist`, 'pop']]); }
    case 'psendall': {
      // Load & success, then the card leaves.
      if (t.classList.contains('ld')) return;
      t.classList.add('ld');
      const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
      setTimeout(() => t.classList.add('ok'), still ? 0 : 280);
      setTimeout(() => { outNotListed().forEach(sendToGrocery); soft(); }, still ? 0 : 820);
      return;
    }
    case 'pitem': ui.sheet = { type: 'pitem', id }; return soft();
    case 'rchip': ui.rchip = t.dataset.v; return soft();
    case 'ploc': updateRow('pantry_items', id, { location: t.dataset.loc }); ui.sheet = null; return soft();
    case 'pdel': { const p = { ...findRow('pantry_items', id) }; removeRow('pantry_items', id); offerUndo(`Removed ${p.name}`, () => restoreRow('pantry_items', p)); ui.sheet = null; return soft(); }
    // meals and recipes
    case 'ktab': ui.ktab = t.dataset.v; ls.set(K.ktab, ui.ktab); return soft();
    case 'wk': ui.week = +t.dataset.v === 0 ? 0 : ui.week + +t.dataset.v; return soft();
    case 'mslot': ui.sheet = { type: 'meal', slot: t.dataset.slot }; return soft();
    case 'mpick': {
      const slot = t.dataset.slot;
      setMeal(slot, { recipe_id: id });
      ui.sheet = null; return soft([[`[data-slot="${slot}"]`, 'pop']]);
    }
    case 'mclear': { const m = { ...(findRow('meal_plan', t.dataset.slot) || {}) }; setMeal(t.dataset.slot, {}); offerUndo(`Cleared ${mealTitle(m) || 'meal'}`, () => setMeal(m.slot, { recipe_id: m.recipe_id, text: m.text })); ui.sheet = null; return soft(); }
    case 'rfav': { const r = findRow('recipes', id); if (r) updateRow('recipes', id, { favorite: !r.favorite }); return soft([[`[data-act="rfav"][data-id="${id}"]`, 'jelly']]); }
    case 'rmethod': { const r = findRow('recipes', id); if (r) updateRow('recipes', id, { method: r.method === t.dataset.k ? null : t.dataset.k }); return soft([[`[data-act="rmethod"][data-k="${t.dataset.k}"]`, 'jelly']]); }
    case 'rtag': { const r = findRow('recipes', id); if (r) updateRow('recipes', id, { [t.dataset.k]: !r[t.dataset.k] }); return soft(); }
    case 'ragain': {
      const d = t.dataset.date, slot = M.slotOf(d), cur = findRow('meal_plan', slot);
      setMeal(slot, cur?.recipe_id === id ? {} : { recipe_id: id });
      return soft([[`[data-act="ragain"][data-date="${d}"]`, 'jelly']]);
    }
    case 'thawed': {
      t.classList.add('jelly');
      (t.dataset.ids || '').split(',').filter(Boolean).forEach((pid) => updateRow('pantry_items', pid, { location: 'fridge' }));
      setTimeout(() => soft(), matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 300);
      return;
    }
    case 'ritem': ui.sheet = { type: 'recipe', id }; return soft();
    case 'rdel': {
      const r = findRow('recipes', id);
      if (!r) return;
      const keep = { ...r }, used = live('meal_plan').filter((m) => m.recipe_id === id).map((m) => ({ ...m }));
      // Meals that used it keep the title as text, so the plan still reads right.
      used.forEach((m) => saveKeyed('meal_plan', m.slot, { date: m.date, meal: m.meal, recipe_id: null, text: r.title }));
      removeRow('recipes', id);
      offerUndo(`Deleted ${r.title}`, () => { restoreRow('recipes', keep); used.forEach((m) => saveKeyed('meal_plan', m.slot, { date: m.date, meal: m.meal, recipe_id: id, text: m.text })); });
      ui.sheet = null; return soft();
    }
    case 'iopen': ui.ingr = {}; ui.ingrDays = null; ui.sheet = { type: 'ingr' }; return soft();
    case 'shopsoon': ui.ingr = {}; ui.ingrDays = soonDays(); ui.sheet = { type: 'ingr' }; return soft();
    case 'plannext': ui.ktab = 'meals'; ls.set(K.ktab, 'meals'); ui.week = 1; location.replace('#/kitchen'); return;
    case 'wantadd': {
      const f = $app.querySelector('[data-form="swap"]'); if (!f) return;
      const v = t.dataset.v, parts = f.want.value.split(',').map((x) => x.trim()).filter(Boolean);
      const on = parts.some((x) => x.toLowerCase() === v.toLowerCase());
      f.want.value = (on ? parts.filter((x) => x.toLowerCase() !== v.toLowerCase()) : [...parts, v]).join(', ');
      t.classList.toggle('on', !on); t.classList.add('jelly'); setTimeout(() => t.classList.remove('jelly'), 400);
      return;
    }
    case 'autogro': saveKeyed('day_settings', 1, { auto_grocery: !autoGrocery() }); return soft();
    case 'swapcopy': { const f = $app.querySelector('[data-form="swap"]'); copySwap(t.dataset.slot, f ? f.want.value : '', t); return; }
    case 'itog': { const k = t.dataset.k, x = ingrGroups().flatMap((g) => g.items).find((i) => i.key === k); if (x) ui.ingr[k] = !x.on; return soft([[`[data-k="${k}"] .cb`, 'jelly']]); }
    case 'iadd': {
      if (t.classList.contains('ld') || t.disabled) return;
      const items = ingrGroups().flatMap((g) => g.items).filter((x) => x.on);
      t.classList.add('ld');
      const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
      setTimeout(() => t.classList.add('ok'), still ? 0 : 280);
      setTimeout(() => {
        for (const x of items) addGrocery(x.name, { note: x.qty || null });
        ui.sheet = null; ui.ingr = {}; ui.ingrDays = null; soft();
      }, still ? 0 : 820);
      return;
    }
    case 'aiopen': ui.sheet = { type: 'ai' }; return soft();
    case 'aicopy': copyPrompt(t); return;
    case 'pasteopen': ui.sheet = { type: 'paste' }; return soft(); // no auto keyboard: tap the box when ready
    case 'pastesave': {
      const box = $app.querySelector('#pastebox'), text = box ? box.value : '';
      if (!text.trim()) { box?.focus(); return; }
      const r = insertRow('recipes', fitRecipe(M.parsePasted(text)));
      ui.sheet = { type: 'recipe', id: r.id }; return soft();
    }
    case 'gear': { const v = t.dataset.v, g = gear(); saveKeyed('day_settings', 1, { appliances: g.includes(v) ? g.filter((x) => x !== v) : [...g, v] }); return soft([[`[data-act="gear"][data-v="${v}"]`, 'jelly']]); }
    case 'wkclear': {
      const ms = clearable();
      if (!ms.length) return;
      const was = ms.map((m) => ({ ...m }));
      ms.forEach((m) => setMeal(m.slot, {}));
      offerUndo(`Cleared ${plural(was.length, 'meal')}`, () => was.forEach((m) => setMeal(m.slot, { recipe_id: m.recipe_id, text: m.text })));
      return soft();
    }
    case 'planopen': ui.planErr = null; ui.sheet = { type: 'planpaste' }; return soft();
    case 'planread': {
      const box = $app.querySelector('#planbox'), text = box ? box.value : '';
      if (!text.trim()) { box?.focus(); return; }
      const p = readPlan(text);
      if (!p.slots.length && !p.recipes.length) {
        ui.planErr = 'Couldn’t find any days in that. Make sure it has a PLAN line, then lines like “Thu: Meal name”.';
        render({ soft: true, keepFocus: '__none' }); const b = $app.querySelector('#planbox'); if (b) b.value = text; return;
      }
      ui.plan = p; ui.sheet = { type: 'plan' }; return soft();
    }
    case 'ptog': { const x = ui.plan?.slots[+t.dataset.i]; if (x) x.on = !x.on; return soft([[`[data-act="ptog"][data-i="${t.dataset.i}"] .cb`, 'jelly']]); }
    case 'rtog': { const x = ui.plan?.recipes[+t.dataset.i]; if (x) x.on = !x.on; return soft([[`[data-act="rtog"][data-i="${t.dataset.i}"] .cb`, 'jelly']]); }
    case 'planapply': {
      if (t.classList.contains('ld') || t.disabled) return;
      t.classList.add('ld');
      const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
      setTimeout(() => t.classList.add('ok'), still ? 0 : 280);
      setTimeout(() => { applyPlan(); ui.plan = null; ui.sheet = null; soft(); }, still ? 0 : 820);
      return;
    }
    case 'lunchplan': saveKeyed('day_settings', 1, { lunch_plan: !lunchOn() }); return soft();
    // chores
    case 'ctab': ui.choreTab = t.dataset.v; ls.set(K.choreTab, ui.choreTab); return soft();
    case 'cwhof': ui.who = t.dataset.v; ls.set(K.who, ui.who); return soft();
    case 'citem': ui.sheet = { type: 'act', k: 'c', id }; return soft();
    case 'howto': ui.howto = ui.howto === id ? null : id; return soft();
    case 'clater': ui.showLater = !ui.showLater; return soft();
    case 'cdone': case 'cskip': {
      const c = findRow('tasks', id); if (!c) return;
      if (a === 'cdone' && t.classList.contains('cb')) {
        // Check, squish, then the row moves on to its next date.
        t.classList.add('on', 'jelly'); t.innerHTML = ic('check');
        const prev = { due_date: c.due_date, done_at: c.done_at || null };
        setTimeout(() => { const ev = closeChore(c, 'done'); soft(); offerUndo(`Done: ${c.title}`, () => undoClose(c, prev, ev)); cheerAfterDone('chore'); }, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 380);
        return;
      }
      const prev = { due_date: c.due_date, done_at: c.done_at || null }, ev = closeChore(c, a === 'cdone' ? 'done' : 'skip');
      offerUndo(`${a === 'cdone' ? 'Done' : 'Skipped'}: ${c.title}`, () => undoClose(c, prev, ev));
      return soft(ui.sheet ? [['.bs .hint', 'pop']] : null);
    }
    case 'cdonehero': {
      const c = findRow('tasks', id); if (!c || t.classList.contains('ld')) return;
      t.classList.add('ld');
      const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
      setTimeout(() => t.classList.add('ok'), still ? 0 : 280);
      const prev = { due_date: c.due_date, done_at: c.done_at || null };
      setTimeout(() => { const ev = closeChore(c, 'done'); soft(); offerUndo(`Done: ${c.title}`, () => undoClose(c, prev, ev)); cheerAfterDone('chore'); }, still ? 0 : 820);
      return;
    }
    case 'cnew': { const c = newChore(); ui.sheet = { type: 'chore', id: c.id }; render({ soft: true, keepFocus: '.bs .ttl' }); $app.querySelector('.bs .ttl')?.select(); return; }
    case 'cwho': { const v = t.dataset.v; updateRow('tasks', id, { assignee: v === 'me' ? myId() : v === 'partner' ? partnerId() : null }); return soft(); }
    case 'fitweek': ui.fitw = weekFit(); ui.sheet = { type: 'fitweek' }; return soft();
    case 'fwtog': { const x = ui.fitw?.[+t.dataset.i]; if (x) x.on = !x.on; return soft([[`[data-act="fwtog"][data-i="${t.dataset.i}"] .cb`, 'jelly']]); }
    case 'fwapply': {
      const xs = (ui.fitw || []).filter((x) => x.on);
      xs.forEach((x) => updateRow('tasks', x.id, { due_date: x.to }));
      offerUndo(`Moved ${plural(xs.length, 'chore')}`, () => xs.forEach((x) => updateRow('tasks', x.id, { due_date: x.from })));
      ui.fitw = null; ui.sheet = null; return soft();
    }
    case 'hiadd': { const r = insertRow('house_info', { label: t.dataset.v, value: null }); ui.sheet = { type: 'house', id: r.id }; return soft(); }
    case 'hiitem': ui.sheet = { type: 'house', id }; return soft();
    case 'hidel': { const r = { ...findRow('house_info', id) }; removeRow('house_info', id); offerUndo(`Deleted ${r.label}`, () => restoreRow('house_info', r)); ui.sheet = null; return soft(); }
    case 'csize': updateRow('tasks', id, { effort: t.dataset.v }); return soft();
    case 'cmove': { updateRow('tasks', id, { due_date: t.dataset.date }); return soft([[`.it:has([data-id="${id}"])`, 'pop']]); }
    case 'cmode': updateRow('tasks', id, { repeat_mode: t.dataset.v }); return soft();
    case 'cmonth': {
      const c = findRow('tasks', id); if (!c) return;
      const m = +t.dataset.m;
      let ms = c.months && c.months.length ? [...c.months] : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
      ms = ms.includes(m) ? ms.filter((x) => x !== m) : [...ms, m].sort((x, y) => x - y);
      if (!ms.length) return; // at least one month
      updateRow('tasks', id, { months: ms.length === 12 ? null : ms }); return soft();
    }
    case 'cactive': {
      const c = findRow('tasks', id); if (!c) return;
      const on = !c.active;
      updateRow('tasks', id, on && !c.due_date ? { active: on, due_date: S.initialDue(c, todayStr()) } : { active: on }); return soft();
    }
    case 'cdel': { const c = { ...findRow('tasks', id) }; removeRow('tasks', id); offerUndo(`Deleted ${c.title}`, () => restoreRow('tasks', c)); ui.sheet = null; return soft(); }
    // tasks
    case 'tcat': ui.taskCat = t.dataset.v; return soft();
    case 'tnewcat': {
      const n = (prompt('Name the new list') || '').trim().slice(0, 40);
      if (!n) return;
      ls.set(K.lists, [...new Set([...ls.get(K.lists, []), n])]); ui.taskCat = n; return soft();
    }
    case 'tdone': {
      const x = findRow('tasks', id); if (!x) return;
      if (x.done_at) updateRow('tasks', id, { done_at: null });
      else { const ev = recordEvent(x, 'done', x.due_date || todayStr()); updateRow('tasks', id, { done_at: new Date().toISOString() }); offerUndo(`Done: ${x.title}`, () => undoClose(x, { done_at: null }, ev)); setTimeout(() => cheerAfterDone('task'), 250); }
      return soft([[`[data-act="tdone"][data-id="${id}"]`, 'jelly']]);
    }
    case 'titem': ui.sheet = { type: 'act', k: 't', id }; return soft();
    case 'tflag': { const x = findRow('tasks', id); if (x) updateRow('tasks', id, { priority: !x.priority }); return soft([[`.flag[data-id="${id}"]`, 'jelly']]); }
    case 'tshowdone': ui.showDone = !ui.showDone; return soft();
    case 'tdel': { const x = { ...findRow('tasks', id) }; removeRow('tasks', id); offerUndo(`Deleted ${x.title}`, () => restoreRow('tasks', x)); ui.sheet = null; return soft(); }
    // today + calendar
    case 'napnow': { const n = nowHM(); saveKeyed('day_overrides', t.dataset.date, { nap_start: n, nap_end: addMin(n, +daySet().nap_minutes || 120) }); return soft([['.tl .r.now', 'pop']]); }
    case 'napup': saveKeyed('day_overrides', t.dataset.date, { nap_end: nowHM() }); return soft();
    case 'napedit': ui.sheet = { type: 'nap', date: t.dataset.date }; return soft();
    case 'napset': { const v = t.dataset.t; saveKeyed('day_overrides', t.dataset.date, { nap_start: v, nap_end: addMin(v, +daySet().nap_minutes || 120) }); ui.sheet = null; return soft(); }
    case 'napclear': saveKeyed('day_overrides', t.dataset.date, { nap_start: null, nap_end: null }); ui.sheet = null; return soft();
    case 'cheerdel': { const n = { ...findRow('cheers', id) }; removeRow('cheers', id); offerUndo('Note removed', () => restoreRow('cheers', n)); return soft(); }
    case 'cheertry': cheer('chore', true); return;
    case 'rate': {
      const m = findRow('meal_plan', t.dataset.slot); if (!m) return;
      const v = t.dataset.v;
      saveKeyed('meal_plan', m.slot, { date: m.date, meal: m.meal, rating: v });
      if (m.recipe_id && v === 'loved') updateRow('recipes', m.recipe_id, { favorite: true, never_again: false });
      if (m.recipe_id && v === 'never') updateRow('recipes', m.recipe_id, { never_again: true, favorite: false });
      offerUndo(v === 'loved' ? 'Starred it' : v === 'never' ? 'Won’t suggest it again' : 'Thanks', () => { saveKeyed('meal_plan', m.slot, { date: m.date, meal: m.meal, rating: null }); });
      return soft();
    }
    case 'lodone': { const p = { ...findRow('pantry_items', id) }; removeRow('pantry_items', id); offerUndo(t.dataset.v === 'ate' ? `Ate the ${p.name.toLowerCase()}` : `Tossed the ${p.name.toLowerCase()}`, () => restoreRow('pantry_items', p)); return soft(); }
    case 'sayall': ui.sheet = { type: 'sayall' }; return soft();
    case 'sayread': {
      const box = $app.querySelector('#saybox'), text = box ? box.value : '';
      ui.sayText = text;
      const xs = parseStock(text, ui.loc);
      if (!xs.length) { box?.focus(); return; }
      ui.say = xs.map((x) => { const p = pantry().find((q) => norm(q.name) === norm(x.name)); return { ...x, on: true, existing: p ? p.id : null }; });
      ui.sheet = { type: 'sayreview' }; return soft();
    }
    case 'sayback': ui.sheet = { type: 'sayall' }; return soft();
    case 'saytog': { const x = ui.say?.[+t.dataset.i]; if (x) x.on = !x.on; return soft([[`[data-act="saytog"][data-i="${t.dataset.i}"] .cb`, 'jelly']]); }
    case 'saysave': {
      if (t.disabled || t.classList.contains('ld')) return;
      const xs = (ui.say || []).filter((x) => x.on), made = [], before = [];
      for (const x of xs) {
        if (x.existing) { const p = findRow('pantry_items', x.existing); if (p) { before.push({ id: p.id, status: p.status, location: p.location }); updateRow('pantry_items', p.id, { status: x.status, location: x.location }); } }
        else made.push(insertRow('pantry_items', { name: x.name, location: x.location, status: x.status }));
      }
      offerUndo(`Saved ${plural(xs.length, 'item')}`, () => { made.forEach((r) => removeRow('pantry_items', r.id)); before.forEach((b) => updateRow('pantry_items', b.id, { status: b.status, location: b.location })); });
      ui.say = null; ui.sayText = ''; ui.sheet = null;
      return soft();
    }
    case 'leftover': {
      const f = $app.querySelector('[data-form="padd"]'), typed = f ? f.name.value.trim() : '';
      const td = todayStr(), m = mealOf(M.slotOf(td)) || mealOf(M.slotOf(S.addDays(td, -1)));
      const name = (typed || (m ? mealTitle(m) : 'Leftovers')).slice(0, 70);
      const row = insertRow('pantry_items', { name: /^leftover/i.test(name) ? name : `Leftover ${name.toLowerCase()}`, location: 'fridge', status: 'have', made_on: td });
      ui.loc = 'fridge'; ls.set(K.loc, 'fridge');
      return render({ soft: true, keepFocus: '__none', fx: [[`.it:has([data-id="${row.id}"])`, 'pop']] });
    }
    case 'moreheads': ui.allHeads = !ui.allHeads; return soft();
    case 'recap': cheer('allDone', true, `This week you two did ${t.dataset.n} things together. That’s a team.`); return;
    case 'backup': downloadBackup(); return soft([[`[data-act="backup"]`, 'jelly']]);
    case 'ownerchange': if (!confirm('This changes it on both phones. Change whose shifts these are?')) return; ui.ownerEdit = true; return soft();
    case 'calowner': saveKeyed('day_settings', 1, { calendar_owner: t.dataset.v === 'me' ? myId() : partnerId() }); ui.ownerEdit = false; return soft();
    case 'union': { const d = t.dataset.date; saveKeyed('day_overrides', d, { union_day: !unionOn(d) }); return soft([['.hero.shift', 'pop']]); }
    case 'actopen': ui.sheet = { type: 'activation', date: t.dataset.date }; return soft();
    case 'actsave': {
      const inp = $app.querySelector('[data-af="activated_from"]');
      saveKeyed('day_overrides', t.dataset.date, { activated_from: inp && inp.value ? new Date(inp.value).toISOString() : new Date().toISOString() });
      return soft();
    }
    case 'actclear': saveKeyed('day_overrides', t.dataset.date, { activated_from: null, activated_to: null }); ui.sheet = null; return soft();
    case 'caltab': ui.calTab = t.dataset.v; return soft();
    case 'calforce': {
      if (state.rows.calendar_sync.length) { state.rows.calendar_sync.forEach((r) => { r.last_error = r.last_error ? 'Retrying…' : r.last_error; }); }
      kickCalendar(true); return soft();
    }
    // kids
    case 'ktaker': { const k = findRow('kid_items', id); if (k) updateRow('kid_items', id, { taker: takerOf(k) === t.dataset.v && k.taker ? null : t.dataset.v }); return soft(); }
    case 'rtnew': { const r = insertRow('routines', { title: 'New weekly thing', who: 'kids', weekdays: [], start_time: '09:00', end_time: '10:00', breaks: [] }); ui.sheet = { type: 'routine', id: r.id }; render({ soft: true, keepFocus: '.bs .ttl' }); $app.querySelector('.bs .ttl')?.select(); return; }
    case 'rtitem': ui.sheet = { type: 'routine', id }; return soft();
    case 'rtwho': updateRow('routines', id, { who: t.dataset.v }); return soft();
    case 'rtday': { const r = findRow('routines', id); if (!r) return; const d = +t.dataset.d, w = r.weekdays || []; updateRow('routines', id, { weekdays: (w.includes(d) ? w.filter((x) => x !== d) : [...w, d]).sort((a, b) => a - b) }); return soft(); }
    case 'rtbrkdel': { const r = findRow('routines', id); if (!r) return; const was = [...(r.breaks || [])]; updateRow('routines', id, { breaks: was.filter((_, i) => i !== +t.dataset.i) }); offerUndo('Break removed', () => updateRow('routines', id, { breaks: was })); return soft(); }
    case 'rtdel': { const r = { ...findRow('routines', id) }; removeRow('routines', id); offerUndo(`Deleted ${r.title}`, () => restoreRow('routines', r)); ui.sheet = null; return soft(); }
    case 'kitem': ui.sheet = { type: 'kid', id }; return soft();
    case 'kstat': updateRow('kid_items', id, { status: t.dataset.s }); return soft([[`[data-act="kstat"][data-id="${id}"][data-s="${t.dataset.s}"]`, 'jelly']]);
    case 'ksend': { const k = findRow('kid_items', id); if (k) addGrocery(k.title); return soft([[`.it:has([data-id="${id}"]) .onlist`, 'pop']]); }
    case 'kdel': { const k = { ...findRow('kid_items', id) }; removeRow('kid_items', id); offerUndo(`Deleted ${k.title}`, () => restoreRow('kid_items', k)); ui.sheet = null; return soft(); }
    case 'calapp': if (t.dataset.v) ls.set(K.calapp, t.dataset.v); else ls.del(K.calapp); return soft([[`[data-act="calapp"][data-v="${t.dataset.v}"]`, 'jelly']]);
    case 'addcal': ui.sheet = { type: 'addcal', id }; return soft();
    case 'ics': { const k = findRow('kid_items', id); if (k && k.starts_at) downloadIcs(k); ui.sheet = null; return soft(); }
    // event shifts
    case 'calsync': syncNow(); return;
    case 'resetweek': {
      if (t.classList.contains('ld')) return;
      t.classList.add('ld');
      const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
      setTimeout(() => t.classList.add('ok'), still ? 0 : 320);
      setTimeout(() => { ui.resetCount = resetWeek(); soft(); }, still ? 0 : 900);
      return;
    }
  }
});
let verTaps = 0, verTimer = 0;

$app.addEventListener('change', (e) => {
  if (e.target.id === 'nm') saveName(e.target.value);
  if (e.target.dataset.act === 'costcocsv' && e.target.files[0]) importCostco(e.target.files[0]);
  if (e.target.dataset.act === 'chorescsv' && e.target.files[0]) importChores(e.target.files[0]);
  const ds = e.target.dataset;
  if (ds.kf && ds.id) {
    let v = e.target.value;
    if (ds.kf === 'title') { v = v.trim().slice(0, 120); if (!v) return render({ soft: true, keepFocus: '__none' }); }
    else if (ds.kf === 'starts_at') v = v ? new Date(v).toISOString() : null;
    else v = v.trim() || null;
    updateRow('kid_items', ds.id, { [ds.kf]: v });
    return render({ soft: true, keepFocus: '__none' });
  }
  if (ds.af && ds.id) {
    let v = e.target.value;
    if (ds.af === 'title') { v = v.trim().slice(0, 120); if (!v) return render({ soft: true, keepFocus: '__none' }); }
    else if (ds.af === 'on_date') v = v || null;
    else if (ds.af === 'link') v = v.trim().slice(0, 500) || null;
    else v = v.replace(/\s+$/, '').slice(0, ds.af === 'materials' ? 2000 : 1000) || null;
    updateRow('kid_activities', ds.id, { [ds.af]: v });
    return render({ soft: true, keepFocus: '__none' });
  }
  if (ds.tf && ds.id) {
    const v = ds.tf === 'place' ? e.target.value.trim().slice(0, 80) || null : e.target.value.replace(/\s+$/, '').slice(0, 1000) || null;
    updateRow('storage_totes', ds.id, { [ds.tf]: v });
    return render({ soft: true, keepFocus: '__none' });
  }
  if (ds.hf && ds.id) {
    let v = e.target.value;
    if (ds.hf === 'label') { v = v.trim().slice(0, 60); if (!v) return render({ soft: true, keepFocus: '__none' }); }
    else v = v.replace(/\s+$/, '').slice(0, 1000) || null;
    updateRow('house_info', ds.id, { [ds.hf]: v });
    return render({ soft: true, keepFocus: '__none' });
  }
  if (ds.rtf && ds.id) {
    let v = e.target.value;
    if (ds.rtf === 'title') { v = v.trim().slice(0, 80); if (!v) return render({ soft: true, keepFocus: '__none' }); }
    else if (!v) return render({ soft: true, keepFocus: '__none' });
    updateRow('routines', ds.id, { [ds.rtf]: v });
    return render({ soft: true, keepFocus: '__none' });
  }
  if (ds.rf && ds.id) {
    let v = e.target.value;
    if (ds.rf === 'title') { v = v.trim().slice(0, 120); if (!v) return render({ soft: true, keepFocus: '__none' }); }
    else if (ds.rf === 'source_url') { v = v.trim().slice(0, 500); if (v && !/^https?:\/\//i.test(v)) v = `https://${v}`; v = v || null; }
    else v = (v.replace(/\s+$/, '') || null) && v.replace(/\s+$/, '').slice(0, { ingredients: 8000, steps: 12000, notes: 2000 }[ds.rf] || 2000);
    updateRow('recipes', ds.id, { [ds.rf]: v });
    return render({ soft: true, keepFocus: '__none' });
  }
  if (ds.nap && ds.date) {
    const v = e.target.value || null, ov = findRow('day_overrides', ds.date) || {};
    const patch = { [ds.nap]: v };
    if (ds.nap === 'nap_start' && v && !ov.nap_end) patch.nap_end = addMin(v, +daySet().nap_minutes || 120);
    if (ds.nap === 'nap_start' && !v) patch.nap_end = null;
    saveKeyed('day_overrides', ds.date, patch);
    return render({ soft: true, keepFocus: '__none' });
  }
  if (ds.af && ds.date) {
    saveKeyed('day_overrides', ds.date, { [ds.af]: e.target.value ? new Date(e.target.value).toISOString() : null });
    return render({ soft: true, keepFocus: '__none' });
  }
  if (ds.dset) {
    let v = e.target.value;
    if (ds.dset === 'post_call_hours') v = Math.max(0, Math.min(24, parseInt(v, 10) || 0));
    else if (ds.dset === 'nap_minutes') v = Math.max(15, Math.min(300, parseInt(v, 10) || 120));
    else if (!v) return render({ soft: true, keepFocus: '__none' });
    saveKeyed('day_settings', 1, { [ds.dset]: v });
    return render({ soft: true, keepFocus: '__none' });
  }
  const f = ds.field, fid = ds.id;
  if (f && fid) {
    const row = findRow('tasks', fid); if (!row) return;
    let v = e.target.value;
    const patch = {};
    if (f === 'title') { v = v.trim().slice(0, 120); if (!v) return render({ soft: true, keepFocus: '__none' }); patch.title = v; }
    else if (f === 'every') patch.every = Math.max(1, Math.min(365, parseInt(v, 10) || 1));
    else if (f === 'week_of_month' || f === 'weekday') patch[f] = v === '' ? null : +v;
    else if (f === 'due_date') patch.due_date = v || null;
    else if (f === 'unit') { patch.unit = v; if (v === 'day') { patch.weekday = null; patch.week_of_month = null; } if (v === 'week') patch.week_of_month = null; }
    else patch[f] = v.trim() || null;
    if (patch.due_date && row.kind === 'chore') patch.anchor_date = patch.due_date; // fixed monthly schedules keep this day
    updateRow('tasks', fid, patch);
    render({ soft: true, keepFocus: '__none' });
  }
});
function syncAddButton(input) {
  const b = input?.form?.querySelector('.add');
  if (b && (input.form.dataset.form === 'gadd' || input.form.dataset.form === 'tadd')) b.classList.toggle('ready', !!input.value.trim());
}
$app.addEventListener('input', (e) => {
  if (e.target.classList.contains('fld')) syncAddButton(e.target);
  if (e.target.form?.dataset.form === 'rfind') { ui.rq = e.target.value; render({ soft: true }); return; }
  if (e.target.form?.dataset.form === 'tfind') { ui.findQ = e.target.value; const box = $app.querySelector('#tres'); if (box) box.innerHTML = toteResults(); }
});

const RIPPLE = '.acch,.pday .m,.pri,.add,.chip,.tag,.plus,.opt,.send,.seg > button,.dock a,.hlo button,.clear,.ghost,.tile,.card,.hero.press,.it .nm,.lnk,.pick,.fchip,.skipb,.more,.flag,.qbtn,.months button';
// Hold to delete: the fill grows over 800ms while held and drains back if you let go early.
// A quick tap only says how. When the hold finishes, the lifted finger's click is swallowed so it can't hit what's underneath.
let holdT = null, holdBtn = null, holdXY = null, swallowUntil = 0;
function holdHint(b) {
  if (b.dataset.lbl) return;
  b.dataset.lbl = b.textContent; b.textContent = 'Press and hold';
  setTimeout(() => { if (b.isConnected) { b.textContent = b.dataset.lbl; delete b.dataset.lbl; } }, 1400);
}
const holdStop = () => { clearTimeout(holdT); holdT = null; holdBtn?.classList.remove('holding'); holdBtn = null; };
$app.addEventListener('pointerdown', (e) => {
  const b = e.target.closest('.hold');
  if (!b || e.button > 0) return;
  holdStop(); holdBtn = b; holdXY = [e.clientX, e.clientY];
  if (b.dataset.lbl) { b.textContent = b.dataset.lbl; delete b.dataset.lbl; }
  b.classList.add('holding');
  holdT = setTimeout(() => { holdStop(); swallowUntil = Date.now() + 700; b.dataset.held = '1'; b.click(); }, 800);
});
['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => $app.addEventListener(ev, () => { if (holdBtn) holdStop(); }));
$app.addEventListener('pointermove', (e) => { if (holdBtn && Math.hypot(e.clientX - holdXY[0], e.clientY - holdXY[1]) > 12) holdStop(); });
$app.addEventListener('contextmenu', (e) => { if (e.target.closest('.hold')) e.preventDefault(); });
$app.addEventListener('click', (e) => { if (e.detail !== 0 && Date.now() < swallowUntil) { e.stopPropagation(); e.preventDefault(); swallowUntil = 0; } }, true);

$app.addEventListener('pointerdown', (e) => {
  const b = e.target.closest(RIPPLE);
  if (!b || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const r = b.getBoundingClientRect(), size = Math.max(r.width, r.height) * 2.2;
  const dot = document.createElement('span');
  dot.className = 'rip';
  dot.style.cssText = `width:${size}px;height:${size}px;left:${e.clientX - r.left - size / 2}px;top:${e.clientY - r.top - size / 2}px`;
  b.classList.add('rp');
  b.appendChild(dot);
  setTimeout(() => dot.remove(), 350);
}, { passive: true });

$app.addEventListener('keydown', (e) => {
  if ((e.target.id === 'nm' || e.target.classList.contains('ttl') || e.target.classList.contains('txt')) && e.key === 'Enter') e.target.blur();
  if (e.key === 'Escape' && ui.sheet) { ui.sheet = null; ui.edit = false; render({ soft: true, keepFocus: '__none' }); }
});

// Remember which toggle was tapped, so the redraw can animate its knob.
let flipSel = null;
$app.addEventListener('click', (e) => {
  const t = e.target.closest('.swr[data-act]');
  flipSel = t ? ['act', 'id', 'k'].filter((k) => t.dataset[k] != null).map((k) => `[data-${k}="${CSS.escape(t.dataset[k])}"]`).join('') : null;
}, true);

// Swipe a sheet down to close it. It follows the finger; let go past 110px (or flick) and it slides away, otherwise it settles back.
let drag = null;
$app.addEventListener('touchstart', (e) => {
  const bs = e.target.closest('.bs');
  if (!bs || e.touches.length > 1 || e.target.closest('input,textarea,select,[contenteditable]')) return;
  const sc = e.target.closest('.scroll');
  if (sc && sc.scrollTop > 0) return; // scrolled down: the gesture belongs to the list
  drag = { bs, sc, y: e.touches[0].clientY, t: performance.now(), dy: 0, on: false };
}, { passive: true });
$app.addEventListener('touchmove', (e) => {
  if (!drag) return;
  const dy = e.touches[0].clientY - drag.y;
  if (!drag.on) {
    if (dy < 0 || (drag.sc && drag.sc.scrollTop > 0)) { drag = null; return; }
    if (dy < 8) return;
    drag.on = true; drag.bs.style.animation = 'none'; drag.bs.style.transition = 'none';
  }
  drag.dy = dy - 8;
  drag.bs.style.transform = `translateY(${Math.max(0, drag.dy)}px)`;
  if (e.cancelable) e.preventDefault();
}, { passive: false });
const endDrag = () => {
  const d = drag; drag = null;
  if (!d || !d.on) return;
  const fast = d.dy / Math.max(1, performance.now() - d.t) > 0.6 && d.dy > 30;
  const close = () => { ui.sheet = null; ui.edit = false; ui.ingrDays = null; render({ soft: true, keepFocus: '__none' }); };
  if (d.dy > 110 || fast) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return close();
    d.bs.style.transition = 'transform .18s cubic-bezier(.4,0,1,1)'; d.bs.style.transform = 'translateY(100%)';
    const scrim = d.bs.previousElementSibling;
    if (scrim?.classList.contains('scrim')) { scrim.style.transition = 'opacity .18s'; scrim.style.opacity = '0'; }
    setTimeout(close, 180);
  } else {
    d.bs.style.transition = 'transform .2s cubic-bezier(.2,.8,.2,1)'; d.bs.style.transform = '';
    setTimeout(() => { d.bs.style.transition = ''; }, 220); // hand the keyboard offset its own transition back
  }
};
$app.addEventListener('touchend', endDrag);
$app.addEventListener('touchcancel', endDrag);

addEventListener('hashchange', () => { ui.sheet = null; ui.edit = false; ui.resetCount = null; render(); });
addEventListener('online', () => { state.netFail = false; pull(); rt.wake(); });
addEventListener('offline', updateBadge);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { T.apply(); pull(); rt.wake(); kickCalendar(); } });
addEventListener('pageshow', (e) => { if (e.persisted) { pull(); rt.wake(); } });
// Auto dim: re-check the clock each minute.
setInterval(() => { const before = document.documentElement.className; T.apply(); if (document.documentElement.className !== before) render({ soft: true }); }, 60000);

/* ---------- live updates from the other phone ---------- */
let rtTimer = 0;
// Only tables that exist: listening to one that isn't set up yet could stop live updates for all of them.
const rt = PREVIEW ? { wake() {}, stop() {} } : startRealtime(TABLES.filter((t) => !state.noTable.includes(t)), () => { clearTimeout(rtTimer); rtTimer = setTimeout(pull, 300); });

/* ---------- layout debug readout (tap Version 5 times, or ?debug=1) ---------- */
if (Q.get('debug') === '1') ls.set(K.debug, true);
function debugReadout() {
  let el = document.getElementById('dbg');
  if (!ls.get(K.debug, false)) { el && el.remove(); return; }
  if (!el) { el = document.createElement('pre'); el.id = 'dbg'; document.body.appendChild(el); }
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;bottom:0;height:env(safe-area-inset-bottom);visibility:hidden';
  document.body.appendChild(probe);
  const sab = probe.getBoundingClientRect().height; probe.remove();
  const nav = document.querySelector('.dockwrap');
  el.textContent = `screen ${screen.height}  fix ${document.documentElement.getAttribute('data-vfix') ? `on (${document.documentElement.getAttribute('data-vfix')})` : 'off'}\ninnerHeight ${innerHeight}\nvisualViewport ${Math.round(visualViewport?.height ?? 0)}\nsafe-area bottom ${sab}\nnav bottom ${nav ? Math.round(nav.getBoundingClientRect().bottom) : '-'}\nstandalone ${installed()}\nqueue ${state.queue.length}`;
}
addEventListener('resize', debugReadout);
visualViewport?.addEventListener('resize', debugReadout);

/* ---------- service worker (own scope, own caches only) ---------- */
if ('serviceWorker' in navigator && !PREVIEW) {
  const hadController = !!navigator.serviceWorker.controller; // first install: no reload
  navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {});
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloaded || !hadController) return;
    const go = () => { if (!reloaded) { reloaded = true; location.reload(); } };
    // Never reload under someone's thumb while they type.
    if (document.activeElement?.tagName === 'INPUT') document.addEventListener('visibilitychange', go, { once: true });
    else go();
  });
}

render();
pull();
kickCalendar();
