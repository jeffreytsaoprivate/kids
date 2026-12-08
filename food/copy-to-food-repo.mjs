#!/usr/bin/env node
// copy-to-food-repo.mjs — copy the app from jeffreytsaoprivate/kids (folder food/) to jeffreytsao/food,
// every file except index.html, as one commit. No Git needed: it uses GitHub's web API.
//
//   node copy-to-food-repo.mjs --dry-run      # only list what would be copied
//   node copy-to-food-repo.mjs                # copy, one commit on the target's main branch
//
// Needs a GitHub token for the TARGET repository (the source is public, so it needs none):
//   GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token
//   Resource owner: jeffreytsao · Repository access: Only select repositories → food · Permissions: Contents → Read and write
// Then, in the same window you run the script from:
//   PowerShell:      $env:GITHUB_TOKEN = "github_pat_..."
//   Command Prompt:  set GITHUB_TOKEN=github_pat_...
//   Mac / Linux:     export GITHUB_TOKEN=github_pat_...
//
// What it does
//   * Downloads kids (branch main) as a zip and takes the files in food/, except index.html at the top of food/.
//   * Puts them at the top of jeffreytsao/food (food/foods_config.js → foods_config.js, and so on).
//   * Files already in jeffreytsao/food that kids doesn't have (a README, your own index.html, …) are kept.
//   * Makes one commit; if nothing changed it makes none. Works on an empty new repository too.
//   * Nothing is removed from kids: it is a copy. Delete the files there yourself once the new repository works.
//
// Options: --dry-run, --branch <name> (target branch, default main), --message "<commit message>",
//          --exclude <path> (more files to leave out; repeatable).

import zlib from 'node:zlib';

const SOURCE = 'jeffreytsaoprivate/kids', SOURCE_BRANCH = 'main', FOLDER = 'food';
const TARGET = 'jeffreytsao/food';
const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const dryRun = args.includes('--dry-run');
const BRANCH = opt('--branch') || 'main';
const EXCLUDE = new Set(['index.html', ...args.flatMap((a, i) => a === '--exclude' ? [args[i + 1]] : [])]);
const API = process.env.GH_API || 'https://api.github.com';                                          // env: only for testing
const ZIP = process.env.GH_ZIP_URL || `https://codeload.github.com/${SOURCE}/zip/refs/heads/${SOURCE_BRANCH}`;
const TOKEN = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim();

// read every file of a zip held in memory (GitHub's zips are plain deflate)
function unzip(buf) {
  let e = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('The download is not a zip file.');
  const files = [];
  for (let p = buf.readUInt32LE(e + 16); buf.readUInt32LE(p) === 0x02014b50;) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), el = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32);
    const attr = buf.readUInt32LE(p + 38), lho = buf.readUInt32LE(p + 42), name = buf.toString('utf8', p + 46, p + 46 + nl);
    p += 46 + nl + el + cl;
    if (name.endsWith('/')) continue;
    const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const raw = buf.subarray(start, start + csize);
    const unixMode = attr >>> 16;
    files.push({ name, data: method === 8 ? zlib.inflateRawSync(raw) : Buffer.from(raw), exec: !!(unixMode & 0o111), link: (unixMode & 0o170000) === 0o120000 });
  }
  return files;
}

async function gh(method, path, body, okStatuses = []) {
  const res = await fetch(API + path, {
    method, signal: AbortSignal.timeout(60000),
    headers: { Authorization: `Bearer ${TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'copy-to-food-repo',
      ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok && !okStatuses.includes(res.status)) {
    const why = (json && json.message) || text.slice(0, 200);
    const hint = res.status === 401 ? ' (the token is wrong or expired)'
      : res.status === 403 || res.status === 404 ? ` (check that the token may read and write Contents of ${TARGET})` : '';
    throw new Error(`GitHub: ${method} ${path} → HTTP ${res.status}: ${why}${hint}`);
  }
  return { status: res.status, json };
}

async function main() {
  console.log(`Downloading ${SOURCE} (${SOURCE_BRANCH})…`);
  const res = await fetch(ZIP, { signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status} for ${ZIP}`);
  const prefix = FOLDER + '/';
  const files = unzip(Buffer.from(await res.arrayBuffer()))
    .map(f => ({ ...f, rel: f.name.split('/').slice(1).join('/') }))          // drop "kids-main/"
    .filter(f => f.rel.startsWith(prefix)).map(f => ({ ...f, rel: f.rel.slice(prefix.length) }))
    .filter(f => f.rel && !f.rel.split('/').includes('..') && !EXCLUDE.has(f.rel))
    .sort((a, b) => a.rel.localeCompare(b.rel));
  if (!files.length) throw new Error(`No files found in ${FOLDER}/ of ${SOURCE}.`);
  console.log(`${files.length} files in ${FOLDER}/ (leaving out ${[...EXCLUDE].join(', ')}):`);
  for (const f of files) console.log(`  ${f.rel}  (${f.data.length.toLocaleString()} bytes)`);
  if (dryRun) { console.log(`\nDry run: nothing was sent to ${TARGET}.`); return; }
  if (!TOKEN) throw new Error('Set GITHUB_TOKEN first (see the top of this file for how to make one).');

  // the target's newest commit on BRANCH (an empty repository has none: start it with the first file)
  let ref = await gh('GET', `/repos/${TARGET}/git/ref/heads/${encodeURIComponent(BRANCH)}`, null, [404, 409]);
  if (ref.status !== 200) {
    const repo = (await gh('GET', `/repos/${TARGET}`)).json;
    if (repo.size > 0 && BRANCH === repo.default_branch) throw new Error(`Branch ${BRANCH} not found in ${TARGET}.`);
    if (repo.size > 0) throw new Error(`Branch ${BRANCH} not found in ${TARGET} (its main branch is ${repo.default_branch}; use --branch ${repo.default_branch}).`);
    console.log(`${TARGET} is empty: starting it with ${files[0].rel}…`);
    await gh('PUT', `/repos/${TARGET}/contents/${files[0].rel.split('/').map(encodeURIComponent).join('/')}`,
      { message: `Start: ${files[0].rel}`, content: files[0].data.toString('base64'), branch: BRANCH });
    ref = await gh('GET', `/repos/${TARGET}/git/ref/heads/${encodeURIComponent(BRANCH)}`);
  }
  const headSha = ref.json.object.sha;
  const head = (await gh('GET', `/repos/${TARGET}/git/commits/${headSha}`)).json;

  // what is there already, so unchanged files are skipped
  const have = new Map();
  const tree = (await gh('GET', `/repos/${TARGET}/git/trees/${head.tree.sha}?recursive=1`)).json;
  for (const t of tree.tree || []) if (t.type === 'blob') have.set(t.path, t.sha);
  const crypto = await import('node:crypto');
  const blobSha = data => crypto.createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex');

  const entries = [];
  let added = 0, updated = 0, same = 0;
  for (const f of files) {
    const sha = blobSha(f.data);
    if (have.get(f.rel) === sha) { same++; continue; }
    console.log(`${have.has(f.rel) ? 'updated' : 'new    '}  ${f.rel}`);
    have.has(f.rel) ? updated++ : added++;
    const blob = (await gh('POST', `/repos/${TARGET}/git/blobs`, { content: f.data.toString('base64'), encoding: 'base64' })).json;
    entries.push({ path: f.rel, mode: f.link ? '120000' : f.exec ? '100755' : '100644', type: 'blob', sha: blob.sha });
  }
  if (!entries.length) { console.log(`\nNothing to do: ${TARGET} already has all ${same} files.`); return; }

  const newTree = (await gh('POST', `/repos/${TARGET}/git/trees`, { base_tree: head.tree.sha, tree: entries })).json;
  const msg = opt('--message') || `Copy the food app from ${SOURCE}/${FOLDER} (all but ${[...EXCLUDE].join(', ')})`;
  const commit = (await gh('POST', `/repos/${TARGET}/git/commits`, { message: msg, tree: newTree.sha, parents: [headSha] })).json;
  await gh('PATCH', `/repos/${TARGET}/git/refs/heads/${encodeURIComponent(BRANCH)}`, { sha: commit.sha });
  console.log(`\nDone: ${added} new, ${updated} updated, ${same} unchanged. Commit ${commit.sha.slice(0, 7)} on ${TARGET} (${BRANCH}):`);
  console.log(`  https://github.com/${TARGET}/commit/${commit.sha}`);
}

main().catch(e => { console.error('Error: ' + e.message); process.exit(1); });
