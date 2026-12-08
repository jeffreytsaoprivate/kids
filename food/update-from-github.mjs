#!/usr/bin/env node
// update-from-github.mjs — copy the newest app files from GitHub into this folder. No Git needed.
//
//   npm run pull                 (same as: node update-from-github.mjs)
//   node update-from-github.mjs --dry-run      # only list what would change
//
// What it does
//   * Downloads the repository as a zip from GitHub (public repository, so no sign-in) and takes the files of one folder.
//   * Copies a file only when it is new or different; prints each one.
//   * Before replacing a file, it saves your old copy in .backup/<date-time>/ (delete those folders whenever you like).
//   * Never touches your own data: foods.js, fastfood-state.json, off-pool.json, usda-cache/, node_modules/,
//     cloudflare/public/, cloudflare/.wrangler/, .backup/. Files you added yourself (e.g. a new CSV in local-foods/)
//     are never deleted.
//   * If package.json changed, it reminds you to run "npm install".
//
// If the app moves to another repository, change REPO / BRANCH / FOLDER below.

import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const REPO = 'jeffreytsao/food';          // owner/name on GitHub (moved from jeffreytsaoprivate/kids, folder food, Dec 2026)
const BRANCH = 'main';
const FOLDER = '';                        // the folder inside the repository that holds the app ('' = the whole repository)

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KEEP = [/^foods\.js$/, /^fastfood-state\.json$/, /^off-pool\.json$/, /^usda-cache\//, /^node_modules\//,
  /^cloudflare\/public\//, /^cloudflare\/\.wrangler\//, /^\.backup\//, /\.tmp$/];
const dryRun = process.argv.includes('--dry-run');

// read every file of a zip held in memory (GitHub's zips are plain deflate)
function unzip(buf) {
  let e = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('The download is not a zip file.');
  const files = [];
  for (let p = buf.readUInt32LE(e + 16); buf.readUInt32LE(p) === 0x02014b50;) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), el = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42), name = buf.toString('utf8', p + 46, p + 46 + nl);
    p += 46 + nl + el + cl;
    if (name.endsWith('/')) continue;
    const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const raw = buf.subarray(start, start + csize);
    files.push({ name, data: method === 8 ? zlib.inflateRawSync(raw) : Buffer.from(raw) });
  }
  return files;
}

async function main() {
  const url = process.env.GH_ZIP_URL || `https://codeload.github.com/${REPO}/zip/refs/heads/${BRANCH}`;   // env: only for testing
  console.log(`Downloading ${REPO} (${BRANCH}) from GitHub…`);
  const res = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status} for ${url}`);
  const files = unzip(Buffer.from(await res.arrayBuffer()));
  // names look like "kids-main/food/index.html"; keep the ones in FOLDER, relative to it
  const prefix = FOLDER ? FOLDER.replace(/\/+$/, '') + '/' : '';
  const wanted = files.map(f => ({ rel: f.name.split('/').slice(1).join('/'), data: f.data }))
    .filter(f => f.rel.startsWith(prefix)).map(f => ({ ...f, rel: f.rel.slice(prefix.length) }))
    .filter(f => f.rel && !f.rel.split('/').includes('..') && !KEEP.some(re => re.test(f.rel)));
  if (!wanted.length) throw new Error(`No files found in the folder "${FOLDER}" of ${REPO}.`);

  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const backupDir = path.join(HERE, '.backup', stamp);
  let added = 0, updated = 0, same = 0, pkgChanged = false;
  for (const f of wanted) {
    const dest = path.join(HERE, ...f.rel.split('/'));
    let old = null;
    try { old = await fs.readFile(dest); } catch { /* new file */ }
    if (old && old.equals(f.data)) { same++; continue; }
    // never replace the app with a page that only forwards to another address (the old kids/food/index.html is one)
    if (/\.html?$/i.test(f.rel) && /http-equiv=["']?refresh/i.test(f.data.toString('utf8', 0, 2000))) { console.log(`skipped  ${f.rel} (only a redirect page)`); continue; }
    console.log(`${old ? 'updated' : 'new    '}  ${f.rel}`);
    if (f.rel === 'package.json') pkgChanged = true;
    if (dryRun) { old ? updated++ : added++; continue; }
    if (old) {
      const b = path.join(backupDir, ...f.rel.split('/'));
      await fs.mkdir(path.dirname(b), { recursive: true });
      await fs.writeFile(b, old);
      updated++;
    } else added++;
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest + '.tmp', f.data);
    await fs.rename(dest + '.tmp', dest);
  }
  console.log(`\n${dryRun ? 'Dry run: ' : ''}${added} new, ${updated} updated, ${same} unchanged.` +
    (updated && !dryRun ? ` Your old copies are in ${path.relative(HERE, backupDir)}.` : ''));
  if (pkgChanged) console.log('package.json changed: run "npm install" once.');
}

main().catch(e => { console.error('Error: ' + e.message); process.exit(1); });
