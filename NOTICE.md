# Notice

This project is a custom workflow and configuration layer built on the open-source WebAI2API project.

## Upstream attribution

- Upstream project: WebAI2API
- Upstream license: MIT
- The original `README.md`, `README_EN.md`, `CHANGELOG.md`, `Dockerfile`, source directories, and `LICENSE` are retained

The custom parts of this project focus on using the ChatGPT web adapter as an OpenAI-compatible local gateway, including session reuse, the GitHub Connector workflow, deployment notes, and privacy-safe configuration examples.

## Third-party components

This project depends on the same runtime stack as WebAI2API, including Node.js, Playwright, Camoufox, and the npm dependencies declared in `package.json`. Downloaded browser binaries, local browser profiles, generated SQLite databases, logs, and debug dumps are not included in the public repository.

## Privacy boundaries

Do not publish any of the following:

- `data/`
- `camoufox/`
- `runtime-libs/`
- `node_modules/`
- `.mcp.json`
- `.env*`
- Local startup scripts containing absolute paths
- ChatGPT session tokens, cookies, browser profiles, prompts, responses, or debug screenshots
