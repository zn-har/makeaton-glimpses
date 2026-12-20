// Reads link-shared Google Photos albums through the same unofficial call the
// share page itself uses. If Google changes it, syncing fails and the wall keeps
// the last copy it stored.

// Accepts the short share link or the full share address. Only Google Photos
// hosts are ever fetched.
export async function parseAlbumLink(env, link) {
  let url = new URL(link.trim());
  if (url.protocol === 'https:' && url.hostname === 'photos.app.goo.gl') {
    const res = await fetch(url, { redirect: 'manual' });
    url = new URL(res.headers.get('location'));
  }
  const id = url.pathname.match(/^(?:\/u\/\d+)?\/share\/([\w-]+)$/)?.[1];
  const key = url.searchParams.get('key');
  if (url.protocol !== 'https:' || url.hostname !== 'photos.google.com' || !id || !key) {
    throw new Error('not a shared album link');
  }
  return { id, key };
}

async function fetchPage(env, albumId, key, token) {
  const args = JSON.stringify([albumId, token, null, key]);
  const res = await fetch(env.ALBUM_API || 'https://photos.google.com/_/PhotosUi/data/batchexecute?rpcids=snAcKc', {
    method: 'POST',
    body: new URLSearchParams({ 'f.req': JSON.stringify([[['snAcKc', args, null, 'generic']]]) }),
  });
  if (!res.ok) throw new Error(`album fetch ${res.status}`);
  const line = (await res.text()).split('\n').find((l) => l.startsWith('[["wrb.fr"'));
  const data = JSON.parse(JSON.parse(line)[0][2]);
  // A reply without a photo list is a failure, not an empty album.
  if (!Array.isArray(data?.[1])) throw new Error('album reply has no photo list');
  const items = data[1]
    // Key 76647426 marks a video.
    .filter((item) => !item.at(-1)?.['76647426'])
    .map(([id, [u, width, height], taken, , , added]) => [id, u, width, height, taken, added]);
  const title = typeof data[3]?.[1] === 'string' ? data[3][1] : '';
  return { items, next: data[2] || null, title };
}

const savePart = (env, album, page, items) =>
  env.DB.prepare(
    `INSERT INTO album_parts (album, page, items) VALUES (?, ?, ?)
     ON CONFLICT (album, page) DO UPDATE SET items = excluded.items WHERE items != excluded.items`,
  )
    .bind(album, page, JSON.stringify(items))
    .run();

// Each album keeps its photos as ready-to-send JSON (without the surrounding
// brackets), so serving the wall needs no parsing.
async function rebuild(env, album) {
  const { results } = await env.DB.prepare('SELECT items FROM album_parts WHERE album = ? ORDER BY page')
    .bind(album)
    .all();
  const byId = new Map(); // photos can shift between pages while a pass is running
  for (const row of results) {
    for (const [id, u, width, height, taken, added] of JSON.parse(row.items)) {
      byId.set(id, { id, u, width, height, caption: '', sender: '', at: added, taken });
    }
  }
  await env.DB.prepare('UPDATE albums SET body = ?, photos = ? WHERE id = ?')
    .bind(JSON.stringify([...byId.values()]).slice(1, -1), byId.size, album)
    .run();
}

// Stores the first page straight away so the photos show up at once.
export async function addAlbum(env, link, name) {
  const { id, key } = await parseAlbumLink(env, link);
  const first = await fetchPage(env, id, key, null);
  const row = await env.DB.prepare(
    `INSERT INTO albums (album_id, album_key, name, next_page, token, synced_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (album_id) DO UPDATE SET album_key = excluded.album_key, name = excluded.name
     RETURNING id`,
  )
    .bind(id, key, (name || first.title || 'Album').slice(0, 80), first.next ? 1 : 0, first.next, Date.now())
    .first();
  await savePart(env, row.id, 0, first.items);
  await rebuild(env, row.id);
}

export async function removeAlbum(env, album) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM albums WHERE id = ?').bind(album),
    env.DB.prepare('DELETE FROM album_parts WHERE album = ?').bind(album),
  ]);
}

export async function listAlbums(env) {
  const { results } = await env.DB.prepare('SELECT id, name, photos FROM albums ORDER BY id').all();
  return results;
}

// Reads one page of the album that has waited longest. A full pass over an album
// restarts from page 0.
export async function syncAlbum(env) {
  const now = Date.now();
  const wait = Number(env.SYNC_MS ?? 12_000);
  // Claiming the row stops concurrent visitors from syncing at the same time.
  const claimed = await env.DB.prepare('UPDATE album_sync SET synced_at = ? WHERE id = 1 AND synced_at <= ? RETURNING id')
    .bind(now, now - wait)
    .first();
  if (!claimed) return;

  const album = await env.DB.prepare('SELECT * FROM albums ORDER BY synced_at LIMIT 1').first();
  if (!album) return;
  let { next_page: page, token } = album;
  try {
    const result = await fetchPage(env, album.album_id, album.album_key, token);
    // Never replace a stored album with nothing.
    if (page === 0 && !result.items.length && !result.next && album.photos) {
      throw new Error('album came back empty');
    }
    let changed = (await savePart(env, album.id, page, result.items)).meta.changes > 0;
    token = result.next;
    if (token) page++;
    else {
      const removed = await env.DB.prepare('DELETE FROM album_parts WHERE album = ? AND page > ?')
        .bind(album.id, page)
        .run();
      changed ||= removed.meta.changes > 0;
      page = 0;
    }
    if (changed) await rebuild(env, album.id);
  } catch (error) {
    console.error('album sync failed:', error.message);
    page = 0;
    token = null;
  }
  await env.DB.prepare('UPDATE albums SET next_page = ?, token = ?, synced_at = ? WHERE id = ?')
    .bind(page, token, now, album.id)
    .run();
}

export async function albumsJson(env) {
  const { results } = await env.DB.prepare("SELECT body FROM albums WHERE body != '' ORDER BY id").all();
  return results.map((row) => row.body).join(',');
}
