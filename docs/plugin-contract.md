# What every Alrai plugin must have

- `plugin.json`: name, version, its commands, and what it may read from other plugins.
- `engine/`: the real work as commands (for example add, list, search). No screen.
- `cli/`: the same commands from the command line.
- `connector/`: an MCP connector and a skill file, so Claude Code or Codex can use it.
- `screen/`: its room inside Alrai (optional for engine-only plugins).
- Its data lives only in `Documents/Alrai/<plugin>/` as plain files.

List cross-plugin reads in `reads` as `plugin.command` and use the kit's `readPlugin` helper.
The target command must declare `readOnly: true` and `requiresApproval: false`.
Reads never create folders, files or tables. Missing data gives an empty result.
