import { admin } from './admin.js';
import { albumsJson, syncAlbum } from './album.js';

const MAX_BYTES = 20 * 1024 * 1024; // Telegram Bot API download limit
const WEB_IMAGES = new Set(['image/jpeg', 'image/png', 'image/webp']);
// Keeps D1 row reads low when many browsers poll at once.
const LIST_TTL_MS = 15_000;
let listCache = null;
// Telegram guarantees a download path for at least an hour.
const PATH_TTL_MS = 50 * 60_000;

export default {
  async fetch(request, env, ctx) {
    const { pathname, searchParams } = new URL(request.url);
    if (request.method === 'POST' && pathname === '/telegram') return webhook(request, env);
    if (pathname === '/api/admin/albums') return admin(request, env, () => (listCache = null));
    if (request.method === 'GET' && pathname === '/api/photos') return list(request, env, ctx);
    if (request.method === 'GET' && pathname === '/original') return original(env, searchParams.get('u'));
    const img = pathname.match(/^\/img\/(\d+)$/);
    if (request.method === 'GET' && img) return image(env, Number(img[1]), searchParams.get('size'));
    return new Response('Not found', { status: 404 });
  },
};

const apiBase = (env) => env.TG_API || 'https://api.telegram.org';

async function telegram(env, method, params) {
  const res = await fetch(`${apiBase(env)}/bot${env.BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(params),
  });
  return res.json();
}

// A failed reply must not make Telegram redeliver an already handled update.
async function reply(env, msg, text) {
  try {
    await telegram(env, 'sendMessage', {
      chat_id: msg.chat.id,
      text,
      reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true },
    });
  } catch {
    console.error('sendMessage failed');
  }
}

async function webhook(request, env) {
  const secret = request.headers.get('x-telegram-bot-api-secret-token');
  if (!env.WEBHOOK_SECRET || secret !== env.WEBHOOK_SECRET) {
    return new Response('Forbidden', { status: 403 });
  }
  const update = await request.json().catch(() => null);
  if (update?.message) await handleMessage(env, update.message);
  return new Response('ok');
}

async function handleMessage(env, msg) {
  const chatId = String(msg.chat.id);
  const command = msg.text?.match(/^\/(\w+)(@\w+)?(\s|$)/)?.[1];

  if (command === 'chatid') return reply(env, msg, `Chat id: ${chatId}`);
  if (chatId !== String(env.ALLOWED_CHAT_ID)) return;

  if (command === 'hide' || command === 'unhide') return setHidden(env, msg, command === 'hide');

  const photo = readPhoto(msg);
  if (!photo) {
    if (msg.document?.mime_type?.startsWith('image/')) {
      await reply(env, msg, 'This file cannot go on the wall. Send it as a photo, not as a file (JPG, PNG or WebP up to 20 MB also work).');
    }
    return;
  }

  await env.DB.prepare(
    `INSERT OR IGNORE INTO photos
       (chat_id, message_id, full_id, thumb_id, mime, width, height, caption, sender, taken_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      chatId,
      msg.message_id,
      photo.full,
      photo.thumb,
      photo.mime,
      photo.width,
      photo.height,
      (msg.caption || '').slice(0, 300),
      msg.from?.first_name || '',
      msg.date,
    )
    .run();
  listCache = null;
}

function readPhoto(msg) {
  if (msg.photo?.length) {
    const sizes = [...msg.photo].sort((a, b) => a.width - b.width);
    const full = sizes.at(-1);
    const thumb = sizes.find((s) => s.width >= 640) || full;
    return { full: full.file_id, thumb: thumb.file_id, mime: 'image/jpeg', width: full.width, height: full.height };
  }
  const doc = msg.document;
  if (doc && WEB_IMAGES.has(doc.mime_type) && (doc.file_size || 0) <= MAX_BYTES) {
    // Files carry no full-size dimensions; the preview has the same aspect ratio.
    const preview = doc.thumbnail;
    return {
      full: doc.file_id,
      thumb: preview?.file_id || doc.file_id,
      mime: doc.mime_type,
      width: preview?.width || 4,
      height: preview?.height || 3,
    };
  }
  return null;
}

async function setHidden(env, msg, hidden) {
  const target = msg.reply_to_message;
  if (!target) return reply(env, msg, `Reply to a photo with /${hidden ? 'hide' : 'unhide'}.`);
  const { meta } = await env.DB.prepare('UPDATE photos SET hidden = ? WHERE chat_id = ? AND message_id = ?')
    .bind(hidden ? 1 : 0, String(msg.chat.id), target.message_id)
    .run();
  listCache = null;
  if (!meta.changes) return reply(env, msg, 'That message is not on the wall.');
  return reply(env, msg, hidden ? 'Hidden. It leaves the wall within a minute.' : 'Back on the wall.');
}

async function list(request, env, ctx) {
  if (!listCache || Date.now() - listCache.at >= Number(env.LIST_TTL_MS ?? LIST_TTL_MS)) {
    const album = await albumsJson(env);
    ctx.waitUntil(syncAlbum(env));
    const { results } = await env.DB.prepare(
      `SELECT id, width, height, caption, sender, taken_at * 1000 AS at, taken_at * 1000 AS taken FROM photos
       WHERE hidden = 0 ORDER BY taken_at DESC, message_id DESC LIMIT 500`,
    ).all();
    // The browser sorts, which saves CPU time here.
    const telegramJson = JSON.stringify(results).slice(1, -1);
    const body = `{"photos":[${[telegramJson, album].filter(Boolean).join(',')}]}`;
    const hash = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(body));
    const etag = `"${[...new Uint8Array(hash)].map((x) => x.toString(16).padStart(2, '0')).join('')}"`;
    listCache = { at: Date.now(), body, etag };
  }
  // no-cache makes the browser revalidate, so an unchanged list costs a 304.
  const headers = { 'content-type': 'application/json', 'cache-control': 'no-cache', etag: listCache.etag };
  if (request.headers.get('if-none-match')?.replace(/^W\//, '') === listCache.etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(listCache.body, { headers });
}

// Google sends no CORS header, so the page cannot draw its watermark on an album
// photo loaded straight from there. Only photos in a stored album are passed on.
async function original(env, u) {
  const known =
    u && (await env.DB.prepare('SELECT 1 FROM albums WHERE instr(body, ?) > 0').bind(`"u":${JSON.stringify(u)},`).first());
  if (!known) return new Response('Not found', { status: 404 });
  // =d is the original file, full size and quality.
  const file = await fetch(`${u}=d`);
  if (!file.ok) return new Response('Image unavailable', { status: 502 });
  const headers = {
    'content-type': file.headers.get('content-type'),
    // A second download of the same photo comes from the browser cache.
    'cache-control': 'public, max-age=86400',
    'x-content-type-options': 'nosniff',
  };
  const length = file.headers.get('content-length');
  if (length) headers['content-length'] = length;
  return new Response(file.body, { headers });
}

async function image(env, id, size) {
  const row = await env.DB.prepare('SELECT full_id, thumb_id, mime FROM photos WHERE id = ? AND hidden = 0')
    .bind(id)
    .first();
  if (!row) return new Response('Not found', { status: 404 });

  const fileId = size === 'thumb' ? row.thumb_id : row.full_id;
  const file = await download(env, fileId);
  if (!file) return new Response('Image unavailable', { status: 502 });

  // Document previews are always JPEG, whatever the original file was.
  const mime = size === 'thumb' && row.thumb_id !== row.full_id ? 'image/jpeg' : row.mime;
  return new Response(file.body, {
    headers: {
      'content-type': mime,
      // The bytes behind an id never change. Hidden photos drop out of the list.
      'cache-control': 'public, max-age=604800, immutable',
      'x-content-type-options': 'nosniff',
    },
  });
}

async function download(env, fileId) {
  const get = (path) => fetch(`${apiBase(env)}/file/bot${env.BOT_TOKEN}/${path}`);
  const cached = await env.DB.prepare('SELECT path, fetched_at FROM file_paths WHERE file_id = ?').bind(fileId).first();
  if (cached && Date.now() - cached.fetched_at < PATH_TTL_MS) {
    const file = await get(cached.path);
    if (file.ok) return file;
  }
  const info = await telegram(env, 'getFile', { file_id: fileId });
  if (!info.ok) return null;
  await env.DB.prepare('INSERT OR REPLACE INTO file_paths (file_id, path, fetched_at) VALUES (?, ?, ?)')
    .bind(fileId, info.result.file_path, Date.now())
    .run();
  const file = await get(info.result.file_path);
  return file.ok ? file : null;
}
