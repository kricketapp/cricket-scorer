/**
 * Cricket scorer backend for Google Apps Script.
 *
 * Setup (once):
 *  1. Go to script.google.com, create a new project, paste this whole file, save.
 *  2. Run the function setup() once and accept the permission prompts.
 *  3. Deploy > New deployment > type "Web app" > Execute as: Me > Who has access: Anyone > Deploy.
 *  4. Copy the Web app URL (ends in /exec) and paste it in the scorer app under Server settings.
 *
 * Data lives in a Drive folder called CricketScorerData in your Google account:
 *   m_<id>.json   one file per match (events, PIN hash, scorer token hash, private contacts)
 *   index.json    list of matches
 *   players.json  hashed mobile number -> match ids
 * Viewers never receive mobile numbers, PIN hashes or tokens.
 */

const FOLDER_NAME = 'CricketScorerData';
const MAX_EVENTS = 3000;

//#CORE
function handle_(st, q) {
  try {
    const a = q.action;
    if (a === 'list') return { ok: true, matches: listMatches_(st) };
    if (a === 'get') return getMatch_(st, q);
    if (a === 'bymobile') return byMobile_(st, q);
    return st.lock(function () {
      if (a === 'create') return create_(st, q);
      if (a === 'save') return save_(st, q);
      if (a === 'claim') return claim_(st, q);
      if (a === 'release') return release_(st, q);
      return { ok: false, error: 'unknown_action' };
    });
  } catch (e) {
    return { ok: false, error: 'server_error', detail: String((e && e.message) || e) };
  }
}

function fileOf_(id) { return 'm_' + id + '.json'; }
function okId_(id) { return /^[A-Za-z0-9]{6,12}$/.test(String(id || '')); }
function clip_(s, n) { return String(s == null ? '' : s).slice(0, n); }
function clampInt_(v, lo, hi, d) { v = parseInt(v, 10); return isNaN(v) ? d : Math.min(hi, Math.max(lo, v)); }

function pub_(m) {
  return { id: m.id, name: m.name, overs: m.overs, lms: m.lms, maxb: m.maxb, teams: m.teams, toss: m.toss,
    events: m.events, rev: m.rev, epoch: m.epoch, live: !!m.tokenHash, updated: m.updated };
}
function refreshCache_(st, m) {
  const s = JSON.stringify(pub_(m));
  if (s.length < 90000) st.cachePut('pub:' + m.id, s); else st.cacheRemove('pub:' + m.id);
}

function cleanTeams_(t) {
  if (!Array.isArray(t) || t.length !== 2) return null;
  const out = [];
  for (let i = 0; i < 2; i++) {
    const x = t[i];
    if (!x || !Array.isArray(x.players) || x.players.length < 2 || x.players.length > 40) return null;
    out.push({ name: clip_(x.name, 40) || ('Team ' + (i ? 'B' : 'A')), players: x.players.map(function (p) { return clip_(p, 40); }) });
  }
  return out;
}
function cleanEvents_(ev) {
  if (!Array.isArray(ev) || ev.length > MAX_EVENTS) return null;
  const T = { inn: 1, open: 1, bowler: 1, ball: 1, 'in': 1, retire: 1, end: 1 };
  const out = [];
  for (let i = 0; i < ev.length; i++) {
    const e = ev[i];
    if (!e || !T[e.t]) return null;
    const o = { t: e.t };
    ['bat', 'bowl'].forEach(function (k) { if (e[k] !== undefined) o[k] = clampInt_(e[k], 0, 1, 0); });
    if (e.r !== undefined) o.r = clampInt_(e.r, 0, 99, 0);
    ['s', 'n', 'b', 'p'].forEach(function (k) { if (e[k] !== undefined) o[k] = e[k] === null ? null : clip_(e[k], 40); });
    if (e.o !== undefined) o.o = e.o === 'n' ? 'n' : 's';
    if (e.x) o.x = ['wd', 'nb', 'b', 'lb'].indexOf(e.x) >= 0 ? e.x : null;
    if (e.w && typeof e.w === 'object') o.w = { k: clip_(e.w.k, 20), o: e.w.o === 'n' ? 'n' : 's', f: clip_(e.w.f || '', 40) };
    out.push(o);
  }
  return out;
}
function cleanContacts_(c) {
  const out = {};
  if (!c || typeof c !== 'object') return out;
  Object.keys(c).slice(0, 80).forEach(function (k) {
    const v = String(c[k] || '').replace(/[^\d+]/g, '').slice(0, 20);
    if (v) out[clip_(k, 50)] = v;
  });
  return out;
}

function indexMatch_(st, m) {
  const idx = st.read('index.json') || { matches: {} };
  idx.matches[m.id] = { id: m.id, name: m.name, updated: m.updated, teams: [m.teams[0].name, m.teams[1].name], overs: m.overs, live: !!m.tokenHash };
  const ids = Object.keys(idx.matches).sort(function (a, b) { return idx.matches[b].updated - idx.matches[a].updated; });
  ids.slice(200).forEach(function (id) { delete idx.matches[id]; });
  st.write('index.json', idx);
}
function listMatches_(st) {
  const idx = st.read('index.json') || { matches: {} };
  return Object.keys(idx.matches).map(function (k) { return idx.matches[k]; })
    .sort(function (a, b) { return b.updated - a.updated; }).slice(0, 30);
}
function phoneKey_(st, p) {
  const d = String(p || '').replace(/\D/g, '');
  if (d.length < 7) return null;
  return st.sha(st.salt() + ':ph:' + d.slice(-9));
}
function indexPlayers_(st, m) {
  const keys = Object.keys(m.contacts || {});
  if (!keys.length) return;
  const pl = st.read('players.json') || {};
  keys.forEach(function (k) {
    const name = k.split('|').slice(1).join('|');
    const h = phoneKey_(st, m.contacts[k]);
    if (!h) return;
    pl[h] = pl[h] || { n: name, m: [] };
    if (pl[h].m.indexOf(m.id) < 0) pl[h].m.push(m.id);
  });
  st.write('players.json', pl);
}

function getMatch_(st, q) {
  if (!okId_(q.id)) return { ok: false, error: 'bad_id' };
  const c = st.cacheGet('pub:' + q.id);
  let p = c ? JSON.parse(c) : null;
  if (!p) {
    const m = st.read(fileOf_(q.id));
    if (!m) return { ok: false, error: 'not_found' };
    p = pub_(m);
    refreshCache_(st, m);
  }
  if (String(q.since) === String(p.rev)) return { ok: true, unchanged: true, rev: p.rev, live: p.live };
  return { ok: true, rev: p.rev, live: p.live, match: p };
}
function byMobile_(st, q) {
  const h = phoneKey_(st, q.phone);
  if (!h) return { ok: false, error: 'bad_phone' };
  const pl = st.read('players.json') || {};
  const e = pl[h];
  if (!e) return { ok: true, name: null, matches: [] };
  const idx = st.read('index.json') || { matches: {} };
  const list = e.m.map(function (id) { return idx.matches[id]; }).filter(Boolean)
    .sort(function (a, b) { return b.updated - a.updated; });
  return { ok: true, name: e.n, matches: list };
}
function create_(st, q) {
  const m0 = q.match || {};
  const pin = String(q.pin || '');
  if (pin.length < 4 || pin.length > 20) return { ok: false, error: 'bad_pin' };
  if (!okId_(m0.id)) return { ok: false, error: 'bad_id' };
  if (st.read(fileOf_(m0.id))) return { ok: false, error: 'exists' };
  const teams = cleanTeams_(m0.teams);
  if (!teams) return { ok: false, error: 'bad_teams' };
  const events = cleanEvents_(m0.events);
  if (!events) return { ok: false, error: 'bad_events' };
  const token = st.rand(), now = st.now();
  const m = { id: m0.id, name: clip_(m0.name, 80) || 'Match', overs: clampInt_(m0.overs, 1, 50, 10), lms: !!m0.lms,
    maxb: clampInt_(m0.maxb, 0, 50, 0), teams: teams, toss: m0.toss && typeof m0.toss === 'object' ? { w: clampInt_(m0.toss.w, 0, 1, 0), e: m0.toss.e === 'bowl' ? 'bowl' : 'bat' } : null,
    events: events, contacts: cleanContacts_(m0.contacts), rev: 1, epoch: 1,
    pinHash: st.sha(st.salt() + ':pin:' + pin), tokenHash: st.sha(token), fail: { n: 0, t: 0 }, created: now, updated: now };
  st.write(fileOf_(m.id), m);
  indexMatch_(st, m); indexPlayers_(st, m); refreshCache_(st, m);
  return { ok: true, token: token, rev: m.rev, epoch: m.epoch };
}
function save_(st, q) {
  if (!okId_(q.id)) return { ok: false, error: 'bad_id' };
  const m = st.read(fileOf_(q.id));
  if (!m) return { ok: false, error: 'not_found' };
  if (!m.tokenHash || st.sha(String(q.token || '')) !== m.tokenHash) return { ok: false, error: 'not_scorer' };
  const events = cleanEvents_(q.events);
  if (!events) return { ok: false, error: 'bad_events' };
  m.events = events; m.rev++; m.updated = st.now();
  st.write(fileOf_(m.id), m);
  indexMatch_(st, m); refreshCache_(st, m);
  return { ok: true, rev: m.rev };
}
function claim_(st, q) {
  if (!okId_(q.id)) return { ok: false, error: 'bad_id' };
  const m = st.read(fileOf_(q.id));
  if (!m) return { ok: false, error: 'not_found' };
  const now = st.now(), f = m.fail || { n: 0, t: 0 };
  const recent = now - f.t < 600000;
  if (f.n >= 8 && recent) return { ok: false, error: 'locked' };
  if (st.sha(st.salt() + ':pin:' + String(q.pin || '')) !== m.pinHash) {
    m.fail = { n: (recent ? f.n : 0) + 1, t: now };
    st.write(fileOf_(m.id), m);
    return { ok: false, error: 'bad_pin' };
  }
  const token = st.rand();
  m.tokenHash = st.sha(token); m.epoch++; m.rev++; m.fail = { n: 0, t: 0 }; m.updated = now;
  st.write(fileOf_(m.id), m);
  indexMatch_(st, m); refreshCache_(st, m);
  return { ok: true, token: token, epoch: m.epoch, rev: m.rev, match: pub_(m) };
}
function release_(st, q) {
  if (!okId_(q.id)) return { ok: false, error: 'bad_id' };
  const m = st.read(fileOf_(q.id));
  if (!m) return { ok: false, error: 'not_found' };
  if (!m.tokenHash || st.sha(String(q.token || '')) !== m.tokenHash) return { ok: false, error: 'not_scorer' };
  m.tokenHash = null; m.rev++; m.updated = st.now();
  st.write(fileOf_(m.id), m);
  indexMatch_(st, m); refreshCache_(st, m);
  return { ok: true, rev: m.rev };
}
//#/CORE

/* ---- Apps Script glue ---- */
function doGet(e) { return out_(handle_(gasStore_(), e.parameter || {})); }
function doPost(e) {
  let req = {};
  try { req = JSON.parse(e.postData.contents); } catch (err) { req = {}; }
  return out_(handle_(gasStore_(), req));
}
function out_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function setup() {
  gasStore_().salt();
  Logger.log('Ready. Data folder: ' + folder_().getUrl());
}
function folder_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { /* recreate below */ } }
  const it = DriveApp.getFoldersByName(FOLDER_NAME);
  const f = it.hasNext() ? it.next() : DriveApp.createFolder(FOLDER_NAME);
  props.setProperty('FOLDER_ID', f.getId());
  return f;
}
function gasStore_() {
  const cache = CacheService.getScriptCache();
  const props = PropertiesService.getScriptProperties();
  return {
    read: function (name) {
      const it = folder_().getFilesByName(name);
      return it.hasNext() ? JSON.parse(it.next().getBlob().getDataAsString()) : null;
    },
    write: function (name, obj) {
      const f = folder_(), s = JSON.stringify(obj), it = f.getFilesByName(name);
      if (it.hasNext()) it.next().setContent(s); else f.createFile(name, s, MimeType.PLAIN_TEXT);
    },
    lock: function (fn) {
      const l = LockService.getScriptLock();
      l.waitLock(20000);
      try { return fn(); } finally { l.releaseLock(); }
    },
    sha: function (s) {
      return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)
        .map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
    },
    salt: function () {
      let s = props.getProperty('SALT');
      if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); props.setProperty('SALT', s); }
      return s;
    },
    rand: function () { return Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''); },
    now: function () { return Date.now(); },
    cacheGet: function (k) { return cache.get(k); },
    cachePut: function (k, v) { cache.put(k, v, 21600); },
    cacheRemove: function (k) { cache.remove(k); }
  };
}
