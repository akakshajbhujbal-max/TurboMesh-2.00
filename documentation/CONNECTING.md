# Connecting an AI to TurboMesh

Three ways. Keep TurboMesh open in all of them.

## 1. Claude Desktop on this computer (no domain)

1. Quit Claude Desktop completely: right-click its icon near the clock, **Quit**.
2. In TurboMesh: **Settings → Connect an AI on this computer → Add to Claude Desktop**.
3. Open Claude Desktop and ask it to "list TurboMesh projects".

The studio edits only its own entry in Claude Desktop's settings file and keeps a copy of the old
file beside it (`claude_desktop_config.json.before-game-gem`).

Claude's **Add custom connector** box is different: it connects from Anthropic's servers, so it
only accepts a public `https` address and can never reach `http://127.0.0.1`.

## 2. Claude on the web, or any online service (your Cloudflare domain)

You need a domain that uses Cloudflare's DNS.

1. Install Cloudflare's tunnel program in PowerShell, then restart TurboMesh:

   ```powershell
   winget install --id Cloudflare.cloudflared
   ```

2. **Settings → Connect from the internet (HTTPS)**. Enter a new hostname on your domain, such as
   `gem.yourdomain.com`. Press **Save changes**.
3. Press **Set up and connect** and choose what approved AI services may do.
4. The first time, a browser window opens: sign in to Cloudflare and choose your domain.
5. Wait for **Online**, then press **Test the address**.
6. In Claude: **Settings → Connectors → Add custom connector**. Paste
   `https://gem.yourdomain.com/mcp`, leave the other fields empty, and press **Connect**.
7. A web page shows a six-digit code. If TurboMesh shows the same code, press **Allow** there.

If the test fails although the tunnel is connected, look at Cloudflare's security features for that
hostname (for example Bot Fight Mode or Access rules): they can block Anthropic's servers.

To stop: **Turn off**. To remove access from every service: **Sign everyone out**. Turning off does
not delete the tunnel or DNS record; remove those in Cloudflare's dashboard if you no longer want
them.

### What protects your computer

- The studio opens no router port. Only the tunnel reaches it, and only a separate sign-in
  service is exposed.
- Every new sign-in needs your approval in the app, with a matching code.
- Keys of local clients and of the studio's own agents do not work from the internet.
- Running code in Blender is a separate permission. If you grant it, an approved AI can reach
  anything your Windows account can. Approve only services you trust.

## 3. Your own model, with your own address and key

**Settings → AI agents and models → Custom model**.

1. Pick a preset (OpenRouter, OpenAI, Anthropic, Ollama, LM Studio) or type the **Base URL**.
   Plain `http` is accepted only for a server on this computer.
2. Press **Save changes**.
3. Paste the **API key** and press **Save key** (local servers usually need none).
4. Press **Load models** or type the model name. Press **Save changes** again.
5. In **Agent Workspace**, choose the agent **Custom model** and press **Build the game**.

The model must support tool calling. To judge its own 3D work it also needs to accept images.
Keys are encrypted by Windows. Changing the address requires entering the key again.

Claude Code and Codex can also use your own address, key and model: open **Your own address, API
key and model** under their names. Claude Code needs an Anthropic-compatible service; Codex needs
one that supports the OpenAI Responses API.
