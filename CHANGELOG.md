# Changelog

This file records changes to the webgpt2mcp project. For the full version history of upstream WebAI2API, see the upstream repository's CHANGELOG.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

## [1.0.0] - 2025-05-09

### Added

- **MCP Server** (`mcp-server/`): standalone MCP server exposing three tools: `chatgpt`, `chatgpt_sessions`, and `chatgpt_browse`
  - `chatgpt`: send a message to ChatGPT and get the reply, with session routing and `system_prompt` injection
  - `chatgpt_sessions`: session management (list, view history, delete, cloud sync)
  - `chatgpt_browse`: have ChatGPT visit a URL and answer questions about it
- **Skill injection**: a CLI agent injects any skill into a ChatGPT session through the `system_prompt` parameter, turning it into an agent-like assistant on the spot
- **Session routing**: automatically match an existing session by `topic`, continue one exactly by `conversation_url`, or create a new one when nothing matches
- **Session persistence**: session records stored in local JSON (most recent 50), with long messages truncated automatically to prevent bloat
- **Cloud sync**: the `sync` operation of the `chatgpt_sessions` tool syncs local state from cloud ChatGPT as the source of truth
- **GitHub Connector workflow**: supports code review through the ChatGPT web GitHub Connector
- **Admin API**: cloud session lookup (`GET /admin/chatgpt/conversations`) and a Skill execution endpoint

### Security

- The MCP server receives its key through the `CHATGPT_API_KEY` environment variable; nothing is hard-coded
- Session storage truncates message content automatically to avoid accumulating sensitive information
