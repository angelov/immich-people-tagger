// Small proxy for Immich: API keys stay on the server, the browser only picks a user.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');

const PORT = Number(process.env.PORT || 3000);
const IMMICH_URL = (process.env.IMMICH_URL || 'http://immich_server:2283').replace(/\/+$/, '');
const PAGE_SIZE = 120;

// IMMICH_KEY_<NAME>=<key>  ->  users { name: key }
const USERS = {};
for (const [k, v] of Object.entries(process.env)) {
  const m = /^IMMICH_KEY_(.+)$/.exec(k);
  if (m && v) USERS[m[1].toLowerCase()] = v;
}
const displayName = (id) => id.charAt(0).toUpperCase() + id.slice(1);

// Per-user app data (kept in a Docker volume): the newest photo each user has tagged,
// so "New since last tag" can list only the photos taken after it.
const DATA_FILE = path.join(process.env.DATA_DIR || '/data', 'state.json');
let appState = {};
try { appState = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { appState = {}; }
function saveState() {
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(appState, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}
const userData = (user) => (appState[user] ||= {});

// Remember a tagged photo as the user's marker if it is newer than the current one.
async function noteTagged(key, user, assetId) {
  try {
    const a = await immich(key, `/api/assets/${assetId}`);
    const m = userData(user).lastTagged;
    if (m && new Date(m.taken) >= new Date(a.fileCreatedAt)) return;
    userData(user).lastTagged = { assetId, taken: a.fileCreatedAt, local: a.localDateTime || a.fileCreatedAt, name: a.originalFileName, at: new Date().toISOString() };
    saveState();
  } catch (e) { console.error('could not store last tagged photo:', e.message); }
}

const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
const UUID = /^[0-9a-f-]{36}$/i;

function sendJson(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function immich(key, p, opts = {}) {
  const r = await fetch(IMMICH_URL + p, {
    ...opts,
    headers: { 'x-api-key': key, accept: 'application/json', ...(opts.body ? { 'content-type': 'application/json' } : {}), ...(opts.headers || {}) },
  });
  if (!r.ok) throw Object.assign(new Error(`Immich ${r.status} on ${p}`), { status: r.status });
  return r.json();
}

async function albums(key) {
  const [owned, shared] = await Promise.all([immich(key, '/api/albums'), immich(key, '/api/albums?shared=true')]);
  const byId = new Map();
  for (const a of [...owned, ...shared]) byId.set(a.id, a);
  return [...byId.values()]
    .map((a) => ({ id: a.id, name: a.albumName, count: a.assetCount, thumb: a.albumThumbnailAssetId }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Immich user id behind each API key (cached), to keep only that user's own photos.
const meIds = new Map();
async function myId(key) {
  if (!meIds.has(key)) meIds.set(key, immich(key, '/api/users/me').then((u) => u.id).catch((e) => { meIds.delete(key); throw e; }));
  return meIds.get(key);
}

async function assets(key, user, album, page, order) {
  const body = { page, size: PAGE_SIZE, order: order === 'asc' ? 'asc' : 'desc', withDeleted: false };
  let skipId = null;
  if (album === 'new') {
    // Photos taken after the newest tagged photo.
    const m = userData(user).lastTagged;
    if (!m) return { nextPage: null, items: [] };
    body.takenAfter = m.taken;
    skipId = m.assetId;
  } else if (album === 'none') body.isNotInAlbum = true;
  else if (album && album !== 'all') {
    if (!UUID.test(album)) throw Object.assign(new Error('bad album'), { status: 400 });
    body.albumIds = [album];
  }
  // Shared albums also hold other people's photos, which this user cannot tag: skip them.
  // Search has no owner filter, so filter each page, and read on past pages with none left.
  const me = await myId(key);
  let items = [];
  let nextPage = page;
  for (let i = 0; i < 20 && nextPage && !items.length; i++) {
    body.page = nextPage;
    const r = await immich(key, '/api/search/metadata', { method: 'POST', body: JSON.stringify(body) });
    nextPage = r.assets.nextPage ? Number(r.assets.nextPage) : null;
    items = r.assets.items.filter((a) => a.ownerId === me && a.id !== skipId);
  }
  return {
    nextPage,
    items: items.map((a) => ({
      id: a.id,
      type: a.type,
      w: a.width, h: a.height,
      date: a.localDateTime || a.fileCreatedAt,
      name: a.originalFileName,
      duration: a.type === 'VIDEO' ? a.duration : undefined,
    })),
  };
}

// Stream an Immich binary response (thumbnail, preview, video) to the client.
async function pipeBinary(req, res, key, p, cache) {
  const headers = { 'x-api-key': key };
  if (req.headers.range) headers.range = req.headers.range;
  const r = await fetch(IMMICH_URL + p, { headers });
  const out = { 'cache-control': cache };
  for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
    const v = r.headers.get(h);
    if (v) out[h] = v;
  }
  res.writeHead(r.status, out);
  if (!r.body) return res.end();
  const s = Readable.fromWeb(r.body);
  s.on('error', () => res.destroy());
  req.on('close', () => s.destroy());
  s.pipe(res);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1e5) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { reject(Object.assign(new Error('bad json'), { status: 400 })); } });
    req.on('error', reject);
  });
}

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) return sendJson(res, 404, { error: 'not found' });
  fs.readFile(file, (err, data) => {
    if (err) {
      // SPA fallback
      return fs.readFile(path.join(PUBLIC, 'index.html'), (e2, html) => {
        if (e2) return sendJson(res, 404, { error: 'not found' });
        res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-cache' });
        res.end(html);
      });
    }
    const cache = rel.startsWith('/vendor/') ? 'public, max-age=2592000' : 'no-cache';
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': cache });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const parts = u.pathname.split('/').filter(Boolean);
  try {
    if (u.pathname === '/health') return sendJson(res, 200, { ok: true });
    if (parts[0] !== 'api') return serveStatic(req, res, u.pathname);

    if (parts[1] === 'config' && parts.length === 2) {
      // Immich address as the browser should open it (links to photos).
      return sendJson(res, 200, { immichPublicUrl: (process.env.IMMICH_PUBLIC_URL || '').replace(/\/+$/, '') });
    }
    if (parts[1] === 'users' && parts.length === 2) {
      return sendJson(res, 200, Object.keys(USERS).sort().map((id) => ({ id, name: displayName(id) })));
    }

    // /api/u/:user/...
    if (parts[1] !== 'u' || !parts[2]) return sendJson(res, 404, { error: 'not found' });
    const user = parts[2].toLowerCase();
    const key = USERS[user];
    if (!key) return sendJson(res, 404, { error: 'unknown user' });
    const rest = parts.slice(3);

    if (rest[0] === 'albums') return sendJson(res, 200, await albums(key));
    if (rest[0] === 'last-tagged') return sendJson(res, 200, userData(user).lastTagged || null);
    if (rest[0] === 'assets') {
      const page = Math.max(1, parseInt(u.searchParams.get('page') || '1', 10) || 1);
      return sendJson(res, 200, await assets(key, user, u.searchParams.get('album') || 'all', page, u.searchParams.get('order')));
    }
    if (rest[0] === 'people' && UUID.test(rest[1] || '')) {
      // Named, non-hidden people on the photo, each with its face box(es) as fractions of the image.
      const faces = await immich(key, `/api/faces?id=${rest[1]}`);
      const byPerson = new Map();
      for (const f of faces) {
        const p = f.person;
        if (!p || !p.name || p.isHidden || !f.imageWidth || !f.imageHeight) continue;
        if (!byPerson.has(p.id)) byPerson.set(p.id, { id: p.id, name: p.name, boxes: [] });
        byPerson.get(p.id).boxes.push({
          faceId: f.id,
          x: f.boundingBoxX1 / f.imageWidth,
          y: f.boundingBoxY1 / f.imageHeight,
          w: (f.boundingBoxX2 - f.boundingBoxX1) / f.imageWidth,
          h: (f.boundingBoxY2 - f.boundingBoxY1) / f.imageHeight,
        });
      }
      return sendJson(res, 200, [...byPerson.values()].sort((x, y) => x.name.localeCompare(y.name)));
    }
    // Save a face tag in Immich, return the new face's id (Immich's create call returns nothing).
    if (rest[0] === 'tag' && req.method === 'POST') {
      const b = await readJson(req);
      const n = (v) => Math.round(Number(v));
      if (!UUID.test(b.assetId || '') || !UUID.test(b.personId || '')) return sendJson(res, 400, { error: 'bad ids' });
      const face = { assetId: b.assetId, personId: b.personId, imageWidth: n(b.imageWidth), imageHeight: n(b.imageHeight), x: n(b.x), y: n(b.y), width: n(b.width), height: n(b.height) };
      if (Object.values(face).some((v) => typeof v === 'number' && !Number.isFinite(v))) return sendJson(res, 400, { error: 'bad box' });
      const before = new Set((await immich(key, `/api/faces?id=${face.assetId}`)).map((f) => f.id));
      const r = await fetch(IMMICH_URL + '/api/faces', { method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify(face) });
      if (!r.ok) return sendJson(res, r.status, { error: `Immich refused (${r.status}): ${(await r.text()).slice(0, 200)}` });
      const after = await immich(key, `/api/faces?id=${face.assetId}`);
      const created = after.find((f) => !before.has(f.id) && f.person && f.person.id === face.personId);
      await noteTagged(key, user, face.assetId);
      return sendJson(res, 200, { faceId: created ? created.id : null });
    }
    // Change which person a tagged face belongs to.
    if (rest[0] === 'faces' && UUID.test(rest[1] || '') && req.method === 'PUT') {
      const b = await readJson(req);
      if (!UUID.test(b.assetId || '') || !UUID.test(b.personId || '')) return sendJson(res, 400, { error: 'bad ids' });
      const f = (await immich(key, `/api/faces?id=${b.assetId}`)).find((x) => x.id === rest[1]);
      if (!f) return sendJson(res, 404, { error: 'tag not found' });
      const r = await fetch(IMMICH_URL + `/api/faces/${b.personId}`, { method: 'PUT', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ id: rest[1] }) });
      if (!r.ok) return sendJson(res, r.status, { error: `Immich refused (${r.status}): ${(await r.text()).slice(0, 200)}` });
      await noteTagged(key, user, b.assetId);
      return sendJson(res, 200, { ok: true, previousPersonId: f.person ? f.person.id : null });
    }
    // Undo: remove a face tag again. Only manually added faces can be removed this way,
    // so tags found by Immich's own face recognition are never touched.
    if (rest[0] === 'faces' && UUID.test(rest[1] || '') && req.method === 'DELETE') {
      const assetId = u.searchParams.get('asset') || '';
      if (!UUID.test(assetId)) return sendJson(res, 400, { error: 'asset id needed' });
      const f = (await immich(key, `/api/faces?id=${assetId}`)).find((x) => x.id === rest[1]);
      if (!f) return sendJson(res, 404, { error: 'tag not found' });
      if (f.sourceType !== 'manual') return sendJson(res, 403, { error: 'only manually added tags can be undone' });
      const r = await fetch(IMMICH_URL + `/api/faces/${rest[1]}`, { method: 'DELETE', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ force: true }) });
      if (!r.ok) return sendJson(res, r.status, { error: `Immich refused (${r.status}): ${(await r.text()).slice(0, 200)}` });
      return sendJson(res, 200, { ok: true });
    }
    if (rest[0] === 'persons') {
      // All named, visible people of this user (for the "who is this?" picker).
      const all = [];
      for (let page = 1; page <= 50; page++) {
        const r = await immich(key, `/api/people?withHidden=false&size=500&page=${page}`);
        all.push(...r.people);
        if (!r.hasNextPage) break;
      }
      // Order by how many photos each person is tagged on (most first).
      const named = all.filter((p) => p.name && !p.isHidden);
      const counts = await Promise.all(named.map((p) =>
        immich(key, `/api/people/${p.id}/statistics`).then((r) => r.assets).catch(() => 0)));
      return sendJson(res, 200, named
        .map((p, i) => ({ id: p.id, name: p.name, fav: p.isFavorite, count: counts[i] }))
        .sort((x, y) => (y.count - x.count) || x.name.localeCompare(y.name)));
    }
    if (rest[0] === 'face' && UUID.test(rest[1] || '')) {
      return pipeBinary(req, res, key, `/api/people/${rest[1]}/thumbnail`, 'private, max-age=86400');
    }
    if (['thumb', 'preview', 'video'].includes(rest[0]) && UUID.test(rest[1] || '')) {
      const id = rest[1];
      if (rest[0] === 'thumb') return pipeBinary(req, res, key, `/api/assets/${id}/thumbnail?size=thumbnail`, 'private, max-age=2592000, immutable');
      if (rest[0] === 'preview') return pipeBinary(req, res, key, `/api/assets/${id}/thumbnail?size=preview`, 'private, max-age=2592000, immutable');
      return pipeBinary(req, res, key, `/api/assets/${id}/video/playback`, 'private, max-age=86400');
    }
    return sendJson(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(e.message);
    if (!res.headersSent) sendJson(res, e.status && e.status < 500 ? e.status : 502, { error: e.message });
    else res.destroy();
  }
});

server.listen(PORT, () => console.log(`listening on ${PORT}, immich=${IMMICH_URL}, users=${Object.keys(USERS).join(',')}`));
