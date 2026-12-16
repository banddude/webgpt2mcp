import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Mike, 2026-12-15: new chats only start with the Instant model. This tool
// exists to spend quota outside his normal Codex quota; after ChatGPT's usage
// change, Thinking/Pro new chats defeat its purpose. Reading and messaging
// existing conversations stay as-is and never select a model.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

test('dispatch route rejects non-Instant new-chat models', () => {
    const routes = read('src/server/api/admin/routes.js');
    assert.match(routes, /body\.model !== 'gpt-instant'/);
    assert.match(routes, /new_chat_model_must_be_gpt_instant/);
    assert.doesNotMatch(routes, /gpt-thinking|gpt-pro/);
});

test('sendNewTurn fails loudly instead of sending on the site default', () => {
    const routes = read('src/server/api/admin/routes.js');
    assert.match(routes, /selectChatGptModel\(page, 'Instant'/);
    assert.match(routes, /instant_model_selection_unconfirmed/);
    assert.doesNotMatch(routes, /proceeding with site default/);
});

test('MCP schemas and guard only allow Instant for new chats', () => {
    const mcp = read('mcp-server/index.mjs');
    assert.doesNotMatch(mcp, /gpt-thinking|gpt-pro/);
    assert.match(mcp, /New chats only start with the Instant model/);
});

test('CLI --model only accepts Instant', () => {
    const cli = read('bin/chatgpt');
    assert.doesNotMatch(cli, /gpt-thinking|gpt-pro/);
    assert.match(cli, /choices=\["gpt-instant"\]/);
});
