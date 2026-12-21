const POLL_MS = 20_000;
const SLIDE_MS = 6_000;
const PAGE_SIZE = 40;
const TV_QUEUE_MAX = 20;
const THUMB_WIDTH = 640;
const FULL_WIDTH = 2048;
// iOS Safari refuses to create canvases larger than this.
const MAX_CANVAS_PIXELS = 16_700_000;
// Available frame artwork, by the long side in pixels.
const FRAME_SIZES = { portrait: [2624, 4000], landscape: [3936, 6000] };

const tvMode = new URLSearchParams(location.search).has('tv');
const $ = (id) => document.getElementById(id);

function el(tag, props = {}) {
  return Object.assign(document.createElement(tag), props);
}

let photos = [];

// Photo helpers --------------------------------------------------------------

const isLandscape = (photo) => photo.width >= photo.height;

// Album photos come straight from Google; Telegram photos go through the Worker.
function photoUrl(photo, size) {
  if (photo.u) return `${photo.u}=w${size === 'thumb' ? THUMB_WIDTH : FULL_WIDTH}`;
  return `/img/${photo.id}?size=${size}`;
}

function credit(photo) {
  if (photo.u) return '';
  const time = new Date(photo.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return [photo.sender, time].filter(Boolean).join(' · ');
}

function describe(photo) {
  return [photo.caption, credit(photo)].filter(Boolean).join(' — ');
}

function loadImage(url) {
  const img = el('img', { referrerPolicy: 'no-referrer', src: url });
  return img.decode().then(() => img);
}

// Sizes a .framed box to the photo and picks the matching frame overlay.
function fitFrame(box, photo) {
  box.style.setProperty('--ar', photo.width / photo.height);
  box.classList.toggle('landscape', isLandscape(photo));
  box.classList.toggle('portrait', !isLandscape(photo));
  box.hidden = false;
}

// Data -----------------------------------------------------------------------

async function refresh() {
  try {
    const res = await fetch('/api/photos');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { photos: list } = await res.json();

    // The same photo can appear in more than one album.
    const byId = new Map(list.map((photo) => [photo.id, photo]));
    const next = [...byId.values()].sort((a, b) => b.at - a.at || b.taken - a.taken);

    const known = new Set(photos.map((photo) => photo.id));
    const added = photos.length ? next.filter((photo) => !known.has(photo.id)) : [];
    const changed = next.length !== photos.length || next.some((photo, i) => photo.id !== photos[i].id);
    photos = next;

    if (tvMode) {
      tv.update(added);
    } else {
      if (changed) wall.render();
      $('status').textContent = photos.length ? '' : 'No photos yet. They show up here as soon as the team posts them.';
    }
  } catch {
    if (!tvMode) $('status').textContent = 'Cannot load photos right now. Retrying…';
  }
}

// Wall -----------------------------------------------------------------------

const wall = {
  shown: PAGE_SIZE,
  cards: new Map(),

  columnCount() {
    if (innerWidth < 620) return 2;
    if (innerWidth < 960) return 3;
    return 4;
  },

  card(photo) {
    if (this.cards.has(photo.id)) return this.cards.get(photo.id);

    const card = el('button', { className: 'card' });
    const tilt = (((this.cards.size * 37) % 5) - 2) * 0.7;
    card.style.setProperty('--tilt', `${tilt}deg`);
    card.append(el('img', {
      src: photoUrl(photo, 'thumb'),
      width: photo.width,
      height: photo.height,
      alt: '',
      loading: 'lazy',
      referrerPolicy: 'no-referrer',
    }));
    if (photo.caption) card.append(el('span', { textContent: photo.caption }));
    if (credit(photo)) card.append(el('small', { textContent: credit(photo) }));
    card.addEventListener('click', () => lightbox.open(photo.id));

    this.cards.set(photo.id, card);
    return card;
  },

  // Masonry: each photo goes into the currently shortest column.
  render() {
    const columns = Array.from({ length: this.columnCount() }, () => ({
      el: el('div', { className: 'col' }),
      height: 0,
    }));
    for (const photo of photos.slice(0, this.shown)) {
      const shortest = columns.reduce((a, b) => (b.height < a.height ? b : a));
      shortest.el.append(this.card(photo));
      shortest.height += photo.height / photo.width + 0.2; // 0.2 ≈ caption and padding
    }
    $('wall').replaceChildren(...columns.map((column) => column.el));
    $('more').hidden = photos.length <= this.shown;
  },

  loadMore() {
    this.shown += PAGE_SIZE;
    this.render();
  },
};

// Lightbox -------------------------------------------------------------------

const lightbox = {
  // Tracked by id: new uploads shift every index.
  photoId: null,

  index() {
    return photos.findIndex((photo) => photo.id === this.photoId);
  },

  open(id) {
    const index = photos.findIndex((photo) => photo.id === id);
    if (index < 0) return;
    const photo = photos[index];
    this.photoId = id;

    // Show the cached thumbnail at once, then swap in the full image.
    const img = $('lb-img');
    Object.assign(img, { src: photoUrl(photo, 'thumb'), width: photo.width, height: photo.height });
    loadImage(photoUrl(photo, 'full'))
      .then((full) => { if (this.photoId === id) img.src = full.src; })
      .catch(() => {});

    fitFrame($('lb-frame'), photo);
    $('lb-text').textContent = describe(photo);
    $('lb-prev').disabled = index === 0;
    $('lb-next').disabled = index === photos.length - 1;
    if (!$('lightbox').open) $('lightbox').showModal();
  },

  step(by) {
    const index = this.index();
    if (index < 0) return;
    const photo = photos[index + by];
    if (photo) this.open(photo.id);
  },
};

// Download -------------------------------------------------------------------

// Reads the body chunk by chunk to report progress.
async function readWithProgress(res, onProgress) {
  const total = Number(res.headers.get('content-length'));
  if (!total) return res.blob();

  let received = 0;
  const counter = new TransformStream({
    transform(chunk, controller) {
      received += chunk.byteLength;
      onProgress(Math.min(100, Math.round((received / total) * 100)));
      controller.enqueue(chunk);
    },
  });
  return new Response(res.body.pipeThrough(counter)).blob();
}

// Smallest frame at least as large as the photo, otherwise the largest one.
function frameUrl(photo) {
  const orientation = isLandscape(photo) ? 'landscape' : 'portrait';
  const sizes = FRAME_SIZES[orientation];
  const longSide = Math.max(photo.width, photo.height);
  const size = sizes.find((s) => s >= longSide) ?? sizes.at(-1);
  return `assets/frame-${orientation}-${size}.webp`;
}

// The frame is scaled to the photo's width. Its top half is pinned to the top
// and its bottom half to the bottom, so photos that aren't 2:3 don't stretch it.
function drawFramed(photo, frame, scale) {
  const canvas = el('canvas', {
    width: Math.floor(photo.width * scale),
    height: Math.floor(photo.height * scale),
  });
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.drawImage(photo, 0, 0, canvas.width, canvas.height);

  const half = frame.naturalHeight / 2;
  const drawnHalf = half * (canvas.width / frame.naturalWidth);
  ctx.drawImage(frame, 0, 0, frame.naturalWidth, half, 0, 0, canvas.width, drawnHalf);
  ctx.drawImage(frame, 0, half, frame.naturalWidth, half, 0, canvas.height - drawnHalf, canvas.width, drawnHalf);

  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 1));
}

async function framedPhoto(photo, onProgress) {
  const url = photo.u ? `/original?u=${encodeURIComponent(photo.u)}` : photoUrl(photo, 'full');
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  const bitmap = await createImageBitmap(await readWithProgress(res, onProgress));
  const frame = await loadImage(frameUrl(bitmap));

  // Try full size first; only a device that can't handle it gets a smaller copy.
  const fit = Math.sqrt(MAX_CANVAS_PIXELS / (bitmap.width * bitmap.height));
  const scales = fit < 1 ? [1, fit] : [1];
  for (const scale of scales) {
    const blob = await drawFramed(bitmap, frame, scale);
    if (blob) return blob;
  }
  throw new Error('Canvas too large');
}

async function download() {
  const photo = photos[lightbox.index()];
  if (!photo) return;

  const button = $('lb-download');
  button.disabled = true;
  button.textContent = 'Preparing…';
  try {
    const blob = await framedPhoto(photo, (percent) => {
      button.textContent = percent < 100 ? `Loading ${percent}%` : 'Framing…';
    });
    const url = URL.createObjectURL(blob);
    el('a', { href: url, download: `makeaton-glimpse-${String(photo.id).slice(-8)}.jpg` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    button.textContent = 'Download';
  } catch {
    button.textContent = 'Failed, retry';
  } finally {
    button.disabled = false;
  }
}

// TV mode --------------------------------------------------------------------

function shuffle(items) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

const tv = {
  queue: [], // new arrivals, shown before anything else
  deck: [], // shuffled ids left in this round, so nothing repeats until all have shown
  currentId: null,
  timer: null,

  find(id) {
    return photos.find((photo) => photo.id === id);
  },

  update(added) {
    const newestLast = added.map((photo) => photo.id).reverse();
    this.queue = [...this.queue.filter((id) => this.find(id)), ...newestLast].slice(-TV_QUEUE_MAX);
    if (!this.find(this.currentId)) this.next();
  },

  drawFromDeck() {
    while (photos.length) {
      if (!this.deck.length) this.deck = shuffle(photos.map((photo) => photo.id));
      const photo = this.find(this.deck.pop());
      if (photo) return photo;
    }
    return null;
  },

  next() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.next(), SLIDE_MS);

    const photo = this.find(this.queue.shift()) ?? this.drawFromDeck();
    if (!photo) {
      this.currentId = null;
      $('tv-img').removeAttribute('src');
      $('tv-frame').hidden = true;
      $('tv-text').textContent = 'Waiting for the first photo…';
      return;
    }

    this.currentId = photo.id;
    this.deck = this.deck.filter((id) => id !== photo.id);
    loadImage(photoUrl(photo, 'full'))
      .then((img) => {
        if (this.currentId !== photo.id) return;
        $('tv-img').src = img.src;
        fitFrame($('tv-frame'), photo);
        $('tv-text').textContent = describe(photo);
      })
      .catch(() => {});
  },

  start() {
    $('tv').hidden = false;
    $('tv-url').textContent = location.host;
    $('tv').addEventListener('click', () => document.documentElement.requestFullscreen?.());
  },
};

// Page setup -----------------------------------------------------------------

function setupWall() {
  const more = $('more');
  more.addEventListener('click', () => wall.loadMore());

  // Load the next page before the user reaches the bottom. Re-observing makes
  // the observer check again, so a short page keeps filling up.
  const observer = new IntersectionObserver((entries) => {
    if (more.hidden || !entries.some((entry) => entry.isIntersecting)) return;
    wall.loadMore();
    observer.unobserve(more);
    observer.observe(more);
  }, { rootMargin: '0px 0px 1200px 0px' });
  observer.observe(more);

  let columns = wall.columnCount();
  addEventListener('resize', () => {
    if (wall.columnCount() === columns) return;
    columns = wall.columnCount();
    wall.render();
  });
}

function setupLightbox() {
  $('lb-close').addEventListener('click', () => $('lightbox').close());
  $('lb-download').addEventListener('click', download);
  $('lb-prev').addEventListener('click', () => lightbox.step(-1));
  $('lb-next').addEventListener('click', () => lightbox.step(1));
  $('lightbox').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') lightbox.step(-1);
    if (e.key === 'ArrowRight') lightbox.step(1);
  });
}

// "Save image as" and dragging would skip the frame; Download adds it.
function blockImageSaving() {
  const selector = '.card img, .framed';
  for (const type of ['contextmenu', 'dragstart']) {
    document.addEventListener(type, (e) => {
      if (e.target.closest?.(selector)) e.preventDefault();
    });
  }
}

// The mascot's eyes follow the pointer.
function setupMascot() {
  const pet = $('pet');
  const clamp = (n) => Math.max(-1, Math.min(1, n));
  addEventListener('pointermove', (e) => {
    const box = pet.getBoundingClientRect();
    pet.style.setProperty('--gx', clamp((e.clientX - box.x - box.width / 2) / 200));
    pet.style.setProperty('--gy', clamp((e.clientY - box.y - box.height * 0.4) / 200));
  }, { passive: true });
}

document.querySelector('.tape__track').textContent = 'LIVE FROM MAKE-A-TON 9.0 ✦ '.repeat(12);
setupMascot();
blockImageSaving();
if (tvMode) {
  tv.start();
} else {
  setupWall();
  setupLightbox();
}

refresh();
// TV mode keeps polling even when the browser thinks the tab is hidden.
setInterval(() => {
  if (tvMode || !document.hidden) refresh();
}, POLL_MS);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});
