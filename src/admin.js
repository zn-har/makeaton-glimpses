import { addAlbum, listAlbums, removeAlbum } from './album.js';

const json = (value, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

const digest = async (text) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));

// Compares hashes so the time taken says nothing about the password.
async function allowed(request, env) {
  const given = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
  const [a, b] = await Promise.all([digest(given), digest(env.ADMIN_PASSWORD)]);
  return a.reduce((diff, byte, i) => diff | (byte ^ b[i]), 0) === 0;
}

// Returns true when the albums changed, so the caller can drop its cached list.
export async function admin(request, env, onChange) {
  // A short password could be guessed, so it counts as not set.
  if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 12) {
    return json({ error: 'Admin is off. Set an ADMIN_PASSWORD secret of at least 12 characters.' }, 503);
  }
  if (!(await allowed(request, env))) return json({ error: 'Wrong password.' }, 401);

  if (request.method === 'POST') {
    const body = await request.json().catch(() => null);
    try {
      await addAlbum(env, String(body?.link ?? ''), String(body?.name ?? '').trim());
    } catch (error) {
      console.error('add album failed:', error.message);
      return json({ error: 'Could not read that album. Check that it is a link-shared Google Photos album.' }, 400);
    }
    onChange();
  } else if (request.method === 'DELETE') {
    await removeAlbum(env, Number(new URL(request.url).searchParams.get('id')));
    onChange();
  }
  return json({ albums: await listAlbums(env) });
}
