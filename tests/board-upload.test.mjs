import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const Y = require('yjs');
const { WebsocketProvider } = require('y-websocket');
const WebSocket = require('ws');

test('uploaded boards persist and support collaboration', { timeout: 30000 }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'board-upload-test-'));
  const listener = createServer(); listener.listen(0, '127.0.0.1'); await once(listener, 'listening');
  const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
  let server; const connections = [];
  const start = async () => {
    server = spawn(process.execPath, ['server/index.mjs'], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', YPERSISTENCE: dir }, stdio: ['ignore', 'pipe', 'pipe'] });
    let ready = ''; server.stdout.on('data', data => { ready += data; });
    for (let i = 0; i < 100 && !ready.includes('Доска:'); i++) { if (server.exitCode !== null) throw new Error('Server exited'); await new Promise(resolve => setTimeout(resolve, 50)); }
    if (!ready.includes('Доска:')) throw new Error('Server did not start');
  };
  const stop = async () => { if (server && server.exitCode === null) { const exited = once(server, 'exit'); server.kill('SIGTERM'); await exited; } };
  const connect = async room => {
    const doc = new Y.Doc(); const provider = new WebsocketProvider(`ws://127.0.0.1:${port}/collab`, room, doc, { WebSocketPolyfill: WebSocket });
    connections.push({ doc, provider });
    await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('sync timeout')), 5000); provider.on('sync', value => { if (value) { clearTimeout(timer); resolve(); } }); });
    return doc;
  };
  const waitFor = async fn => { for (let i = 0; i < 100; i++) { if (fn()) return; await new Promise(resolve => setTimeout(resolve, 50)); } throw new Error('update timeout'); };
  try {
    await start();
    const invalid = await fetch(`http://127.0.0.1:${port}/api/boards/upload`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ update: 'AQ==' }) });
    assert.equal(invalid.status, 400);
    const doc = new Y.Doc(), page = new Y.Map();
    page.set('strokes', new Y.Array()); page.set('texts', new Y.Map()); page.set('objects', new Y.Map());
    doc.getMap('pages').set('p1', page); doc.getArray('page-order').push(['p1']); doc.getMap('meta').set('name', 'Test');
    page.get('texts').set('t1', { id: 't1', text: 'original', x: 0, y: 0, color: '#000' });
    const response = await fetch(`http://127.0.0.1:${port}/api/boards/upload`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ update: Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64') }) });
    assert.equal(response.status, 201); const { room } = await response.json(); doc.destroy();
    const a = await connect(room), b = await connect(room);
    await waitFor(() => a.getMap('pages').get('p1') && b.getMap('pages').get('p1'));
    assert.equal(a.getMap('pages').get('p1').get('texts').get('t1').text, 'original');
    a.getMap('pages').get('p1').get('texts').set('t2', { id: 't2', text: 'shared' });
    await waitFor(() => b.getMap('pages').get('p1').get('texts').get('t2'));
    await new Promise(resolve => setTimeout(resolve, 200));
    for (const entry of connections.splice(0)) { entry.provider.destroy(); entry.doc.destroy(); }
    await stop(); await start();
    const reopened = await connect(room); await waitFor(() => reopened.getMap('pages').get('p1'));
    assert.equal(reopened.getMap('pages').get('p1').get('texts').get('t2').text, 'shared');
  } finally {
    for (const entry of connections) { entry.provider.destroy(); entry.doc.destroy(); }
    await stop(); await rm(dir, { recursive: true, force: true });
  }
});
