// Needs `npm run mock` and `npm run dev` running with the values in test/dev.vars.
import assert from 'node:assert/strict';

const APP = process.env.APP || 'http://localhost:8787';
const CHAT = -100123;
const base = Math.floor(Date.now() / 1000);
let n = base % 1_000_000;

const post = (message, secret = 'test-secret') =>
  fetch(`${APP}/telegram`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret },
    body: JSON.stringify({ update_id: n, message }),
  });
const msg = (extra, chat = CHAT) => ({
  message_id: ++n, date: base, chat: { id: chat }, from: { first_name: 'Test' }, ...extra,
});
const photo = (name) => [
  { file_id: `${name}-s`, width: 90, height: 67 },
  { file_id: `${name}-m`, width: 320, height: 240 },
  { file_id: `${name}-l`, width: 800, height: 600 },
];
// The list is cached per isolate but cleared by every write.
const all = async () => (await (await fetch(`${APP}/api/photos`)).json()).photos;
const wall = async () => (await all()).filter((p) => !p.u); // Telegram photos
const sent = async () => (await fetch('http://localhost:8788/sent')).json();

const start = (await wall()).length;

const good = msg({ photo: photo(`hello${n}`), caption: '<b>Team setup</b>' });
assert.equal((await post(good, 'wrong')).status, 403, 'wrong secret rejected');
assert.equal((await post(good)).status, 200);
await post(good);
let now = await wall();
assert.equal(now.length, start + 1, 'stored once despite retry');
const added = now.find((p) => p.caption === '<b>Team setup</b>' && p.at === base * 1000);

await post(msg({ photo: photo('stranger') }, 999));
assert.equal((await wall()).length, start + 1, 'other chat ignored');

const full = await fetch(`${APP}/img/${added.id}?size=full`);
assert.equal(full.status, 200);
assert.equal(full.headers.get('content-type'), 'image/jpeg');

const lookups = async () => (await fetch('http://localhost:8788/lookups')).json();
const before = await lookups();
assert.equal((await fetch(`${APP}/img/${added.id}?size=full`)).status, 200);
assert.equal(await lookups(), before, 'file path reused, no second getFile');

await post(msg({ document: { file_id: 'x', mime_type: 'image/heic', file_size: 10 } }));
assert.equal((await wall()).length, start + 1, 'HEIC not stored');
assert.match((await sent()).at(-1), /as a photo/);

await post(msg({ text: '/hide', reply_to_message: { message_id: good.message_id } }));
assert.equal((await wall()).length, start, 'hidden photo left the wall');
assert.equal((await fetch(`${APP}/img/${added.id}`)).status, 404, 'hidden image not served');

await post(msg({ text: '/unhide@some_bot', reply_to_message: { message_id: good.message_id } }));
assert.equal((await wall()).length, start + 1, 'unhide restores');

await post(msg({ text: '/chatid' }, 999));
assert.equal((await sent()).at(-1), 'Chat id: 999');

// Album: the sync runs in the background, so poll until the wall catches up.
const setAlbum = (names) => fetch('http://localhost:8788/set-album', { method: 'POST', body: JSON.stringify(names) });
async function albumBecomes(expected) {
  let got;
  for (let i = 0; i < 30; i++) {
    got = (await all()).filter((p) => p.u).sort((a, b) => b.at - a.at).map((p) => p.id);
    if (got.slice().sort().join() === expected.slice().sort().join()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`album is ${got}, expected ${expected}`);
}
const admin = (method, { query = '', body, password = 'test-admin-password' } = {}) =>
  fetch(`${APP}/api/admin/albums${query}`, {
    method, headers: { authorization: `Bearer ${password}` }, body: body && JSON.stringify(body),
  });
const share = (id) => `https://photos.google.com/share/${id}?key=K`;
assert.equal((await admin('GET', { password: 'nope' })).status, 401, 'wrong password');
assert.equal((await admin('POST', { body: { link: 'https://example.com/share/x?key=K' } })).status, 400, 'other hosts refused');
for (const { id } of (await (await admin('GET')).json()).albums) await admin('DELETE', { query: `?id=${id}` });
await setAlbum(['a1', 'a2', 'tall-a3']);
assert.equal((await admin('POST', { body: { link: share('TESTALBUM'), name: 'Day 1' } })).status, 200);
await albumBecomes(['tall-a3', 'a2', 'a1']);
await setAlbum(['a1', 'tall-a3', 'a4', 'a5', 'a6']);
await albumBecomes(['a6', 'a5', 'a4', 'tall-a3', 'a1']);
await setAlbum(['a1']);
await albumBecomes(['a1']);
for (const bad of ['broken', []]) {
  await setAlbum(bad);
  for (let i = 0; i < 5; i++) {
    await all();
    await new Promise((r) => setTimeout(r, 100));
  }
  await albumBecomes(['a1']);
}

const added2 = await (await admin('POST', { body: { link: share('OTHER') } })).json();
assert.equal(added2.albums.length, 2);
await albumBecomes(['a1', 'b1']);
await admin('DELETE', { query: `?id=${added2.albums[1].id}` });
await albumBecomes(['a1']);

const { headers } = await fetch(`${APP}/api/photos`);
const again = await fetch(`${APP}/api/photos`, { headers: { 'if-none-match': headers.get('etag') } });
assert.equal(again.status, 304, 'unchanged list is not resent');

console.log('all checks passed');
