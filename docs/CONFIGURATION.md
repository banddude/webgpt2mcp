# Configuration

Details of this document ChatGPT Web Gateway. Gateway based on WebAI2API, Focus ChatGPT Text generation, by OpenAI Compatible interface exposure service:

```text
POST /v1/chat/completions
```

## 1. Install

Requires Node.js 20 or newer.

```bash
pnpm install
npm run init
```

Agent, if required:

```bash
npm run init -- -proxy=http://127.0.0.1:7890
```

Do not submit directory generated while running:`camoufox/`, `runtime-libs/`, `node_modules/`, `data/`. 

## 2. Create Configuration

Automatically from first startup `config.example.yaml` Copy to `data/config.yaml`. ChatGPT Special Minimum Configuration:

```bash
cp config.chatgpt.example.yaml data/config.yaml
```

And then edit:

- `server.auth`: API Secrecy key, with private value (by `npm run genkey` generate)
- `server.port`: Service port, usually `3000`
- `backend.pool.instances[].workers[].type`: Hold `chatgpt_text`
- `browser.proxy`: A proxy visit is required ChatGPT, and fill it in.
- `browser.headless`: Set first login and debugging as `false`, If stabilized, it can be changed to `true`

## 3. Log in

```bash
npm start -- -login
```

Open WebUI Or virtual monitors, done ChatGPT Login, make sure the page sends a message properly.

No GUI Passed by Server SSH Tunnel visits:

```bash
ssh -L 3000:127.0.0.1:3000 user@server
# Local access http://localhost:3000
```

## 4. Start

```bash
npm start
```

Linux No Graphics Environment:

```bash
npm start -- -xvfb -vnc
```

If the server needs extra Camoufox Original library path, create a local start script (do not submit to) git): 

```bash
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
export LD_LIBRARY_PATH="$ROOT/camoufox:$ROOT/runtime-libs/root/usr/lib/x86_64-linux-gnu:${LD_LIBRARY_PATH:-}"
exec npm start
```

## 5. Call the API

Non-flow:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -d '{
    "model": "gpt-instant",
    "messages": [{"role": "user", "content": "In one sentence, say if you're available."}],
    "stream": false
  }'
```

Fluid (recommended, heart beats)):

```bash
curl -N http://127.0.0.1:3000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -d '{
    "model": "gpt-instant",
    "messages": [{"role": "user", "content": "Write a three-point list."}],
    "stream": true
  }'
```

## 6. Messages that cannot be opened

Pass. `conversation_url` Reuse an existing session, keep context continuous:

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -d '{
    "model": "gpt-instant",
    "conversation_url": "https://chatgpt.com/c/your-conversation-id",
    "messages": [{"role": "user", "content": "Continuation of the previous round of discussions"}],
    "stream": true
  }'
```

API Include in Response `conversation_url`, Saved for follow-up requests and follow-up..

## 7. Thinking model

use `"model": "gpt-thinking"` call ChatGPT  Thinking Model, applicable to complex reasoning.

Debug response to solver problem open debug dump(For local use only, output contains prompt And screenshots. Don't make them public.):

```yaml
backend:
  adapter:
    chatgpt_text:
      debugDump: true    # Output to data/debug-chatgpt/
```

## 8. GitHub Connector

See [MCP and GitHub Connector Workstream](MCP_GITHUB_CONNECTOR_WORKFLOW.md). 
