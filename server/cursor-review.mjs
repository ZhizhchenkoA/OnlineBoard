import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

// ACP lets the image be sent directly, without granting the agent file access.
export async function runCursor(image, signal, prompt, schemaPath) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'board-cursor-'));
  let child, lines, timeout, abort;
  const pending = new Map();
  let nextId = 0, output = '', fatal;
  const fail = error => { fatal ??= error; for (const item of pending.values()) item.reject(fatal); pending.clear(); };
  try {
    await mkdir(path.join(directory, '.cursor'));
    await writeFile(path.join(directory, '.cursor', 'cli.json'), JSON.stringify({ permissions: { allow: [], deny: ['Shell(*)', 'Write(**)', 'Read(**)', 'WebFetch(*)', 'Mcp(*:*)'] } }), { mode: 0o600 });
    const schema = await readFile(schemaPath, 'utf8');
    const args = ['--mode', 'ask'];
    if (process.env.CURSOR_MODEL) args.push('--model', process.env.CURSOR_MODEL);
    args.push('acp');
    child = spawn(process.env.CURSOR_BIN || 'cursor-agent', args, { cwd: directory, stdio: ['pipe', 'pipe', 'ignore'] });
    child.stdin.on('error', () => fail(new Error('cursor_failed')));
    child.on('error', error => fail(error));
    child.on('exit', () => fail(new Error('cursor_failed')));
    lines = createInterface({ input: child.stdout });
    const send = message => child.stdin.write(JSON.stringify(message) + '\n');
    lines.on('line', line => {
      let msg; try { msg = JSON.parse(line); } catch { fail(new Error('invalid_cursor_response')); child.kill('SIGKILL'); return; }
      if (msg.method === 'session/update') {
        const update = msg.params?.update;
        if (update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
          output += update.content.text;
          if (output.length > 100000) { fail(new Error('invalid_cursor_response')); child.kill('SIGKILL'); }
        }
      } else if (msg.method && msg.id !== undefined) {
        if (msg.method === 'session/request_permission') send({ jsonrpc: '2.0', id: msg.id, result: { outcome: { outcome: 'cancelled' } } });
        else send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Unsupported request' } });
      } else if (pending.has(msg.id)) {
        const item = pending.get(msg.id); pending.delete(msg.id);
        msg.error ? item.reject(new Error('cursor_protocol_error')) : item.resolve(msg.result);
      }
    });
    const request = (method, params) => new Promise((resolve, reject) => {
      if (fatal) { reject(fatal); return; }
      const id = ++nextId; pending.set(id, { resolve, reject });
      send({ jsonrpc: '2.0', id, method, params });
    });
    abort = () => { fail(new Error('cancelled')); child.kill('SIGKILL'); };
    timeout = setTimeout(() => { fail(new Error('timeout')); child.kill('SIGKILL'); }, 180000);
    if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
    const init = await request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'onlineboard', version: '1.0.0' } });
    if (!init?.agentCapabilities?.promptCapabilities?.image) throw new Error('cursor_no_image');
    await request('authenticate', { methodId: 'cursor_login' });
    const session = await request('session/new', { cwd: directory, mcpServers: [] });
    if (!session?.sessionId) throw new Error('cursor_protocol_error');
    await request('session/set_mode', { sessionId: session.sessionId, modeId: 'ask' });
    const result = await request('session/prompt', { sessionId: session.sessionId, prompt: [{ type: 'text', text: `${prompt}\n\nJSON Schema ответа: ${schema}\nВерни только JSON без Markdown.` }, { type: 'image', mimeType: 'image/png', data: image.toString('base64') }] });
    if (result?.stopReason !== 'end_turn') throw new Error('cursor_failed');
    const text = output.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    return JSON.parse(text);
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
    clearTimeout(timeout); lines?.close(); child?.kill('SIGKILL');
    await rm(directory, { recursive: true, force: true });
  }
}
