const POLL_MS = 20_000;
const SLIDE_MS = 6_000;
const PAGE = 40;
const tvMode = new URLSearchParams(location.search).has('tv');
const $ = (id) => document.getElementById(id);

let photos = [];
let shown = PAGE;
const cards = new Map();

// Album photos load straight from Google; Telegram photos go through the Worker.
const src = (p, size) => (p.u ? `${p.u}=w${size === 'thumb' ? 640 : 2048}` : `/img/${p.id}?size=${size}`);
const time = (p) => new Date(p.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const credit = (p) => (p.u ? '' : [p.sender, time(p)].filter(Boolean).join(' · '));
const describe = (p) => [p.caption, credit(p)].filter(Boolean).join(' — ');
// Shapes a .framed box to the photo and picks the matching frame.
function frameFor(box, p) {
  box.style.setProperty('--ar', p.width / p.height);
  box.classList.toggle('landscape', p.width >= p.height);
  box.classList.toggle('portrait', p.width < p.height);
  box.hidden = false;
}

async function refresh() {
  try {
    const res = await fetch('/api/photos');
    if (!res.ok) throw new Error(res.status);
    // Newest upload first.
    // The same photo can sit in more than one album.
    const unique = new Map((await res.json()).photos.map((p) => [p.id, p]));
    const next = [...unique.values()].sort((a, b) => b.at - a.at || b.taken - a.taken);
    const known = new Set(photos.map((p) => p.id));
    const fresh = photos.length ? next.filter((p) => !known.has(p.id)) : [];
    const changed = next.map((p) => p.id).join() !== photos.map((p) => p.id).join();
    photos = next;
    if (tvMode) tvUpdate(fresh);
    else {
      if (changed) render();
      $('status').textContent = photos.length ? '' : 'No photos yet. They show up here as soon as the team posts them.';
    }
  } catch {
    if (!tvMode) $('status').textContent = 'Cannot load photos right now. Retrying…';
  }
}

// Wall ----------------------------------------------------------------------

function card(p) {
  let el = cards.get(p.id);
  if (el) return el;
  el = document.createElement('button');
  el.className = 'card';
  el.style.setProperty('--tilt', `${((cards.size * 37) % 5 - 2) * 0.7}deg`);
  const img = document.createElement('img');
  img.loading = 'lazy';
  img.referrerPolicy = 'no-referrer';
  img.width = p.width;
  img.height = p.height;
  img.alt = '';
  img.src = src(p, 'thumb');
  el.append(img);
  if (p.caption) el.append(Object.assign(document.createElement('span'), { textContent: p.caption }));
  if (credit(p)) el.append(Object.assign(document.createElement('small'), { textContent: credit(p) }));
  el.addEventListener('click', () => openPhoto(photos.findIndex((x) => x.id === p.id)));
  cards.set(p.id, el);
  return el;
}

const columnCount = () => (innerWidth < 620 ? 2 : innerWidth < 960 ? 3 : 4);

// Newest first, each photo goes to the currently shortest column.
function render() {
  const cols = Array.from({ length: columnCount() }, () => {
    const el = document.createElement('div');
    el.className = 'col';
    return { el, height: 0 };
  });
  for (const p of photos.slice(0, shown)) {
    const col = cols.reduce((a, b) => (b.height < a.height ? b : a));
    col.el.append(card(p));
    col.height += p.height / p.width + 0.2;
  }
  $('wall').replaceChildren(...cols.map((c) => c.el));
  $('more').hidden = photos.length <= shown;
}

// Lightbox ------------------------------------------------------------------

// Tracked by id, because new uploads shift every index.
let openId = null;
const openIndex = () => photos.findIndex((x) => x.id === openId);
function openPhoto(index) {
  if (index < 0 || index >= photos.length) return;
  const p = photos[index];
  openId = p.id;
  // The thumbnail is usually cached, so it shows at once while the large image loads.
  const img = $('lb-img');
  img.src = src(p, 'thumb');
  img.width = p.width;
  img.height = p.height;
  frameFor($('lb-frame'), p);
  const full = new Image();
  full.referrerPolicy = 'no-referrer';
  full.onload = () => { if (openId === p.id) img.src = full.src; };
  full.src = src(p, 'full');
  img.alt = '';
  $('lb-text').textContent = describe(p);
  $('lb-prev').disabled = index === 0;
  $('lb-next').disabled = index === photos.length - 1;
  if (!$('lightbox').open) $('lightbox').showModal();
}
const step = (by) => { const i = openIndex(); if (i >= 0) openPhoto(i + by); };

// Download ------------------------------------------------------------------

// Reads the response piece by piece so the button can show how far along it is.
async function readWithProgress(res, onPercent) {
  const total = Number(res.headers.get('content-length'));
  if (!total) return res.blob();
  let got = 0;
  const count = new TransformStream({
    transform(chunk, controller) {
      got += chunk.byteLength;
      onPercent(Math.min(100, Math.round((got / total) * 100)));
      controller.enqueue(chunk);
    },
  });
  return new Response(res.body.pipeThrough(count)).blob();
}

async function watermarked(p, onPercent) {
  const res = await fetch(p.u ? `/original?u=${encodeURIComponent(p.u)}` : src(p, 'full'));
  if (!res.ok) throw new Error(res.status);
  const photo = await createImageBitmap(await readWithProgress(res, onPercent));
  const frame = await loadFrame(photo);
  // iPhones cannot make canvases above about 16.7 million pixels. Every device
  // tries full size first and only one that fails gets a smaller copy.
  const fit = Math.min(1, Math.sqrt(16_700_000 / (photo.width * photo.height)));
  const blob = (await stamp(photo, frame, 1)) || (fit < 1 && (await stamp(photo, frame, fit)));
  if (!blob) throw new Error('canvas too large');
  return blob;
}

// Frames come in 2:3 portrait and 3:2 landscape, each at two sizes; the
// closer size keeps the artwork sharp without decoding more than needed.
function loadFrame(photo) {
  const landscape = photo.width >= photo.height;
  const long = Math.max(photo.width, photo.height);
  const big = long > 4968;
  const name = landscape ? (big ? 'landscape-6000' : 'landscape-3936') : (big ? 'portrait-4000' : 'portrait-2624');
  const img = new Image();
  img.src = `assets/frame-${name}.webp`;
  return img.decode().then(() => img);
}

function stamp(photo, frame, scale) {
  const canvas = Object.assign(document.createElement('canvas'), {
    width: Math.floor(photo.width * scale),
    height: Math.floor(photo.height * scale),
  });
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(photo, 0, 0, canvas.width, canvas.height);
  // Scale the frame to the photo's width. Photos that are not exactly 2:3 get
  // the frame's top half pinned to the top and bottom half to the bottom, so
  // the logos and tape keep their shape instead of stretching.
  const fw = frame.naturalWidth, fh = frame.naturalHeight;
  const k = canvas.width / fw;
  const half = fh / 2;
  ctx.drawImage(frame, 0, 0, fw, half, 0, 0, canvas.width, half * k);
  ctx.drawImage(frame, 0, half, fw, half, 0, canvas.height - half * k, canvas.width, half * k);
  return new Promise((done) => canvas.toBlob(done, 'image/jpeg', 1));
}

async function download() {
  const p = photos[openIndex()];
  const button = $('lb-download');
  if (!p) return;
  button.disabled = true;
  button.textContent = 'Preparing…';
  try {
    const url = URL.createObjectURL(await watermarked(p, (n) => { button.textContent = n < 100 ? `Loading ${n}%` : 'Stamping…'; }));
    Object.assign(document.createElement('a'), { href: url, download: `makeaton-glimpse-${p.id.toString().slice(-8)}.jpg` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    button.textContent = 'Download';
  } catch {
    button.textContent = 'Failed, retry';
  }
  button.disabled = false;
}

// TV ------------------------------------------------------------------------

let queue = [];
let current = null;
let deck = []; // shuffled ids not yet shown in this round
let timer;

function tvUpdate(fresh) {
  queue = queue.filter((id) => photos.some((p) => p.id === id));
  queue = [...queue, ...fresh.map((p) => p.id).reverse()].slice(-20);
  if (!current || !photos.some((p) => p.id === current)) slide();
}

function shuffle(ids) {
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return ids;
}

// Every photo shows once, in random order, before any repeats. Ids of removed
// photos are skipped.
function nextFromDeck() {
  while (photos.length) {
    if (!deck.length) deck = shuffle(photos.map((p) => p.id));
    const id = deck.pop();
    const p = photos.find((x) => x.id === id);
    if (p) return p;
  }
}

// New arrivals jump the queue.
function slide() {
  clearTimeout(timer);
  timer = setTimeout(slide, SLIDE_MS);
  const queued = queue.shift();
  const p = photos.find((x) => x.id === queued) || nextFromDeck();
  if (!p) {
    current = null;
    $('tv-img').removeAttribute('src');
    $('tv-frame').hidden = true;
    $('tv-text').textContent = 'Waiting for the first photo…';
    return;
  }
  deck = deck.filter((id) => id !== p.id);
  const img = new Image();
  img.referrerPolicy = 'no-referrer';
  current = p.id;
  img.onload = () => {
    if (current !== p.id) return;
    $('tv-img').src = img.src;
    frameFor($('tv-frame'), p);
    $('tv-text').textContent = describe(p);
  };
  img.src = src(p, 'full');
}

// Mascot --------------------------------------------------------------------

// The desk buddy watches the pointer.
addEventListener('pointermove', (e) => {
  const pet = $('pet');
  const box = pet.getBoundingClientRect();
  const clamp = (n) => Math.max(-1, Math.min(1, n));
  pet.style.setProperty('--gx', clamp((e.clientX - box.x - box.width / 2) / 200));
  pet.style.setProperty('--gy', clamp((e.clientY - box.y - box.height * 0.4) / 200));
}, { passive: true });

// Photos ----------------------------------------------------------------------

// "Save image as" and dragging would give the photo without its frame, so the
// Download button is the way to save one. Devtools can still reach the file.
const PHOTO = '.card img, .framed';
for (const type of ['contextmenu', 'dragstart']) {
  document.addEventListener(type, (e) => { if (e.target.closest?.(PHOTO)) e.preventDefault(); });
}

// Start ---------------------------------------------------------------------

const track = document.querySelector('.tape__track');
track.textContent = 'LIVE FROM MAKE-A-TON 9.0 ✦ '.repeat(12);

if (tvMode) {
  $('tv').hidden = false;
  $('tv-url').textContent = location.host;
  $('tv').addEventListener('click', () => document.documentElement.requestFullscreen?.());
} else {
  // The next page loads by itself when the "Load more" button comes near the
  // screen; the button stays as a fallback.
  const more = $('more');
  const loadMore = () => { shown += PAGE; render(); };
  more.addEventListener('click', loadMore);
  const nearBottom = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting) || more.hidden) return;
    loadMore();
    // Observing again re-checks at once, so a page that still ends on screen keeps filling.
    nearBottom.unobserve(more);
    nearBottom.observe(more);
  }, { rootMargin: '0px 0px 1200px 0px' });
  nearBottom.observe(more);
  $('lb-close').addEventListener('click', () => $('lightbox').close());
  $('lb-download').addEventListener('click', download);
  $('lb-prev').addEventListener('click', () => step(-1));
  $('lb-next').addEventListener('click', () => step(1));
  $('lightbox').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') step(-1);
    if (e.key === 'ArrowRight') step(1);
  });
  let columns = columnCount();
  addEventListener('resize', () => {
    if (columnCount() !== columns) { columns = columnCount(); render(); }
  });
}

refresh();
// The TV keeps polling even if the browser reports the tab as hidden.
setInterval(() => { if (tvMode || !document.hidden) refresh(); }, POLL_MS);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
