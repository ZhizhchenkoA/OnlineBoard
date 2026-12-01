#!/usr/bin/env node
import { readFileSync } from 'node:fs';
let promptId;
import readline from 'node:readline';
const respond = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', line => {
  const request = JSON.parse(line);
  if (!request.method) {
    if (request.result?.outcome?.outcome !== 'cancelled') process.exit(5);
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '```json\n{"summary":"OK","findings":[]}\n```' } } } }) + '\n');
    respond(promptId, { stopReason: 'end_turn' });
    return;
  }
  if (request.method === 'initialize') respond(request.id, { agentCapabilities: { promptCapabilities: { image: true } } });
  else if (request.method === 'authenticate') respond(request.id, {});
  else if (request.method === 'session/new') {
    const config = JSON.parse(readFileSync('.cursor/cli.json', 'utf8'));
    if (!config.permissions.deny.includes('Shell(*)')) process.exit(6);
    respond(request.id, { sessionId: 'test-session' });
  } else if (request.method === 'session/set_mode') {
    if (request.params.modeId !== 'ask') process.exit(7);
    respond(request.id, {});
  } else if (request.method === 'session/prompt') {
    if (!request.params.prompt[1]?.data || request.params.prompt[1]?.mimeType !== 'image/png' || !request.params.prompt[0]?.text.includes('JSON Schema')) process.exit(8);
    if (process.env.CURSOR_MOCK_HANG === '1') return;
    promptId = request.id;
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 42, method: 'session/request_permission', params: {} }) + '\n');
  }
});
