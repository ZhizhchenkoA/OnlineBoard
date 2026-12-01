import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { runCursor } from '../server/cursor-review.mjs';

process.env.CURSOR_BIN = path.resolve('tests/fixtures/cursor-agent.mjs');
const schema = path.resolve('config/codex-review-schema.json');
test('passes the image to Cursor ACP in ask mode and reads the JSON answer', async () => {
  const answer = await runCursor(Buffer.from('image'), new AbortController().signal, 'Review', schema);
  assert.deepEqual(answer, { summary: 'OK', findings: [] });
});
test('aborting a request terminates the agent', async () => {
  process.env.CURSOR_MOCK_HANG = '1';
  try {
    const controller = new AbortController();
    const result = runCursor(Buffer.from('image'), controller.signal, 'Review', schema);
    setTimeout(() => controller.abort(), 300);
    await assert.rejects(result, /cancelled/);
  } finally { delete process.env.CURSOR_MOCK_HANG; }
});
