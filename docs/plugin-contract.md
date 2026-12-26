# What every Alrai plugin must have

- `plugin.json`: name, version, its commands, and what it may read from other plugins.
- `engine/`: the real work as commands (for example add, list, search). No screen.
- `cli/`: the same commands from the command line.
- `connector/`: an MCP connector and a skill file, so Claude Code or Codex can use it.
- `screen/`: its room inside Alrai (optional for engine-only plugins).
- Its data lives only in `Documents/Alrai/<plugin>/` as plain files.
