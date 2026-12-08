'use strict';
const $ = (id) => document.getElementById(id);
const COLORS = ['#3b5bdb', '#c2255c', '#2b8a3e', '#e8590c', '#7048e8', '#0c8599'];
const colorFor = (s) => COLORS[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];

const state = {
  user: localStorage.getItem('user'),
  album: null,
  order: localStorage.getItem('order') === 'desc' ? 'desc' : 'asc', // oldest first unless changed
  pendingPhoto: null,
  items: [],
  nextPage: 1,
  loading: false,
  gen: 0,          // bumps on album change so stale responses are dropped
  lastMonth: null,
  lastDay: null,
  viewIndex: -1,
};

async function getJson(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
  return r.json();
}
// Page URL: /<user>/<album>/<photo> (album: all | none | album id), so a refresh reopens the same view.
const pageUrl = (photo) => '/' + [state.user, state.album, photo].filter(Boolean).map(encodeURIComponent).join('/');
function parseUrl() {
  const [user, album, photo] = location.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  return { user, album, photo };
}
const api = (p) => `/api/u/${encodeURIComponent(state.user)}${p}`;

/* ---------- Screen 1: user picker ---------- */
async function showLogin() {
  history.replaceState(null, '', '/');
  $('gallery').hidden = true;
  $('login').hidden = false;
  const users = await getJson('/api/users');
  const list = $('userList');
  list.innerHTML = '';
  for (const u of users) {
    const b = document.createElement('button');
    b.className = 'user';
    b.innerHTML = `<span class="circle"></span><span class="nm"></span>`;
    b.querySelector('.circle').textContent = u.name[0];
    b.querySelector('.circle').style.setProperty('--c', colorFor(u.id));
    b.querySelector('.nm').textContent = u.name;
    b.onclick = () => { state.user = u.id; localStorage.setItem('user', u.id); showGallery(); };
    list.appendChild(b);
  }
}

/* ---------- Screen 2: albums + photos ---------- */
async function showGallery(urlAlbum, urlPhoto) {
  $('login').hidden = true;
  $('gallery').hidden = false;
  const av = $('switchUser');
  av.textContent = state.user[0].toUpperCase();
  av.style.setProperty('--c', colorFor(state.user));

  const sel = $('albumSelect');
  sel.innerHTML = '<option value="new">New since last tag</option><option value="all">All photos</option><option value="none">Not in any album</option>';
  await loadLastTagged();
  let albums = [];
  try { albums = await getJson(api('/albums')); }
  catch (e) { $('status').textContent = 'Could not load albums: ' + e.message; }
  if (albums.length) {
    const g = document.createElement('optgroup');
    g.label = 'Albums';
    for (const a of albums) {
      const o = document.createElement('option');
      o.value = a.id;
      o.textContent = `${a.name} (${a.count})`;
      g.appendChild(o);
    }
    sel.appendChild(g);
  }
  const has = (v) => v && [...sel.options].some((o) => o.value === v);
  const saved = localStorage.getItem('album:' + state.user);
  sel.value = has(urlAlbum) ? urlAlbum : has(saved) ? saved : 'all';
  selectAlbum(sel.value, urlPhoto);
}

function selectAlbum(id, openPhoto = null) {
  state.album = id;
  showNewBanner();
  state.pendingPhoto = openPhoto; // photo from the URL, opened once its page is loaded
  history.replaceState(null, '', pageUrl());
  localStorage.setItem('album:' + state.user, id);
  state.gen++;
  state.items = [];
  state.nextPage = 1;
  state.loading = false;
  state.lastMonth = null;
  state.lastDay = null;
  thumbObserver.disconnect();
  $('grid').innerHTML = '';
  $('count').textContent = '';
  $('status').textContent = '';
  window.scrollTo(0, 0);
  loadMore();
}

async function loadMore() {
  if (!state.album || state.loading || state.nextPage == null) return;
  state.loading = true;
  const gen = state.gen;
  $('status').textContent = 'Loading…';
  try {
    const data = await getJson(api(`/assets?album=${encodeURIComponent(state.album)}&order=${state.order}&page=${state.nextPage}`));
    if (gen !== state.gen) return;
    state.nextPage = data.nextPage;
    appendTiles(data.items);
    if (state.pendingPhoto) {
      const idx = state.items.findIndex((x) => x.id === state.pendingPhoto);
      if (idx >= 0) { state.pendingPhoto = null; openViewer(idx); }
      else if (!state.nextPage) { state.pendingPhoto = null; showToast('That photo is not in this album any more.'); history.replaceState(null, '', pageUrl()); }
    }
    $('count').textContent = `${state.items.length}${state.nextPage ? '+' : ''}`;
    $('status').textContent = state.items.length ? ''
      : state.album !== 'new' ? 'No photos here.'
      : state.lastTagged ? 'No new photos since your last tagged photo.'
      : 'Nothing tagged yet. Tag a face in any photo, and the photos taken after it will be listed here.';
  } catch (e) {
    if (gen === state.gen) $('status').textContent = 'Error: ' + e.message;
  } finally {
    if (gen === state.gen) {
      state.loading = false;
      // If the sentinel is still on screen (short page / large screen), keep filling.
      // Also keep going while looking for the photo from the URL.
      requestAnimationFrame(() => { if (isNearBottom() || state.pendingPhoto) loadMore(); });
    }
  }
}

const monthFmt = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });

// Immich 3 sends video length in milliseconds (older versions: "H:MM:SS.mmm").
function fmtDuration(d) {
  let secs;
  if (typeof d === 'number') secs = Math.round(d / 1000);
  else if (typeof d === 'string') {
    const [h, m, sec] = d.split(':').map(Number);
    secs = Math.round(h * 3600 + m * 60 + sec);
  }
  if (!Number.isFinite(secs) || secs <= 0) return '▶';
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), r = String(secs % 60).padStart(2, '0');
  return h ? `▶ ${h}:${String(m).padStart(2, '0')}:${r}` : `▶ ${m}:${r}`;
}

function appendTiles(items) {
  const frag = document.createDocumentFragment();
  for (const a of items) {
    const d = a.date ? new Date(a.date) : null;
    const month = d ? monthFmt.format(d) : 'Unknown date';
    if (month !== state.lastMonth) {
      state.lastMonth = month;
      const h = document.createElement('div');
      h.className = 'month';
      h.textContent = month;
      frag.appendChild(h);
    }
    const day = d ? d.toISOString().slice(0, 10) : 'unknown';
    const newDay = d && day !== state.lastDay;
    if (newDay) state.lastDay = day;
    const idx = state.items.push(a) - 1;
    const t = document.createElement('button');
    t.className = 'tile';
    t.dataset.idx = idx;
    t.setAttribute('aria-label', a.name || 'photo');
    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    img.dataset.src = api(`/thumb/${a.id}`);
    img.onload = () => img.classList.add('loaded');
    t.appendChild(img);
    if (a.type === 'VIDEO') {
      const b = document.createElement('span');
      b.className = 'badge';
      b.textContent = fmtDuration(a.duration);
      t.appendChild(b);
    }
    // Each cell has a label line above the photo; only the first photo of a day fills it.
    const cell = document.createElement('div');
    cell.className = 'cell';
    const l = document.createElement('div');
    l.className = 'day';
    if (newDay) l.textContent = dayFmt.format(d);
    cell.append(l, t);
    frag.appendChild(cell);
    thumbObserver.observe(t);
  }
  $('grid').appendChild(frag);
}

// Thumbnails are requested only when a tile comes near the viewport.
const thumbObserver = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    const img = e.target.querySelector('img');
    if (img && img.dataset.src) { img.src = img.dataset.src; delete img.dataset.src; }
    thumbObserver.unobserve(e.target);
  }
}, { rootMargin: '600px 0px' });

// Next page of the list is fetched when the end of the grid gets close.
const pageObserver = new IntersectionObserver((entries) => {
  if (entries.some((e) => e.isIntersecting)) loadMore();
}, { rootMargin: '1200px 0px' });
pageObserver.observe($('sentinel'));
const isNearBottom = () => $('sentinel').getBoundingClientRect().top < window.innerHeight + 1200;

$('grid').addEventListener('click', (e) => {
  const t = e.target.closest('.tile');
  if (t) openViewer(Number(t.dataset.idx));
});
$('albumSelect').addEventListener('change', (e) => selectAlbum(e.target.value));
$('switchUser').addEventListener('click', () => { localStorage.removeItem('user'); state.user = null; state.album = null; state.pendingPhoto = null; state.gen++; showLogin(); });

/* ---------- Viewer ---------- */
function openViewer(i) {
  if (state.viewIndex < 0) history.pushState({ viewer: true }, '', pageUrl(state.items[i].id));
  $('viewer').hidden = false;
  document.body.style.overflow = 'hidden';
  showItem(i);
}
function closeViewer(fromPop) {
  if (state.viewIndex < 0) return;
  closePicker();
  $('vStage').innerHTML = '';
  $('viewer').hidden = true;
  document.body.style.overflow = '';
  const tile = document.querySelector(`.tile[data-idx="${state.viewIndex}"]`);
  state.viewIndex = -1;
  if (tile) tile.scrollIntoView({ block: 'nearest' });
  if (!fromPop) history.back();
}
function showItem(i) {
  if (i < 0 || i >= state.items.length) return;
  state.viewIndex = i;
  closePicker();
  const a = state.items[i];
  history.replaceState(history.state, '', pageUrl(a.id));
  const stage = $('vStage');
  stage.innerHTML = '';
  stage.classList.remove('hide-faces');
  resetZoom();
  if (a.type === 'VIDEO') {
    const v = document.createElement('video');
    v.src = api(`/video/${a.id}`);
    v.poster = api(`/preview/${a.id}`);
    v.controls = true; v.playsInline = true; v.autoplay = true;
    stage.appendChild(v);
  } else {
    const img = document.createElement('img');
    img.src = api(`/thumb/${a.id}`); // already cached: shows instantly
    img.alt = a.name || '';
    const full = new Image();
    full.onload = () => { if (state.viewIndex === i) { img.src = full.src; img.addEventListener('load', placeFaces, { once: true }); } };
    full.src = api(`/preview/${a.id}`);
    // Photo and face boxes sit in one wrapper that is zoomed/panned together.
    const zoomBox = document.createElement('div');
    zoomBox.className = 'zoom';
    zoomBox.appendChild(img);
    stage.appendChild(zoomBox);
  }
  showPeople(a, i);
  if (a.type !== 'VIDEO') drawManual(a);
  updateDetectButton(a);
  if (detect.on && a.type !== 'VIDEO') detectFaces(a, i);
  const info = $('vInfo');
  info.textContent = [a.date ? dateFmt.format(new Date(a.date)) : '', a.name].filter(Boolean).join(' · ');
  info.href = `${immichUrl}/photos/${a.id}`;
  $('vPrev').style.visibility = i > 0 ? 'visible' : 'hidden';
  $('vNext').style.visibility = i < state.items.length - 1 ? 'visible' : 'hidden';
  // Near the end of what's loaded: fetch the next page so swiping can continue.
  if (i > state.items.length - 10) loadMore();
}
// People tagged by Immich on the open photo (fetched once per photo, only when opened).
const peopleCache = new Map();
function getPeople(id) {
  if (!peopleCache.has(id)) {
    const p = getJson(api(`/people/${id}`));
    p.catch(() => peopleCache.delete(id)); // retry next time if it failed
    peopleCache.set(id, p);
  }
  return peopleCache.get(id);
}
async function showPeople(a, i) {
  const box = $('vPeople');
  box.innerHTML = '';
  let people;
  try { people = await getPeople(a.id); } catch { return; }
  if (state.viewIndex !== i) return;
  for (const p of people) {
    const chip = document.createElement('button');
    chip.className = 'person';
    chip.dataset.person = p.id;
    const img = document.createElement('img');
    img.src = api(`/face/${p.id}`);
    img.alt = '';
    img.onerror = () => img.remove();
    chip.append(img, document.createTextNode(p.name));
    chip.onclick = () => flashFaces(p.id);
    box.appendChild(chip);
  }
  if (a.type !== 'VIDEO') drawFaces(people);
}

// Face boxes drawn over the photo, positioned on the image's on-screen rectangle.
function faceLayer() {
  const stage = $('vStage');
  const img = stage.querySelector('img');
  if (!img) return null;
  let layer = stage.querySelector('.faces');
  if (!layer) {
    layer = document.createElement('div');
    layer.className = 'faces';
    (stage.querySelector('.zoom') || stage).appendChild(layer);
    placeFaces();
    if (!img.complete) img.addEventListener('load', placeFaces, { once: true });
  }
  return layer;
}
function addBox(layer, b, cls, label, personId) {
  const f = document.createElement('div');
  f.className = 'face ' + cls;
  if (personId) f.dataset.person = personId;
  f.style.left = b.x * 100 + '%';
  f.style.top = b.y * 100 + '%';
  f.style.width = b.w * 100 + '%';
  f.style.height = b.h * 100 + '%';
  const n = document.createElement('span');
  n.textContent = label;
  f.appendChild(n);
  layer.appendChild(f);
  return f;
}
// Tagged people from Immich: solid white boxes with the person's name.
function drawFaces(people) {
  const layer = faceLayer();
  if (!layer) return;
  layer.querySelectorAll('.tagged').forEach((e) => e.remove());
  for (const p of people) {
    for (const b of p.boxes) {
      const el = addBox(layer, b, 'tagged', p.name, p.id);
      const a = state.items[state.viewIndex];
      if (b.faceId) el.addEventListener('click', (e) => { e.stopPropagation(); openPicker(a, b, el, p); });
    }
  }
  placeFaces();
}
function placeFaces() {
  const stage = $('vStage');
  const img = stage.querySelector('img');
  const layer = stage.querySelector('.faces');
  if (!img || !layer) return;
  // Layout positions (not affected by the zoom transform).
  Object.assign(layer.style, { left: img.offsetLeft + 'px', top: img.offsetTop + 'px', width: img.offsetWidth + 'px', height: img.offsetHeight + 'px' });
}
function flashFaces(id) {
  for (const f of document.querySelectorAll(`.face[data-person="${id}"]`)) {
    f.classList.remove('flash'); void f.offsetWidth; f.classList.add('flash');
  }
}
window.addEventListener('resize', placeFaces);

/* ---------- Face detection in the browser ---------- */
// Runs a face detector (face-api.js, SSD MobileNet) on the open photo. Library and model
// (~7 MB) are downloaded only the first time it is used. Once switched on, it stays on
// for the next photos until switched off. On by default.
const detect = { on: true, lib: null, loading: null, cache: new Map() };

function loadDetector() {
  if (!detect.loading) {
    detect.loading = (async () => {
      const faceapi = await import('/vendor/face-api/face-api.esm.js');
      await faceapi.tf.ready();
      await faceapi.nets.ssdMobilenetv1.loadFromUri('/vendor/face-api/model');
      detect.lib = faceapi;
      return faceapi;
    })().catch((e) => { detect.loading = null; throw e; });
  }
  return detect.loading;
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error('image failed to load'));
    im.src = src;
  });
}

// Overlap between two boxes as a fraction of the smaller one.
function overlap(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / Math.min(a.w * a.h, b.w * b.h);
}

async function detectFaces(a, i) {
  const btn = $('vDetect');
  let found = detect.cache.get(a.id);
  if (!found) {
    btn.textContent = detect.lib ? 'Finding faces…' : 'Loading detector…';
    btn.disabled = true;
    try {
      const faceapi = await loadDetector();
      if (state.viewIndex !== i) return;
      btn.textContent = 'Finding faces…';
      const im = await loadImage(api(`/preview/${a.id}`)); // full preview, already cached by the viewer
      if (state.viewIndex !== i) return;
      const res = await faceapi.detectAllFaces(im, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.5 }));
      const W = im.naturalWidth, H = im.naturalHeight;
      found = res.map((d) => ({ x: d.box.x / W, y: d.box.y / H, w: d.box.width / W, h: d.box.height / H, score: d.score, W, H }));
      detect.cache.set(a.id, found);
    } catch (e) {
      if (state.viewIndex === i) { btn.disabled = false; btn.textContent = 'Detection failed'; }
      console.error(e);
      return;
    }
    if (state.viewIndex !== i) return;
  }
  // Faces Immich already has a tag for are not drawn, only mentioned in the note.
  const people = await getPeople(a.id).catch(() => []);
  if (state.viewIndex !== i || !detect.on) return;
  const fresh = [];
  const matched = new Set();
  for (const f of found) {
    const p = people.find((p) => p.boxes.some((t) => overlap(f, t) > 0.4));
    if (p) matched.add(p.name); else fresh.push(f);
  }
  const layer = faceLayer();
  if (layer) {
    layer.querySelectorAll('.detected:not(.manual)').forEach((e) => e.remove());
    for (const f of fresh) {
      const el = addBox(layer, f, 'detected', detectedLabel(f));
      makeEditable(el, f, () => openPicker(a, f, el));
    }
    placeFaces();
  }
  btn.disabled = false;
  btn.textContent = 'Detect faces';
  const already = found.length - fresh.length;
  const parts = [];
  if (!found.length) parts.push('No faces detected');
  else {
    parts.push(`Detected ${found.length} face${found.length > 1 ? 's' : ''}`);
    if (already) parts.push(`${already} already tagged${matched.size ? ` (${[...matched].join(', ')})` : ''}`);
    if (fresh.length) parts.push(`${fresh.length} new, marked in yellow`);
  }
  showNote(parts.join(' · '));
  btn.classList.add('on');
}

function showNote(text) {
  const n = $('vNote');
  n.textContent = text || '';
  n.hidden = !text;
}

function updateDetectButton(a) {
  const btn = $('vDetect');
  btn.hidden = a.type === 'VIDEO';
  $('vAdd').hidden = a.type === 'VIDEO';
  btn.disabled = false;
  btn.classList.toggle('on', detect.on);
  btn.textContent = 'Detect faces';
  showNote('');
}

$('vDetect').addEventListener('click', () => {
  const a = state.items[state.viewIndex];
  if (!a) return;
  if (detect.on) {
    detect.on = false;
    $('vStage').querySelectorAll('.detected:not(.manual)').forEach((e) => e.remove());
    updateDetectButton(a);
  } else {
    detect.on = true;
    $('vStage').classList.remove('hide-faces');
    detectFaces(a, state.viewIndex);
  }
});
const step = (d) => showItem(state.viewIndex + d);
$('vClose').onclick = () => closeViewer();
$('vPrev').onclick = () => step(-1);
$('vNext').onclick = () => step(1);
window.addEventListener('popstate', () => {
  const { photo } = parseUrl();
  if (!photo) return closeViewer(true);
  const idx = state.items.findIndex((x) => x.id === photo);
  if (idx < 0) return;
  if (state.viewIndex < 0) { $('viewer').hidden = false; document.body.style.overflow = 'hidden'; }
  showItem(idx);
});
document.addEventListener('keydown', (e) => {
  if (state.viewIndex < 0) return;
  if (!$('picker').hidden) { if (e.key === 'Escape') closePicker(); return; }
  if (e.key === 'Escape') closeViewer();
  else if (e.key === 'ArrowLeft') step(-1);
  else if (e.key === 'ArrowRight') step(1);
});
// Swipe left/right to navigate, swipe down to close.
let touch = null;
$('viewer').addEventListener('touchstart', (e) => {
  // Dragging a yellow box must not swipe to another photo.
  if (e.touches.length === 1 && !e.target.closest('.face.detected')) touch = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  else touch = null;
}, { passive: true });
$('viewer').addEventListener('touchend', (e) => {
  if (!touch) return;
  // No swiping while zoomed in or right after a pinch: one finger pans instead.
  if (zoom.s > 1 || zoom.pinched) { touch = null; return; }
  const dx = e.changedTouches[0].clientX - touch.x;
  const dy = e.changedTouches[0].clientY - touch.y;
  touch = null;
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) step(dx < 0 ? 1 : -1);
  else if (dy > 90 && Math.abs(dy) > Math.abs(dx)) closeViewer();
});

// Where "open in Immich" links point. Set IMMICH_PUBLIC_URL to override;
// otherwise Immich is assumed on port 2283 of the host this page was opened from.
let immichUrl = `${location.protocol}//${location.hostname}:2283`;
getJson('/api/config').then((c) => { if (c.immichPublicUrl) immichUrl = c.immichPublicUrl; }).catch(() => {});

/* ---------- "New since last tag" ---------- */
// The server remembers, per user, the newest photo that was tagged. This view lists the
// photos taken after it (oldest first), to go through only what is new since last time.
const longFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' });
async function loadLastTagged() {
  state.lastTagged = await getJson(api('/last-tagged')).catch(() => null);
  const opt = $('albumSelect').querySelector('option[value="new"]');
  if (opt) opt.textContent = state.lastTagged
    ? `New since last tag (${new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(state.lastTagged.local))})`
    : 'New since last tag';
  showNewBanner();
}
function showNewBanner() {
  const b = $('newBanner');
  if (state.album !== 'new' || !state.lastTagged) { b.hidden = true; return; }
  b.hidden = false;
  b.textContent = '';
  b.append('Photos taken after ', Object.assign(document.createElement('b'), { textContent: longFmt.format(new Date(state.lastTagged.local)) }),
    ' — your last tagged photo.');
}

/* ---------- Sort order (remembered in this browser) ---------- */
function showOrder() {
  const b = $('orderBtn');
  b.textContent = state.order === 'asc' ? 'Oldest ↑' : 'Newest ↓';
  b.title = state.order === 'asc' ? 'Showing oldest first (tap for newest first)' : 'Showing newest first (tap for oldest first)';
}
$('orderBtn').addEventListener('click', () => {
  state.order = state.order === 'asc' ? 'desc' : 'asc';
  localStorage.setItem('order', state.order);
  showOrder();
  if (state.album) selectAlbum(state.album);
});
showOrder();

/* ---------- start ---------- */
(async () => {
  const users = await getJson('/api/users').catch(() => []);
  const url = parseUrl();
  if (url.user && users.some((u) => u.id === url.user)) {
    state.user = url.user;
    localStorage.setItem('user', url.user);
    return showGallery(url.album, url.photo);
  }
  if (state.user && users.some((u) => u.id === state.user)) return showGallery();
  showLogin();
})();
// Tap the photo to hide/show the face boxes.
$('vStage').addEventListener('click', (e) => {
  if (zoom.moved) return; // end of a pan/pinch, not a tap
  if (e.target.tagName === 'IMG') $('vStage').classList.toggle('hide-faces');
});

/* ---------- "Who is this?" picker for a detected face ---------- */
// Choosing a person saves the face tag in Immich; an Undo button removes it again.
let personsPromise = null;
const getPersons = () => (personsPromise ||= getJson(api('/persons')).catch((e) => { personsPromise = null; throw e; }));
let picking = null;

// current = the person already on a tagged face (null for a detected face).
async function openPicker(a, f, el, current = null) {
  picking = { a, f, el, current, openedAt: performance.now() };
  $('pickRemove').hidden = !f.manual;
  $('pickSearch').placeholder = current ? `Change ${current.name} to…` : 'Who is this?';
  $('pickFace').classList.toggle('tagged', !!current);
  const sheet = $('picker');
  $('pickSearch').value = '';
  $('pickList').innerHTML = '<p class="pickmsg">Loading people…</p>';
  sheet.hidden = false;
  // Face crop preview from the photo itself.
  const prev = $('pickFace');
  const img = $('vStage').querySelector('img');
  if (img) {
    const size = 64, W = img.naturalWidth, H = img.naturalHeight;
    prev.width = prev.height = size;
    const ctx = prev.getContext('2d');
    ctx.clearRect(0, 0, size, size);
    const side = Math.max(f.w * W, f.h * H) * 1.3;
    const cx = (f.x + f.w / 2) * W, cy = (f.y + f.h / 2) * H;
    try { ctx.drawImage(img, cx - side / 2, cy - side / 2, side, side, 0, 0, size, size); } catch {}
  }
  try { renderPersons(await getPersons()); }
  catch (e) { $('pickList').innerHTML = ''; $('pickList').append(Object.assign(document.createElement('p'), { className: 'pickmsg', textContent: 'Could not load people: ' + e.message })); }
}

function renderPersons(list) {
  const q = $('pickSearch').value.trim().toLowerCase();
  const box = $('pickList');
  box.innerHTML = '';
  const shown = q ? list.filter((p) => p.name.toLowerCase().includes(q)) : list;
  for (const p of shown) {
    const b = document.createElement('button');
    b.className = 'pickrow';
    const im = document.createElement('img');
    im.loading = 'lazy';
    im.alt = '';
    im.src = api(`/face/${p.id}`);
    const cnt = document.createElement('span');
    cnt.className = 'pcount';
    cnt.textContent = p.count;
    b.append(im, document.createTextNode(p.name + (p.fav ? ' ★' : '')), cnt);
    if (picking && picking.current && picking.current.id === p.id) {
      b.classList.add('current');
      b.append(Object.assign(document.createElement('span'), { className: 'cur', textContent: 'current' }));
    }
    // Ignore taps right after opening (a late tap from the box that opened the list).
    b.onclick = () => { if (picking && performance.now() - picking.openedAt > 350) choosePerson(p); };
    box.appendChild(b);
  }
  if (!shown.length) box.innerHTML = '<p class="pickmsg">Nobody matches.</p>';
}

async function choosePerson(p) {
  if (!picking) return;
  if (picking.current) return changePerson(p);
  const { a, f, el } = picking;
  closePicker();
  el.classList.add('saving');
  el.querySelector('span').textContent = `Saving ${p.name}…`;
  try {
    const r = await fetch(api('/tag'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        assetId: a.id, personId: p.id, imageWidth: f.W, imageHeight: f.H,
        x: f.x * f.W, y: f.y * f.H, width: f.w * f.W, height: f.h * f.H,
      }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error || r.statusText);
    if (f.manual) removeManual(a, f); // now a real tag in Immich
    refreshFaces(a);
    showToast(`Tagged ${p.name}`, body.faceId ? () => undoTag(a, body.faceId, p, f) : null);
  } catch (e) {
    el.classList.remove('saving');
    el.querySelector('span').textContent = detectedLabel(f);
    showToast('Could not save tag: ' + e.message);
  }
}

// Move a tagged face to another person; Undo moves it back.
async function changePerson(p) {
  const { a, f, el, current } = picking;
  closePicker();
  if (p.id === current.id) return;
  el.classList.add('saving');
  el.querySelector('span').textContent = `${current.name} → ${p.name}…`;
  const ok = await reassign(a, f.faceId, p.id);
  if (!ok) { el.classList.remove('saving'); el.querySelector('span').textContent = current.name; return; }
  refreshFaces(a);
  showToast(`Changed ${current.name} to ${p.name}`, async () => {
    showToast(`Changing back to ${current.name}…`);
    if (await reassign(a, f.faceId, current.id)) { refreshFaces(a); showToast(`Changed back to ${current.name}`); }
  });
}
async function reassign(a, faceId, personId) {
  try {
    const r = await fetch(api(`/faces/${faceId}`), {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ assetId: a.id, personId }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error || r.statusText);
    return true;
  } catch (e) {
    showToast('Could not change tag: ' + e.message);
    return false;
  }
}

async function undoTag(a, faceId, p, f) {
  showToast(`Removing ${p.name}…`);
  try {
    const r = await fetch(api(`/faces/${faceId}?asset=${a.id}`), { method: 'DELETE' });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error || r.statusText);
    // A box you drew yourself comes back, so you can pick someone else.
    if (f && f.manual) { const list = manualBoxes.get(a.id) || []; list.push(f); manualBoxes.set(a.id, list); }
    refreshFaces(a);
    showToast(`Removed ${p.name}`);
  } catch (e) {
    showToast('Undo failed: ' + e.message);
  }
}

// Reload Immich's tags for a photo and redraw it if it is still open.
function refreshFaces(a) {
  loadLastTagged();
  personsPromise = null; // photo counts changed
  peopleCache.delete(a.id);
  const i = state.viewIndex;
  if (state.items[i] !== a) return;
  showPeople(a, i);
  drawManual(a);
  if (detect.on) detectFaces(a, i);
}

let toastTimer = null;
function showToast(text, onUndo) {
  const t = $('toast');
  clearTimeout(toastTimer);
  $('toastText').textContent = text;
  const u = $('toastUndo');
  u.hidden = !onUndo;
  u.onclick = onUndo ? () => { u.hidden = true; onUndo(); } : null;
  t.hidden = false;
  toastTimer = setTimeout(() => { t.hidden = true; }, onUndo ? 10000 : 3500);
}

function closePicker() { $('picker').hidden = true; picking = null; }

$('pickSearch').addEventListener('input', () => getPersons().then(renderPersons).catch(() => {}));
$('pickClose').onclick = closePicker;
$('picker').addEventListener('click', (e) => { if (e.target.id === 'picker' && picking && performance.now() - picking.openedAt > 350) closePicker(); });
// Keep swipes/taps inside the picker from moving or toggling the viewer.
for (const ev of ['touchstart', 'touchend']) $('picker').addEventListener(ev, (e) => e.stopPropagation());

/* ---------- Adjusting a detected (yellow) box before tagging ---------- */
const detectedLabel = (f) => (f.manual ? 'New face' : f.edited ? 'Face?' : `Face? ${Math.round(f.score * 100)}%`);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Drag the box to move it, drag a handle to resize it from that side or corner.
// A tap without movement calls onTap (opens the "Who is this?" list).
// The box (f, fractions of the image) is changed in place, so the adjusted
// rectangle is what gets saved to Immich.
function makeEditable(el, f, onTap) {
  for (const dir of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
    const h = document.createElement('div');
    h.className = 'handle h-' + dir;
    h.dataset.dir = dir;
    el.appendChild(h);
  }
  // Open the list from the click that follows the tap, not from pointerup: on phones that
  // click would otherwise land on the list that just opened and pick the first person.
  let tapped = false;
  el.addEventListener('click', (e) => {
    e.stopPropagation();
    if (tapped) { tapped = false; onTap(); }
  });
  el.addEventListener('pointerdown', (e) => {
    if (e.button > 0 || el.classList.contains('saving')) return;
    e.stopPropagation();
    e.preventDefault();
    const dir = e.target.dataset.dir || 'move';
    const L = el.parentElement.getBoundingClientRect();
    const start = { x: e.clientX, y: e.clientY, f: { x: f.x, y: f.y, w: f.w, h: f.h } };
    const minW = 16 / L.width, minH = 16 / L.height;
    let moved = false;
    el.setPointerCapture(e.pointerId);

    const onMove = (ev) => {
      if (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 6) return;
      moved = true;
      el.classList.add('editing');
      const dx = (ev.clientX - start.x) / L.width;
      const dy = (ev.clientY - start.y) / L.height;
      let { x, y, w, h } = start.f;
      if (dir === 'move') {
        x = clamp(x + dx, 0, 1 - w);
        y = clamp(y + dy, 0, 1 - h);
      } else {
        if (dir.includes('w')) { const nx = clamp(x + dx, 0, x + w - minW); w = x + w - nx; x = nx; }
        if (dir.includes('e')) w = clamp(w + dx, minW, 1 - x);
        if (dir.includes('n')) { const ny = clamp(y + dy, 0, y + h - minH); h = y + h - ny; y = ny; }
        if (dir.includes('s')) h = clamp(h + dy, minH, 1 - y);
      }
      Object.assign(f, { x, y, w, h, edited: true });
      Object.assign(el.style, { left: x * 100 + '%', top: y * 100 + '%', width: w * 100 + '%', height: h * 100 + '%' });
      el.querySelector('span').textContent = detectedLabel(f);
    };
    const onEnd = (ev) => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onEnd);
      el.removeEventListener('pointercancel', onEnd);
      el.classList.remove('editing');
      tapped = !moved && ev.type === 'pointerup';
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onEnd);
    el.addEventListener('pointercancel', onEnd);
  });
}

/* ---------- Adding a face box by hand ---------- */
// "Add face" puts a yellow box in the middle of the photo; move/resize it onto the face,
// then tap it to choose who it is. Boxes stay while the page is open.
const manualBoxes = new Map(); // assetId -> [box]

function drawManual(a) {
  const layer = faceLayer();
  if (!layer) return;
  layer.querySelectorAll('.manual').forEach((e) => e.remove());
  for (const f of manualBoxes.get(a.id) || []) {
    const el = addBox(layer, f, 'detected manual', detectedLabel(f));
    makeEditable(el, f, () => openPicker(a, f, el));
  }
}
function removeManual(a, f) {
  const list = (manualBoxes.get(a.id) || []).filter((x) => x !== f);
  manualBoxes.set(a.id, list);
}

$('vAdd').addEventListener('click', () => {
  const a = state.items[state.viewIndex];
  const img = $('vStage').querySelector('img');
  if (!a || !img) return;
  const layer = faceLayer();
  // Place it in the middle of what is visible now (respects zoom and pan), sized to a
  // quarter of the visible part of the photo, square on screen.
  const L = layer.getBoundingClientRect();
  const S = $('vStage').getBoundingClientRect();
  const vis = { l: Math.max(L.left, S.left), t: Math.max(L.top, S.top), r: Math.min(L.right, S.right), b: Math.min(L.bottom, S.bottom) };
  const side = Math.min(vis.r - vis.l, vis.b - vis.t) * 0.25;
  const w = side / L.width, h = side / L.height;
  const cx = ((vis.l + vis.r) / 2 - L.left) / L.width, cy = ((vis.t + vis.b) / 2 - L.top) / L.height;
  const f = { x: clamp(cx - w / 2, 0, 1 - w), y: clamp(cy - h / 2, 0, 1 - h), w, h, manual: true, edited: true,
    W: img.naturalWidth, H: img.naturalHeight };
  const list = manualBoxes.get(a.id) || [];
  list.push(f);
  manualBoxes.set(a.id, list);
  $('vStage').classList.remove('hide-faces');
  drawManual(a);
});

$('pickRemove').addEventListener('click', () => {
  if (!picking) return;
  const { a, f } = picking;
  closePicker();
  removeManual(a, f);
  drawManual(a);
});

/* ---------- Pinch to zoom the photo (not the page) ---------- */
// Two fingers zoom around the point between them, one finger pans while zoomed,
// double-tap zooms in/out. Ctrl+wheel / trackpad pinch on a computer.
// Face boxes are inside the zoomed wrapper, so they stay on the faces and can be
// adjusted precisely while zoomed in.
const zoom = { s: 1, x: 0, y: 0, pointers: new Map(), start: null, moved: false, pinched: false, lastTap: 0 };
const MAX_ZOOM = 8;

function zoomEl() { return $('vStage').querySelector('.zoom'); }
function applyZoom() {
  const el = zoomEl();
  if (!el) return;
  const W = $('vStage').clientWidth, H = $('vStage').clientHeight;
  zoom.s = clamp(zoom.s, 1, MAX_ZOOM);
  zoom.x = clamp(zoom.x, W - W * zoom.s, 0);
  zoom.y = clamp(zoom.y, H - H * zoom.s, 0);
  el.style.transform = `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.s})`;
  $('vStage').style.setProperty('--z', zoom.s);
  $('vStage').classList.toggle('zoomed', zoom.s > 1.01);
}
function resetZoom() {
  Object.assign(zoom, { s: 1, x: 0, y: 0, start: null, moved: false, pinched: false });
  zoom.pointers.clear();
  $('vStage').style.setProperty('--z', 1);
  $('vStage').classList.remove('zoomed');
}
// Zoom to scale s keeping the screen point (px, py) (relative to the stage) in place.
function zoomAt(s, px, py) {
  const cx = (px - zoom.x) / zoom.s, cy = (py - zoom.y) / zoom.s;
  zoom.s = clamp(s, 1, MAX_ZOOM);
  zoom.x = px - cx * zoom.s;
  zoom.y = py - cy * zoom.s;
  applyZoom();
}
function stagePoint(e) {
  const r = $('vStage').getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}
function pinchInfo() {
  const [a, b] = [...zoom.pointers.values()];
  return { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
}

const stageEl = $('vStage');
stageEl.addEventListener('pointerdown', (e) => {
  if (!zoomEl() || e.target.closest('.face.detected, .face.tagged')) return;
  zoom.pointers.set(e.pointerId, stagePoint(e));
  if (zoom.pointers.size === 1) { zoom.moved = false; zoom.pinched = false; }
  if (zoom.pointers.size === 2) {
    const p = pinchInfo();
    zoom.start = { d: p.d, mx: p.mx, my: p.my, s: zoom.s, x: zoom.x, y: zoom.y };
    zoom.pinched = true;
  } else if (zoom.pointers.size === 1) {
    const p = stagePoint(e);
    zoom.start = { px: p.x, py: p.y, x: zoom.x, y: zoom.y };
  }
});
stageEl.addEventListener('pointermove', (e) => {
  if (!zoom.pointers.has(e.pointerId)) return;
  zoom.pointers.set(e.pointerId, stagePoint(e));
  const st = zoom.start;
  if (!st) return;
  if (zoom.pointers.size >= 2 && st.d) {
    const p = pinchInfo();
    // Content point under the starting midpoint follows the fingers' midpoint.
    const s = clamp(st.s * (p.d / st.d), 1, MAX_ZOOM);
    const cx = (st.mx - st.x) / st.s, cy = (st.my - st.y) / st.s;
    zoom.s = s;
    zoom.x = p.mx - cx * s;
    zoom.y = p.my - cy * s;
    zoom.moved = true;
    applyZoom();
  } else if (zoom.pointers.size === 1 && zoom.s > 1 && st.px != null) {
    const p = stagePoint(e);
    if (Math.hypot(p.x - st.px, p.y - st.py) > 4) zoom.moved = true;
    zoom.x = st.x + (p.x - st.px);
    zoom.y = st.y + (p.y - st.py);
    applyZoom();
  }
});
function endPointer(e) {
  if (!zoom.pointers.has(e.pointerId)) return;
  zoom.pointers.delete(e.pointerId);
  if (zoom.pointers.size === 1) {
    // One finger left after a pinch: continue as a pan from here.
    const p = [...zoom.pointers.values()][0];
    zoom.start = { px: p.x, py: p.y, x: zoom.x, y: zoom.y };
  } else if (zoom.pointers.size === 0) {
    zoom.start = null;
    if (zoom.s < 1.05) { zoom.s = 1; applyZoom(); }
    // Double-tap: zoom in at that point, or back out.
    if (e.type === 'pointerup' && !zoom.moved && !zoom.pinched) {
      const now = performance.now();
      if (now - zoom.lastTap < 300) {
        const p = stagePoint(e);
        if (zoom.s > 1) { zoom.s = 1; zoom.x = 0; zoom.y = 0; applyZoom(); } else zoomAt(3, p.x, p.y);
        zoom.lastTap = 0;
      } else zoom.lastTap = now;
    }
    // Keep "moved" until the click that follows has been ignored.
    setTimeout(() => { zoom.moved = false; }, 0);
  }
}
stageEl.addEventListener('pointerup', endPointer);
stageEl.addEventListener('pointercancel', endPointer);
stageEl.addEventListener('wheel', (e) => {
  if (!zoomEl() || !e.ctrlKey) return; // ctrl+wheel, or a trackpad pinch
  e.preventDefault();
  const p = stagePoint(e);
  zoomAt(zoom.s * Math.exp(-e.deltaY / 100), p.x, p.y);
}, { passive: false });
// Safari: stop the whole page from zooming on pinch.
for (const ev of ['gesturestart', 'gesturechange']) $('viewer').addEventListener(ev, (e) => e.preventDefault());
window.addEventListener('resize', () => { if (zoomEl()) applyZoom(); });
