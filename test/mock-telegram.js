// Fake Telegram Bot API for local testing. Serves generated colour images.
import { createServer } from 'node:http';
import { deflateSync, crc32 } from 'node:zlib';

const sent = [];
let lookups = 0;
// Fake shared album: two photos per page.
let album = ['a1', 'a2', 'tall-a3'];
function albumReply(body) {
  const args = JSON.parse(JSON.parse(new URLSearchParams(body).get('f.req'))[0][0][1]);
  if (album === 'broken') return `)]}'\n\n${JSON.stringify([['wrb.fr', 'snAcKc', '[null,null,null]']])}\n`;
  // The second album is fixed; the first one is what /set-album changes.
  const list = args[0] === 'OTHER' ? ['b1'] : album;
  const start = Number(args[1] || 0);
  const items = list.slice(start, start + 2).map((name, i) => [
    name, [`http://localhost:8788/file/${name}`, 800, 600], 1000 + start + i, 'x', 0, 2000 + start + i, {},
  ]);
  const data = [null, items, start + 2 < list.length ? String(start + 2) : ''];
  return `)]}'\n\n${JSON.stringify([['wrb.fr', 'snAcKc', JSON.stringify(data)]])}\n`;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

function png(name) {
  const [w, h] = name.includes('tall') ? [600, 800] : [800, 600];
  const seed = [...name].reduce((a, c) => a + c.charCodeAt(0), 0);
  const colours = [[64, 128, 251], [173, 105, 255], [245, 126, 180], [34, 172, 95], [239, 66, 37]];
  const [r, g, b] = colours[seed % colours.length];
  const raw = Buffer.alloc(h * (w * 3 + 1));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const k = ((x + y) / 60) % 2 < 1 ? 1 : 0.85;
      raw.set([r * k, g * k, b * k], y * (w * 3 + 1) + 1 + x * 3);
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

createServer(async (req, res) => {
  let body = '';
  for await (const part of req) body += part;
  const json = (value) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(value));
  };
  if (req.url === '/album') return res.end(albumReply(body));
  if (req.url === '/set-album') { album = JSON.parse(body); return json(true); }
  if (req.url === '/lookups') return json(lookups);
  if (req.url.endsWith('/getFile')) lookups++;
  if (req.url.endsWith('/getFile')) return json({ ok: true, result: { file_path: JSON.parse(body).file_id } });
  if (req.url.endsWith('/sendMessage')) { sent.push(JSON.parse(body).text); return json({ ok: true }); }
  if (req.url === '/sent') return json(sent);
  if (req.url.startsWith('/file/')) {
    res.writeHead(200, { 'content-type': 'application/octet-stream' });
    return res.end(png(decodeURIComponent(req.url.split('/').pop())));
  }
  res.writeHead(404).end();
}).listen(8788, () => console.log('mock Telegram on :8788'));
