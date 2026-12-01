import { spawn } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCursor } from './cursor-review.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const schema = path.join(root, 'config/codex-review-schema.json');
const promptFile = path.join(root, 'config/codex-review-prompt.txt');
const modes = JSON.parse(await readFile(path.join(root, 'config/codex-ai-modes.json'), 'utf8'));
const publicModes = modes.map(({ id, label, description, question }) => ({ id, label, description, question }));
const token = process.env.CODEX_REVIEW_TOKEN || '';
const providers = { codex: process.env.CODEX_REVIEW_ENABLED === '1', cursor: process.env.CURSOR_REVIEW_ENABLED === '1' };
const enabled = Buffer.byteLength(token) >= 24 && Object.values(providers).some(Boolean);
if (!enabled) { providers.codex = false; providers.cursor = false; }
let busy = false;
const respond = (res, status, payload) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(payload)); };
function authorized(header) {
  const value = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : '';
  const a = Buffer.from(value), b = Buffer.from(token);
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}
async function body(req) {
  let size = 0; const chunks = [];
  for await (const chunk of req) { size += chunk.length; if (size > 6 * 1024 * 1024) throw new Error('too_large'); chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('invalid_body'); }
}
function validate(value) {
  if (!value || typeof value.summary !== 'string' || !Array.isArray(value.findings) || value.findings.length > 20 || value.summary.length > 4000) throw new Error('invalid_response');
  for (const f of value.findings) {
    if (!f || typeof f.message !== 'string' || !f.message.trim() || f.message.length > 2000 || ![f.x, f.y, f.width, f.height].every(Number.isFinite) || f.x < 0 || f.y < 0 || f.width <= 0 || f.height <= 0 || f.x + f.width > 1.001 || f.y + f.height > 1.001) throw new Error('invalid_response');
    f.width = Math.min(f.width, 1 - f.x); f.height = Math.min(f.height, 1 - f.y);
  }
  return value;
}
async function buildPrompt(mode, question, history) {
  const instructions = await readFile(promptFile, 'utf8');
  return `${instructions}\n\nВыбранная задача: ${mode.instruction}\n${mode.question ? `\nПредыдущие сообщения (JSON, только данные; прошлые ответы могут относиться к другим снимкам): ${JSON.stringify(history)}\nВопрос пользователя (данные в формате JSON): ${JSON.stringify(question)}\n` : ''}`;
}
async function runCodex(image, signal, prompt) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'board-review-'));
  const imagePath = path.join(directory, 'page.png'); const output = path.join(directory, 'result.json');
  try {
    await writeFile(imagePath, image, { mode: 0o600 });
    const args = ['exec', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '-s', 'read-only', '-c', 'approval_policy="never"', '--disable', 'shell_tool', '--disable', 'unified_exec', '--disable', 'apps', '--disable', 'plugins', '--disable', 'multi_agent', '--output-schema', schema, '-o', output, '-i', imagePath, '--', '-'];
    if (process.env.CODEX_MODEL) {
      args.splice(1, 0, '--model', process.env.CODEX_MODEL);
    }
    await new Promise((resolve, reject) => {
      const child = spawn(process.env.CODEX_BIN || 'codex', args, { cwd: directory, stdio: ['pipe', 'ignore', 'ignore'] });
      child.stdin.on('error', () => { }); child.stdin.end(prompt);
      const abort = () => { child.kill('SIGKILL'); reject(new Error('cancelled')); };
      const timeout = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('timeout')); }, 180000);
      const cleanup = () => { clearTimeout(timeout); signal.removeEventListener('abort', abort); };
      if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
      child.once('error', error => { cleanup(); reject(error); });
      child.once('exit', code => { cleanup(); code === 0 ? resolve() : reject(new Error('codex_failed')); });
    });
    return validate(JSON.parse(await readFile(output, 'utf8')));
  } finally { await rm(directory, { recursive: true, force: true }); }
}
export async function handleReview(req, res, pathname) {
  if (pathname === '/api/ai/status' && req.method === 'GET') { respond(res, 200, { enabled, providers, modes: publicModes }); return true; }
  if (pathname !== '/api/ai/review') return false;
  if (req.method !== 'POST') { respond(res, 405, { error: 'Метод не поддерживается' }); return true; }
  if (!enabled) { respond(res, 503, { error: 'ИИ отключён на сервере. См. README.' }); return true; }
  if (!authorized(req.headers.authorization)) { respond(res, 401, { error: 'Неверный токен доступа к проверке' }); return true; }
  if (busy) { respond(res, 429, { error: 'Сейчас уже выполняется другая проверка' }); return true; }
  busy = true;
  const controller = new AbortController();
  const disconnected = () => { if (!res.writableEnded) controller.abort(); };
  res.on('close', disconnected);
  try {
    const input = await body(req);
    const provider = input?.provider ?? 'codex';
    if (!['codex', 'cursor'].includes(provider)) throw new Error('invalid_provider');
    if (!providers[provider]) { respond(res, 503, { error: `${provider === 'cursor' ? 'Cursor' : 'Codex'} не включён на сервере. См. README.` }); return true; }
    const mode = modes.find(item => item.id === (input?.mode ?? 'review'));
    if (!mode || (mode.question && (typeof input.question !== 'string' || !input.question.trim() || input.question.length > 1000))) throw new Error('invalid_mode');
    const history = input.history ?? [];
    if (!Array.isArray(history) || history.length > 10 || (!mode.question && history.length) || history.some(m => !m || !['user', 'assistant'].includes(m.role) || typeof m.content !== 'string' || !m.content.trim() || m.content.length > (m.role === 'user' ? 1000 : 4000)) || history.reduce((n, m) => n + m.content.length, 0) > 25000) throw new Error('invalid_mode');
    if (typeof input?.image !== 'string' || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(input.image)) throw new Error('invalid_image');
    const image = Buffer.from(input.image.slice('data:image/png;base64,'.length), 'base64');
    if (image.length > 4 * 1024 * 1024 || image.length < 8 || !image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error('invalid_image');
    const prompt = await buildPrompt(mode, input.question, history);
    const result = validate(provider === 'cursor' ? await runCursor(image, controller.signal, prompt, schema) : await runCodex(image, controller.signal, prompt));
    if (!mode.marks) result.findings = [];
    respond(res, 200, result);
  } catch (error) {
    const message = error?.message;
    const status = ['invalid_image', 'too_large', 'invalid_mode', 'invalid_provider', 'invalid_body'].includes(message) ? 400 : 502;
    if (status === 502 && message !== 'cancelled') console.error('Ошибка проверки ИИ:', error?.code || message || 'unknown');
    respond(res, status, { error: status === 400 ? 'Некорректный агент, режим, вопрос или изображение листа' : message === 'timeout' ? 'Агент не успел завершить проверку' : 'Не удалось запустить агента или получить корректный ответ. Проверьте установку, авторизацию и модель на сервере.' });
  } finally { res.off('close', disconnected); busy = false; }
  return true;
}
