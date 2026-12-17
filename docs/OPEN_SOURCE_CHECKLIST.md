# Open-source release checklist

## Files to keep

- `src/`
- `scripts/`
- `patches/`
- `webui/` Source
- `package.json`、lockfiles
- `config.example.yaml`、`config.chatgpt.example.yaml`
- `README.md`、`docs/`
- `LICENSE`、`NOTICE.md`
- `mcp-server/`
- `skills/gpt-code.md`
- `Dockerfile`、`docker-compose.yaml`
- `supervisor.js`

## Exclude files

- `data/`
- `camoufox/`
- `runtime-libs/`
- `node_modules/`
- `webui/node_modules/`、`webui/dist/`
- `.omc/`
- `.mcp.json`
- `.env*`
- `*.db`、`*.sqlite`、`*.sqlite3`
- Log, screenshot,debug dump, prompt history
- Local script containing absolute path or real proxy configuration

## Pre-release secret scanning

Run in the release directory:

```bash
rg -n "(eyJhbGci|sk-[A-Za-z0-9_-]{10,}|Bearer [A-Za-z0-9._-]+|api[_-]?key|password|passwd)" .
```

Checks each hit. The placeholder example can be kept and the real value must be removed.

## Git initialization

Create a new repository from a clean directory (do not run-time directory)):

```bash
git init
git add .
git status --short
git commit -m "Initial release: webgpt2mcp — ChatGPT Web to MCP bridge"
```

## Attribution

Reservations `LICENSE` and `NOTICE.md`. Do not remove the source document or package.json Upstream author and licensed information in.
