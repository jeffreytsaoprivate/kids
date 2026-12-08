// foods_config.js — app logic for food.html (Calculator, Food map, Scan tabs).
// Loaded by food.html as a classic deferred script (not type=module) so the page
// still works when opened straight from disk (file://), where browsers block
// external module scripts. Requires d3 to be loaded first.
(function () {
'use strict';

// If anything goes wrong, show the real error on the page instead of a blank screen / generic "Script error".
window.addEventListener('error', e => {
  const box = document.getElementById('loadError');
  if (box) { box.textContent = 'Something went wrong: ' + (e.message || 'unknown error') + (e.lineno ? ` (line ${e.lineno})` : ''); box.classList.remove('hidden'); }
});

// =====================================================================
// Firebase — same project/collection layout as ../lib/firebase.js
// (docs live at artifacts/<appId>/public/data/<collection>).
// Paste the firebaseConfig object from lib/firebase.js over this one.
// =====================================================================
const FIREBASE_CONFIG = {
      apiKey: "AIzaSyBneeyGlDn5csKxfxEW1rufZ6-d8mBF2ow",
      authDomain: "public-4b925.firebaseapp.com",
      projectId: "public-4b925",
      storageBucket: "public-4b925.firebasestorage.app",
      messagingSenderId: "204296915157",
      appId: "1:204296915157:web:1ba42818704e3bcaa9ba5c",
      measurementId: "G-E85CLC0M3W"
};
const COLLECTION_NAME = "foods";
const FB_VERSION = "10.14.1";
// =====================================================================
// Food data on Cloudflare (uploaded by: node update-foods.mjs --all --cloudflare).
// Paste your Cloudflare address here, e.g. "https://pfc-foods.yourname.workers.dev".
// Empty: the page loads the whole foods.js (next to this page) instead, which is slower.
// =====================================================================
const FOOD_API_URL = "https://pfc-foods.qxzvry.workers.dev";
// Google accounts that may change or delete any saved food (yours). After you sign in, Settings shows your account id:
// paste it here AND in firestore.rules (isAdmin). Everyone else can only change the foods they added themselves.
const ADMIN_UIDS = ['cT7yAN2LlwgRVdmx53zofh3wq3d2'];

const CATEGORIES = ['Beverages', 'Carbs and flours', 'Condiments', 'Dairy food and eggs', 'Fruits', 'Meats', 'Mixed dishes', 'Nuts and beans', 'Oils and butters', 'Seafood', 'Sweets', 'Vegetables'];
const CATEGORY_COLORS = {
  'Beverages': ['#4c8df6', '#fff'], 'Carbs and flours': ['#d9b26a', '#000'], 'Condiments': ['#8e8e93', '#fff'],
  'Dairy food and eggs': ['#a9bccb', '#000'], 'Fruits': ['#ff9f0a', '#fff'], 'Meats': ['#e5484d', '#fff'],
  'Nuts and beans': ['#a2673f', '#fff'], 'Oils and butters': ['#f5cc2a', '#000'], 'Seafood': ['#f28b82', '#000'],
  'Vegetables': ['#34c759', '#000'],
  'Mixed dishes': ['#139e9e', '#fff'], 'Sweets': ['#ff6fae', '#000'],
  'Fast food': ['#7c5cd6', '#fff'], 'Search results': ['#1c1c1e', '#fff'],
};
const MACRO = { protein: '#e8604c', fat: '#f2a33a', carbs: '#3d84c6' };

// ---------- Carb guideline (chosen with the gear button; remembered in a cookie) ----------
// Each option: carb limit (% of calories) and the paper it comes from. The "close" band runs to limit + 10.
const GUIDELINES = {
  // citations checked against PubMed (PMID 33741270 and 31255436)
  '25': { pct: 25, ref: 'Okano et al. 2021', url: 'https://doi.org/10.1016/j.ymgme.2021.03.004',
    cite: 'Okano Y, Okamoto M, Yazaki M, et al. Analysis of daily energy, protein, fat, and carbohydrate intake in citrin-deficient patients: Towards prevention of adult-onset type II citrullinemia. <i>Mol Genet Metab</i>. 2021;133(1):63–70.' },
  '30': { pct: 30, ref: 'Okano et al. 2019', url: 'https://doi.org/10.1016/j.ymgme.2019.06.004',
    cite: 'Okano Y, Ohura T, Sakamoto O, Inui A. Current treatment for citrin deficiency during NICCD and adaptation/compensation stages: Strategy to prevent CTLN2. <i>Mol Genet Metab</i>. 2019;127(3):175–183.',
    note: 'Recommended carb range is 30–40%. ≤30% is set as green; 30–40% is set as yellow.' },
};
const DEFAULT_GUIDELINE = '25';
const PREF_KEY = 'pfc_guideline';
// Cookies don't stick in some places (pages opened as files, or inside app previews), so fall back to
// localStorage, and if neither works just keep the choice for this visit. Never let storage break the page.
function readPref() {
  try { const m = document.cookie.match(new RegExp('(?:^|; )' + PREF_KEY + '=([^;]*)')); if (m && GUIDELINES[m[1]]) return m[1]; } catch (_) {}
  try { const v = localStorage.getItem(PREF_KEY); if (GUIDELINES[v]) return v; } catch (_) {}
  return DEFAULT_GUIDELINE;
}
function writePref(v) {
  try { document.cookie = `${PREF_KEY}=${v}; max-age=${60 * 60 * 24 * 400}; path=/; SameSite=Lax`; } catch (_) {}
  try { localStorage.setItem(PREF_KEY, v); } catch (_) {}
}
let guidelineKey = readPref();
const guideline = () => GUIDELINES[guidelineKey];
const CARB_GUIDELINE_OF = () => guideline().pct;
const ZONE = { good: '#2f9e44', warn: '#d9a400', bad: '#d63a2a' };
const ZONE_FILL = { good: '#e4f4e8', warn: '#fdf3cf', bad: '#fbe2df' };
function carbZone(pct) { const g = CARB_GUIDELINE_OF(); return pct <= g ? 'good' : pct <= g + 10 ? 'warn' : 'bad'; }
// green / yellow / red text for a carb share; used by the map, table and tooltips
const colorScale = pct => ZONE[carbZone(pct)];
function statusHtml(carbsPercent) {
  const G = CARB_GUIDELINE_OF(), g = `≤${G}%`, z = carbZone(carbsPercent);
  if (z === 'bad') return [z, `<b>Over guideline of ${g} carbs</b>`];
  if (z === 'warn') return [z, `<b>Close to guideline of ${g} carbs</b><span class="sub">Within ${G}–${G + 10}% carbs</span>`];
  return [z, `<b>Within guideline of ${g} carbs</b>`];
}


const $ = id => document.getElementById(id);
const num = v => { const n = parseFloat(v); return isNaN(n) ? 0 : n; };
// The vendor (restaurant or brand) of a food, shown in small text under its name. USDA names carry brands in capitals,
// e.g. "Cereals ready-to-eat, KELLOGG, KELLOGG'S RAISIN BRAN" or "McDONALD'S, BIG MAC".
function brandInName(name) {
  for (const part of String(name || '').split(',').map(x => x.trim())) {
    const letters = part.replace(/[^A-Za-z]/g, '');
    if (letters.length >= 3 && letters.replace(/[^A-Z]/g, '').length / letters.length >= 0.75 && !/^(NFS|NS|USDA|UPC|RTE|RTD)$/.test(letters)) return part;
  }
  return '';
}
const vendorOf = d => (d && (d.vendor || brandInName(d.name))) || '';
// A food's name without its vendor, since the vendor shows underneath: "McDONALD'S, BIG MAC" -> "Big Mac",
// "Kirkland Signature Almonds" (vendor Kirkland Signature) -> "Almonds", "Fage – Greek Yogurt" -> "Greek Yogurt".
function shownName(name, vendor) {
  const n = String(name || '');
  const key = x => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^the/, '');
  const vk = key(vendor);
  if (!vk) return n;
  let out = n.replace(/\s*\(([^)]*)\)\s*$/, (m, b) => key(b) === vk ? '' : m);
  const dash = out.split(/\s+[–—-]\s+/);
  if (dash.length > 1 && key(dash[0]) === vk) out = dash.slice(1).join(' – ');
  const parts = out.split(',').map(x => x.trim()).filter(Boolean);
  const kept = parts.filter(x => key(x) !== vk);
  if (kept.length && kept.length < parts.length) out = kept.join(', ');
  else {
    const words = out.split(/\s+/);
    for (let k = 1; k <= Math.min(4, words.length - 1); k++) {
      if (key(words.slice(0, k).join(' ')) === vk) { out = words.slice(k).join(' ').replace(/^[\s,:–—-]+/, ''); break; }
    }
  }
  // names in capitals (USDA brand foods) read better in normal case once the brand is gone
  const caps = x => { const l = x.replace(/\([^)]*\)/g, '').replace(/[^A-Za-z]/g, ''); return l.length >= 3 && l.replace(/[^A-Z]/g, '').length / l.length >= 0.75; };
  const title = x => x.toLowerCase().replace(/(^|[\s\-\/(&])([a-z])/g, (m, a, c) => a + c.toUpperCase());
  out = out.split(', ').map(x => caps(x) ? title(x) : x).join(', ');
  return out.trim() || n;
}
const vendorHtml = v => v ? `<span class="vendor">${esc(v)}</span>` : '';
const itemUrl = u => /^https?:\/\//.test(u || '') ? u : `https://fastfoodnutrition.org${u || ''}`;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- Firebase store ----------
// Reading needs no sign-in (Firestore rules allow public reads). Saving needs a Google sign-in; each saved food
// records who added it (createdBy: {uid, name}) and who last changed it (updatedBy). Email addresses are never stored.
const store = { ready: null, db: null, col: null, fs: null, auth: null, A: null, user: null };
store.ready = (async () => {
  if (FIREBASE_CONFIG.apiKey.startsWith('PASTE_')) throw new Error('Firebase apiKey not set — paste firebaseConfig from lib/firebase.js into this file.');
  const base = `https://www.gstatic.com/firebasejs/${FB_VERSION}`;
  const [{ initializeApp }, fs, A] = await Promise.all([
    import(`${base}/firebase-app.js`), import(`${base}/firebase-firestore.js`), import(`${base}/firebase-auth.js`),
  ]);
  const app = initializeApp(FIREBASE_CONFIG);
  store.A = A;
  store.auth = A.getAuth(app);
  A.onAuthStateChanged(store.auth, u => { store.user = u && !u.isAnonymous ? u : null; renderAccount(); });
  store.fs = fs;
  store.db = fs.getFirestore(app);
  store.col = fs.collection(store.db, 'artifacts', FIREBASE_CONFIG.appId, 'public', 'data', COLLECTION_NAME);
})();
store.ready.then(
  () => { $('conn').className = 'conn ok'; $('connText').textContent = `Firebase · ${COLLECTION_NAME}`; },
  err => { $('conn').className = 'conn err'; $('connText').textContent = `Firebase unavailable: ${err.message}`; console.error(err); }
);
// ---------- Google sign-in (only needed to save) ----------
const isAdmin = u => !!u && ADMIN_UIDS.includes(u.uid);
const userName = u => (u && (u.displayName || '').trim()) || 'Google user';
async function signIn() {
  await store.ready;
  const A = store.A, provider = new A.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    await A.signInWithPopup(store.auth, provider);
  } catch (err) {
    const code = (err && err.code) || '';
    if (/popup-closed-by-user|cancelled-popup-request|user-cancelled/.test(code)) return null;
    if (/popup-blocked|operation-not-supported/.test(code)) { await A.signInWithRedirect(store.auth, provider); return null; }
    if (/unauthorized-domain/.test(code)) throw new Error(`Google sign-in isn’t allowed on ${location.hostname || 'a page opened from a file'} yet. Add it in the Firebase console: Authentication > Settings > Authorized domains.`);
    if (/operation-not-allowed/.test(code)) throw new Error('Google sign-in is not turned on yet. In the Firebase console: Authentication > Sign-in method > Google > Enable.');
    throw err;
  }
  store.user = store.auth.currentUser;
  renderAccount();
  return store.user;
}
async function signOutNow() { await store.ready; await store.A.signOut(store.auth); }
// the signed-in user, or a Google sign-in first (call this before any other await in a click handler, so the popup isn't blocked)
async function requireUser() { await store.ready; return store.user || signIn(); }
function renderAccount() {
  const u = store.user;
  const html = u
    ? `<span class="acct-name">Signed in as ${esc(userName(u))}</span><button class="link-btn" data-act="signout" type="button">Sign out</button>`
    : `<button class="link-btn" data-act="signin" type="button">Sign in with Google</button><span class="acct-note">to save foods</span>`;
  document.querySelectorAll('.account').forEach(el => { el.innerHTML = html; });
  const id = $('accountId');
  if (id) id.innerHTML = u ? `Your account id: <code>${esc(u.uid)}</code>${isAdmin(u) ? ' (admin)' : ''}. Paste it into ADMIN_UIDS (foods_config.js) and firestore.rules to manage every food.` : '';
  if (typeof updateSaveState === 'function') updateSaveState();
  if (typeof mapReady !== 'undefined' && mapReady) updateTable();
}
document.addEventListener('click', async e => {
  const b = e.target.closest('.account [data-act]');
  if (!b) return;
  try { if (b.dataset.act === 'signin') await signIn(); else await signOutNow(); }
  catch (err) { console.error(err); alert(err.message); }
});
// ---------- Category changes by an admin ----------
// Kept in Firebase (one document: overrides/categories, map of food key -> {k: category, by, at}), apart from the food data,
// so they survive every data refresh. Keys are stable ids: food:<Firebase id>, usda:<USDA id>, off:<barcode>.
let catOverrides = {};
let overridesLoaded = null;
function overridesRef() { return store.fs.doc(store.db, 'artifacts', FIREBASE_CONFIG.appId, 'public', 'data', 'overrides', 'categories'); }
function loadOverrides() {
  if (!overridesLoaded) {
    overridesLoaded = (async () => {
      await store.ready;
      const snap = await store.fs.getDoc(overridesRef());
      catOverrides = snap.exists() ? (snap.data().map || {}) : {};
    })().catch(err => { console.warn('Category changes not loaded:', err); catOverrides = {}; });
  }
  return overridesLoaded;
}
const catOf = (key, dflt) => (key && catOverrides[key] && catOverrides[key].k) || dflt;
async function loadFoods() {
  await store.ready;
  await loadOverrides();
  const snap = await store.fs.getDocs(store.col);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}
// ---------- Food data on Cloudflare (see FOOD_API_URL) ----------
// Small files instead of the whole foods.js: a manifest (kept in this browser for 6 hours, so usually no request at all),
// then one small "search piece" per search word, a restaurant's menu when it is picked, the full USDA list only in "All USDA" mode.
// Files under v/<version>/ never change, so the browser keeps them; typing more letters of the same word needs no new request.
const foodApi = (() => {
  const base = String(FOOD_API_URL || '').trim().replace(/\/+$/, '');
  const MKEY = 'pfc_food_api_manifest', FRESH_MS = 6 * 3600e3;
  // words too common to look up by (same list as update-foods.mjs)
  const STOP = new Set(['and', 'with', 'without', 'or', 'of', 'in', 'the', 'to', 'from', 'for', 'made', 'added', 'not', 'no', 'oz', 'fl', 'ns', 'nfs']);
  const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  let manifest = null, mPromise = null, lastCheck = 0;
  const files = new Map(), searches = new Map();
  function saved() {
    try { const x = JSON.parse(localStorage.getItem(MKEY) || 'null'); return x && x.base === base && x.m && x.m.path ? x : null; } catch (_) { return null; }
  }
  async function fetchManifest() {
    lastCheck = Date.now();
    const t0 = performance.now();
    const res = await fetch(base + '/manifest.json', { cache: 'no-cache' });
    dbg({ source: 'Food data', note: `manifest.json → HTTP ${res.status} (${Math.round(performance.now() - t0)} ms)` });
    if (!res.ok) throw new Error(`Food data: HTTP ${res.status} for manifest.json`);
    const m = await res.json();
    manifest = m;
    try { localStorage.setItem(MKEY, JSON.stringify({ base, at: Date.now(), m })); } catch (_) {}
    return m;
  }
  function getManifest() {
    if (manifest) return Promise.resolve(manifest);
    if (!mPromise) {
      const s = saved();
      if (s) {
        manifest = s.m; mPromise = Promise.resolve(manifest);
        if (Date.now() - s.at > FRESH_MS) fetchManifest().catch(err => dbg({ source: 'Food data', error: err.message }));   // refresh quietly
      } else {
        mPromise = fetchManifest();
        mPromise.catch(() => { mPromise = null; });
      }
    }
    return mPromise;
  }
  // a file of the current data version; null if it doesn't exist (e.g. no food has a word starting that way)
  async function get(rel) {
    const m = await getManifest();
    const url = base + '/' + m.path + rel;
    if (!files.has(url)) {
      const p = (async () => {
        const t0 = performance.now();
        const res = await fetch(url);
        dbg({ source: 'Food data', note: `${rel} → HTTP ${res.status} (${Math.round(performance.now() - t0)} ms)` });
        if (res.status === 404) {
          // maybe the data was updated since this browser saved the manifest: check once a minute at most
          if (Date.now() - lastCheck > 60000) { const fresh = await fetchManifest(); if (fresh.version !== m.version) return get(rel); }
          return null;
        }
        if (!res.ok) throw new Error(`Food data: HTTP ${res.status} for ${rel}`);
        return res.json();
      })();
      files.set(url, p);
      p.catch(() => files.delete(url));
    }
    return files.get(url);
  }
  // which search pieces hold every food with a word starting with tok
  function keysFor(tok, m) {
    const sp = m.split || {};
    let k = tok.slice(0, 2);
    while (sp[k] != null && tok.length > k.length) k = tok.slice(0, k.length + 1);
    if (sp[k] == null) return [k];
    // the word typed so far ends where the pieces split: take this piece and its biggest longer pieces
    const out = [k];
    for (const ch of sp[k]) { if (out.length >= 4) break; out.push(k + ch); }
    return out;
  }
  async function search(q) {
    const words = norm(q).split(/[^a-z0-9]+/).filter(Boolean);
    const key = words.join(' ');
    if (!searches.has(key)) {
      const p = (async () => {
        const m = await getManifest();
        const toks = words.filter(t => t.length >= 2 && !STOP.has(t));
        if (!toks.length) return [];
        const big = m.big || {}, cost = keys => keys.reduce((s, k) => s + (big[k] || 1000), 0);
        const pick = toks.map(t => ({ t, keys: keysFor(t, m) })).sort((a, b) => cost(a.keys) - cost(b.keys) || b.t.length - a.t.length)[0];
        const parts = await Promise.all(pick.keys.map(k => get(`s/${k}.json`)));
        const names = new Map((m.restaurants || []).map(r => [r.id, r.name]));
        const seen = new Set(), out = [];
        for (const r of parts.flat()) {
          if (!r) continue;
          const id = r.t + ':' + (r.id || r.u || r.r + ':' + r.n);
          if (seen.has(id)) continue;
          seen.add(id);
          const rn = r.t === 'f' ? names.get(r.r) || r.r : '';
          const hay = norm(r.t === 'f' ? rn + ' ' + r.n : r.n + ' ' + (r.b || ''));
          if (words.every(w => hay.includes(w))) out.push(rn ? { ...r, rn } : r);
        }
        return out;
      })();
      searches.set(key, p);
      p.catch(() => searches.delete(key));
      if (searches.size > 200) searches.delete(searches.keys().next().value);
    }
    return searches.get(key);
  }
  return {
    on: !!base, base, manifest: getManifest, get, search,
    async restaurants() { return (await getManifest()).restaurants || []; },
    async menu(id) { return (await get(`ff/${encodeURIComponent(id)}.json`)) || []; },
    async usda() { return (await get('usda.json')) || []; },
  };
})();
// ---------- Fast food source (online: Firebase collection filled by update-foods.mjs) ----------
// One document per restaurant ({name, items:[{n,k,s,w,p,f,c,fb,cal,u}]}) plus an "_index" document listing them.
const FASTFOOD_COLLECTION = 'fastfood';
const fastFoodSource = {
  _all: null,
  ref(id) { return store.fs.doc(store.db, 'artifacts', FIREBASE_CONFIG.appId, 'public', 'data', FASTFOOD_COLLECTION, id); },
  async list() {
    if (foodApi.on) return foodApi.restaurants();
    await store.ready;
    const s = await store.fs.getDoc(this.ref('_index'));
    return s.exists() ? (s.data().restaurants || []) : [];
  },
  async items(id) {
    if (foodApi.on) return foodApi.menu(id);
    await store.ready;
    const s = await store.fs.getDoc(this.ref(id));
    return s.exists() ? (s.data().items || []) : [];
  },
  // every restaurant at once, only when someone searches (about one read per restaurant, once per visit)
  async all() {
    if (!this._all) this._all = (async () => {
      await store.ready;
      const snap = await store.fs.getDocs(store.fs.collection(store.db, 'artifacts', FIREBASE_CONFIG.appId, 'public', 'data', FASTFOOD_COLLECTION));
      return snap.docs.filter(d => d.id !== '_index').map(d => ({ id: d.id, name: d.data().name, items: d.data().items || [] }));
    })();
    this._all.catch(() => { this._all = null; });
    return this._all;
  },
};
async function saveFood(food) {
  const user = await requireUser();
  if (!user) return null;                                   // sign-in cancelled
  const by = { uid: user.uid, name: userName(user) };
  const { createdAt: _c, createdBy: _b, ...values } = food;
  const existing = foods.find(f => f.id && !f.resultId && f.name.toLowerCase() === food.name.toLowerCase());
  if (existing) {
    const owner = existing.createdBy && existing.createdBy.uid;
    if (owner !== user.uid && !isAdmin(user))
      throw new Error(existing.createdBy
        ? `“${existing.name}” was added by ${existing.createdBy.name}, so only they can change it. Save yours under a different name.`
        : `“${existing.name}” is one of the original foods, so only the admin can change it. Save yours under a different name.`);
    if (!confirm(`"${existing.name}" is already in the food list. Replace its values?`)) return null;
    await store.fs.updateDoc(store.fs.doc(store.col, existing.id), { ...values, updatedBy: by, updatedAt: store.fs.serverTimestamp() });
    Object.assign(existing, values, { updatedBy: by }); enrich(existing);
    return existing.id;
  }
  const ref = await store.fs.addDoc(store.col, { ...values, createdBy: by, createdAt: store.fs.serverTimestamp() });
  const row = { id: ref.id, ...values, createdBy: by }; enrich(row); baseFoods.push(row); setFoods();
  return ref.id;
}
function onFoodsChanged() { if (mapReady) { updateOpacity(); updateGraphics(); renderCategoryButtons(); } }

function toast(el, msg, isErr = false, ms = 5000) {
  el.textContent = msg; el.className = el.className.replace(/\b(hidden|err)\b/g, '').trim() + (isErr ? ' err' : '');
  clearTimeout(el._t); if (ms) el._t = setTimeout(() => el.classList.add('hidden'), ms);
}

// ---------- Shared donut ----------
function drawDonut(canvas, data, colors, centerLabel, size = 176) {
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  canvas.width = size * dpr; canvas.height = size * dpr;
  canvas.style.width = size + 'px'; canvas.style.height = size + 'px';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size, size);
  const isEmpty = data.every(d => d === 0);
  const slices = isEmpty ? [100] : data;
  const x = size / 2, y = size / 2, r = size / 2 - 4, ri = r * 0.58;
  let a0 = -Math.PI / 2;
  slices.forEach((s, i) => {
    const a1 = a0 + Math.PI * 2 * (s / 100);
    ctx.beginPath();
    ctx.arc(x, y, r, a0, a1);
    ctx.arc(x, y, ri, a1, a0, true);
    ctx.closePath();
    ctx.fillStyle = isEmpty ? '#ececf0' : colors[i];
    ctx.fill();
    if (!isEmpty && s > 0 && s < 100) { ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 3; ctx.stroke(); }
    a0 = a1;
  });
  if (!isEmpty) {
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const SYS = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    ctx.fillStyle = '#1c1c1e'; ctx.font = `700 ${Math.round(size / 7.5)}px ${SYS}`;
    ctx.fillText(Math.round(data[2]) + '%', x, y - size / 20);
    ctx.fillStyle = '#8a8a8e'; ctx.font = `600 ${Math.max(9, Math.round(size / 17))}px ${SYS}`;
    ctx.fillText(centerLabel, x, y + size / 14);
  }
}
function macroSplit(p, f, c, fbr, net) {
  const fiber = Math.min(fbr, c);
  const ec = net ? c - fiber : c;
  const kcal = f * 9 + ec * 4 + p * 4;
  const pct = v => kcal === 0 ? 0 : v / kcal * 100;
  return { proteinPercent: pct(p * 4), fatPercent: pct(f * 9), carbsPercent: pct(ec * 4), kcal };
}

// =====================================================================
// Tabs
// =====================================================================
const TABS = ['calc', 'map', 'scan'];
// The open tab is part of the URL: page.html#calc, #map or #scan (also #calculator, #food-map, #scanner, or ?tab=map).
const TAB_ALIASES = { calc: 'calc', calculator: 'calc', map: 'map', 'food-map': 'map', foodmap: 'map', scan: 'scan', scanner: 'scan' };
function tabFromUrl() {
  const fromHash = TAB_ALIASES[decodeURIComponent(location.hash.slice(1)).toLowerCase()];
  const fromQuery = TAB_ALIASES[(new URLSearchParams(location.search).get('tab') || '').toLowerCase()];
  return fromHash || fromQuery || 'calc';
}
const TAB_TITLES = { calc: 'PFC calculator', map: 'Food map', scan: 'Food barcode scanner' };
const TAB_SUBTITLES = {
  calc: 'Determines protein, fat, and carb percentages',
  map: 'See protein, fat, and carbs of food items',
  scan: 'Scan a food barcode to get protein, fat, and carb',
};
// some file viewers (e.g. previews inside other apps) block changing the URL; never let that stop the page
function setUrlTab(name, push) {
  try { if (location.hash !== '#' + name) history[push ? 'pushState' : 'replaceState'](null, '', '#' + name); } catch (_) {}
}
function showTab(name, addToHistory = false) {
  $('pageTitle').textContent = TAB_TITLES[name];
  $('pageSubtitle').textContent = TAB_SUBTITLES[name];
  document.title = TAB_TITLES[name];
  TABS.forEach(t => {
    $('tab-' + t).classList.toggle('hidden', t !== name);
    $('tabbtn-' + t).setAttribute('aria-selected', t === name);
  });
  if (name === 'map') ensureMap();
  if (name !== 'scan') stopCamera();
  hideTooltip();
  setUrlTab(name, addToHistory);
}
// clicking a tab adds a history entry, so the Back button returns to the previous tab
TABS.forEach(t => $('tabbtn-' + t).addEventListener('click', () => {
  if (!$('tab-' + t).classList.contains('hidden')) return;
  showTab(t, true);
  window.scrollTo(0, 0);
}));
// Back/Forward, or editing the #tab in the address bar
window.addEventListener('popstate', () => showTab(tabFromUrl()));
window.addEventListener('hashchange', () => showTab(tabFromUrl()));

// =====================================================================
// Calculator
// =====================================================================
const calc = {
  fat: $('fat'), carbs: $('carbs'), fiber: $('fiber'), protein: $('protein'),
  name: $('foodName'), vendor: $('foodVendor'), category: $('foodCategory'), basis: $('foodBasis'), serving: $('servingGrams'),
  save: $('saveButton'),
};
let isNetCarbs = false;
CATEGORIES.forEach(c => calc.category.add(new Option(c, c)));

function updateCalc() {
  const m = macroSplit(num(calc.protein.value), num(calc.fat.value), num(calc.carbs.value), num(calc.fiber.value), isNetCarbs);
  const donutSize = window.matchMedia('(max-width: 600px)').matches ? 124 : 176;   // smaller beside the legend on phones
  drawDonut($('piechart'), [m.proteinPercent, m.fatPercent, m.carbsPercent], [MACRO.protein, MACRO.fat, MACRO.carbs], isNetCarbs ? 'NET CARBS' : 'CARBS', donutSize);
  const carbLabel = isNetCarbs ? 'Net carbs' : 'Carbs';
  $('legend').innerHTML = [['protein', 'Protein', m.proteinPercent], ['fat', 'Fat', m.fatPercent], ['carbs', carbLabel, m.carbsPercent]]
    .map(([k, l, v]) => `<div class="legend-item"><span class="swatch ${k}"></span><span class="legend-label">${l}</span><span class="legend-value">${v.toFixed(1)}%</span></div>`).join('');
  $('kcal').textContent = m.kcal ? `${Math.round(m.kcal)} kcal ${calc.basis.value === '100g' ? 'per 100 g' : 'per serving'}` : '';
  renderStatus(m.carbsPercent, m.kcal);
}
function renderStatus(carbsPercent, kcal) {
  const bar = $('statusBar'), text = $('statusText');
  bar.classList.remove('good', 'warn', 'bad');
  if (kcal === 0) { bar.classList.add('good'); text.innerHTML = '<b>Enter amounts to check the guideline</b>'; return; }
  const [z, html] = statusHtml(carbsPercent);
  bar.classList.add(z); text.innerHTML = html;
}
function updateSaveState() {
  calc.save.disabled = calc.name.value.trim() === '';
  calc.save.textContent = store.user ? 'Save' : 'Sign in to save';
}

[calc.fat, calc.carbs, calc.fiber, calc.protein].forEach(inp => {
  // select the whole value on tap, so typing replaces the 0 instead of appending to it (iPhone-friendly)
  inp.addEventListener('focus', () => setTimeout(() => { try { inp.select(); } catch (_) {} }, 0));
  inp.addEventListener('input', updateCalc);
  inp.addEventListener('change', () => { inp.value = num(inp.value); updateCalc(); });
});
calc.basis.addEventListener('change', updateCalc);
calc.name.addEventListener('input', updateSaveState);
calc.name.addEventListener('keydown', e => { if (e.key === 'Enter' && !calc.save.disabled) calc.save.click(); });
$('toggleButton').addEventListener('click', function () {
  isNetCarbs = !isNetCarbs;
  this.textContent = isNetCarbs ? 'Show total carbs' : 'Show net carbs';
  updateCalc();
});

calc.save.addEventListener('click', async () => {
  const name = calc.name.value.trim();
  if (!name) return;
  try { if (!await requireUser()) return; } catch (err) { toast($('calcToast'), err.message, true, 0); return; }
  let p = num(calc.protein.value), f = num(calc.fat.value), c = num(calc.carbs.value), fbr = num(calc.fiber.value);
  if (fbr > c) { toast($('calcToast'), 'Fiber can’t be more than total carbs.', true); return; }
  const sg = num(calc.serving.value);
  const pw = sg > 0 ? sg : null;
  if (calc.basis.value === 'serving' && pw) {        // convert to per-100 g, like the USDA rows
    const k = 100 / pw; p *= k; f *= k; c *= k; fbr *= k;
  }
  const food = {
    name, category: calc.category.value,
    ...(calc.vendor.value.trim() ? { vendor: calc.vendor.value.trim() } : {}),
    portion: calc.basis.value === 'serving' ? '1 serving' : (pw ? '1 serving' : '100 g'),
    pw, p: +p.toFixed(4), f: +f.toFixed(4), c: +c.toFixed(4), fbr: +fbr.toFixed(4), g: 0,
    // entered per serving with no weight: values are per serving, pw unknown
    servingOnly: calc.basis.value === 'serving' && !pw,
    source: calc.source || 'manual',
    ...(calc.barcode ? { barcode: calc.barcode } : {}),
    createdAt: new Date().toISOString(),
  };
  calc.save.disabled = true;
  try {
    if (!mapReady) await ensureFoodsLoaded();
    const id = await saveFood(food);
    if (id) { toast($('calcToast'), `Saved “${name}” to Firebase.`); onFoodsChanged(); }
  } catch (err) {
    console.error(err); toast($('calcToast'), `Save failed: ${err.message}`, true, 0);
  } finally { updateSaveState(); }
});
// typing in the calculator by hand clears scan provenance
[calc.name].forEach(i => i.addEventListener('input', () => { calc.source = null; calc.barcode = null; }));

updateCalc();
updateSaveState();

// =====================================================================
// Food map  (ported from food.html; data now comes from Firebase)
// =====================================================================
let foods = [];              // what the map and table show: baseFoods + search results (+ one restaurant in "Fast food")
let baseFoods = [];          // the regular food list
let extraFoods = [];         // foods added from the online search
let ffFoods = [];            // the chosen restaurant's menu
let restaurants = [];        // [{id, name, count}]
const ffCache = {};
const RESTAURANT_KEY = 'pfc_restaurant';
let restaurantId = (() => { try { return localStorage.getItem(RESTAURANT_KEY); } catch (_) { return null; } })();
// ---------- Full USDA list (about 8,300 foods; window.USDA_FOODS in foods.js) ----------
// Settings > Food list: "common" shows the built-in list only, "all" adds the full USDA list to the map and table.
// Either way the table's search looks through the full list.
const FOODLIST_KEY = 'pfc_foodlist';
let foodList = (() => { try { return localStorage.getItem(FOODLIST_KEY) === 'all' ? 'all' : 'common'; } catch (_) { return 'common'; } })();
let usdaFoods = null;
function loadUSDA() {
  if (window.USDA_FOODS) return Promise.resolve(window.USDA_FOODS);
  if (foodApi.on) return foodApi.usda();
  return loadFoodsJs().then(() => window.USDA_FOODS || []);
}
// online version: foods.js (USDA list, Open Food Facts products) sits next to this page and is loaded when first needed
let foodsJsLoading = null;
function loadFoodsJs() {
  if (window.USDA_FOODS || window.OFF_FOODS) return Promise.resolve();
  if (!foodsJsLoading) foodsJsLoading = new Promise((resolve, reject) => {
    const sc = document.createElement('script');
    sc.src = 'foods.js';
    sc.onload = () => resolve();
    sc.onerror = () => { foodsJsLoading = null; reject(new Error('foods.js could not be loaded')); };
    document.head.appendChild(sc);
  });
  return foodsJsLoading;
}
let offFoods = null;
async function ensureOFF() {
  if (!offFoods) { await loadFoodsJs(); offFoods = (window.OFF_FOODS || []).map(r => ({ ...r, hay: (r.n + ' ' + (r.b || '')).toLowerCase() })); }
  return offFoods;
}
async function ensureUSDA() {
  if (!usdaFoods) {
    const raw = await loadUSDA();
    await loadOverrides();
    usdaFoods = raw.map(r => enrich({ name: r.n, category: catOf('usda:' + r.id, r.k), origCategory: r.k, okey: 'usda:' + r.id,
      portion: r.w ? r.s : '100 g', pw: r.w || null, p: r.p, f: r.f, c: r.c,
      fbr: r.fb || 0, g: 0, servingOnly: false, source: 'USDA FoodData Central', usdaId: r.id }));
  }
  return usdaFoods;
}
function setFoods() {
  foods = baseFoods.concat(foodList === 'all' && usdaFoods ? usdaFoods : [], extraFoods, showCategory === 'Fast food' ? ffFoods : []);
}
let foodsLoaded = null;
let mapReady = false;
let showPerServing = true, showNetCarbs = true, showShapeMap = 'triangle';
let highlightFood = null, showCategory = 'Show all';
let scrollToPicked = false;   // set when a circle is clicked, so the table scrolls to its row
let sortState = { col: 0, asc: true };
const lo_opacity = 0.05, mid_opacity = 0.2;
const width = 700, height = 600;
const R = 200 / Math.sqrt(6);
const ax1 = 0, ay1 = 2 / Math.sqrt(6) * 100, ax2 = 1 / Math.sqrt(2) * 100, ay2 = -1 / Math.sqrt(6) * 100;

function circCoords(cPct, pPct) {
  let ang = cPct === 0 ? 60 : Math.atan2(Math.sqrt(1 - (cPct / 100) ** 2), cPct / 100) * 180 / Math.PI;
  ang = cPct === 100 ? 0 : ang * (2 * (pPct / (100 - cPct)) - 1);
  return [Math.sin(ang * Math.PI / 180) * R, -Math.cos(ang * Math.PI / 180) * R + 2 * cPct / 100 * R];
}
function enrich(d) {
  ['p', 'f', 'c', 'fbr', 'g'].forEach(k => d[k] = num(d[k]));
  d.pwKnown = d.pw != null && num(d.pw) > 0 && !d.servingOnly;
  d.pw = d.pwKnown ? num(d.pw) : 100;        // unknown weight: treat stored values as one serving
  d.nc = Math.max(d.c - d.fbr, 0);
  const s = d.pw / 100;
  d.p_serving = d.p * s; d.f_serving = d.f * s; d.c_serving = d.c * s; d.nc_serving = d.nc * s; d.g_serving = d.g * s;
  const pk = d.p * 4, fk = d.f * 9, ck = d.c * 4, nck = d.nc * 4;
  const tot = pk + fk + ck, totn = pk + fk + nck;
  [d.p_percent, d.f_percent, d.c_percent] = tot === 0 ? [100 / 3, 100 / 3, 100 / 3] : [pk / tot * 100, fk / tot * 100, ck / tot * 100];
  [d.p_netpercent, d.f_netpercent, d.c_netpercent] = totn === 0 ? [100 / 3, 100 / 3, 100 / 3] : [pk / totn * 100, fk / totn * 100, nck / totn * 100];
  d.color = (CATEGORY_COLORS[d.category] || ['#000'])[0];
  d.x = (d.p_percent - d.f_percent) / Math.sqrt(2);
  d.y = (-d.p_percent - d.f_percent + 2 * d.c_percent) / Math.sqrt(6);
  d.x_net = (d.p_netpercent - d.f_netpercent) / Math.sqrt(2);
  d.y_net = (-d.p_netpercent - d.f_netpercent + 2 * d.c_netpercent) / Math.sqrt(6);
  d.sqr_x = d.c_percent >= 99.9999 ? 0 : d.x * 100 / (100 - d.c_percent); d.sqr_y = d.y;
  d.sqr_x_net = d.c_netpercent >= 99.9999 ? 0 : d.x_net * 100 / (100 - d.c_netpercent); d.sqr_y_net = d.y_net;
  [d.circ_x, d.circ_y] = circCoords(d.c_percent, d.p_percent);
  [d.circ_x_net, d.circ_y_net] = circCoords(d.c_netpercent, d.p_netpercent);
  d.size = tot; d.size_net = totn;
  d.size_serving = tot * s; d.size_serving_net = totn * s;
  d.opacity = 1;
  return d;
}
function ensureFoodsLoaded() {
  if (!foodsLoaded) {
    foodsLoaded = loadFoods().then(rows => {
      baseFoods = rows.map(r => enrich({ ...r, okey: 'food:' + r.id, origCategory: r.category, category: catOf('food:' + r.id, r.category) }));
      setFoods(); return foods;
    });
    foodsLoaded.catch(() => { foodsLoaded = null; });
  }
  return foodsLoaded;
}
async function ensureMap(force = false) {
  if (force) { foodsLoaded = null; mapReady = false; }
  if (mapReady) return;
  $('table-container').innerHTML = '<div class="empty">Loading foods from Firebase…</div>';
  try {
    await ensureFoodsLoaded();
  } catch (err) {
    $('table-container').innerHTML = `<div class="empty">Couldn’t load foods: ${esc(err.message)}</div>`;
    return;
  }
  if (foodList === 'all') { try { await ensureUSDA(); setFoods(); } catch (e) { console.warn(e); } }
  try { restaurants = (await fastFoodSource.list()).slice().sort((a, b) => a.name.localeCompare(b.name)); } catch (e) { restaurants = []; console.warn(e); }
  mapReady = true;
  if (showCategory === 'Fast food') { await selectCategory('Fast food'); return; }
  renderCategoryButtons();
  updateOpacity();
  updateGraphics();
}
$('reloadFoods').addEventListener('click', () => { highlightFood = null; ensureMap(true); });

const svg = d3.select('#chart').append('svg').attr('viewBox', `0 0 ${width} ${height}`);
function setLabels() {
  $('toggle_shapemap').textContent = { triangle: 'Triangle map', circle: 'Circle map', square: 'Square map' }[showShapeMap];
  $('toggle_perserving').textContent = showPerServing ? 'Amount per serving' : 'Amount per 100g';
  $('toggle_netcarbs').textContent = showNetCarbs ? 'Net carbs' : 'Total carbs';
}
$('toggle_shapemap').addEventListener('click', () => {
  showShapeMap = { triangle: 'circle', circle: 'square', square: 'triangle' }[showShapeMap]; setLabels(); updateGraphics();
});
$('toggle_perserving').addEventListener('click', () => { showPerServing = !showPerServing; setLabels(); updateGraphics(); });
$('toggle_netcarbs').addEventListener('click', () => { showNetCarbs = !showNetCarbs; setLabels(); updateGraphics(); });
setLabels();

// one restaurant's menu row -> a food like the others (values per 100 g when the weight is known, else per serving)
function fastFoodRow(it, restaurantName) {
  const w = +it.w > 0 ? +it.w : null, k = w ? 100 / w : 1;
  return { name: it.n, category: 'Fast food', portion: it.s || '1 serving', pw: w, p: num(it.p) * k, f: num(it.f) * k, c: num(it.c) * k,
    fbr: Math.min(num(it.fb), num(it.c)) * k, g: 0, servingOnly: !w, source: restaurantName, vendor: restaurantName, section: it.k || '', note: it.note || '' };
}
async function loadRestaurant(id) {
  if (!ffCache[id]) {
    const r = restaurants.find(x => x.id === id);
    ffCache[id] = (await fastFoodSource.items(id)).map(it => enrich(fastFoodRow(it, r ? r.name : id)));
  }
  ffFoods = ffCache[id];
}
async function selectCategory(cat) {
  showCategory = cat; highlightFood = null; hideTooltip();
  if (cat === 'Fast food' && restaurants.length) {
    if (!restaurants.some(r => r.id === restaurantId)) restaurantId = (restaurants.find(r => r.id === 'mcdonalds') || restaurants[0]).id;
    renderCategoryButtons(true);
    try { await loadRestaurant(restaurantId); } catch (e) { ffFoods = []; console.error(e); }
  }
  setFoods(); renderCategoryButtons(); updateOpacity(); updateGraphics();
}
// Mixed dishes are drawn as a little color wheel (a mix of everything), on the buttons and on the map
const WHEEL = ['#e5484d', '#ff9f0a', '#f5cc2a', '#34c759', '#4c8df6', '#8e5bd6'];
const COLOR_WHEEL_CSS = `conic-gradient(${WHEEL.join(', ')}, ${WHEEL[0]})`;
const fillOf = d => d.category === 'Mixed dishes' ? 'url(#mixedWheel)' : d.color;
function addWheelPattern() {
  const pat = svg.append('defs').append('pattern').attr('id', 'mixedWheel')
    .attr('patternUnits', 'objectBoundingBox').attr('patternContentUnits', 'objectBoundingBox').attr('width', 1).attr('height', 1);
  WHEEL.forEach((c, i) => {
    const a0 = (i / WHEEL.length) * 2 * Math.PI - Math.PI / 2, a1 = ((i + 1) / WHEEL.length) * 2 * Math.PI - Math.PI / 2;
    pat.append('path').attr('fill', c)
      .attr('d', `M0.5,0.5 L${0.5 + 0.5 * Math.cos(a0)},${0.5 + 0.5 * Math.sin(a0)} A0.5,0.5 0 0 1 ${0.5 + 0.5 * Math.cos(a1)},${0.5 + 0.5 * Math.sin(a1)} Z`);
  });
}
function renderCategoryButtons(loading = false) {
  const box = $('category-container');
  const counts = d3.rollup(foods, v => v.length, d => d.category);
  const cats = CATEGORIES.filter(c => counts.get(c) || c === showCategory);
  if (restaurants.length) cats.push('Fast food');
  if (counts.get('Search results') || showCategory === 'Search results') cats.push('Search results');
  const ffTotal = d3.sum(restaurants, r => r.count || 0);
  box.innerHTML = '';
  [['Show all', 'transparent'], ...cats.map(c => [c, c === 'Mixed dishes' ? COLOR_WHEEL_CSS : CATEGORY_COLORS[c][0]])].forEach(([cat, bg]) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'category-button' + (cat === showCategory ? ' checked' : '');
    b.dataset.cat = cat;
    const n = cat === 'Show all' ? foods.length - (showCategory === 'Fast food' ? ffFoods.length : 0) : cat === 'Fast food' ? ffTotal : (counts.get(cat) || 0);
    b.innerHTML = `<span class="cat-dot${cat === 'Show all' ? ' all' : ''}" style="background:${bg}"></span><span class="cat-name">${esc(cat)}</span><span class="n">${n}</span>`;
    b.addEventListener('click', () => selectCategory(showCategory === cat ? 'Show all' : cat));
    box.appendChild(b);
  });
  if (showCategory === 'Fast food' && restaurants.length) {
    const wrap = document.createElement('label');
    wrap.className = 'ff-pick';
    wrap.innerHTML = `<span>Restaurant</span><select id="restaurantPick" aria-label="Restaurant">${restaurants.map(r =>
      `<option value="${esc(r.id)}"${r.id === restaurantId ? ' selected' : ''}>${esc(r.name)} (${r.count || 0})</option>`).join('')}</select>` +
      (loading ? '<em>Loading…</em>' : '');
    wrap.querySelector('select').addEventListener('change', e => {
      restaurantId = e.target.value;
      try { localStorage.setItem(RESTAURANT_KEY, restaurantId); } catch (_) {}
      selectCategory('Fast food');
    });
    box.appendChild(wrap);
  }
}
function updateOpacity() {
  foods.forEach(d => {
    const inCat = showCategory === 'Show all' || d.category === showCategory;
    if (highlightFood == null) d.opacity = inCat ? 1 : lo_opacity;
    else d.opacity = d.name === highlightFood ? 1 : (inCat && showCategory !== 'Show all' ? mid_opacity : lo_opacity);
  });
}
function pos(d) {
  const k = showNetCarbs ? '_net' : '';
  if (showShapeMap === 'triangle') return [d['x' + k], d['y' + k]];
  if (showShapeMap === 'circle') return [d['circ_x' + k], d['circ_y' + k]];
  return [d['sqr_x' + k], d['sqr_y' + k]];
}
function sizeOf(d) { return showNetCarbs ? (showPerServing ? d.size_serving_net : d.size_net) : (showPerServing ? d.size_serving : d.size); }

function updateGraphics() { updateBubbleChart(); updateTable(); }

function updateBubbleChart() {
  const xDom = showShapeMap === 'circle' ? [-R, R] : [-ax2, ax2];
  const yDom = showShapeMap === 'circle' ? [-R, R] : [ay2, ay1];
  // circle and triangle use the same scale across and up, so the circle is round and the triangle equilateral;
  // the drawing is 500 wide and the picture's height follows the shape (the square map fills a 500 x 500 box)
  const plotW = width - 200, xSpan = xDom[1] - xDom[0], ySpan = yDom[1] - yDom[0];
  const plotH = showShapeMap === 'square' ? 500 : Math.round(plotW * ySpan / xSpan);
  const viewH = plotH + 100;
  svg.attr('viewBox', `0 0 ${width} ${viewH}`);
  const xScale = d3.scaleLinear().domain(xDom).range([100, width - 100]);
  const yScale = d3.scaleLinear().domain(yDom).range([viewH - 50, 50]);
  // on a phone the 700-wide chart is drawn at ~350px, so enlarge labels and the smallest bubbles to stay readable/tappable
  const shrink = Math.min(1.9, Math.max(1, width / ($('chart').clientWidth || width)));
  const radiusScale = d3.scaleSqrt().domain([0, d3.max(foods, sizeOf) || 1]).range([2 * Math.min(shrink, 1.6), 20]);
  const line = d3.line().x(d => xScale(d.x)).y(d => yScale(d.y));
  svg.selectAll('*').remove();
  addWheelPattern();

  let boundary;
  if (showShapeMap === 'triangle') boundary = [{ x: ax1, y: ay1 }, { x: ax2, y: ay2 }, { x: -ax2, y: ay2 }, { x: ax1, y: ay1 }];
  else if (showShapeMap === 'circle') boundary = d3.range(101).map(i => ({ x: R * Math.cos(i / 50 * Math.PI), y: R * Math.sin(i / 50 * Math.PI) }));
  else boundary = [{ x: ax2, y: ay1 }, { x: ax2, y: ay2 }, { x: -ax2, y: ay2 }, { x: -ax2, y: ay1 }, { x: ax2, y: ay1 }];
  // points along the line where carbs are tc % of calories (from all-fat to all-protein)
  const n = showShapeMap === 'circle' ? 50 : 1;
  const contour = tc => d3.range(n + 1).map(i => {
    const tp = (i / n) * (100 - tc), tf = (1 - i / n) * (100 - tc);
    if (showShapeMap === 'triangle') return { x: (tp - tf) / Math.sqrt(2), y: (-tp - tf + 2 * tc) / Math.sqrt(6) };
    if (showShapeMap === 'circle') { const [x, y] = circCoords(tc, tp); return { x, y }; }
    return { x: (tc >= 100 ? 0 : (tp - tf) / Math.sqrt(2) * 100 / (100 - tc)), y: (-tp - tf + 2 * tc) / Math.sqrt(6) };
  });
  const sqContour = tc => [{ x: -ax2, y: (3 * tc - 100) / Math.sqrt(6) }, { x: ax2, y: (3 * tc - 100) / Math.sqrt(6) }];
  const band = showShapeMap === 'square' ? sqContour : contour;
  // shaded zones: green up to the guideline, yellow for the next 10 points, red above that
  const G = CARB_GUIDELINE_OF();
  if (showShapeMap === 'circle') {
    // Circle: paint red over the whole circle, then yellow and green over the parts below each carb line.
    // "Below carb line c" = the curved line itself plus the circle's edge underneath it, so zones reach the edge.
    const below = c => {
      const a = Math.asin(Math.min(c, 100) / 100), sweep = Math.PI + 2 * a;
      const arc = d3.range(61).map(i => { const t = a - sweep * i / 60; return { x: R * Math.cos(t), y: R * Math.sin(t) }; });
      return [...contour(c), ...arc];
    };
    [[boundary, 'bad'], [below(G + 10), 'warn'], [below(G), 'good']].forEach(([poly, z]) => {
      svg.append('path').datum([...poly, poly[0]]).attr('d', line).attr('fill', ZONE_FILL[z]).attr('stroke', 'none');
    });
  } else {
    [[0, G, 'good'], [G, G + 10, 'warn'], [G + 10, 100, 'bad']].forEach(([c1, c2, z]) => {
      const poly = [...band(c1), ...band(c2).reverse()];
      svg.append('path').datum([...poly, poly[0]]).attr('d', line).attr('fill', ZONE_FILL[z]).attr('stroke', 'none');
    });
  }
  svg.append('path').datum(boundary).attr('d', line).attr('stroke', '#d1d1d6').attr('stroke-width', 1.5).attr('fill', 'none');

  // faint lines every 10% inside the zones (none on the zone edges: the shading shows those)
  for (let j = 1; j <= 9; j++) {
    const tc = j * 10;
    if (tc === G || tc === G + 10) continue;
    svg.append('path').datum(band(tc)).attr('d', line).attr('stroke', colorScale(tc)).attr('stroke-width', 0.8)
      .attr('stroke-dasharray', '2,3').attr('fill', 'none').attr('opacity', .45);
  }
  $('mapLegend').innerHTML = `<span><i style="background:${ZONE_FILL.good};box-shadow:inset 0 0 0 1px ${ZONE.good}"></i>≤${G}% carbs</span>`
    + `<span><i style="background:${ZONE_FILL.warn};box-shadow:inset 0 0 0 1px ${ZONE.warn}"></i>${G}–${G + 10}%</span>`
    + `<span><i style="background:${ZONE_FILL.bad};box-shadow:inset 0 0 0 1px ${ZONE.bad}"></i>&gt;${G + 10}%</span>`;

  svg.selectAll('text.vertex').data([
    { x: ax1, y: ay1, t: showNetCarbs ? 'Net carbs' : 'Carbs', a: 'middle', dx: '0', dy: '-0.8em' },
    { x: ax2, y: ay2, t: 'Protein', a: shrink > 1.3 ? 'end' : 'start', dx: shrink > 1.3 ? '0' : '0.5em', dy: '1.5em' },
    { x: -ax2, y: ay2, t: 'Fat', a: shrink > 1.3 ? 'start' : 'end', dx: shrink > 1.3 ? '0' : '-0.5em', dy: '1.5em' },
  ]).enter().append('text').attr('class', 'vertex')
    .attr('x', d => xScale(d.x)).attr('y', d => yScale(d.y)).attr('dx', d => d.dx).attr('dy', d => d.dy)
    .attr('text-anchor', d => d.a).attr('fill', '#3a3a3c')
    .style('font', `600 ${Math.round(14 * shrink)}px Inter, sans-serif`).text(d => d.t);

  // draw faded first so highlighted bubbles sit on top
  const ordered = [...foods].sort((a, b) => a.opacity - b.opacity || sizeOf(b) - sizeOf(a));
  svg.selectAll('circle.food').data(ordered).enter().append('circle').attr('class', 'food')
    .attr('cx', d => xScale(pos(d)[0])).attr('cy', d => yScale(pos(d)[1]))
    .attr('r', d => radiusScale(sizeOf(d)))
    .attr('opacity', d => d.opacity).attr('fill', fillOf)
    .attr('stroke', d => d.opacity === 1 ? 'rgba(0,0,0,0.35)' : 'none').attr('stroke-width', 0.8)
    .style('cursor', d => d.opacity >= mid_opacity ? 'pointer' : 'default')
    .on('mouseover mousemove', (e, d) => { if (d.opacity === 1) showTooltip(e, d); })
    .on('mouseout', hideTooltip)
    .on('click', (e, d) => { e.stopPropagation(); if (d.opacity >= mid_opacity) pickFood(e, d); });

  svg.on('click', () => { highlightFood = null; hideTooltip(); updateOpacity(); updateGraphics(); });
  const visible = foods.filter(d => d.opacity !== lo_opacity).length;
  $('mapCount').textContent = `${visible} of ${foods.length} foods`;
}

function cellVals(d) {
  return [
    d.name,
    showPerServing ? d.p_serving : d.p,
    showPerServing ? d.f_serving : d.f,
    showPerServing ? (showNetCarbs ? d.nc_serving : d.c_serving) : (showNetCarbs ? d.nc : d.c),
    showNetCarbs ? d.c_netpercent : d.c_percent,
  ];
}
// admin only: a small "Category" link on each row that has a stable key
function recatBtn(okey, name, cat) {
  if (!okey || !isAdmin(store.user)) return '';
  const changed = catOverrides[okey] ? ' changed' : '';
  return `<button class="recat${changed}" type="button" data-okey="${esc(okey)}" data-name="${esc(name)}" title="Change category (admin)">${esc(cat)} ▾</button>`;
}
// every loaded copy of a food (map, table, search results) gets the new category
function applyCategory(okey, cat) {
  const all = [...baseFoods, ...(usdaFoods || []), ...extraFoods];
  for (const d of all) if (d.okey === okey) { d.category = cat || d.origCategory; d.color = (CATEGORY_COLORS[d.category] || ['#000'])[0]; }
  for (const d of onlineFoodCache.values()) if (d.result.okey === okey) {
    const x = d.result; x.category = cat || x.origCategory;
    if (x.source === 'USDA FoodData Central' || x.source === 'Open Food Facts') x.srcLabel = x.source === 'USDA FoodData Central' ? `USDA · ${x.category}` : `Open Food Facts · ${x.category}`;
  }
}
let recatKey = null;
function openRecat(okey, name) {
  recatKey = okey;
  const cur = catOverrides[okey] && catOverrides[okey].k;
  const any = [...baseFoods, ...(usdaFoods || []), ...extraFoods].find(d => d.okey === okey) || [...onlineFoodCache.values()].map(d => d.result).find(x => x.okey === okey);
  const orig = any ? any.origCategory : '';
  $('recatTitle').textContent = shownName(name, '') || name;
  $('recatNote').textContent = cur ? `Changed by ${catOverrides[okey].by || 'an admin'} (original: ${orig || 'unknown'}).` : `Original category: ${orig || 'unknown'}.`;
  $('recatOptions').innerHTML = CATEGORIES.map(c => `<label class="option"><input type="radio" name="recat" value="${esc(c)}"${(cur || orig) === c ? ' checked' : ''}>
    <span class="check"></span><span class="option-text"><b>${esc(c)}</b>${c === orig ? ' <span class="recat-orig">original</span>' : ''}</span></label>`).join('');
  $('recatReset').disabled = !cur;
  hideTooltip();
  $('recatSheet').classList.remove('hidden');
}
async function saveRecat(cat) {
  const okey = recatKey, user = store.user;
  if (!okey || !isAdmin(user)) return;
  const any = [...baseFoods, ...(usdaFoods || []), ...extraFoods].find(d => d.okey === okey) || [...onlineFoodCache.values()].map(d => d.result).find(x => x.okey === okey);
  const orig = any ? any.origCategory : null;
  try {
    if (!cat || cat === orig) {
      await store.fs.updateDoc(overridesRef(), new store.fs.FieldPath('map', okey), store.fs.deleteField());
      delete catOverrides[okey];
    } else {
      const entry = { k: cat, by: userName(user), uid: user.uid, at: store.fs.serverTimestamp() };
      await store.fs.setDoc(overridesRef(), { map: { [okey]: entry } }, { merge: true });
      catOverrides[okey] = { ...entry, at: new Date().toISOString() };
    }
    applyCategory(okey, catOverrides[okey] && catOverrides[okey].k);
    $('recatSheet').classList.add('hidden');
    if (mapReady) { renderCategoryButtons(); updateOpacity(); updateGraphics(); }
  } catch (err) { console.error(err); alert('Could not change the category: ' + err.message); }
}
$('recatOptions').addEventListener('change', e => { if (e.target.name === 'recat') saveRecat(e.target.value); });
$('recatReset').addEventListener('click', () => saveRecat(null));
$('recatDone').addEventListener('click', () => $('recatSheet').classList.add('hidden'));
$('recatSheet').addEventListener('click', e => { if (e.target === $('recatSheet')) $('recatSheet').classList.add('hidden'); });
// Cloudflare search results for the table's search text (null while they load; the table redraws when they arrive)
let apiSearch = { q: null, rows: null };
function apiRowsFor(q) {
  if (apiSearch.q === q) return apiSearch.rows;
  apiSearch = { q, rows: null };
  foodApi.search(q).then(rows => { if (apiSearch.q === q) { apiSearch.rows = rows; if (mapReady) updateTable(); } },
    err => { dbg({ source: 'Food data', error: err.message }); if (apiSearch.q === q) apiSearch.rows = []; });
  return null;
}
function updateTable() {
  const container = $('table-container');
  if (!foods.length) { container.innerHTML = '<div class="empty">No foods in Firebase yet — run save-foods-to-firebase.js or save one from the Calculator.</div>'; return; }
  // On phones: short two-line headers and 1 decimal, so all five columns fit the screen without scrolling sideways
  const narrow = window.matchMedia('(max-width: 600px)').matches;
  const carbWord = showNetCarbs ? 'Net carbs' : 'Carbs';
  const cols = narrow
    ? ['Food', 'Protein<small>g</small>', 'Fat<small>g</small>', `${showNetCarbs ? 'Net carb' : 'Carbs'}<small>g</small>`, `${showNetCarbs ? 'Net carb' : 'Carbs'}<small>%</small>`]
    : ['Food', 'Protein (g)', 'Fat (g)', `${carbWord} (g)`, `${carbWord} (%)`];
  const dp = narrow ? 1 : 2;
  const qRaw = $('filterName').value.trim();
  const filter = qRaw.toLowerCase();
  // the food picked on the map always gets a row, even when the search text doesn't match it
  let rows = foods.filter(d => d.opacity !== lo_opacity && (!filter || d.name.toLowerCase().includes(filter) || d.name === highlightFood));
  rows.sort((a, b) => {
    const va = cellVals(a)[sortState.col], vb = cellVals(b)[sortState.col];
    const cmp = typeof va === 'string' ? va.localeCompare(vb) : va - vb;
    return sortState.asc ? cmp : -cmp;
  });
  // "Basic foods" mode: a search also shows matches from the full USDA list (loaded the first time it's needed)
  // with Cloudflare (FOOD_API_URL): one lookup finds USDA, Open Food Facts and restaurant foods
  const apiRows = foodApi.on && filter.length >= 3 ? apiRowsFor(filter) : null;
  const usdaOf = r => onlineFood({ id: 'usda:' + r.id, okey: 'usda:' + r.id, origCategory: r.k, name: r.n, vendor: brandInName(r.n), source: 'USDA FoodData Central', category: catOf('usda:' + r.id, r.k),
    url: `https://fdc.nal.usda.gov/food-search?query=${encodeURIComponent(r.n)}`, sq: r.w || null, portion: r.w ? r.s : '100 g',
    per100: { p: r.p, f: r.f, c: r.c, fbr: Math.min(r.fb || 0, r.c) } });
  const offOf = r => onlineFood({ id: 'off:' + r.id, okey: 'off:' + r.id, origCategory: r.k, name: r.n, vendor: r.b || '', source: 'Open Food Facts', category: catOf('off:' + r.id, r.k), code: r.id,
    url: `https://world.openfoodfacts.org/product/${encodeURIComponent(r.id)}`, sq: r.w || null,
    per100: { p: r.p, f: r.f, c: r.c, fbr: r.fb || 0 } });
  let usdaRows = [];
  if (foodApi.on) {
    if (foodList === 'common' && apiRows) {
      const have = new Set(rows.map(d => d.name.toLowerCase()));
      usdaRows = apiRows.filter(r => r.t === 'u' && !have.has(r.n.toLowerCase())).slice(0, 80).map(usdaOf);
    }
  } else if (foodList === 'common' && filter.length >= 2) {
    if (usdaFoods) {
      const words = filter.split(/\s+/).filter(Boolean), have = new Set(rows.map(d => d.name.toLowerCase()));
      usdaRows = usdaFoods.filter(d => words.every(w => d.name.toLowerCase().includes(w)) && !have.has(d.name.toLowerCase()))
        .slice(0, 80).map(d => onlineFood({ id: 'usda:' + d.usdaId, okey: d.okey, origCategory: d.origCategory, name: d.name, vendor: brandInName(d.name), source: 'USDA FoodData Central', category: d.category,
          url: `https://fdc.nal.usda.gov/food-search?query=${encodeURIComponent(d.name)}`, sq: d.pwKnown ? d.pw : null, portion: d.portion,
          per100: { p: d.p, f: d.f, c: d.c, fbr: d.fbr } }));
    } else ensureUSDA().then(() => { if (mapReady) updateTable(); }, err => console.warn(err));
  }
  // packaged foods from Open Food Facts (window.OFF_FOODS in foods.js, made by update-foods.mjs --off)
  let offRows = [];
  if (foodApi.on) {
    if (apiRows) offRows = apiRows.filter(r => r.t === 'o').slice(0, 80).map(offOf);
  } else if (filter.length >= 2) {
    if (offFoods) {
      const words = filter.split(/\s+/).filter(Boolean);
      offRows = offFoods.filter(r => words.every(w => r.hay.includes(w))).slice(0, 80).map(offOf);
    } else ensureOFF().then(() => { if (mapReady && offFoods.length) updateTable(); }, err => console.warn(err));
  }
  renderOnline(qRaw, rows.length + usdaRows.length + offRows.length);   // offers / starts the online search, shows its status below the table
  const sortRows = list => list.sort((a, b) => {
    const va = cellVals(a)[sortState.col], vb = cellVals(b)[sortState.col];
    const cmp = typeof va === 'string' ? va.localeCompare(vb) : va - vb;
    return sortState.asc ? cmp : -cmp;
  });
  // online results go in the same table, under the list's own matches (skipping ones already put on the map)
  const onRows = online.status === 'done' && online.query === qRaw
    ? sortRows(online.groups.flatMap(g => g.items || []).map(onlineFood)) : [];
  // a result already put on the map is listed once, as an online row
  if (onRows.length) { const ids = new Set(onRows.map(d => d.result.id)); rows = rows.filter(d => !d.resultId || !ids.has(d.resultId)); }
  const selPicked = highlightFood != null && foods.find(d => d.name === highlightFood), selResult = selPicked && selPicked.resultId;
  const head = cols.map((c, i) => `<th data-col="${i}">${c}<span class="arrow">${sortState.col === i ? (sortState.asc ? '▲' : '▼') : ''}</span></th>`).join('');
  // long lists: draw the first rows only (drawing thousands of rows is slow on phones); searching narrows the list
  const ROW_CAP = 400, total = rows.length;
  if (rows.length > ROW_CAP) {
    const selRow = rows.findIndex(d => d.name === highlightFood);
    rows = selRow >= ROW_CAP ? [...rows.slice(0, ROW_CAP - 1), rows[selRow]] : rows.slice(0, ROW_CAP);
  }
  const capRow = total > ROW_CAP ? `<tr class="online-sep"><td colspan="5">Showing ${ROW_CAP} of ${total.toLocaleString()} foods. Search or pick a category to see the rest.</td></tr>` : '';
  const body = rows.map(d => {
    const v = cellVals(d);
    const vendor = vendorOf(d);
    const tag = d.source && d.source !== 'USDA FoodData Central' && d.source !== vendor && d.source !== 'manual' ? `<span class="src-tag">${d.source === 'Open Food Facts' ? 'scanned' : esc(d.source)}</span>` : '';
    const cls = d.opacity === mid_opacity ? 'dim' : (d.name === highlightFood ? 'sel' : '');
    return `<tr class="${cls}" data-name="${esc(d.name)}"><td><span class="f-name">${esc(shownName(d.name, vendor))}${tag}</span>${vendorHtml(vendor && d.section ? `${vendor} · ${d.section}` : vendor)}${recatBtn(d.okey, d.name, d.category)}</td><td>${v[1].toFixed(dp)}</td><td>${v[2].toFixed(dp)}</td><td>${v[3].toFixed(dp)}</td><td style="color:${colorScale(v[4])};font-weight:600">${v[4].toFixed(1)}</td></tr>`;
  }).join('');
  const pin = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6.5-6.1-6.5-11A6.5 6.5 0 0 1 18.5 10c0 4.9-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/></svg>';
  const extraRow = d => {
    const v = cellVals(d), x = d.result;
    const unit = x.servingOnly ? 'per serving' : x.sq ? `serving ${Math.round(x.sq)} g` : 'per 100 g';
    const on = extraFoods.some(e => e.resultId === x.id);
    return `<tr class="online-row${selResult && x.id === selResult ? ' sel' : ''}"><td><span class="o-name">${esc(shownName(d.name, x.vendor))}</span>
      ${vendorHtml(x.vendor)}<span class="o-src"><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.srcLabel)}</a> · ${unit}</span>${recatBtn(x.okey, x.name, x.category)}
      <button class="map-btn${on ? ' on' : ''}" type="button" data-oid="${esc(x.id)}" aria-label="Show on map" title="Show on map">${pin}${on ? 'On map' : 'Map'}</button></td>
      <td>${v[1].toFixed(dp)}</td><td>${v[2].toFixed(dp)}</td><td>${v[3].toFixed(dp)}</td><td style="color:${colorScale(v[4])};font-weight:600">${v[4].toFixed(1)}</td></tr>`;
  };
  const usdaBody = usdaRows.length ? `<tr class="online-sep"><td colspan="5">More from the USDA food list</td></tr>` + sortRows(usdaRows).map(extraRow).join('') : '';
  const offBody = offRows.length ? `<tr class="online-sep"><td colspan="5">Packaged foods (Open Food Facts)</td></tr>` + sortRows(offRows).map(extraRow).join('') +
    `<tr class="online-sep credit"><td colspan="5">Contains data from <a href="https://world.openfoodfacts.org" target="_blank" rel="noopener">Open Food Facts</a>, available under the <a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noopener">Open Database License</a>.</td></tr>` : '';
  const onBody = onRows.length ? `<tr class="online-sep"><td colspan="5">From restaurant menus</td></tr>` + onRows.map(d => {
    const v = cellVals(d), x = d.result;
    const unit = x.servingOnly ? 'per serving' : x.sq ? `serving ${Math.round(x.sq)} g` : 'per 100 g';
    return `<tr class="online-row${selResult && x.id === selResult ? ' sel' : ''}"><td><span class="o-name">${esc(shownName(d.name, x.vendor))}</span>
      ${vendorHtml(x.vendor)}<span class="o-src"><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.srcLabel)}</a> · ${unit}</span>
      <button class="map-btn${extraFoods.some(e => e.resultId === x.id) ? ' on' : ''}" type="button" data-oid="${esc(x.id)}" aria-label="Show on map" title="Show on map">${pin}${extraFoods.some(e => e.resultId === x.id) ? 'On map' : 'Map'}</button></td>
      <td>${v[1].toFixed(dp)}</td><td>${v[2].toFixed(dp)}</td><td>${v[3].toFixed(dp)}</td><td style="color:${colorScale(v[4])};font-weight:600">${v[4].toFixed(1)}</td></tr>`;
  }).join('') : '';
  container.innerHTML = `<table class="nutrienttable"><thead><tr>${head}</tr></thead><tbody>${body}${capRow}${usdaBody}${offBody}${onBody}</tbody></table>` +
    (rows.length || onRows.length || usdaRows.length || offRows.length ? '' : `<div class="empty">No foods match${filter.length >= 3 ? ' in this list' : ''}.</div>`);
  container.querySelectorAll('.recat').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); openRecat(b.dataset.okey, b.dataset.name); }));
  container.querySelectorAll('.map-btn').forEach(b => b.addEventListener('click', e => {
    e.stopPropagation();
    const d = onlineFoodCache.get(b.dataset.oid); if (d) addResultToMap(d.result);
  }));
  container.querySelectorAll('th').forEach(th => th.addEventListener('click', () => {
    const c = +th.dataset.col;
    sortState = { col: c, asc: sortState.col === c ? !sortState.asc : c === 0 };
    updateTable();
  }));
  container.querySelectorAll('tbody tr[data-name]').forEach(tr => tr.addEventListener('click', () => {
    const name = tr.dataset.name;
    highlightFood = highlightFood === name ? null : name;
    updateOpacity(); updateGraphics();
  }));
  showPickedRow();
}
$('filterName').addEventListener('input', () => mapReady && updateTable());
$('filterNameCancel').addEventListener('click', () => { $('filterName').value = ''; mapReady && updateTable(); });

const tooltip = d3.select('#tooltip');
function placeTooltip(event) {
  const tt = $('tooltip'), w = tt.offsetWidth, vw = document.documentElement.clientWidth;
  let left = event.pageX + 12; if (left + w > window.scrollX + vw - 8) left = event.pageX - w - 12;
  tooltip.style('left', Math.max(8, left) + 'px').style('top', (event.pageY - 20) + 'px');
}
function showTooltip(event, d) {
  const c1 = colorScale(d.c_percent), c2 = colorScale(d.c_netpercent);
  const servHdr = d.pwKnown ? `Per serving<br><span style="font-weight:400">(${esc(d.portion)}, ${d.pw.toFixed(1)}g)</span>` : 'Per serving<br><span style="font-weight:400">(weight unknown)</span>';
  const per100 = v => d.pwKnown || !d.servingOnly ? v.toFixed(2) + 'g' : '—';
  tooltip.html(`${TT_CLOSE}<table>
<tr><td colspan=5><strong>${esc(shownName(d.name, vendorOf(d)))}</strong>${vendorOf(d) ? `<br><span class="vendor">${esc(vendorOf(d))}</span>` : ''}</td></tr>
<tr><td colspan=5 style="color:#8a8a8e;padding-bottom:6px">${esc(d.category)}${d.source && d.source !== 'USDA FoodData Central' && d.source !== vendorOf(d) ? ' · ' + esc(d.source) : ''}${d.note ? ' · ' + esc(d.note) : ''}${d.barcode ? ' · ' + esc(d.barcode) : ''}${d.createdBy && d.createdBy.name ? ' · added by ' + esc(d.createdBy.name) : ''}</td></tr>
<tr><th></th><th>Per 100g</th><th>${servHdr}</th><th>% kcal</th><th>% net kcal</th></tr>
<tr><td><b>Protein</b></td><td>${per100(d.p)}</td><td>${d.p_serving.toFixed(2)}g</td><td>${d.p_percent.toFixed(1)}%</td><td>${d.p_netpercent.toFixed(1)}%</td></tr>
<tr><td><b>Fat</b></td><td>${per100(d.f)}</td><td>${d.f_serving.toFixed(2)}g</td><td>${d.f_percent.toFixed(1)}%</td><td>${d.f_netpercent.toFixed(1)}%</td></tr>
<tr><td><b>Carbs</b></td><td>${per100(d.c)}</td><td>${d.c_serving.toFixed(2)}g</td><td style="color:${c1}"><b>${d.c_percent.toFixed(1)}%</b></td><td>-</td></tr>
<tr><td><b>Net carbs</b></td><td>${per100(d.nc)}</td><td>${d.nc_serving.toFixed(2)}g</td><td>-</td><td style="color:${c2}"><b>${d.c_netpercent.toFixed(1)}%</b></td></tr>
<tr><td><b>Galactose</b></td><td>${per100(d.g)}</td><td>${d.g_serving.toFixed(2)}g</td><td>-</td><td>-</td></tr>
</table>`).style('display', 'block').style('opacity', 1);
  placeTooltip(event);
}
function hideTooltip() { tooltip.style('opacity', 0).style('display', 'none'); }
const TT_CLOSE = '<button type="button" class="tt-close" aria-label="Close">×</button>';
// phones: the details sheet has a close button, and tapping anywhere else closes it
$('tooltip').addEventListener('click', e => { if (e.target.closest('.tt-close')) hideTooltip(); });
document.addEventListener('pointerdown', e => {
  if (e.pointerType === 'mouse') return;
  if (e.target.closest('#tooltip, circle.food, #mapInfo, .map-hint')) return;
  hideTooltip();
}, { passive: true });
// redraw the map when the phone rotates / window resizes, so label sizes fit the new width
let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { updateCalc(); if (mapReady && !$('tab-map').classList.contains('hidden')) { updateBubbleChart(); updateTable(); } }, 150);
});
function pickFood(event, d) {
  showTooltip(event, d);
  if (highlightFood === d.name) highlightFood = null;
  else if (highlightFood == null || d.category === showCategory || showCategory === 'Show all') { highlightFood = d.name; scrollToPicked = true; }
  updateOpacity(); updateGraphics();
}
// after a circle is clicked: scroll the table (inside its own box, so the page and the map stay put) to the food's row and flash it
function showPickedRow() {
  if (!scrollToPicked) return;
  scrollToPicked = false;
  const box = $('table-container'), tr = box.querySelector('tbody tr.sel');
  if (!tr) return;
  const head = box.querySelector('thead'), headH = head ? head.offsetHeight : 0;
  const top = tr.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
  box.scrollTo({ top: Math.max(0, top - headH - 8), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  tr.classList.add('flash');
}
function showHelpInfo(event) {
  tooltip.html(TT_CLOSE + '<ul><li>PFC is an abbreviation for the key macronutrients: <b><u>P</u></b>rotein, <b><u>F</u></b>at, and <b><u>C</u></b>arbohydrates</li>'
    + '<li>Each circle is a food, with its position indicating the PFC proportions, and its size indicating caloric density</li>'
    + '<li>Foods closer to the top have more carbohydrates, so large circles on the top are not favorable</li>'
    + '<li>"Net carbs" are calculated by subtracting dietary fibers from carbs, as fibers are not digested</li>'
    + `<li>The background shows your carb guideline (gear button): green up to ${CARB_GUIDELINE_OF()}% carbs, yellow for the next 10 points, red above that</li>`
    + '<li>USDA foods are from FoodData Central; foods you save from the Calculator or Scan tabs are tagged in the table</li>'
    + '<li>Fast food menus are from fastfoodnutrition.org; pick a restaurant under Fast food</li>'
    + '<li>Can’t find a food? Type its name in the table’s search box: it also looks through the full USDA list and all restaurant menus</li></ul>')
    .style('display', 'block').style('opacity', 1);
  placeTooltip(event);
}
$('mapInfo').addEventListener('mouseenter', showHelpInfo);
$('mapInfo').addEventListener('click', showHelpInfo);
document.querySelector('.map-hint').addEventListener('click', showHelpInfo);
$('mapInfo').addEventListener('mouseleave', hideTooltip);

// =====================================================================
// Scan  (camera barcode → Open Food Facts)
// =====================================================================
const video = $('video');
let camStream = null, scanLoop = null, zxingControls = null, lastProduct = null, lookingUp = false;
const BARCODE_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'];

async function getDetector() {
  if ('BarcodeDetector' in window) {
    try {
      const supported = await BarcodeDetector.getSupportedFormats();
      const fmts = BARCODE_FORMATS.filter(f => supported.includes(f));
      if (fmts.length) return { kind: 'native', det: new BarcodeDetector({ formats: fmts }) };
    } catch (_) { /* fall through to ZXing */ }
  }
  if (!window.ZXing) {
    await new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'https://unpkg.com/@zxing/library@0.21.3/umd/index.min.js';
      s.onload = res; s.onerror = () => rej(new Error('Couldn’t load the barcode reader. It needs an internet connection the first time.'));
      document.head.appendChild(s);
    });
  }
  const hints = new Map();
  hints.set(ZXing.DecodeHintType.POSSIBLE_FORMATS, [ZXing.BarcodeFormat.EAN_13, ZXing.BarcodeFormat.EAN_8, ZXing.BarcodeFormat.UPC_A, ZXing.BarcodeFormat.UPC_E, ZXing.BarcodeFormat.CODE_128]);
  hints.set(ZXing.DecodeHintType.TRY_HARDER, true);
  return { kind: 'zxing', hints, det: new ZXing.BrowserMultiFormatReader(hints) };
}
function showView(which) {
  $('vfPlaceholder').classList.toggle('hidden', which !== 'placeholder');
  video.classList.toggle('hidden', which !== 'video');
  $('reticle').classList.toggle('hidden', which !== 'video');
  $('photoPreview').classList.toggle('hidden', which !== 'photo');
}
// true when the page is shown inside another app's preview (an iframe), where the live camera is usually blocked
const inPreview = (() => { try { return window.self !== window.top; } catch (_) { return true; } })();
const CAMERA_BLOCKED_MSG = inPreview
  ? 'The live camera can’t be used inside this preview. Tap “Photo” instead, or open the page from a website in Safari.'
  : 'The live camera needs the page to be opened from an https website. Tap “Photo” instead, or type the barcode.';
async function startCamera() {
  const t = $('scanToast');
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) { toast(t, CAMERA_BLOCKED_MSG, true, 0); return; }
  try {
    stopCamera();
    // ask for the camera first (straight from the tap), then load the barcode reader
    // Full HD: thin barcode bars need pixels. (The old 1280-wide request often came back as 640×480 on iPhone.)
    camStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false,
    });
    await tuneCamera(camStream.getVideoTracks()[0]);
    const reader = await getDetector();
    video.srcObject = camStream; await video.play();
    showView('video');
    $('startCam').classList.add('hidden'); $('stopCam').classList.remove('hidden');
    scanLive(reader);
  } catch (err) {
    console.error(err); stopCamera();
    let msg;
    if (err.name === 'NotAllowedError' || err.name === 'SecurityError') {
      msg = inPreview ? CAMERA_BLOCKED_MSG : 'Camera access was blocked. On iPhone, allow it in Settings › Safari › Camera (or tap “aA” › Website Settings), then try again. “Photo” also works.';
    } else if (err.name === 'NotFoundError' || err.name === 'OverconstrainedError') {
      msg = 'No camera was found. Tap “Photo” instead.';
    } else if (err.name === 'NotReadableError') {
      msg = 'The camera is in use by another app. Close it and try again.';
    } else {
      msg = `Couldn’t start the camera (${err.message || err.name}). Tap “Photo” instead.`;
    }
    toast(t, msg, true, 0);
  }
}
// Continuous autofocus, and a little zoom where the camera supports it, so the barcode can be held
// at a distance the lens can focus at (newer iPhones can't focus closer than ~15 cm on the main lens).
async function tuneCamera(track) {
  const caps = track?.getCapabilities?.() || {};
  const adv = {};
  if (caps.focusMode?.includes('continuous')) adv.focusMode = 'continuous';
  if (caps.zoom && caps.zoom.max >= 1.5) adv.zoom = Math.min(2, caps.zoom.max);
  if (Object.keys(adv).length) { try { await track.applyConstraints({ advanced: [adv] }); } catch (_) {} }
}

// The part of the video frame that is inside the on-screen box (accounts for the preview being cropped to fit).
function reticleRegion() {
  const vw = video.videoWidth, vh = video.videoHeight, box = $('viewfinder').getBoundingClientRect();
  const r = $('reticle').getBoundingClientRect();
  const scale = Math.max(box.width / vw, box.height / vh);          // object-fit: cover
  const offX = (vw * scale - box.width) / 2, offY = (vh * scale - box.height) / 2;
  // a generous band around the box: people rarely line the code up exactly
  const padX = r.width * 0.12, padY = r.height * 0.6;
  let x = (r.left - box.left - padX + offX) / scale, y = (r.top - box.top - padY + offY) / scale;
  let w = (r.width + 2 * padX) / scale, h = (r.height + 2 * padY) / scale;
  x = Math.max(0, x); y = Math.max(0, y); w = Math.min(vw - x, w); h = Math.min(vh - y, h);
  return { x, y, w, h };
}

// Live scanning loop: grab a frame ~8 times a second, crop to the box, and decode it.
// Every third try uses the whole frame in case the barcode isn't in the box.
// A code is accepted once it has been read twice in a row, which filters out misreads from blurry frames.
function scanLive(reader) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let n = 0, last = null;
  let zx = null;
  if (reader.kind === 'zxing') {
    zx = new ZXing.MultiFormatReader();
    zx.setHints(reader.hints);
  }
  const accept = code => {
    if (code && code === last) { onCode(code); return true; }
    last = code; return false;
  };
  const tick = async () => {
    if (!camStream) return;
    if (video.readyState >= 2 && video.videoWidth) {
      try {
        if (reader.kind === 'native') {
          const codes = await reader.det.detect(video);
          if (codes.length && accept(codes[0].rawValue)) return;
        } else {
          const full = n++ % 3 === 2;
          const reg = full ? { x: 0, y: 0, w: video.videoWidth, h: video.videoHeight } : reticleRegion();
          const k = Math.min(1, 1280 / reg.w);                 // keep detail, but cap the work per frame
          canvas.width = Math.round(reg.w * k); canvas.height = Math.round(reg.h * k);
          ctx.drawImage(video, reg.x, reg.y, reg.w, reg.h, 0, 0, canvas.width, canvas.height);
          try {
            const bmp = new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(new ZXing.HTMLCanvasElementLuminanceSource(canvas)));
            const res = zx.decode(bmp);
            if (accept(res.getText())) return;
          } catch (_) { /* nothing found in this frame */ } finally { zx.reset(); }
        }
      } catch (_) {}
    }
    scanLoop = setTimeout(tick, 120);
  };
  tick();
}

function stopCamera() {
  clearTimeout(scanLoop); scanLoop = null;
  if (zxingControls) { try { zxingControls.reset(); } catch (_) {} zxingControls = null; }
  if (camStream) { camStream.getTracks().forEach(tr => tr.stop()); camStream = null; }
  video.srcObject = null;
  if (!video.classList.contains('hidden')) showView('placeholder');
  $('startCam').classList.remove('hidden'); $('stopCam').classList.add('hidden');
}
function onCode(code) {
  stopCamera();
  if (navigator.vibrate) navigator.vibrate(60);
  $('manualCode').value = code;
  lookup(code);
}
$('startCam').addEventListener('click', startCamera);
$('stopCam').addEventListener('click', stopCamera);
$('photoInput').addEventListener('change', async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  stopCamera();
  const url = URL.createObjectURL(file);
  const img = $('photoPreview'); img.src = url; showView('photo');
  await img.decode().catch(() => {});
  try {
    const reader = await getDetector();
    let code = null;
    if (reader.kind === 'native') {
      const codes = await reader.det.detect(await createImageBitmap(file));
      code = codes[0]?.rawValue;
    } else {
      try { code = (await reader.det.decodeFromImageElement(img)).getText(); } catch (_) { code = null; }
    }
    if (code) { $('manualCode').value = code; lookup(code); }
    else toast($('scanToast'), 'No barcode found in that photo — try again closer, in focus, with the bars horizontal.', true, 0);
  } catch (err) { toast($('scanToast'), err.message, true, 0); }
});
$('lookupBtn').addEventListener('click', () => lookup($('manualCode').value));
$('manualCode').addEventListener('keydown', e => { if (e.key === 'Enter') lookup($('manualCode').value); });

function guessCategory(tags = []) {
  const t = tags.join(' ');
  const rules = [
    [/beverage|drink|juice|milk-substitute|plant-based-milk|water|coffee|tea|soda/, 'Beverages'],
    [/seafood|fish|shrimp|tuna|salmon|crustacean/, 'Seafood'],
    [/meat|poultry|chicken|beef|pork|sausage|ham|bacon|turkey/, 'Meats'],
    [/cheese|yogurt|yoghurt|dair|egg|cream|ice-cream|butter-milk/, 'Dairy food and eggs'],
    [/fats|oil|butter|margarine|spread|nut-butter|peanut-butter/, 'Oils and butters'],
    [/nut|seed|legume|bean|pulse|lentil|chickpea|hummus/, 'Nuts and beans'],
    [/fruit|berr|apple|banana/, 'Fruits'],
    [/vegetable|salad|tomato|potato|mushroom/, 'Vegetables'],
    [/condiment|sauce|ketchup|mustard|mayonnaise|dressing|sweetener|sugar|spice|syrup/, 'Condiments'],
    [/cereal|bread|pasta|flour|rice|grain|cracker|biscuit|cookie|snack|bakery|breakfast/, 'Carbs and flours'],
  ];
  for (const [re, cat] of rules) if (re.test(t)) return cat;
  return 'Carbs and flours';
}

async function lookup(raw) {
  const code = String(raw || '').replace(/\D/g, '');
  const t = $('scanToast');
  if (code.length < 6) { toast(t, 'Enter a valid barcode (digits only).', true); return; }
  if (lookingUp) return;
  lookingUp = true;
  $('resultBody').innerHTML = `<div class="empty">Looking up <code>${code}</code>…</div>`;
  try {
    const fields = 'code,product_name,generic_name,brands,quantity,serving_size,serving_quantity,nutriments,image_front_small_url,image_front_url,categories_tags';
    const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=${fields}`);
    if (!res.ok && res.status !== 404) throw new Error(`Open Food Facts returned ${res.status}`);
    const json = await res.json();
    if (json.status !== 1 || !json.product) {
      $('resultBody').innerHTML = `<div class="empty">No product found for <code>${code}</code>.<br>You can still enter it by hand on the Calculator tab, or <a href="https://world.openfoodfacts.org/cgi/product.pl?code=${code}" target="_blank" rel="noopener">add it to Open Food Facts</a>.</div>`;
      return;
    }
    renderProduct(code, json.product);
  } catch (err) {
    console.error(err);
    $('resultBody').innerHTML = `<div class="empty">Lookup failed: ${esc(err.message)}</div>`;
  } finally { lookingUp = false; }
}

function renderProduct(code, pr) {
  const n = pr.nutriments || {};
  const g = k => (n[k] === undefined || n[k] === '' ? null : num(n[k]));
  const per100 = { p: g('proteins_100g'), f: g('fat_100g'), c: g('carbohydrates_100g'), fbr: g('fiber_100g') ?? 0, kcal: g('energy-kcal_100g') };
  const sq = num(pr.serving_quantity) || null;
  const serv = sq ? Object.fromEntries(Object.entries(per100).map(([k, v]) => [k, v == null ? null : v * sq / 100])) : null;
  const name = [pr.brands?.split(',')[0]?.trim(), pr.product_name || pr.generic_name].filter(Boolean).join(' – ') || `Product ${code}`;
  const category = guessCategory(pr.categories_tags);
  lastProduct = { code, name, per100, sq, category, vendor: String(pr.brands || '').split(',')[0].trim() };
  const missing = per100.p == null || per100.f == null || per100.c == null;
  const fmt = v => v == null ? '—' : v.toFixed(1) + ' g';
  const row = (cls, sw, label, k) => `<tr class="${cls}"><td><span class="swatch ${sw}"></span>${label}</td><td>${fmt(per100[k])}</td>${serv ? `<td>${fmt(serv[k])}</td>` : ''}</tr>`;
  const img = pr.image_front_small_url || pr.image_front_url;
  $('resultBody').innerHTML = `
    <div class="product-head">
      ${img ? `<img src="${esc(img)}" alt="">` : ''}
      <div>
        <div class="product-name">${esc(name)}</div>
        <div class="product-sub"><code>${code}</code>${pr.quantity ? ' · ' + esc(pr.quantity) : ''}${pr.serving_size ? ' · serving ' + esc(pr.serving_size) : ''}</div>
      </div>
    </div>
    <table class="facts">
      <thead><tr><th></th><th>Per 100 g</th>${serv ? `<th>Per serving (${sq} g)</th>` : ''}</tr></thead>
      <tbody>
        <tr><td>Energy</td><td>${per100.kcal == null ? '—' : Math.round(per100.kcal) + ' kcal'}</td>${serv ? `<td>${serv.kcal == null ? '—' : Math.round(serv.kcal) + ' kcal'}</td>` : ''}</tr>
        ${row('', 'fat', 'Fat', 'f')}
        ${row('', 'carbs', 'Carbs', 'c')}
        ${row('sub', 'fiber', 'Fiber', 'fbr')}
        ${row('', 'protein', 'Protein', 'p')}
      </tbody>
    </table>
    <div class="credit-line">Contains data from <a href="https://world.openfoodfacts.org/product/${encodeURIComponent(code)}" target="_blank" rel="noopener">Open Food Facts</a>, available under the <a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noopener">Open Database License</a>.</div>
    ${missing ? '<div class="toast err">Some macros are missing for this product in Open Food Facts — fill them in on the Calculator tab before saving.</div>' : `
    <div class="result-chart">
      <canvas id="scanDonut" class="donut"></canvas>
      <div class="legend" id="scanLegend" style="flex:1"></div>
    </div>
    <div class="status-bar scan-status" id="scanStatus"><div class="dot"></div><div class="status-text" id="scanStatusText"></div></div>`}
    <div class="result-actions">
      <select id="scanCategory" aria-label="Category">${CATEGORIES.map(c => `<option${c === category ? ' selected' : ''}>${c}</option>`).join('')}</select>
      <button class="btn primary" id="scanSave" type="button"${missing ? ' disabled' : ''}>${store.user ? 'Save to food list' : 'Sign in to save'}</button>
      <button class="btn" id="scanToCalc" type="button">Open in calculator</button>
    </div>
    <div class="toast hidden" id="scanSaveToast"></div>`;
  if (!missing) {
    const m = macroSplit(per100.p, per100.f, per100.c, per100.fbr, false);
    drawDonut($('scanDonut'), [m.proteinPercent, m.fatPercent, m.carbsPercent], [MACRO.protein, MACRO.fat, MACRO.carbs], 'CARBS', 150);
    $('scanLegend').innerHTML = [['protein', 'Protein', m.proteinPercent], ['fat', 'Fat', m.fatPercent], ['carbs', 'Carbs', m.carbsPercent]]
      .map(([k, l, v]) => `<div class="legend-item"><span class="swatch ${k}"></span><span class="legend-label">${l}</span><span class="legend-value">${v.toFixed(1)}%</span></div>`).join('');
    lastProduct.carbsPercent = m.carbsPercent;
    renderScanStatus();
  }
  $('scanCategory').addEventListener('change', e => lastProduct.category = e.target.value);
  $('scanToCalc').addEventListener('click', () => sendToCalculator(lastProduct));
  $('scanSave').addEventListener('click', async e => {
    const btn = e.currentTarget;
    try { if (!await requireUser()) return; } catch (err) { toast($('scanSaveToast'), err.message, true, 0); return; }
    btn.disabled = true;
    const P = lastProduct;
    const food = {
      name: P.name, category: P.category, portion: P.sq ? '1 serving' : '100 g', pw: P.sq,
      p: P.per100.p, f: P.per100.f, c: P.per100.c, fbr: Math.min(P.per100.fbr, P.per100.c), g: 0,
      servingOnly: false, source: 'Open Food Facts', barcode: P.code, ...(P.vendor ? { vendor: P.vendor } : {}), createdAt: new Date().toISOString(),
    };
    try {
      await ensureFoodsLoaded();
      const id = await saveFood(food);
      if (id) { toast($('scanSaveToast'), `Saved “${P.name}” to Firebase.`); onFoodsChanged(); }
    } catch (err) { console.error(err); toast($('scanSaveToast'), `Save failed: ${err.message}`, true, 0); }
    finally { btn.disabled = false; }
  });
}
function renderScanStatus() {
  const box = $('scanStatus');
  if (!box || !lastProduct || lastProduct.carbsPercent == null) return;
  const [z, html] = statusHtml(lastProduct.carbsPercent);
  box.classList.remove('good', 'warn', 'bad'); box.classList.add(z); $('scanStatusText').innerHTML = html;
}
function sendToCalculator(P) {
  calc.name.value = P.name;
  calc.vendor.value = P.vendor || '';
  if (P.category) calc.category.value = P.category;
  calc.basis.value = P.perServing ? 'serving' : '100g';
  calc.serving.value = P.perServing ? '' : (P.sq || '');
  calc.fat.value = P.per100.f ?? 0; calc.carbs.value = P.per100.c ?? 0;
  calc.fiber.value = P.per100.fbr ?? 0; calc.protein.value = P.per100.p ?? 0;
  calc.source = P.source || 'Open Food Facts'; calc.barcode = P.code || null;
  updateCalc(); updateSaveState();
  showTab('calc', true);
}

// =====================================================================
// Online search (food map table): Open Food Facts and every downloaded restaurant menu
// (USDA isn't searched online: its foods are already in the built-in list)
// =====================================================================
const online = { query: '', status: 'idle', groups: [], timer: null, seq: 0, cancelCtl: null, cancel: null };

// Every online request is written to a debug log that the page shows under the results (tap "Debug info"),
// so problems can be seen on an iPhone without developer tools.
const debugLog = [];
function dbg(entry) { debugLog.push({ t: new Date().toLocaleTimeString(), ...entry }); if (debugLog.length > 60) debugLog.shift(); }
const maskKey = u => u.replace(/(api_key=)[^&]+/i, '$1•••');
class SearchError extends Error {}
// fetch JSON with a time limit, logging URL, status, timing, content type, start of the response, or the error
async function fetchJson(source, url, { timeout = 12000, attempt = 1, cancel = online.cancel } = {}) {
  if (cancel && cancel.aborted) throw Object.assign(new SearchError('cancelled'), { cancelled: true });
  const t0 = performance.now();
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  let timedOut = false;
  const timer = ctl && setTimeout(() => { timedOut = true; ctl.abort(); }, timeout);
  const onCancel = () => ctl && ctl.abort();
  if (cancel) cancel.addEventListener('abort', onCancel);
  const e = { source, attempt, url: maskKey(url) };
  let res, text;
  try {
    res = await fetch(url, { signal: ctl ? ctl.signal : undefined });     // no extra headers: keeps it a "simple" CORS request
    e.status = `${res.status} ${res.statusText || ''}`.trim();
    e.type = res.type; e.contentType = res.headers.get('content-type') || '';
    text = await res.text();
    e.bytes = text.length; e.snippet = text.slice(0, 300);
  } catch (err) {
    if (cancel) cancel.removeEventListener('abort', onCancel);
    clearTimeout(timer);
    if (cancel && cancel.aborted && !timedOut) { dbg({ source, note: 'stopped (a newer search started)' }); throw Object.assign(new SearchError('cancelled'), { cancelled: true }); }
    e.ms = Math.round(performance.now() - t0);
    e.error = `${err && err.name || 'Error'}: ${err && err.message || err}` +
      (err && err.name === 'AbortError' ? ` (no answer within ${timeout / 1000} s)` : err && err.name === 'TypeError' ? ' (network blocked, offline, or CORS refused; see notes below)' : '');
    dbg(e); clearTimeout(timer);
    const x = new SearchError(err && err.name === 'AbortError' ? 'no answer (timed out)' : 'could not connect');
    x.retry = true; throw x;
  }
  clearTimeout(timer);
  if (cancel) cancel.removeEventListener('abort', onCancel);
  e.ms = Math.round(performance.now() - t0);
  if (!res.ok) {
    dbg(e);
    const gated = /users with an Open Food Facts account/i.test(text || '');
    const x = new SearchError(res.status === 429 ? 'too many searches (rate limit); try again later'
      : gated ? 'this search now needs an Open Food Facts account' : `HTTP ${res.status}`);
    x.status = res.status; x.retry = !gated && (res.status >= 500 || res.status === 0); throw x;
  }
  try { const j = JSON.parse(text); dbg({ ...e, snippet: undefined, ok: true }); return j; }
  catch (err) { e.error = 'Answer was not JSON: ' + err.message; dbg(e); throw new SearchError('unexpected answer (not JSON)'); }
}
// one retry after a short pause for timeouts, network errors and 5xx
async function fetchJsonRetry(source, url) {
  try { return await fetchJson(source, url); }
  catch (err) {
    if (!err.retry || err.cancelled) throw err;
    await new Promise(r => setTimeout(r, 1200));
    return fetchJson(source, url, { attempt: 2 });
  }
}

// Open Food Facts has two search services: the newer search.openfoodfacts.org and the older cgi/search.pl,
// which often answers 503 when busy. Try the newer one first, then the older one.
async function searchOFF(q) {
  const fields = 'code,product_name,brands,nutriments,serving_quantity';
  // search.openfoodfacts.org works from web pages (https://…) but refuses pages opened as a file (file://).
  // The category search below works from files too, but only finds foods whose category matches the words (e.g. "broccoli").
  const isFile = location.protocol === 'file:';
  const text = `https://search.openfoodfacts.org/search?q=${encodeURIComponent(q)}&page_size=15&fields=${fields}`;
  const cat = `https://world.openfoodfacts.org/api/v2/search?categories_tags_en=${encodeURIComponent(q)}&page_size=15&sort_by=unique_scans_n&fields=${fields}`;
  const urls = isFile ? [cat, text] : [text, cat];
  let j = null, lastErr = null;
  for (const u of urls) {
    // one try each (no retry): if a service refuses, the next one is asked straight away
    try { j = await fetchJson('Open Food Facts', u); break; } catch (err) { lastErr = err; if (err.cancelled) throw err; }
  }
  if (!j) { const x = new SearchError('Open Food Facts search failed: ' + (lastErr ? lastErr.message : 'unknown') + '.'); x.quiet = true; throw x; }
  const list = j.hits || j.products || [];
  return list.filter(p => p && p.product_name && p.code).map(p => {
    const m = p.nutriments || {}, g = k => (m[k] == null || m[k] === '' ? null : +m[k]);
    const brand = (Array.isArray(p.brands) ? p.brands[0] || '' : (p.brands || '').split(',')[0]).replace(/^[a-z]{2}:/, '').trim();
    return { id: 'off' + p.code, name: p.product_name + (brand ? ` (${brand})` : ''), source: 'Open Food Facts', tag: 'Open Food Facts',
      url: `https://world.openfoodfacts.org/product/${encodeURIComponent(p.code)}`, code: p.code, sq: +p.serving_quantity > 0 ? +p.serving_quantity : null,
      per100: { p: g('proteins_100g'), f: g('fat_100g'), c: g('carbohydrates_100g'), fbr: g('fiber_100g') ?? 0 } };
  });
}
// the full USDA list (only needed when it isn't already shown in the table)
async function searchUSDAList(q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const out = [];
  for (const d of await ensureUSDA()) {
    const n = d.name.toLowerCase();
    if (!words.every(w => n.includes(w))) continue;
    out.push({ id: 'usda:' + d.usdaId, name: d.name, source: 'USDA FoodData Central', tag: 'USDA', category: d.category,
      url: `https://fdc.nal.usda.gov/food-search?query=${encodeURIComponent(d.name)}`, sq: d.pwKnown ? d.pw : null, portion: d.portion,
      per100: { p: d.p, f: d.f, c: d.c, fbr: d.fbr } });
    if (out.length >= 40) break;
  }
  return out;
}
// all restaurant menus (downloaded by update-foods.mjs), matched on every word of the search
async function searchFastFood(q) {
  if (foodApi.on) {
    return (await foodApi.search(q)).filter(it => it.t === 'f').slice(0, 80).map(it => {
      const w = +it.w > 0 ? +it.w : null, k = w ? 100 / w : 1;
      return { id: `ff:${it.r}:${it.n}:${it.s || ''}`, name: it.n, source: it.rn, vendor: it.rn, tag: it.rn, url: itemUrl(it.u),
        sq: w, servingOnly: !w, portion: it.s,
        per100: { p: num(it.p) * k, f: num(it.f) * k, c: num(it.c) * k, fbr: Math.min(num(it.fb), num(it.c)) * k } };
    });
  }
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const out = [];
  for (const r of await fastFoodSource.all()) {
    for (const it of r.items) {
      const hay = (r.name + ' ' + it.n).toLowerCase();
      if (!words.every(w => hay.includes(w))) continue;
      const w = +it.w > 0 ? +it.w : null, k = w ? 100 / w : 1;
      out.push({ id: `ff:${r.id}:${it.n}:${it.s || ''}`, name: it.n, source: r.name, vendor: r.name, tag: r.name, url: itemUrl(it.u),
        sq: w, servingOnly: !w, portion: it.s,
        per100: { p: num(it.p) * k, f: num(it.f) * k, c: num(it.c) * k, fbr: Math.min(num(it.fb), num(it.c)) * k } });
      if (out.length >= 40) return out;
    }
  }
  return out;
}

function carbPct(x) {
  const { p, f, c, fbr } = x.per100;
  const cc = showNetCarbs ? Math.max(c - (fbr || 0), 0) : c;
  const tot = p * 4 + f * 9 + cc * 4;
  return tot > 0 ? cc * 4 / tot * 100 : 0;
}
async function runOnlineSearch(q) {
  const seq = ++online.seq;
  // stop the requests of a search that is still running (e.g. "brocoli" when "broccoli" is typed next)
  if (online.cancelCtl) online.cancelCtl.abort();
  online.cancelCtl = typeof AbortController === 'function' ? new AbortController() : null;
  online.cancel = online.cancelCtl ? online.cancelCtl.signal : null;
  online.query = q; online.status = 'loading'; online.groups = []; drawOnline();
  // Open Food Facts isn't searched online any more (Jeff, Dec 7): its foods come in foods.js instead
  const sources = [['Fast food menus', searchFastFood]];
  if (!restaurants.length) { online.status = 'done'; online.groups = []; if (mapReady) updateTable(); return; }
  dbg({ source: 'Search', note: `“${q}” — sources: ${sources.map(s => s[0]).join(', ')}` });
  const settled = await Promise.allSettled(sources.map(([title, fn]) => {
    const t0 = performance.now();
    return fn(q).then(v => { dbg({ source: title, note: `${v.length} results in ${Math.round(performance.now() - t0)} ms` }); return v; },
      err => { dbg({ source: title, error: `gave up after ${Math.round(performance.now() - t0)} ms: ${err && err.message || err}` }); throw err; });
  }));
  if (seq !== online.seq) return;                 // a newer search started
  online.status = 'done';
  online.groups = sources.map(([title], i) => {
    const st = settled[i];
    if (st.status === 'rejected') return { title, error: st.reason && st.reason.message || 'Search failed.', quiet: !!(st.reason && st.reason.quiet) };
    return { title, items: st.value.filter(x => x.per100.p != null && x.per100.f != null && x.per100.c != null) };
  });
  // if Open Food Facts is down but something else worked, leave it out quietly (details stay in the debug panel)
  const someResults = online.groups.some(g => g.items && g.items.length);
  online.allFailed = online.groups.some(g => g.title === 'Open Food Facts' && g.error) && !online.groups.some(g => g.items && g.items.length);   // the online service (Open Food Facts) failed
  online.groups = online.groups.filter(g => !(g.error && g.quiet && someResults));
  if (mapReady) updateTable(); else drawOnline();
}
function debugText() {
  let frame = 'no';
  try { frame = window.self !== window.top ? 'yes' : 'no'; } catch (_) { frame = 'yes (cross-origin)'; }
  const env = [
    `Page: ${location.protocol}//${location.host}${location.pathname}`,
    `Origin: ${location.origin}   In a frame/preview: ${frame}   Online: ${navigator.onLine}`,
    `Browser: ${navigator.userAgent}`,
  ];
  const lines = debugLog.map(e => [
    `[${e.t}] ${e.source}${e.attempt > 1 ? ` (try ${e.attempt})` : ''}${e.note ? ': ' + e.note : ''}`,
    e.url ? `  URL: ${e.url}` : '',
    e.status ? `  Status: ${e.status}   ${e.ms} ms   ${e.contentType || ''}${e.type ? '   type ' + e.type : ''}${e.bytes != null ? '   ' + e.bytes + ' bytes' : ''}` : (e.ms != null && e.url ? `  ${e.ms} ms` : ''),
    e.error ? `  Error: ${e.error}` : '',
    e.snippet ? `  Answer starts: ${e.snippet.replace(/\s+/g, ' ')}` : '',
  ].filter(Boolean).join('\n'));
  const notes = [
    ...(location.protocol === 'file:' ? ['This page is open as a file (file://). Open Food Facts\' text search refuses files; open the page from a web address',
      '(for example your GitHub Pages copy) for the full search. From a file only its category search works.', ''] : []),
    'Notes: "TypeError ... Load failed / Failed to fetch" means the browser could not reach the site at all:',
    'no internet, a content blocker or Private Relay/VPN, or the page is open inside an app preview that blocks network requests.',
    'Try opening the page in Safari itself. HTTP 429 = too many searches; HTTP 5xx = the service is busy or down.',
  ];
  return env.join('\n') + '\n\n' + (lines.join('\n\n') || '(no requests yet)') + '\n\n' + notes.join('\n');
}
// called after every table redraw: offer the search, and start it by itself when nothing in the list matches
function renderOnline(q, matches) {
  const box = $('onlineResults');
  if (!box) return;
  if (q.length < 3) { clearTimeout(online.timer); online.query = ''; online.status = 'idle'; box.innerHTML = ''; return; }
  if (q !== online.query) {
    clearTimeout(online.timer);                          // (a redraw with the same text keeps the search that is about to start)
    if (online.cancelCtl) online.cancelCtl.abort();      // the text changed: stop any search still running
    online.query = q; online.status = 'idle'; online.groups = []; online.seq++;
    online.timer = setTimeout(() => runOnlineSearch(q), 250);   // restaurant menus are local data: always look
  }
  drawOnline();
}
function drawOnline() {
  const box = $('onlineResults');
  const q = online.query;
  if (!q) { box.innerHTML = ''; return; }
  if (online.status === 'idle') { box.innerHTML = ''; return; }
  if (online.status === 'loading') { box.innerHTML = ''; return; }
  // results themselves are rows in the table above; here only problems, "nothing found", and the debug panel
  const found = online.groups.reduce((n, g) => n + (g.items ? g.items.length : 0), 0);
  const groups = online.groups.filter(g => g.error).map(g => `<div class="online-note">${esc(g.error)}</div>`).join('') +
    (found ? '' : '<div class="online-note">No matches in the restaurant menus.</div>');
  const debug = `<details class="online-debug"${online.allFailed ? ' open' : ''}><summary>Debug info (tap to show)</summary>
    <pre id="debugText">${esc(debugText())}</pre><button class="btn sm" type="button" id="debugCopy">Copy</button></details>`;
  box.innerHTML = `${groups}${debug}`;
  $('debugCopy').addEventListener('click', async () => {
    const t = debugText();
    try { await navigator.clipboard.writeText(t); $('debugCopy').textContent = 'Copied'; }
    catch (_) { const r = document.createRange(); r.selectNodeContents($('debugText')); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); $('debugCopy').textContent = 'Selected: tap Copy'; }
  });
}
// an online result as a food row (same columns as the list); kept so the numbers are worked out once
const onlineFoodCache = new Map();
function onlineFood(x) {
  if (!onlineFoodCache.has(x.id)) {
    x.srcLabel = x.source === 'USDA FoodData Central' ? `USDA · ${x.category}` : x.source === 'Open Food Facts' && x.category ? `Open Food Facts · ${x.category}` : x.source === 'Open Food Facts' ? 'Open Food Facts' : 'Restaurant menu';
    onlineFoodCache.set(x.id, enrich({ name: x.name, category: 'Search results', portion: x.portion || (x.sq ? '1 serving' : '100 g'), pw: x.sq,
      p: x.per100.p, f: x.per100.f, c: x.per100.c, fbr: Math.min(x.per100.fbr || 0, x.per100.c), g: 0, servingOnly: !!x.servingOnly, result: x }));
  }
  return onlineFoodCache.get(x.id);
}
function addResultToMap(x) {
  let d = extraFoods.find(e => e.resultId === x.id);
  if (!d) {
    d = enrich({ name: x.name, category: x.category || 'Search results', portion: x.portion || (x.sq ? '1 serving' : '100 g'), pw: x.sq,
      p: x.per100.p, f: x.per100.f, c: x.per100.c, fbr: Math.min(x.per100.fbr || 0, x.per100.c), g: 0,
      servingOnly: !!x.servingOnly, source: x.source, vendor: x.vendor || '', resultId: x.id, okey: x.okey, origCategory: x.origCategory });
    extraFoods.push(d);
  }
  highlightFood = d.name;                      // keep the chosen category; the highlighted food always shows
  setFoods(); renderCategoryButtons(); updateOpacity(); updateBubbleChart(); updateTable();
  $('chart').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// =====================================================================
// Settings (gear button)
// =====================================================================
function applyGuideline() {
  const G = guideline();
  $('guidelineLink').href = G.url;
  $('guidelineLink').title = G.ref;
  $('guidelineText').textContent = `is to limit carb % to ${G.pct}% or under.`;
  updateCalc();
  if (mapReady) updateGraphics();
  renderScanStatus();
}
$('guidelineOptions').innerHTML = Object.entries(GUIDELINES).map(([k, G]) => `
  <label class="option">
    <input type="radio" name="guideline" value="${k}"${k === guidelineKey ? ' checked' : ''}>
    <span class="check"></span>
    <span class="option-text"><b>${G.pct}% carbs or under${k === DEFAULT_GUIDELINE ? ' (default)' : ''}</b>
      <span class="cite">${G.cite} <a href="${G.url}" target="_blank" rel="noopener">doi:${G.url.replace('https://doi.org/', '')}</a></span>
      ${G.note ? `<span class="opt-note">${G.note}</span>` : ''}</span>
  </label>`).join('');
const FOOD_LISTS = {
  common: { title: 'Basic foods', sub: () => `${(window.FOOD_DATA || []).length || baseFoods.length || 283} everyday foods. The table’s search still finds the full USDA list.` },
  all: { title: 'All USDA foods', sub: () => `About ${((window.USDA_FOODS || []).length || 8300).toLocaleString()} more foods from the USDA database, sorted into the same categories. The map gets busier and a bit slower on phones.` },
};
$('foodListOptions').innerHTML = Object.entries(FOOD_LISTS).map(([k, L]) => `
  <label class="option">
    <input type="radio" name="foodlist" value="${k}"${k === foodList ? ' checked' : ''}>
    <span class="check"></span>
    <span class="option-text"><b>${L.title}${k === 'common' ? ' (default)' : ''}</b><span class="cite">${L.sub()}</span></span>
  </label>`).join('');
$('foodListOptions').addEventListener('change', async e => {
  if (e.target.name !== 'foodlist') return;
  foodList = e.target.value;
  try { localStorage.setItem(FOODLIST_KEY, foodList); } catch (_) {}
  if (foodList === 'all') { try { await ensureUSDA(); } catch (err) { alertLoadError(err); foodList = 'common'; document.querySelector('input[name="foodlist"][value="common"]').checked = true; } }
  online.query = ''; setFoods();
  if (mapReady) { highlightFood = null; renderCategoryButtons(); updateOpacity(); updateGraphics(); }
});
function alertLoadError(err) { const el = $('loadError'); if (el) { el.textContent = err.message; el.classList.remove('hidden'); } console.error(err); }
$('guidelineOptions').addEventListener('change', e => {
  if (e.target.name !== 'guideline') return;
  guidelineKey = e.target.value; writePref(guidelineKey); applyGuideline();
});
const sheet = $('settingsSheet');
const openSettings = () => { hideTooltip(); sheet.classList.remove('hidden'); $('settingsDone').focus(); };
const closeSettings = () => { sheet.classList.add('hidden'); $('settingsBtn').focus(); };
$('settingsBtn').addEventListener('click', openSettings);
$('guidelineSettings').addEventListener('click', openSettings);   // small gear beside the guideline line (Calculator)
$('settingsDone').addEventListener('click', closeSettings);
sheet.addEventListener('click', e => { if (e.target === sheet) closeSettings(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !sheet.classList.contains('hidden')) closeSettings(); });
applyGuideline();

// ---------- start ----------
showTab(tabFromUrl());
document.addEventListener('visibilitychange', () => { if (document.hidden) stopCamera(); });
})();
