# Alrai desktop

From the project root, run `npm ci`, then `npm start`. Home, Chat and Memory use
the same files and assistant as the [command line](../docs/data.md).
The desktop needs Electron for the connection to your data.

Open Settings → AI providers to choose Claude Code, Codex or a running local
llama-server. The desktop saves this choice in `hub/providers.json` inside
the Alrai data folder. Until then it uses the command line environment.

`npm run check` at the root includes the desktop build. On a machine with a
desktop, `npm run test:desktop -w hub` also checks the sandbox and compares a
chat, correction and forget with the command line. It uses temporary homes
and a simulated provider.
