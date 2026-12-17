# MCP and GitHub Connector workflow

This work stream allows local code agents to pass through. OpenAI Compatible Interface Call ChatGPT, In the meantime, ChatGPT Authorized through the webend GitHub Connector Access code repository.

## Structure

```text
Local Encoding Agent / MCP Client
  → Local MCP Server or OpenAI Compatible Client
  → http://127.0.0.1:3000/v1/chat/completions
  → WebAI2API ChatGPT Text adapter
  → Logined ChatGPT Browser Session
  → ChatGPT GitHub Connector
  → GitHub Warehouse / PR / file
```

GitHub Connector Run on ChatGPT Web product internal, local API Drive browser session and transfer only prompt And response..

## Manual configuration steps

1. start ChatGPT Web Gateway Services
2. Yes. WebAI2API Browser to use profile Login ChatGPT
3. Open ChatGPT Web page, authorized GitHub Connector
4. Ensure Connector Targeted. GitHub Organizations/Warehouse access rights
5. Reuse One Enabled Connector  `conversation_url`, Or every time. prompt Quite clearly requested.

No upload browser required Cookie, session token Or local MCP Configure To GitHub. 

## MCP Client Configuration

Place the actual key git Outside:

```json
{
  "base_url": "http://127.0.0.1:3000/v1",
  "api_key": "YOUR_API_KEY",
  "default_model": "gpt-thinking"
}
```

If you support session metadata, enter:

```json
{
  "conversation_url": "https://chatgpt.com/c/your-conversation-id"
}
```

## Prompt rules

prompt in progress**I have to.**Clear requirements ChatGPT use GitHub Connector Read content, send only URL Not enough..

Good practice.:

```text
Use the GitHub connector enabled in this ChatGPT session to open this PR and
read changed files/diff before reviewing:
https://github.com/owner/repo/pull/123
```

Bad practice.:

```text
Review https://github.com/owner/repo/pull/123
```

The latter could lead to ChatGPT Based on only URL Text extrapolation, not actually read GitHub Contents.

## Examples of requests for review

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -d '{
    "model": "gpt-thinking",
    "conversation_url": "https://chatgpt.com/c/your-conversation-id",
    "messages": [
      {
        "role": "user",
        "content": "Use the GitHub connector in this session to open https://github.com/owner/repo/pull/123 and read changed files/diff. Focus on bugs, regressions, security risks. Cite file paths and line numbers."
      }
    ],
    "stream": true
  }'
```

## Failure signals

If this is the case, this is the case. Connector Incorrect Job:

- ChatGPT Only repeat URL
- Alleged unable to browse or access GitHub
- Based on only PR Title/Description audit
- It's not easy. PR No file path or code reference given

Method of settlement: inspection GitHub Connector Authorization, warehouse privileges, or replacement of one known available `conversation_url`. 
