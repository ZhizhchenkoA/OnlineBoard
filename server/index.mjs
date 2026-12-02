import http from 'node:http';
import os from 'node:os';
import dgram from 'node:dgram';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { handleReview } from './ai-review.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const Y = createRequire(import.meta.url)('yjs');
process.env.YPERSISTENCE ??= path.join(root, '.collab-data');
const { setupWSConnection, getPersistence } = await import('y-websocket/bin/utils');
function networkAddress() {
  if (process.env.SHARE_HOST) return Promise.resolve(process.env.SHARE_HOST);
  const all = Object.entries(os.networkInterfaces()).flatMap(([name, items]) => (items ?? []).filter(item => item.family === 'IPv4' && !item.internal && !item.address.startsWith('169.254.')).map(item => ({ name, address: item.address })));
  const physical = all.filter(item => !/^(tun|tap|utun|wg|docker|veth|br-|virbr|vbox|vmnet|tailscale|zt)/i.test(item.name));
  const candidates = physical.length ? physical : all;
  if (!candidates.length) return Promise.resolve(null);
  return new Promise(resolve => {
    const socket = dgram.createSocket('udp4'); let done = false;
    const finish = address => { if (done) return; done = true; socket.close(); resolve(candidates.some(item => item.address === address) ? address : candidates[0].address); };
    socket.once('error', () => finish(null));
    socket.connect(53, '1.1.1.1', () => finish(socket.address().address));
  });
}
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json; charset=utf-8', '.zip': 'application/zip', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/boards/upload') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.setHeader('Cache-Control', 'no-store');
      if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
      if (req.method !== 'POST') { res.writeHead(405).end(); return; }
      let size = 0; const chunks = [];
      for await (const chunk of req) { size += chunk.length; if (size > 16 * 1024 * 1024) { res.writeHead(413).end(); return; } chunks.push(chunk); }
      try {
        const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (typeof data.update !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(data.update)) throw new Error('invalid_update');
        const bytes = Buffer.from(data.update, 'base64'); if (!bytes.length || bytes.length > 12 * 1024 * 1024) throw new Error('invalid_update');
        const doc = new Y.Doc();
        try {
          try { Y.applyUpdate(doc, bytes); } catch { throw new Error('invalid_update'); }
          const order = doc.getArray('page-order').toArray(), pages = doc.getMap('pages'), name = doc.getMap('meta').get('name');
          if (typeof name !== 'string' || !name.trim() || name.length > 100 || !order.length || order.length > 1000 || new Set(order).size !== order.length || order.some(id => typeof id !== 'string' || !(pages.get(id) instanceof Y.Map))) throw new Error('invalid_update');
        } finally { doc.destroy(); }
        const room = randomUUID();
        await getPersistence().provider.storeUpdate(room, bytes);
        res.writeHead(201, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ room }));
      } catch (error) {
        const invalid = error instanceof SyntaxError || error?.message === 'invalid_update' || error instanceof RangeError;
        res.writeHead(invalid ? 400 : 500, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: invalid ? 'Некорректная доска' : 'Не удалось сохранить доску на сервере' }));
      }
      return;
    }
    if (await handleReview(req, res, url.pathname)) return;
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
    if (url.pathname === '/api/network') {
      const listeningAddress = server.address();
      const loopbackOnly = typeof listeningAddress === 'object' && listeningAddress && (listeningAddress.address === '127.0.0.1' || listeningAddress.address === '::1');
      const address = loopbackOnly ? null : await networkAddress();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ address })); return;
    }
    let name = decodeURIComponent(url.pathname);
    if (name === '/') name = '/index.html';
    const base = path.join(root, 'dist'); const file = path.resolve(base, '.' + name);
    if (!file.startsWith(base + path.sep)) { res.writeHead(403).end(); return; }
    const info = await stat(file); if (!info.isFile()) throw new Error('not a file');
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Не найдено'); }
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 12 * 1024 * 1024 });
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://localhost'); const match = /^\/collab\/([a-f0-9-]{36})$/.exec(url.pathname);
  if (!match) { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, ws => setupWSConnection(ws, req, { docName: match[1] }));
});
const port = Number(process.env.PORT || 3000); const host = process.env.HOST || '0.0.0.0';
server.listen(port, host, () => console.log(`Доска: http://localhost:${port} (сервер слушает ${host})`));

process.on('SIGTERM', () => {
  console.log('Остановка сервера и сохранение общих досок…');
  const deadline = setTimeout(() => process.exit(1), 8000); deadline.unref();
  for (const client of wss.clients) client.terminate();
  server.close(async () => {
    try { await getPersistence()?.provider?.destroy(); clearTimeout(deadline); process.exit(0); }
    catch (error) { console.error('Ошибка закрытия хранилища:', error); process.exit(1); }
  });
  server.closeAllConnections?.();
});
