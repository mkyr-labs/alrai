# Alrai: rules for agents

Alrai is a free, open-source AI assistant hub (MIT) for content creators, influencers, traders and entrepreneurs. The end goal and its stages: `docs/goal.md`. Plugins add features to it, and every plugin also works on its own. We say "plugin", never "app", for these add-ons: in code, docs and on screen.

## Layout
- `kit/` shared basics every plugin uses. Depends on nothing else here.
- `engines/` shared background engines with no screen. AI and memory use only `kit/` here. The assistant coordinates AI and memory.
- `cli/` the `alrai` command line for the same engines the hub uses.
- `plugins/<name>/` one folder per plugin. Uses `kit/` and `engines/`, never another plugin.
- `hub/` the Alrai desktop app. Talks to plugins only through their `plugin.json` commands.
- `catalog/` the list of plugins the plugin store shows.
- `scripts/` build, release and the separation check.

## Rules
1. **No plugin reaches into another plugin.** Not its code, not its data folder. Plugins ask each other through commands.
2. **Every plugin works without the hub:** from the command line and from Claude Code or Codex (connector + skill file), on the same data.
3. **Code does the work, the AI only picks commands.** One command does one whole job.
4. **Users' data lives in open, standard files: Markdown, JSONL, CSV and SQLite**, in their own folder per plugin (`Documents/Alrai/<plugin>/`). Deleting one plugin's folder breaks nothing else. See `docs/data.md`.
5. **Only MIT, Apache-2.0, ISC, BSD or public-domain building blocks (such as SQLite).** One exception (owner decision, 2026-12-26): FFmpeg for video, under LGPL-2.1, as a separate unchanged program built without GPL or non-free parts, with its credit and source link in `NOTICE.md`. Nothing copied from other apps. Keep their notices in `NOTICE.md`.
6. **Nothing personal.** No owner names, keys, accounts or private data in this repo.
7. Work lands on `daily`. `main` changes only on the owner's "ship".

## Stack (owner decision, 2026-12-26)
- **TypeScript everywhere:** kit, engines, plugins, CLI, connectors and hub. Each command is written once.
- **Hub:** Electron, screens in React. Each plugin's `screen/` is a React part the hub loads.
- **Connectors:** the official MCP TypeScript SDK (`@modelcontextprotocol/sdk`, MIT).
- **AI:** `engines/ai/` runs every provider through `@earendil-works/pi-ai` (MIT) behind our own small interface. Installed Claude Code and the Codex SDK are custom pi providers. Nothing outside `engines/ai/` imports the Codex SDK or pi (`@earendil-works/pi-ai` and `pi-agent-core`, MIT).
- **Claude Code:** only launch the copy the user installed. Never bundle the Claude Agent SDK (not an open licence) or reuse its login. Codex may use `@openai/codex-sdk` (Apache-2.0).
- **Local models:** the official llama.cpp (MIT), unchanged, run as one background helper all plugins share. No fork of our own. The model is a setting. The user's own Ollama or LM Studio may be used instead.
- **Models are downloaded on the user's request, never kept in this repo.** Their licence must allow free use and sharing. Dory 2 (NVIDIA, OpenMDW-1.1) is the intended free entry model once the official llama.cpp supports it.
- **Video:** FFmpeg (see rule 5) as a separate helper program. The animation engine is still to be chosen.
- **No forks of existing assistant apps.**

## Design (owner decision, 2026-12-26)
- Every screen and plugin follows `docs/design.md` (the "Katana" look: three columns, sharp corners, red only for what needs the user).
