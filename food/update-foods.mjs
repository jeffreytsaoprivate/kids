#!/usr/bin/env node
// update-foods.mjs — refresh the PFC app's food data: USDA, Open Food Facts and restaurant menus (fastfoodnutrition.org),
// write it into foods.js (offline app) and upload it to Cloudflare (online app).
//
//   node update-foods.mjs --all --cloudflare     # the quarterly run: all three sources, then upload to Cloudflare
//                                                #   (same as: npm run quarterly)
//   node update-foods.mjs                        # restaurant menus only, into foods.js
//   node update-foods.mjs --only mcdonalds,wendys
//   node update-foods.mjs --no-fastfood --cloudflare   # nothing downloaded; just upload the current foods.js to Cloudflare
//   node update-foods.mjs --list                 # show the restaurants the site has, then stop
//
// Sources
//   --all               USDA + Open Food Facts + restaurant menus
//   --usda              refresh the USDA list (SR Legacy + newest Foundation Foods) from USDA's download files
//   --off               refresh the Open Food Facts part (packaged foods)
//   --no-fastfood       skip the restaurant menus
//
// Your own menus (local-foods folder next to this script)
//   Every .csv file in local-foods/ is read on every run and added to the restaurant list (category "Fast food"),
//   e.g. local-foods/cheesecake-factory.csv. Columns (first row): Vendor, Item, Section, Serving, Serving g, kcal,
//   Protein g, Fat g, Carbs g, Fiber g, Link, Note. Values are per serving. "Serving g" may be empty (then the app shows
//   values per serving only). Excel: File > Save As > "CSV UTF-8". A vendor here replaces a fastfoodnutrition.org
//   restaurant with the same name. --local-dir DIR uses another folder.
//
// Where the data goes
//   foods.js (next to this script) is always updated; it is what the offline app uses.
//   --cloudflare        also build the Cloudflare files (folder "cloudflare" next to this script) and upload them with wrangler.
//                       First time only: run "npx wrangler login" (opens the browser to sign in to Cloudflare).
//   --no-deploy         build the Cloudflare files but don't upload them
//   --cloudflare-dir D  another folder for the Cloudflare files
//   --firebase FILE     also write restaurant menus to Firestore (old; not needed with Cloudflare, and the new firestore.rules
//                       only let the admin write there, so this anonymous upload is refused)
//
// Restaurant menus (fastfoodnutrition.org)
//   --only a,b,c        only these restaurants (ids as in the site's URLs, e.g. chick-fil-a)
//   --state FILE        download cache (default: fastfood-state.json next to this script)
//   --max-age DAYS      re-download an item page after this many days even if nothing looks changed (default 60; the quarterly run uses 365)
//   --delay MS          wait between requests (default 1500; never below 1000)
//   --max-requests N    stop after N page downloads; the next run carries on where this one stopped
//   --quiet             don't print a line for every page (only one line per restaurant)
//
// USDA FoodData Central (public domain)
//   --usda-dir DIR      where the downloaded USDA zip files are kept (default usda-cache; each file is downloaded once)
//   --usda-foundation NAME   use this Foundation Foods file, e.g. FoodData_Central_foundation_food_json_2027-04-30.zip
//   --usda-key KEY      api.data.gov key, only used to find the newest Foundation Foods file (default DEMO_KEY)
//
// Open Food Facts (packaged foods; data under the Open Database License, ODbL)
//   --off-country C     only products sold in this country (default united-states; "all" for every country)
//   --off-max N         keep the N most-scanned products (default 10000; foods.js grows ~1 MB per 8,000)
//   --off-full          download the whole export again instead of only the daily changes
//   The first --off run downloads the full export (about 1 GB, compressed; it is read as it downloads, nothing
//   that size is saved). Products that pass the filters are kept in off-pool.json; later runs only download
//   Open Food Facts' daily change files (a few MB each) and update that pool.
//
//   --foods FILE        foods.js to update (default: foods.js next to this script)
//   --dry-run           download and report, but don't write foods.js, Cloudflare or Firebase
//
// Progress: every page download prints a line like
//   12:03:04 [3/160 McDonald's 12/120] GET /mcdonalds/big-mac → 200 (0.4 s)
// A page that gets no answer within 30 s is retried; busy answers (HTTP 429/5xx) are retried after a pause that is printed.
//
// What makes it safe to run again and again
//   * Every item page is kept in the state file. An item page is downloaded again only when it is new,
//     when its calories on the restaurant's menu page changed, or when it is older than --max-age.
//   * foods.js is rewritten only when some restaurant's data actually changed.
//   * Firebase keeps one document per restaurant (id = the site's restaurant id, so no duplicates);
//     each document stores a hash and is written only when the hash differs.
//
// Politeness: one request at a time, ~1.5 s apart, generic user agent, follows the site's robots.txt
// (which today only blocks /calc_api, /set_views and /rate). It stops if the site starts refusing requests.

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createReadStream, createWriteStream } from 'node:fs';
import zlib from 'node:zlib';
import readline from 'node:readline';
import vm from 'node:vm';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawn } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = process.env.FFN_SITE || 'https://fastfoodnutrition.org';   // FFN_SITE: only for testing against a local copy
const UA = 'pfc-food-updater/1.0 (personal, non-commercial nutrition app)';
const MARKER = '// ===== FAST FOOD: generated by update-foods.mjs — do not edit below this line =====';
const NOT_RESTAURANTS = new Set(['fast-food-restaurants', 'fast-food-meal-calculator', 'new-items', 'gluten-free', 'news',
  'glossary', 'lesson-plans', 'about-us', 'gsearchmobile', 'ca', 'links', 'privacy', 'calculator', 'healthy', 'search']);
const NOT_ITEMS = new Set(['calculator', 'healthy', 'weight-watchers', 'popular', 'gluten-free', 'discontinued', 'keto', 'vegetarian', 'vegan', 'low-carb']);

// ---------------------------------------------------------------- options
function parseArgs(argv) {
  const o = { only: null, foods: path.join(HERE, 'foods.js'), state: path.join(HERE, 'fastfood-state.json'),
    maxAge: 60, delay: 1500, maxRequests: Infinity, firebase: null, dryRun: false, list: false, quiet: false,
    fastfood: true, off: false, offCountry: 'united-states', offMax: 10000, offFull: false,
    offPool: path.join(HERE, 'off-pool.json'), usda: false, usdaDir: path.join(HERE, 'usda-cache'), usdaFoundation: null, usdaKey: 'DEMO_KEY',
    cloudflare: false, deploy: true, cfDir: path.join(HERE, 'cloudflare'), localDir: path.join(HERE, 'local-foods') };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = () => argv[++i];
    if (a === '--only') o.only = v().split(',').map(s => s.trim()).filter(Boolean);
    else if (a === '--foods') o.foods = path.resolve(v());
    else if (a === '--state') o.state = path.resolve(v());
    else if (a === '--max-age') o.maxAge = +v();
    else if (a === '--delay') o.delay = Math.max(1000, +v());
    else if (a === '--max-requests') o.maxRequests = +v();
    else if (a === '--firebase') o.firebase = path.resolve(v());
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--list') o.list = true;
    else if (a === '--quiet') o.quiet = true;
    else if (a === '--off') o.off = true;
    else if (a === '--no-fastfood') o.fastfood = false;
    else if (a === '--off-country') o.offCountry = v().toLowerCase().replace(/^en:/, '');
    else if (a === '--off-max') o.offMax = Math.max(1, +v());
    else if (a === '--off-full') o.offFull = true;
    else if (a === '--off-pool') o.offPool = path.resolve(v());
    else if (a === '--all') { o.usda = true; o.off = true; o.fastfood = true; }
    else if (a === '--usda') o.usda = true;
    else if (a === '--local-dir') o.localDir = path.resolve(v());
    else if (a === '--usda-dir') o.usdaDir = path.resolve(v());
    else if (a === '--usda-foundation') o.usdaFoundation = path.basename(v());
    else if (a === '--usda-key') o.usdaKey = v();
    else if (a === '--cloudflare') o.cloudflare = true;
    else if (a === '--no-deploy') { o.cloudflare = true; o.deploy = false; }
    else if (a === '--cloudflare-dir') { o.cloudflare = true; o.cfDir = path.resolve(v()); }
    else if (a === '-h' || a === '--help') { console.log("See the comment block at the top of update-foods.mjs for usage."); process.exit(0); }
    else { console.error('Unknown option ' + a); process.exit(2); }
  }
  return o;
}

// ---------------------------------------------------------------- HTML parsing (no dependencies)
// PARSE-START (these functions are plain JS so they can be tested in a browser too)
function decodeEntities(s) {
  return String(s).replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp|reg|trade);/gi, (m, e) => {
    const k = e.toLowerCase();
    if (k[0] === '#') return String.fromCodePoint(k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10));
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', reg: '®', trade: '™' }[k];
  });
}
const textOf = html => decodeEntities(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

// List of restaurants from /fast-food-restaurants
function parseRestaurantList(html) {
  const ids = [];
  for (const m of html.matchAll(/<a\b[^>]*href="\/([a-z0-9-]+)\/?"[^>]*>/gi)) {
    const id = m[1].toLowerCase();
    if (!NOT_RESTAURANTS.has(id) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

// A restaurant's menu page: its name and items (slug, menu section, calories shown on the menu if any)
function parseRestaurantPage(html, rid) {
  const t = (html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || '';
  let name = textOf(t).replace(/\s*Nutrition Facts[\s\S]*$/i, '').trim();
  const h1 = (html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i) || [])[1];
  if (!name && h1) name = textOf(h1).replace(/\s*Nutrition Facts[\s\S]*$/i, '').trim();
  const items = [];
  const seen = new Set();
  let section = '', cal = null;
  // walk the page in order: section headings, menu list entries (with calories), and item links
  const re = new RegExp(
    '<h2\\b[^>]*>([\\s\\S]*?)</h2>' +                                       // 1: section heading (layout A)
    '|<a\\b[^>]*class="[^"]*toggle_category[^"]*"[^>]*>([\\s\\S]*?)</a>' +   // 2: section heading (layout B)
    '|<li\\b[^>]*class="filter_target"[^>]*?data-calories="([^"]*)"' +       // 3: calories of the next item
    '|<a\\b[^>]*href="/' + rid + '/([a-z0-9-]+)/?"', 'gi');                   // 4: item link
  for (const m of html.matchAll(re)) {
    if (m[1] != null || m[2] != null) { section = textOf(m[1] ?? m[2]).replace(/\s*\d+\s+items?$/i, '').trim(); cal = null; continue; }
    if (m[3] != null) { cal = m[3]; continue; }
    const slug = m[4].toLowerCase();
    if (NOT_ITEMS.has(slug)) continue;
    if (!section) continue;                       // links above the menu (navigation)
    if (seen.has(slug)) { cal = null; continue; }
    seen.add(slug);
    items.push({ slug, section, cal });
    cal = null;
  }
  return { name, items };
}

const num = s => { if (s == null) return null; const t = String(s).replace(/,/g, ''); if (/^\s*<\s*1/.test(t)) return 0; const m = t.match(/-?\d+(\.\d+)?/); return m ? +m[0] : null; };

// An item page: either a nutrition table, or (for items sold in sizes) links to one page per size
function parseItemPage(html, rid, slug, restaurantName) {
  const h1 = (html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || '';
  let title = textOf(h1).replace(/\s*Nutrition Facts.*$/i, '').trim();
  if (restaurantName && title.toLowerCase().startsWith(restaurantName.toLowerCase())) title = title.slice(restaurantName.length).trim();
  const facts = {};
  const tbl = (html.match(/<table\b[^>]*class="[^"]*item_nutrition[^"]*"[^>]*>([\s\S]*?)<\/table>/i) || [])[1];
  if (tbl) {                                         // layout A: nutrition facts table
    for (const row of tbl.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells = [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(c => textOf(c[1]));
      if (cells.length >= 2 && cells[0]) facts[cells[0].toLowerCase()] = cells[1];
    }
  } else {                                           // layout B: "<p>Protein: 57g</p>" lines under a "Nutrition Facts" heading
    const i = html.search(/id="vue-item"/i);
    if (i >= 0) {
      const part = html.slice(i, i + 20000);
      const nf = part.search(/<h2\b[^>]*>\s*Nutrition Facts\s*<\/h2>/i);
      if (nf >= 0) {
        const block = part.slice(nf).replace(/^<h2\b[^>]*>[\s\S]*?<\/h2>/i, '').split(/<h2\b/i)[0];
        for (const p of block.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
          const m = textOf(p[1]).match(/^([^:]{2,40}):\s*(.+)$/);
          if (m) facts[m[1].trim().toLowerCase()] = m[2].trim();
        }
      }
    }
  }
  if (facts['protein'] == null && facts['calories'] == null) {
    const sizes = [];
    const re = new RegExp('href="/' + rid + '/' + slug + '/([a-z0-9-]+)/?"', 'gi');
    for (const m of html.matchAll(re)) if (!sizes.includes(m[1].toLowerCase())) sizes.push(m[1].toLowerCase());
    return { title, sizes };
  }
  let serving = facts['serving size'] || '';
  if (/^n\/?a$/i.test(serving)) serving = '';
  if (/^\d+(\.\d+)?$/.test(serving)) serving += ' g';          // some pages give the weight as a bare number of grams
  const g = serving.match(/(\d+(?:\.\d+)?)\s*(?:g|grams?)\b/i);
  return {
    title,
    nutrition: {
      s: serving,
      w: g ? +g[1] : null,
      cal: num(facts['calories']),
      p: num(facts['protein']),
      f: num(facts['total fat']),
      c: num(facts['total carbohydrates'] ?? facts['total carbohydrate'] ?? facts['carbohydrates']),
      fb: num(facts['dietary fiber']) ?? 0,
    },
  };
}
// PARSE-END

// ---------------------------------------------------------------- polite fetching
const sleep = ms => new Promise(r => setTimeout(r, ms));
const stamp = () => new Date().toTimeString().slice(0, 8);
const log = msg => console.log(`${stamp()} ${msg}`);
let where = '';                       // progress label, e.g. "[3/160 McDonald's 12/120]"
let lastRequest = 0, requests = 0, refusals = 0;
const TIMEOUT_MS = +process.env.FFN_TIMEOUT_MS || 30000, TRIES = 4;
class StopRun extends Error {}
async function get(url, opt) {
  if (requests >= opt.maxRequests) throw new StopRun(`reached --max-requests ${opt.maxRequests}`);
  const short = url.replace(SITE, '') || '/';
  for (let attempt = 1; ; attempt++) {
    const wait = lastRequest + opt.delay + Math.random() * 500 - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequest = Date.now(); requests++;
    const t0 = Date.now(), secs = () => ((Date.now() - t0) / 1000).toFixed(1) + ' s';
    const tag = `${where ? where + ' ' : ''}GET ${short}${attempt > 1 ? ` (try ${attempt}/${TRIES})` : ''}`;
    let res, text;
    try {
      res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept': 'text/html' }, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
      text = await res.text();
    } catch (e) {
      const why = e.name === 'TimeoutError' || e.name === 'AbortError' ? `no answer within ${TIMEOUT_MS / 1000} s` : `${e.name}: ${e.cause && e.cause.code || e.message}`;
      if (attempt < TRIES) { const p = 5000 * attempt; log(`${tag} → ${why}; waiting ${p / 1000} s, then trying again`); await sleep(p); continue; }
      log(`${tag} → ${why}; giving up on this page`);
      throw new StopRun(`could not reach ${short} after ${TRIES} tries (${why}). Check your internet connection and run again`);
    }
    if (res.ok) {
      refusals = 0;
      if (!opt.quiet) log(`${tag} → ${res.status} (${secs()})`);
      if (/just a moment|cf-chl|captcha/i.test(text.slice(0, 3000)) && !/item_nutrition|vue-item|rest_item_list/.test(text))
        throw new StopRun('the site answered with a bot check (Cloudflare) instead of the page; try again later');
      return text;
    }
    if (res.status === 404 || res.status === 410) { log(`${tag} → ${res.status} not found, skipped`); return null; }
    if (res.status === 403 || res.status === 429 || res.status >= 500) {
      if (res.status !== 500) refusals++;
      if (refusals >= 5) throw new StopRun(`the site refused ${refusals} requests in a row (HTTP ${res.status}); stopping to be polite. Try again later`);
      if (attempt < TRIES) { const p = Math.min(120000, 15000 * 2 ** (attempt - 1)); log(`${tag} → HTTP ${res.status}; waiting ${p / 1000} s, then trying again`); await sleep(p); continue; }
    }
    log(`${tag} → HTTP ${res.status}, skipped`);
    return null;
  }
}
// Firebase calls: never wait forever
function withTimeout(promise, ms, what) {
  let t; return Promise.race([promise.finally(() => clearTimeout(t)),
    new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${what} took longer than ${ms / 1000} s (check your internet, Firebase config and Firestore rules)`)), ms); })]);
}

async function checkRobots(opt) {
  const txt = await get(SITE + '/robots.txt', opt) || '';
  const dis = []; let applies = false;
  for (const line of txt.split(/\r?\n/)) {
    const [k, ...rest] = line.split(':'); const v = rest.join(':').trim();
    if (/^user-agent$/i.test(k.trim())) applies = v === '*' || /pfc-food-updater/i.test(v);
    else if (applies && /^disallow$/i.test(k.trim()) && v) dis.push(v);
  }
  return p => dis.some(d => p.startsWith(d));
}

// ---------------------------------------------------------------- state and output
async function readJson(file, dflt) { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return dflt; } }
async function writeAtomic(file, text) { const tmp = file + '.tmp'; await fs.writeFile(tmp, text); await fs.rename(tmp, file); }
const hash = obj => crypto.createHash('sha1').update(JSON.stringify(obj)).digest('hex').slice(0, 16);
const daysOld = iso => iso ? (Date.now() - Date.parse(iso)) / 864e5 : Infinity;
const r1 = v => v == null ? null : Math.round(v * 10) / 10;

// Compact item rows used by both the offline foods.js and Firebase:
// n name, k menu section, s serving text, w serving grams (null if the site gives none), p/f/c/fb grams per serving, cal, u page path
function restaurantRows(r) {
  const rows = [];
  for (const it of Object.values(r.items)) {
    for (const v of it.variants || []) {
      const n = v.nutrition;
      if (n.p == null || n.f == null || n.c == null) continue;
      rows.push({ n: v.title || it.title || it.slug, k: it.section, s: n.s || '1 serving', w: n.w, p: r1(n.p), f: r1(n.f), c: r1(n.c), fb: r1(Math.min(n.fb || 0, n.c)), cal: n.cal, u: v.path });
    }
  }
  rows.sort((a, b) => a.k.localeCompare(b.k) || a.n.localeCompare(b.n));
  return rows;
}

function buildFastFood(state) {
  const restaurants = [];
  for (const [id, r] of Object.entries(state.restaurants).sort()) {
    const items = restaurantRows(r);
    if (!items.length) continue;
    restaurants.push({ id, name: r.name, updated: r.updated, hash: hash(items), items });
  }
  return { source: 'fastfoodnutrition.org', url: SITE, restaurants };
}

const OFF_MARKER = '// ===== OPEN FOOD FACTS: generated by update-foods.mjs --off — do not edit this part =====';
function fastFoodText(ff) {
  return MARKER + '\nwindow.FAST_FOOD = {"source":' + JSON.stringify(ff.source) + ',"url":' + JSON.stringify(ff.url) + ',"restaurants":[\n' +
    ff.restaurants.map(r => '{"id":' + JSON.stringify(r.id) + ',"name":' + JSON.stringify(r.name) + ',"updated":' + JSON.stringify(r.updated) +
      ',"hash":' + JSON.stringify(r.hash) + (r.local ? ',"local":true' : '') + (r.url ? ',"url":' + JSON.stringify(r.url) : '') + ',"items":[\n' + r.items.map(i => JSON.stringify(i)).join(',\n') + ']}').join(',\n') + '\n]};\n';
}
function offText(rows, info) {
  return OFF_MARKER + '\n// Contains data from Open Food Facts (https://world.openfoodfacts.org), available under the Open Database License\n' +
    '// (https://opendatacommons.org/licenses/odbl/1-0/). ' + info + '\n' +
    '// Values per 100 g; w = grams in one serving if known; k = category in this app; id = barcode.\n' +
    'window.OFF_FOODS = [\n' + rows.map(r => JSON.stringify(r)).join(',\n') + '\n];\n\n';
}
// foods.js = [hand-made part: FOOD_DATA] [USDA part] [Open Food Facts part] [fast food part]; only the parts given are replaced
async function writeFoodsJs(file, parts) {
  let old = '';
  try { old = await fs.readFile(file, 'utf8'); } catch { /* new file */ }
  let iU = old.indexOf(USDA_MARKER);
  if (iU < 0) { iU = old.search(/^\/\/ Full USDA list/m); if (iU < 0) iU = old.search(/^window\.USDA_FOODS/m); }   // older foods.js
  const iO = old.indexOf(OFF_MARKER), iF = old.indexOf(MARKER);
  const starts = [iU, iO, iF].filter(i => i >= 0);
  const part = s => s < 0 ? '' : old.slice(s, Math.min(old.length, ...starts.filter(i => i > s)));
  const head = old.slice(0, Math.min(old.length, ...starts)) || 'window.FOOD_DATA = window.FOOD_DATA || [];\n\n';
  const next = head + (parts.usda ?? part(iU)) + (parts.off ?? part(iO)) + (parts.ff ?? part(iF));
  if (next === old) return false;
  await writeAtomic(file, next);
  return true;
}

// ---------------------------------------------------------------- Open Food Facts export
const OFF_CSV = process.env.OFF_CSV || 'https://static.openfoodfacts.org/data/en.openfoodfacts.org.products.csv.gz';   // env: only for testing
const OFF_DELTA = process.env.OFF_DELTA || 'https://static.openfoodfacts.org/data/delta/';
// category tags (general → specific, e.g. "en:dairies,en:fermented-milk-products,en:yogurts") → this app's categories
const OFF_RULES = [
  [/chocolate|candies|confectioner|sweet-snack|dessert|ice-cream|frozen-dessert|cake|biscuit|cookie|sweet-pastr|pastries|jam|honey|sweet-spread|syrup|sugar|marshmallow|gummies|candy/, 'Sweets'],
  [/meal|pizza|soup|sandwich|prepared|dishes|lasagn|burrito|frozen-food|ready|instant-noodle|salads?-prepared/, 'Mixed dishes'],
  [/beverage|drink|juice|nectar|plant-based-milk|milk-substitute|soda|water|coffee|tea|smoothie/, 'Beverages'],
  [/seafood|fish|shrimp|tuna|salmon|crustacean|mollusc|sardine/, 'Seafood'],
  [/meat|poultry|chicken|beef|pork|sausage|ham|bacon|turkey|jerky|charcuterie/, 'Meats'],
  [/cheese|yogurt|yoghurt|dair|egg|cream|milk|kefir/, 'Dairy food and eggs'],
  [/fats|oil|butter|margarine|ghee|lard/, 'Oils and butters'],
  [/nut|seed|legume|bean|pulse|lentil|chickpea|hummus|tofu|peanut/, 'Nuts and beans'],
  [/fruit|berr|apple|banana|grape|citrus|raisin/, 'Fruits'],
  [/vegetable|salad|tomato|potato|mushroom|pickle|olive/, 'Vegetables'],
  [/condiment|sauce|ketchup|mustard|mayonnaise|dressing|sweetener|spice|seasoning|vinegar|salt|herb/, 'Condiments'],
  [/cereal|bread|pasta|flour|rice|grain|cracker|snack|bakery|breakfast|chip|crisp|noodle|tortilla|bagel/, 'Carbs and flours'],
];
function offCategory(tags) {
  const list = (Array.isArray(tags) ? tags : String(tags || '').split(',')).map(t => t.trim().replace(/^[a-z]{2}:/, '')).filter(Boolean);
  for (let i = list.length - 1; i >= 0; i--)            // most specific tag first
    for (const [re, cat] of OFF_RULES) if (re.test(list[i])) return cat;
  return null;
}
const fnum = v => { if (v == null || v === '') return null; const n = +v; return Number.isFinite(n) ? n : null; };
// one product → pool record, or null if it doesn't pass the filters
function offRecord(x, country) {
  const name = String(x.name || '').replace(/\s+/g, ' ').trim();
  if (!x.code || name.length < 2) return null;
  const countries = Array.isArray(x.countries) ? x.countries.join(',') : String(x.countries || '');
  if (country !== 'all' && !countries.split(',').some(c => c.trim().replace(/^[a-z]{2}:/, '') === country)) return null;
  const p = fnum(x.p), f = fnum(x.f), c = fnum(x.c);
  if (p == null || f == null || c == null || p < 0 || f < 0 || c < 0 || p + f + c > 105 || p + f + c <= 0) return null;   // missing or impossible values
  const k = offCategory(x.categories);
  if (!k) return null;                                   // no usable category: usually an incomplete product
  const fb = Math.min(Math.max(fnum(x.fb) || 0, 0), c);
  const brand = (Array.isArray(x.brands) ? x.brands[0] : String(x.brands || '').split(',')[0] || '').replace(/^[a-z]{2}:/, '').trim();
  const w = fnum(x.sq);
  const r = { id: String(x.code), n: name, k, p: +p.toFixed(2), f: +f.toFixed(2), c: +c.toFixed(2) };
  if (brand) r.b = brand;
  if (fb) r.fb = +fb.toFixed(2);
  if (w && w > 0 && w < 2000) r.w = +w.toFixed(1);
  r.u = fnum(x.scans) || 0;
  return r;
}
// read a gzipped file from the web line by line, as it downloads
async function* gzLines(url) {
  const { Readable } = await import('node:stream');
  const zlib = await import('node:zlib');
  const readline = await import('node:readline');
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const total = +res.headers.get('content-length') || 0;
  let got = 0, lastLog = Date.now();
  const src = Readable.fromWeb(res.body);
  src.on('data', ch => {
    got += ch.length;
    if (Date.now() - lastLog > 15000) { lastLog = Date.now(); log(`  downloaded ${(got / 1e6).toFixed(0)} MB${total ? ` of ${(total / 1e6).toFixed(0)} MB` : ''}`); }
  });
  const rl = readline.createInterface({ input: src.pipe(zlib.createGunzip()), crlfDelay: Infinity });
  for await (const line of rl) yield line;
}
async function offFullImport(opt, pool) {
  log(`Open Food Facts: reading the full export (about 1 GB; this takes a while)… ${OFF_CSV}`);
  let header = null, idx, lines = 0, kept = 0;
  for await (const line of gzLines(OFF_CSV)) {
    if (!header) {
      header = line.split('\t');
      idx = Object.fromEntries(['code', 'product_name', 'brands', 'countries_tags', 'categories_tags', 'serving_quantity', 'unique_scans_n',
        'proteins_100g', 'fat_100g', 'carbohydrates_100g', 'fiber_100g'].map(k => [k, header.indexOf(k)]));
      const missing = ['code', 'product_name', 'proteins_100g', 'fat_100g', 'carbohydrates_100g', 'countries_tags', 'categories_tags'].filter(k => idx[k] < 0);
      if (missing.length) throw new Error('The Open Food Facts export has changed; missing columns: ' + missing.join(', '));
      continue;
    }
    lines++;
    const v = line.split('\t'), g = k => idx[k] >= 0 ? v[idx[k]] : undefined;
    const r = offRecord({ code: g('code'), name: g('product_name'), brands: g('brands'), countries: g('countries_tags'), categories: g('categories_tags'),
      sq: g('serving_quantity'), scans: g('unique_scans_n'), p: g('proteins_100g'), f: g('fat_100g'), c: g('carbohydrates_100g'), fb: g('fiber_100g') }, opt.offCountry);
    if (r) { pool[r.id] = r; kept++; }
    if (lines % 250000 === 0) log(`  ${lines.toLocaleString()} products read, ${kept.toLocaleString()} kept`);
  }
  log(`Open Food Facts: ${lines.toLocaleString()} products read, ${kept.toLocaleString()} kept (country ${opt.offCountry}, complete protein/fat/carbs, known category)`);
}
async function offDeltaFiles(opt) {
  const txt = await get(OFF_DELTA + 'index.txt', { ...opt, quiet: true }) || '';
  // names look like openfoodfacts_products_<from>_<to>.json.gz; oldest first
  return txt.split(/\s+/).filter(n => /\.json\.gz$/.test(n)).map(n => ({ n, to: +(n.match(/_(\d+)\.json\.gz$/) || [])[1] || 0 })).sort((a, b) => a.to - b.to);
}
async function runOFF(opt) {
  const store = await readJson(opt.offPool, null);
  const fresh = !store || opt.offFull || store.country !== opt.offCountry;
  const st = fresh ? { country: opt.offCountry, lastDelta: 0, products: {} } : store;
  const deltas = await offDeltaFiles(opt);
  if (fresh) {
    const newest = deltas.length ? deltas[deltas.length - 1].to : 0;
    await offFullImport(opt, st.products);
    st.lastDelta = newest;                    // changes after the export are picked up by the next run's change files
  } else {
    const todo = deltas.filter(d => d.to > st.lastDelta);
    log(`Open Food Facts: ${todo.length} daily change file${todo.length === 1 ? '' : 's'} to apply`);
    for (const d of todo) {
      let n = 0, kept = 0;
      for await (const line of gzLines(OFF_DELTA + d.n)) {
        if (!line.trim()) continue;
        let x; try { x = JSON.parse(line); } catch { continue; }
        n++;
        const m = x.nutriments || {};
        const r = offRecord({ code: x.code, name: x.product_name || x.product_name_en, brands: x.brands, countries: x.countries_tags, categories: x.categories_tags,
          sq: x.serving_quantity, scans: x.unique_scans_n, p: m.proteins_100g, f: m.fat_100g, c: m.carbohydrates_100g, fb: m.fiber_100g }, opt.offCountry);
        if (r) { if (!r.u && st.products[r.id]) r.u = st.products[r.id].u; st.products[r.id] = r; kept++; }
        else if (x.code) delete st.products[String(x.code)];
      }
      st.lastDelta = d.to;
      log(`  ${d.n}: ${n.toLocaleString()} changed products, ${kept.toLocaleString()} kept`);
    }
  }
  await writeAtomic(opt.offPool, JSON.stringify(st));
  // one row per name + brand (the most scanned), then the opt.offMax most scanned products
  const best = new Map();
  for (const r of Object.values(st.products)) {
    const key = (r.n + '|' + (r.b || '')).toLowerCase();
    const o = best.get(key);
    if (!o || r.u > o.u) best.set(key, r);
  }
  const rows = [...best.values()].sort((a, b) => b.u - a.u || a.n.localeCompare(b.n)).slice(0, opt.offMax)
    .map(({ u, ...r }) => r).sort((a, b) => a.k.localeCompare(b.k) || a.n.localeCompare(b.n) || a.id.localeCompare(b.id));
  log(`Open Food Facts: ${Object.keys(st.products).length.toLocaleString()} products in the pool, ${rows.length.toLocaleString()} go into foods.js`);
  return offText(rows, `Country: ${opt.offCountry}; the ${rows.length} most-scanned products with complete protein, fat and carbs.`);
}

// ---------------------------------------------------------------- USDA FoodData Central (public domain)
// SR Legacy (frozen since 2018, about 7,800 foods) as CSV, plus Foundation Foods (new lab analyses, updated about twice a year) as JSON.
const USDA_PAGE = process.env.USDA_PAGE || 'https://fdc.nal.usda.gov/download-datasets';   // env: only for testing
const USDA_BASE = process.env.USDA_BASE || 'https://fdc.nal.usda.gov/fdc-datasets/';   // env: only for testing
const USDA_SR_FILE = 'FoodData_Central_sr_legacy_food_csv_2018-04.zip';
const USDA_FOUNDATION_FALLBACK = 'FoodData_Central_foundation_food_json_2026-10-29.zip';   // newest when this script was written
const USDA_MARKER = '// ===== USDA: generated by update-foods.mjs --usda — do not edit this part =====';
const USDA_GROUPS = {
  '0100': 'Dairy and Egg Products', '0200': 'Spices and Herbs', '0300': 'Baby Foods', '0400': 'Fats and Oils', '0500': 'Poultry Products',
  '0600': 'Soups, Sauces, and Gravies', '0700': 'Sausages and Luncheon Meats', '0800': 'Breakfast Cereals', '0900': 'Fruits and Fruit Juices',
  '1000': 'Pork Products', '1100': 'Vegetables and Vegetable Products', '1200': 'Nut and Seed Products', '1300': 'Beef Products', '1400': 'Beverages',
  '1500': 'Finfish and Shellfish Products', '1600': 'Legumes and Legume Products', '1700': 'Lamb, Veal, and Game Products', '1800': 'Baked Products',
  '1900': 'Sweets', '2000': 'Cereal Grains and Pasta', '2100': 'Fast Foods', '2200': 'Meals, Entrees, and Side Dishes', '2500': 'Snacks',
  '3500': 'American Indian/Alaska Native Foods', '3600': 'Restaurant Foods' };
const USDA_CODE_BY_NAME = Object.fromEntries(Object.entries(USDA_GROUPS).map(([k, v]) => [v.toLowerCase(), k]));
const USDA_BASE_CAT = { '0100': 'Dairy food and eggs', '0200': 'Condiments', '0400': 'Oils and butters', '0500': 'Meats', '0600': 'Condiments',
  '0700': 'Meats', '0800': 'Carbs and flours', '0900': 'Fruits', '1000': 'Meats', '1100': 'Vegetables', '1200': 'Nuts and beans', '1300': 'Meats',
  '1400': 'Beverages', '1500': 'Seafood', '1600': 'Nuts and beans', '1700': 'Meats', '1800': 'Carbs and flours', '1900': 'Sweets',
  '2000': 'Carbs and flours', '2100': 'Mixed dishes', '2200': 'Mixed dishes', '2500': 'Carbs and flours', '3500': 'Mixed dishes', '3600': 'Mixed dishes' };

// USDA food group + food name -> this app's category (null = leave out)
function usdaCategory(grp, name) {
  const n = name.toLowerCase();
  const has = (...res) => res.some(r => r.test(n));
  const first = n.split(',')[0];
  const juice = () => (first.includes('juice') || first.includes('nectar') || n.includes('juice drink')) && !n.includes('packed in');
  if (grp === '0300') return null;                                  // baby foods: left out
  if (grp === '0900' && juice()) return 'Beverages';
  if (grp === '0100') {
    if (n.startsWith('butter')) return 'Oils and butters';
    if (has(/dried/, /\bdry\b/, /powder/, /condensed/, /evaporated/)) return 'Dairy food and eggs';
    if (has(/^milk\b.*\bfluid\b/, /^milk, (whole|reduced|lowfat|nonfat|buttermilk)/, /^beverage/, /eggnog/, /^milk shakes/, /^milk, chocolate/)) return 'Beverages';
    return 'Dairy food and eggs';
  }
  if (grp === '0400') {
    if (has(/salad dressing/, /mayonnaise/, /sandwich spread/, /^dressing/, /dip\b/)) return 'Condiments';
    return 'Oils and butters';
  }
  if (grp === '0600') {
    if (n.startsWith('soup') || has(/\bsoup\b/, /\bchowder\b/, /\bbroth\b/, /\bstock\b/, /\bbouillon\b/, /bisque/, /tortilla/, /\bchili\b/, /gumbo/, /noodle/, /minestrone/) ||
      (/^(campbell|healthy request|swanson|progresso)/.test(n) && !has(/sauce/, /gravy/, /salsa/))) return 'Mixed dishes';
    return 'Condiments';
  }
  if (grp === '1200' || grp === '1600') {
    if (has(/peanut butter/, /\w+ butter\b/, /tahini/, /\bspread\b/)) return 'Oils and butters';
    if (has(/soymilk/, /\bmilk\b/, /beverage/)) return 'Beverages';
    if (n.startsWith('oil')) return 'Oils and butters';
    return 'Nuts and beans';
  }
  if (grp === '1100') return juice() || has(/smoothie/) ? 'Beverages' : 'Vegetables';
  if (grp === '1900') return 'Sweets';
  if (grp === '2500') {
    if (has(/jerky/, /meat-based/, /\bmeat\b/, /pork skins/, /beef/, /sausage/, /chicken/)) return 'Meats';
    if (has(/trail mix/, /\bnuts?\b/, /seeds?\b/, /almond/, /peanut/)) return 'Nuts and beans';
    if (has(/banana chips/, /dried fruit/, /^snacks, fruit leather/)) return 'Fruits';
    if (has(/fruit roll/, /fruit snack/, /candy/, /yogurt.covered/, /chocolate/)) return 'Sweets';
    return 'Carbs and flours';
  }
  if (grp === '1800') {
    if (has(/\bcake\b/, /\bcookies?\b/, /\bpie\b/, /\bpastry\b/, /doughnut/, /danish/, /brownie/, /frosting/, /cheesecake/, /sweet rolls?/, /eclair/,
      /cream puff/, /strudel/, /turnover/, /toaster pastr/)) return 'Sweets';
    return 'Carbs and flours';
  }
  if (grp === '3500') {
    if (has(/cockles/, /sea cucumber/, /ascidian/, /oopah/, /tunicate/, /herring/, /chiton/, /mussel/, /shrimp/)) return 'Seafood';
    if (has(/buffalo/, /owl/, /sea lion/, /ptarmigan/, /grouse/, /mutton(?!.*stew)/)) return 'Meats';
    if (has(/melon/, /prickly pear/, /cactus fruit/)) return 'Fruits';
    if (has(/agave/, /turnip/, /nettle/, /willow/, /cattail/, /chokecherr.*leaves/)) return 'Vegetables';
    if (has(/nuts/, /pinon/, /seeds?\b/)) return 'Nuts and beans';
    if (has(/\bfish\b/, /salmon/, /whitefish/, /smelt/, /herring/, /seal/, /whale/, /walrus/, /oyster/, /clam/, /octopus/, /\broe\b/, /char\b/, /trout/,
      /sheefish/, /burbot/, /cisco/, /blackfish/))
      return has(/seal/, /whale/, /walrus/) && !has(/oil/) ? 'Meats' : (has(/\boil\b/) ? 'Oils and butters' : 'Seafood');
    if (has(/caribou/, /moose/, /elk/, /deer/, /bison/, /beaver/, /muskrat/, /duck/, /goose/, /squirrel/, /rabbit/, /bear/, /mutton/, /steelhead/, /stew/))
      return has(/stew/, /soup/) ? 'Mixed dishes' : 'Meats';
    if (has(/berr/, /fruit/, /chokecherr/, /plum/, /apple/, /rose hips/)) return 'Fruits';
    if (has(/corn/, /bread/, /tortilla/, /frybread/, /acorn/, /mush/, /blue corn/, /tamale/, /wheat/)) return 'Carbs and flours';
    if (has(/\boil\b/, /fat\b/, /tallow/, /lard/)) return 'Oils and butters';
    if (has(/tea\b/, /juice/)) return 'Beverages';
    if (has(/greens/, /leaves/, /root/, /shoots/, /stalks/, /cattail/, /fireweed/, /sourdock/, /willow/, /squash/, /lambsquarters/,
      /chiton|seaweed|mushroom|wild rice|beans|plant/)) return has(/wild rice/) ? 'Carbs and flours' : 'Vegetables';
    return 'Mixed dishes';
  }
  if (grp === '1400') return 'Beverages';
  if (grp === '0200') return 'Condiments';
  return USDA_BASE_CAT[grp] || null;
}

// --- minimal zip reading (the USDA files are ordinary zip files; no extra packages needed)
async function zipEntries(file) {
  const fh = await fs.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const tl = Math.min(size, 65557), tail = Buffer.alloc(tl);
    await fh.read(tail, 0, tl, size - tl);
    let e = -1;
    for (let i = tl - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error(`${path.basename(file)} is not a zip file (delete it and run again)`);
    const cdSize = tail.readUInt32LE(e + 12), cdOff = tail.readUInt32LE(e + 16);
    const cd = Buffer.alloc(cdSize);
    await fh.read(cd, 0, cdSize, cdOff);
    const out = new Map();
    // walk the directory by signature (the count in USDA's zips is not always right)
    for (let p = 0; p + 46 <= cd.length && cd.readUInt32LE(p) === 0x02014b50;) {
      const method = cd.readUInt16LE(p + 10), csize = cd.readUInt32LE(p + 20), nl = cd.readUInt16LE(p + 28), el = cd.readUInt16LE(p + 30), cl = cd.readUInt16LE(p + 32);
      const lho = cd.readUInt32LE(p + 42), name = cd.toString('utf8', p + 46, p + 46 + nl);
      p += 46 + nl + el + cl;
      if (!csize || name.endsWith('/')) continue;
      if (csize === 0xffffffff || lho === 0xffffffff) throw new Error(`${path.basename(file)}: very large zip files are not supported`);
      const lh = Buffer.alloc(30);
      await fh.read(lh, 0, 30, lho);
      out.set(name.split('/').pop(), { method, start: lho + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28), csize });
    }
    return out;
  } finally { await fh.close(); }
}
function zipStream(file, ent) {
  const s = createReadStream(file, { start: ent.start, end: ent.start + ent.csize - 1 });
  return ent.method === 8 ? s.pipe(zlib.createInflateRaw()) : s;
}
async function zipText(file, ent) {
  const chunks = [];
  for await (const ch of zipStream(file, ent)) chunks.push(ch);
  return Buffer.concat(chunks).toString('utf8');
}
function parseCsvLine(s) {
  const out = [];
  let i = 0;
  while (i <= s.length) {
    if (s[i] === '"') {
      let v = ''; i++;
      for (;;) {
        const j = s.indexOf('"', i);
        if (j < 0) { v += s.slice(i); i = s.length; break; }
        v += s.slice(i, j);
        if (s[j + 1] === '"') { v += '"'; i = j + 2; } else { i = j + 1; break; }
      }
      out.push(v); i++;
    } else {
      const j = s.indexOf(',', i);
      if (j < 0) { out.push(s.slice(i)); break; }
      out.push(s.slice(i, j)); i = j + 1;
    }
  }
  return out;
}
async function* zipCsv(file, ent) {
  const rl = readline.createInterface({ input: zipStream(file, ent), crlfDelay: Infinity });
  let head = null, buf = '';
  for await (const line of rl) {
    buf = buf ? buf + '\n' + line : line;
    if ((buf.split('"').length - 1) % 2) continue;          // a quoted value goes on to the next line
    const v = parseCsvLine(buf); buf = '';
    if (!head) { head = v.map(h => h.replace(/^﻿/, '')); continue; }
    const o = {};
    head.forEach((h, i) => { o[h] = v[i]; });
    yield o;
  }
}
async function exists(file) { try { await fs.access(file); return true; } catch { return false; } }
async function downloadOnce(url, file) {
  if (await exists(file)) { log(`USDA: using ${path.basename(file)} (already downloaded)`); return; }
  log(`USDA: downloading ${url}`);
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15 * 60000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await pipeline(Readable.fromWeb(res.body), createWriteStream(file + '.tmp'));
  await fs.rename(file + '.tmp', file);
}
// newest Foundation Foods release: from the download page, else from the FoodData Central API's newest publication date
async function usdaFoundationName(opt) {
  if (opt.usdaFoundation) return opt.usdaFoundation;
  const pick = names => [...new Set(names)].sort().at(-1);
  try {
    const res = await fetch(USDA_PAGE, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
    const html = res.ok ? await res.text() : '';
    const names = html.match(/FoodData_Central_foundation_food_json_\d{4}-\d{2}-\d{2}\.zip/g);
    if (names) return pick(names);
  } catch { /* try the API */ }
  try {
    const res = await fetch('https://api.nal.usda.gov/fdc/v1/foods/list?dataType=Foundation&pageSize=1&sortBy=publishedDate&sortOrder=desc&api_key=' +
      encodeURIComponent(opt.usdaKey), { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
    const j = res.ok ? await res.json() : [];
    const d = String((j[0] || {}).publicationDate || '');
    const m = d.match(/^(\d{4})-(\d{2})-(\d{2})/) || d.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (m) {
      const iso = m[1].length === 4 ? `${m[1]}-${m[2]}-${m[3]}` : `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
      const name = `FoodData_Central_foundation_food_json_${iso}.zip`;
      const head = await fetch(USDA_BASE + name, { method: 'HEAD', headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
      if (head.ok) return name;
    }
  } catch { /* fall back */ }
  // newest one already downloaded, else the one this script knows
  try {
    const have = (await fs.readdir(opt.usdaDir)).filter(n => /^FoodData_Central_foundation_food_json_\d{4}-\d{2}-\d{2}\.zip$/.test(n));
    if (have.length) return pick(have.concat(USDA_FOUNDATION_FALLBACK));
  } catch { /* none */ }
  log(`USDA: couldn't find the newest Foundation Foods file; using ${USDA_FOUNDATION_FALLBACK} (override with --usda-foundation NAME)`);
  return USDA_FOUNDATION_FALLBACK;
}
const USDA_NUTRIENTS = { 1003: 'p', 1004: 'f', 1085: 'f2', 1005: 'c', 1050: 'c2', 1079: 'fb' };
function usdaPortionText(amount, unit, modifier, desc) {
  const a = +amount, u = unit && !/^(undetermined|RACC)$/i.test(unit) ? unit : '';
  const what = [u, modifier || desc].filter(Boolean).join(' ').trim();
  if (!what) return '1 serving';
  return (Number.isFinite(a) && a > 0 ? String(+a.toFixed(3)) + ' ' : '') + what;
}
const r2 = v => Math.round(v * 100) / 100;
function usdaRowOf(id, name, grp, nut, portion) {
  const k = grp ? usdaCategory(grp, name) : null;
  if (!k) return null;
  const p = nut.p, f = nut.f ?? nut.f2, c = nut.c ?? nut.c2;
  if (p == null || f == null || c == null) return null;
  const row = { n: name, k, s: portion ? portion.text : '100 g' };
  if (portion) row.w = r2(portion.g);
  Object.assign(row, { p: r2(p), f: r2(f), c: r2(c) });
  const fb = Math.min(nut.fb || 0, c);
  if (fb > 0) row.fb = r2(fb);
  row.id = id;
  return row;
}
async function runUSDA(opt) {
  const common = new Set(((await readFoodsJs(opt.foods).catch(() => ({}))).FOOD_DATA || []).map(d => String(d.name).toLowerCase()));
  const srFile = path.join(opt.usdaDir, USDA_SR_FILE);
  await downloadOnce(USDA_BASE + USDA_SR_FILE, srFile);
  const fName = await usdaFoundationName(opt);
  const fFile = path.join(opt.usdaDir, fName);
  await downloadOnce(USDA_BASE + fName, fFile);

  // SR Legacy (CSV tables)
  log('USDA: reading SR Legacy…');
  const z = await zipEntries(srFile);
  const need = n => { const e = z.get(n); if (!e) throw new Error(`USDA's file has changed: ${n} is missing from ${USDA_SR_FILE}`); return e; };
  const cats = new Map(), ndb = new Map(), units = new Map(), sr = new Map();
  for await (const r of zipCsv(srFile, need('food_category.csv'))) cats.set(r.id, String(r.code).padStart(4, '0'));
  for await (const r of zipCsv(srFile, need('sr_legacy_food.csv'))) ndb.set(r.fdc_id, String(r.NDB_number).padStart(5, '0'));
  for await (const r of zipCsv(srFile, need('measure_unit.csv'))) units.set(r.id, r.name);
  for await (const r of zipCsv(srFile, need('food.csv'))) {
    if (r.data_type === 'sr_legacy_food') sr.set(r.fdc_id, { name: r.description, grp: cats.get(r.food_category_id), nut: {}, portion: null });
  }
  for await (const r of zipCsv(srFile, need('food_nutrient.csv'))) {
    const f = sr.get(r.fdc_id), k = USDA_NUTRIENTS[r.nutrient_id];
    if (f && k && r.amount !== '' && r.amount != null) f.nut[k] = +r.amount;
  }
  for await (const r of zipCsv(srFile, need('food_portion.csv'))) {
    const f = sr.get(r.fdc_id), g = +r.gram_weight, seq = +r.seq_num || 99;
    if (!f || !(g > 0) || (f.portion && f.portion.seq <= seq)) continue;
    f.portion = { seq, g, text: usdaPortionText(r.amount, units.get(r.measure_unit_id), r.modifier, r.portion_description) };
  }

  // Foundation Foods (one JSON file)
  log(`USDA: reading Foundation Foods (${fName})…`);
  const fz = await zipEntries(fFile);
  const jsonEnt = [...fz.entries()].find(([n]) => n.endsWith('.json'));
  if (!jsonEnt) throw new Error(`${fName} has no JSON file inside`);
  const fj = JSON.parse(await zipText(fFile, jsonEnt[1]));
  const foundation = fj.FoundationFoods || Object.values(fj).find(Array.isArray) || [];

  const out = new Map();              // lower-case name -> row
  const byNdb = new Map();            // NDB number -> name key, so a Foundation food replaces the same SR food
  let skipped = 0, dup = 0;
  for (const [fdc, f] of sr) {
    const row = usdaRowOf(ndb.get(fdc) || 'fdc' + fdc, f.name, f.grp, f.nut, f.portion);
    if (!row) { skipped++; continue; }
    if (common.has(row.n.toLowerCase())) { dup++; continue; }
    out.set(row.n.toLowerCase(), row);
    if (ndb.get(fdc)) byNdb.set(ndb.get(fdc), row.n.toLowerCase());
  }
  let fCount = 0;
  for (const x of foundation) {
    const nut = {};
    for (const n of x.foodNutrients || []) { const k = USDA_NUTRIENTS[n.nutrient && n.nutrient.id]; if (k && n.amount != null) nut[k] = +n.amount; }
    let portion = null;
    const ps = (x.foodPortions || []).filter(q => +q.gramWeight > 0)
      .map(q => ({ seq: +q.sequenceNumber || 99, racc: /^RACC$/i.test(q.measureUnit && q.measureUnit.name || ''), g: +q.gramWeight,
        text: usdaPortionText(q.amount ?? q.value, q.measureUnit && q.measureUnit.name, q.modifier, q.portionDescription) }))
      .sort((a, b) => a.racc - b.racc || a.seq - b.seq);
    if (ps.length) portion = ps[0];
    const grp = USDA_CODE_BY_NAME[String(x.foodCategory && x.foodCategory.description || '').toLowerCase()];
    const row = usdaRowOf('fdc' + x.fdcId, String(x.description || '').trim(), grp, nut, portion);
    if (!row) { skipped++; continue; }
    if (common.has(row.n.toLowerCase())) { dup++; continue; }
    const same = x.ndbNumber && byNdb.get(String(x.ndbNumber).padStart(5, '0'));
    if (same) out.delete(same);
    out.set(row.n.toLowerCase(), row);
    fCount++;
  }
  const rows = [...out.values()].sort((a, b) => a.k.localeCompare(b.k) || a.n.localeCompare(b.n));
  log(`USDA: ${rows.length.toLocaleString()} foods (${fCount} from Foundation Foods); ${skipped} left out (baby foods or missing protein/fat/carbs), ${dup} already in the common list`);
  const date = (fName.match(/\d{4}-\d{2}-\d{2}/) || [''])[0];
  return USDA_MARKER + '\n// Full USDA list: SR Legacy (2018) + Foundation Foods (' + date + '), USDA Agricultural Research Service, FoodData Central (public domain).\n' +
    '// Values per 100 g; s/w = a common portion and its grams. k = category in this app (mapped from USDA food groups).\n' +
    'window.USDA_FOODS = [\n' + rows.map(r => JSON.stringify(r)).join(',\n') + '\n];\n\n';
}

// read foods.js the way a browser would (it only assigns window.* variables)
async function readFoodsJs(file) {
  const src = await fs.readFile(file, 'utf8');
  const ctx = { window: {} };
  vm.runInNewContext(src, ctx, { timeout: 60000 });
  return ctx.window;
}

// ---------------------------------------------------------------- Cloudflare (static files on a Workers site)
// The online app asks Cloudflare for small files instead of loading all of foods.js:
//   manifest.json            which data version is current, the restaurant list, counts (cached 5 minutes)
//   v/<version>/s/<key>.json  search pieces: every food with a word starting with <key> ("chi" -> chicken, chili, ...)
//   v/<version>/usda.json     the full USDA list (Settings > Food list > All USDA foods)
//   v/<version>/ff/<id>.json  one restaurant's menu
// Files under v/<version>/ never change (a new version gets a new folder), so browsers and Cloudflare keep them for a year.
// Static files on Cloudflare Workers are free and unlimited, and no code runs on Cloudflare at all.
const CF_SHARD_MAX = 1500;           // a search piece with more foods than this is split by one more letter
const CF_KEEP_VERSIONS = 2;          // keep the previous version too, so pages that are open during an update keep working
const normText = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
// words too common to search by (the app picks another word of the search for the lookup; must match foods_config.js)
const CF_STOP = new Set(['and', 'with', 'without', 'or', 'of', 'in', 'the', 'to', 'from', 'for', 'made', 'added', 'not', 'no', 'oz', 'fl', 'ns', 'nfs']);
const tokensOf = s => normText(s).split(/[^a-z0-9]+/).filter(t => t.length >= 2 && !CF_STOP.has(t));
const CF_HEADERS = `# Made by update-foods.mjs. Lets the PFC app (any web address, also a file opened from disk) read these files.
/*
  Access-Control-Allow-Origin: *
  X-Content-Type-Options: nosniff
/v/*
  ! Cache-Control
  Cache-Control: public, max-age=31536000, immutable
/manifest.json
  ! Cache-Control
  Cache-Control: public, max-age=300, stale-while-revalidate=86400
`;
const CF_WRANGLER = `{
  // Cloudflare settings for the PFC food data. "name" becomes the address: https://<name>.<your-subdomain>.workers.dev
  "name": "pfc-foods",
  "compatibility_date": "2025-11-01",
  // static files only: no Worker code runs, so requests are free and unlimited
  "assets": { "directory": "./public", "not_found_handling": "none" }
}
`;
async function buildCloudflare(opt) {
  const W = await readFoodsJs(opt.foods);
  const usda = W.USDA_FOODS || [], off = W.OFF_FOODS || [], ffR = (W.FAST_FOOD && W.FAST_FOOD.restaurants) || [];
  const rows = [], hay = [];
  for (const r of usda) { rows.push(JSON.stringify({ t: 'u', ...r })); hay.push(r.n); }
  for (const r of off) { rows.push(JSON.stringify({ t: 'o', ...r })); hay.push(r.n + ' ' + (r.b || '')); }
  for (const R of ffR) for (const it of R.items) { rows.push(JSON.stringify({ t: 'f', r: R.id, ...it })); hay.push(R.name + ' ' + it.n); }

  // search pieces by word start: 2 letters, or more where a piece would be too big
  const byKey = new Map();
  hay.forEach((h, i) => { for (const t of new Set(tokensOf(h))) { const k = t.slice(0, 2); (byKey.get(k) || byKey.set(k, []).get(k)).push([i, t]); } });
  // split: piece key -> the letters of its longer pieces, biggest first ("chi" -> "cplm…" for chic…, chip…, chil…, chim…)
  const shards = new Map(), split = {};
  const place = (key, list) => {
    const ids = new Set(list.map(x => x[0]));
    if (ids.size <= CF_SHARD_MAX || key.length >= 5) { shards.set(key, ids); return; }
    const here = new Set(), sub = new Map();
    for (const [i, t] of list) {
      if (t.length <= key.length) here.add(i);
      else { const k = t.slice(0, key.length + 1); (sub.get(k) || sub.set(k, []).get(k)).push([i, t]); }
    }
    split[key] = [...sub].sort((a, b) => b[1].length - a[1].length).map(([k]) => k.slice(-1)).join('');
    if (here.size) shards.set(key, here);
    for (const [k, l] of sub) place(k, l);
  };
  for (const [k, l] of byKey) place(k, l);

  const files = new Map();
  for (const [k, ids] of shards) files.set(`s/${k}.json`, '[' + [...ids].sort((a, b) => a - b).map(i => rows[i]).join(',\n') + ']');
  files.set('usda.json', '[' + usda.map(r => JSON.stringify(r)).join(',\n') + ']');
  for (const R of ffR) files.set(`ff/${R.id}.json`, '[' + R.items.map(r => JSON.stringify(r)).join(',\n') + ']');
  const hsh = crypto.createHash('sha1');
  for (const k of [...files.keys()].sort()) hsh.update(k + '\0' + files.get(k) + '\0');
  const version = hsh.digest('hex').slice(0, 10);

  const pub = path.join(opt.cfDir, 'public');
  const vdir = path.join(pub, 'v', version);
  await fs.mkdir(pub, { recursive: true });
  if (!await exists(path.join(opt.cfDir, 'wrangler.jsonc')) && !await exists(path.join(opt.cfDir, 'wrangler.toml')) && !await exists(path.join(opt.cfDir, 'wrangler.json')))
    await fs.writeFile(path.join(opt.cfDir, 'wrangler.jsonc'), CF_WRANGLER);
  await fs.writeFile(path.join(pub, '_headers'), CF_HEADERS);
  const old = await readJson(path.join(pub, 'manifest.json'), null);
  const changed = !old || old.version !== version || !await exists(vdir);
  if (changed) {
    await fs.rm(vdir, { recursive: true, force: true });
    for (const [rel, text] of files) {
      const f = path.join(vdir, rel);
      await fs.mkdir(path.dirname(f), { recursive: true });
      await fs.writeFile(f, text);
    }
    const manifest = {
      version, path: `v/${version}/`, built: new Date().toISOString(), split,
      // pieces that are still big (a very common word): the app looks up another word of the search instead when it can
      big: Object.fromEntries([...shards].filter(([, ids]) => ids.size > CF_SHARD_MAX).map(([k, ids]) => [k, ids.size]).sort()),
      counts: { usda: usda.length, openFoodFacts: off.length, fastFood: ffR.reduce((s, R) => s + R.items.length, 0), files: files.size },
      restaurants: ffR.map(R => ({ id: R.id, name: R.name, count: R.items.length, updated: R.updated })),
      previous: old && old.version !== version ? old.version : (old && old.previous) || null,
      credits: [
        'USDA FoodData Central (SR Legacy, Foundation Foods), USDA Agricultural Research Service, public domain: https://fdc.nal.usda.gov',
        'Contains data from Open Food Facts (https://world.openfoodfacts.org), available under the Open Database License (https://opendatacommons.org/licenses/odbl/1-0/)',
        'Restaurant menus: fastfoodnutrition.org',
      ],
    };
    await writeAtomic(path.join(pub, 'manifest.json'), JSON.stringify(manifest));
    await fs.writeFile(path.join(pub, 'index.html'), '<!doctype html><meta charset="utf-8"><title>PFC food data</title>' +
      '<p>Food data for the PFC app (version ' + version + ').</p><ul>' + manifest.credits.map(c => '<li>' + c.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</li>').join('') + '</ul>\n');
  }
  // remove old versions, keeping the newest few
  const keep = new Set([version, old && old.version !== version ? old.version : old && old.previous].filter(Boolean).slice(0, CF_KEEP_VERSIONS));
  for (const d of await fs.readdir(path.join(pub, 'v')).catch(() => [])) if (!keep.has(d)) await fs.rm(path.join(pub, 'v', d), { recursive: true, force: true });
  const big = [...files.entries()].reduce((m, e) => e[1].length > m[1] ? [e[0], e[1].length] : m, ['', 0]);
  log(`Cloudflare: version ${version}${changed ? '' : ' (no change)'}: ${files.size.toLocaleString()} files, ${shards.size.toLocaleString()} search pieces ` +
    `(largest file ${big[0]}, ${(big[1] / 1024).toFixed(0)} KB before compression) in ${pub}`);
  return { version, changed };
}
async function deployCloudflare(opt) {
  const win = process.platform === 'win32';
  log('Cloudflare: uploading with wrangler (only new or changed files are sent)…');
  await new Promise((resolve, reject) => {
    const p = spawn(win ? 'npx.cmd' : 'npx', ['--yes', 'wrangler', 'deploy'], { cwd: opt.cfDir, stdio: 'inherit', shell: win });
    p.on('error', reject);
    p.on('exit', code => code === 0 ? resolve() : reject(new Error(`wrangler deploy failed (exit code ${code}). ` +
      `If it asked you to log in, run "npx wrangler login" once, then run this again.`)));
  });
}

// ---------------------------------------------------------------- your own menus (local-foods/*.csv)
const slugOf = s => normText(s).replace(/^the\s+/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const sameName = s => normText(s).replace(/^the\s+/, '').replace(/[^a-z0-9]/g, '');
async function readLocalFoods(opt) {
  let names;
  try { names = (await fs.readdir(opt.localDir)).filter(n => /\.csv$/i.test(n)).sort(); } catch { return []; }
  const byVendor = new Map();
  for (const n of names) {
    const file = path.join(opt.localDir, n);
    const text = (await fs.readFile(file, 'utf8')).replace(/^﻿/, '');
    const updated = (await fs.stat(file)).mtime.toISOString().slice(0, 10);
    // the same CSV reader as for USDA's files (quoted values may hold commas or line breaks)
    const lines = text.split(/\r?\n/);
    let head = null, buf = '', count = 0, skipped = 0;
    for (const line of lines) {
      buf = buf ? buf + '\n' + line : line;
      if ((buf.split('"').length - 1) % 2) continue;
      const v = parseCsvLine(buf); buf = '';
      if (!head) { head = v.map(h => h.trim().toLowerCase()); continue; }
      if (!v.some(x => String(x).trim())) continue;
      const g = (...keys) => { for (const k of keys) { const i = head.indexOf(k); if (i >= 0 && v[i] != null && String(v[i]).trim() !== '') return String(v[i]).trim(); } return ''; };
      const numv = (...keys) => { const x = g(...keys); if (x === '') return null; const m = x.replace(/,/g, '').match(/-?\d+(\.\d+)?/); return m ? +m[0] : null; };
      const vendor = g('vendor', 'restaurant', 'brand') || path.basename(n, path.extname(n));
      const item = g('item', 'name', 'food', 'flavor');
      const p = numv('protein g', 'protein'), f = numv('fat g', 'fat'), c = numv('carbs g', 'carbs', 'carbohydrates g');
      if (!item || p == null || f == null || c == null) { skipped++; continue; }
      const w = numv('serving g', 'serving grams');
      const row = { n: item, k: g('section', 'category') || 'Menu', s: g('serving') || '1 serving', w: w > 0 ? w : null,
        p: r1(p), f: r1(f), c: r1(c), fb: r1(Math.min(numv('fiber g', 'fiber') || 0, c)) };
      const cal = numv('kcal', 'calories'); if (cal != null) row.cal = cal;
      const link = g('link', 'url', 'source'); if (/^https?:\/\//.test(link)) row.u = link;
      const note = g('note'); if (note) row.note = note;
      const V = byVendor.get(vendor) || byVendor.set(vendor, { id: slugOf(vendor), name: vendor, updated, local: true, url: row.u || null, items: [] }).get(vendor);
      if (updated > V.updated) V.updated = updated;
      V.items.push(row); count++;
    }
    log(`Your menus: ${n}: ${count} items${skipped ? `, ${skipped} rows skipped (no item name or missing protein/fat/carbs)` : ''}`);
  }
  return [...byVendor.values()].map(V => {
    V.items.sort((a, b) => a.k.localeCompare(b.k) || a.n.localeCompare(b.n));
    return { ...V, hash: hash(V.items) };
  });
}
// restaurant list = fastfoodnutrition.org restaurants (minus any with the same name as one of yours) + yours
function withLocal(ff, local) {
  const mine = new Set(local.map(V => sameName(V.name)));
  const ids = new Set(local.map(V => V.id));
  const crawled = (ff.restaurants || []).filter(R => !R.local && !mine.has(sameName(R.name)) && !ids.has(R.id));
  return { ...ff, restaurants: [...crawled, ...local].sort((a, b) => a.name.localeCompare(b.name)) };
}

// ---------------------------------------------------------------- Firebase (optional)
async function syncFirebase(configFile, ff) {
  let fb;
  try {
    fb = { app: await import('firebase/app'), auth: await import('firebase/auth'), fs: await import('firebase/firestore') };
  } catch {
    throw new Error('The Firebase package is missing. Run "npm install firebase" in this folder, then try again.');
  }
  const src = await fs.readFile(configFile, 'utf8');
  const m = src.match(/FIREBASE_CONFIG\s*=\s*(\{[\s\S]*?\})\s*;/);
  if (!m) throw new Error('Could not find FIREBASE_CONFIG in ' + configFile);
  const config = Function('"use strict"; return (' + m[1] + ');')();
  const app = fb.app.initializeApp(config);
  log('Firebase: signing in…');
  await withTimeout(fb.auth.signInAnonymously(fb.auth.getAuth(app)), 30000, 'Firebase sign-in');
  // long polling instead of gRPC under Node (gRPC can fail with "Write stream exhausted" on many writes)
  let db;
  try { db = fb.fs.initializeFirestore(app, { experimentalForceLongPolling: true, useFetchStreams: false }); } catch { db = fb.fs.getFirestore(app); }
  const col = fb.fs.collection(db, 'artifacts', config.appId, 'public', 'data', 'fastfood');
  let written = 0, same = 0;
  for (const r of ff.restaurants) {
    const ref = fb.fs.doc(col, r.id);
    const cur = await withTimeout(fb.fs.getDoc(ref), 60000, `Reading ${r.id} from Firestore`);
    if (cur.exists() && cur.data().hash === r.hash) { same++; continue; }
    log(`Firebase: writing ${r.name} (${r.items.length} items)`);
    await withTimeout(fb.fs.setDoc(ref, { name: r.name, updated: r.updated, hash: r.hash, source: ff.source, items: r.items }), 60000, `Writing ${r.id} to Firestore`);
    written++;
  }
  // a small index document so the app can list restaurants with one read
  const index = ff.restaurants.map(r => ({ id: r.id, name: r.name, count: r.items.length, hash: r.hash }));
  const idxRef = fb.fs.doc(col, '_index');
  const curIdx = await withTimeout(fb.fs.getDoc(idxRef), 60000, 'Reading the restaurant index');
  const idxHash = hash(index);
  if (!curIdx.exists() || curIdx.data().hash !== idxHash) await withTimeout(fb.fs.setDoc(idxRef, { hash: idxHash, source: ff.source, restaurants: index }), 60000, 'Writing the restaurant index');
  await withTimeout(fb.fs.terminate(db), 15000, 'Closing Firestore').catch(() => {});
  return { written, same };
}

// ---------------------------------------------------------------- main
async function runFastFood(opt) {
  const state = await readJson(opt.state, { restaurants: {} });
  const saveState = () => writeAtomic(opt.state, JSON.stringify(state));
  log(`Fast food: state file ${opt.state}`);
  log('Checking robots.txt…');
  const blocked = await checkRobots(opt);
  const stats = { newItems: 0, changed: 0, unchanged: 0, removed: 0, pages: 0 };
  let stopReason = null;

  try {
    let ids = opt.only;
    if (!ids) {
      log('Getting the list of restaurants…');
      const html = await get(SITE + '/fast-food-restaurants', opt);
      ids = parseRestaurantList(html || '');
      log(`Found ${ids.length} restaurant links.`);
      if (opt.list) { console.log(ids.join('\n')); console.log(`\n${ids.length} links (a few may not be restaurants; those are skipped)`); return 'listed'; }
    }
    for (const [ri, rid] of ids.entries()) {
      if (blocked('/' + rid)) continue;
      where = `[${ri + 1}/${ids.length} ${rid}]`;
      const html = await get(`${SITE}/${rid}`, opt);
      if (!html) { console.log(`- ${rid}: not found`); continue; }
      const menu = parseRestaurantPage(html, rid);
      if (!menu.items.length) { log(`${where} no menu on this page, skipped`); continue; }   // not a restaurant page
      const r = state.restaurants[rid] ||= { name: menu.name, items: {}, updated: null };
      r.name = menu.name || r.name;
      const before = hash(restaurantRows(r));
      const onMenu = new Set(menu.items.map(i => i.slug));
      for (const slug of Object.keys(r.items)) if (!onMenu.has(slug)) { delete r.items[slug]; stats.removed++; }
      let fetched = 0;
      const todo = menu.items.filter(it => { const o = r.items[it.slug]; return !(o && o.cal === it.cal && daysOld(o.fetchedAt) < opt.maxAge && (o.variants || []).length); }).length;
      log(`[${ri + 1}/${ids.length}] ${r.name}: ${menu.items.length} items on the menu, ${todo} to download` +
        (todo ? ` (about ${Math.ceil(todo * 1.6 * (opt.delay + 250) / 60000)} min or more if items come in sizes)` : ''));
      let n = 0;
      for (const it of menu.items) {
        const old = r.items[it.slug];
        const fresh = old && old.cal === it.cal && daysOld(old.fetchedAt) < opt.maxAge && (old.variants || []).length;
        if (fresh) { old.section = it.section; stats.unchanged++; continue; }
        const p = `/${rid}/${it.slug}`;
        if (blocked(p)) continue;
        where = `[${ri + 1}/${ids.length} ${r.name} ${++n}/${todo}]`;
        const page = await get(SITE + p, opt); stats.pages++; fetched++;
        if (!page) continue;
        const info = parseItemPage(page, rid, it.slug, r.name);
        const variants = [];
        if (info.nutrition) variants.push({ title: info.title, path: p, nutrition: info.nutrition });
        else for (const size of info.sizes || []) {
          const sp = `${p}/${size}`;
          if (blocked(sp)) continue;
          const sPage = await get(SITE + sp, opt); stats.pages++;
          if (!sPage) continue;
          const s = parseItemPage(sPage, rid, it.slug, r.name);
          if (s.nutrition) variants.push({ title: s.title, path: sp, nutrition: s.nutrition });
        }
        const rec = { title: info.title, section: it.section, cal: it.cal, fetchedAt: new Date().toISOString(), variants };
        if (!old) stats.newItems++;
        else if (hash(old.variants) !== hash(variants)) stats.changed++;
        else stats.unchanged++;
        r.items[it.slug] = rec;
        if (stats.pages % 25 === 0) await saveState();
      }
      const after = hash(restaurantRows(r));
      if (after !== before || !r.updated) r.updated = new Date().toISOString().slice(0, 10);
      where = '';
      log(`✓ ${r.name}: ${Object.keys(r.items).length} items${fetched ? `, ${fetched} pages downloaded` : ', nothing new'} (${requests} requests so far)`);
      await saveState();
    }
  } catch (e) {
    if (!(e instanceof StopRun)) { await saveState(); throw e; }
    stopReason = e.message;
  }
  await saveState();

  console.log(`\nItems: ${stats.newItems} new, ${stats.changed} changed, ${stats.unchanged} unchanged, ${stats.removed} removed (${requests} requests)`);
  if (stopReason) console.log(`Stopped early: ${stopReason}. Run again to continue.`);
  return buildFastFood(state);
}

async function main() {
  if (typeof fetch !== 'function' || typeof AbortSignal.timeout !== 'function') throw new Error(`Node ${process.version} is too old; please install Node 18 or newer.`);
  const opt = parseArgs(process.argv.slice(2));
  log('Starting.');
  const parts = {};
  let ff = null;
  if (opt.usda) parts.usda = await runUSDA(opt);
  if (opt.off) parts.off = await runOFF(opt);
  if (opt.fastfood) {
    ff = await runFastFood(opt);
    if (ff === 'listed') return;
  }
  // your own menus (local-foods/*.csv) are added on every run
  const local = await readLocalFoods(opt);
  if (!ff) {
    const W = await readFoodsJs(opt.foods).catch(() => ({}));
    const had = W.FAST_FOOD && W.FAST_FOOD.restaurants || [];
    if (local.length || had.some(R => R.local)) ff = { source: 'fastfoodnutrition.org', url: SITE, ...(W.FAST_FOOD || {}), restaurants: had };
  }
  if (ff) { ff = withLocal(ff, local); parts.ff = fastFoodText(ff); }
  if (opt.dryRun) { console.log('Dry run: foods.js, Cloudflare and Firebase not touched.'); return; }
  if (Object.keys(parts).length) {
    const changed = await writeFoodsJs(opt.foods, parts);
    console.log(changed ? `Updated ${opt.foods}` : `${path.basename(opt.foods)} already up to date`);
  }
  if (opt.cloudflare) {
    const { changed } = await buildCloudflare(opt);
    if (!opt.deploy) console.log(`Cloudflare files are ready in ${path.join(opt.cfDir, 'public')} (not uploaded: --no-deploy).`);
    else {
      await deployCloudflare(opt);
      console.log(changed ? 'Cloudflare: uploaded.' : 'Cloudflare: data unchanged; wrangler checked and sent only what was missing.');
    }
  }
  if (opt.firebase && ff) {
    const { written, same } = await syncFirebase(opt.firebase, ff);
    console.log(`Firebase: ${written} restaurants written, ${same} unchanged`);
  }
}

main().then(() => process.exit(0), e => { console.error(`${stamp()} Error: ${e.message}`); process.exit(1); });
