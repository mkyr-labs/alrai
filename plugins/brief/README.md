# Daily brief

Run `alrai brief today` to save a short page for the current local day. Run it again to read the same page. This works without the hub or an AI provider. The preferred time is saved for future use. Creation is manual for now.

## Command line

From the project root, use Node 24 or later and run `npm ci`. Use the workspace `alrai` command or `npm run alrai -- brief today`. Append `--json` for structured results.

```sh
alrai brief settings
alrai brief settings --time 07:30 --sections today,todos,approvals,learned
alrai brief today
alrai brief show 2026-12-27
alrai brief history
alrai brief pending
alrai brief approve ID
alrai brief cancel ID
```

By default all four sections are on, in the order shown above. The preferred time starts at 07:30. Change either setting separately. The section list sets the order for new pages. When editing a saved copy of the settings, pass `--version N` using the version from `alrai brief settings --json`. A stale edit is refused.

- **Today** lists events and reminders due today, including reminders for later dates.
- **To-dos** lists unfinished items due today or overdue. Planner counts a missed repeat once. Undated tasks stay in Planner.
- **Needs your OK** counts pending memory suggestions and requests in Daily brief, Planner, Notes, Content, Deals and Money. Only installed plugins that allow read-only access to pending requests count.
- **What Alrai learned yesterday** shows new facts recorded on the previous local day, leaving out expired or replaced facts.

Each list shows up to six entries, then the number left. Long lines are shortened. Open the source for full details. Planner and memory can both be empty.

## Files and privacy

Under `Documents/Alrai/brief/`, each `YYYY-MM-DD.md` holds the page itself. `brief.sqlite` holds the history dates, creation times, linked memory fact IDs, a hash of each generated memory line, settings and pending requests. The hash identifies unchanged lines so handwritten or edited bullets stay intact. Pages without saved links are left alone. `ALRAI_HOME` overrides the Alrai folder. The brief follows the local day from the computer clock, `alrai clock` or `ALRAI_NOW`.

Saved pages keep the schedule, to-dos, approval count and facts as they were that day. A later correction or expiry leaves the original wording intact. When you open a brief with `today` or `show`, Daily brief removes forgotten facts from the saved Markdown before showing it. Run `alrai brief history` to clean every saved brief at once. If the memory database is missing, pages stay intact until it is available again. Until that check, a file opened directly can still contain the old text. To exclude memory from future pages, omit `learned` from the section list.

## Claude Code or Codex

Register a local stdio MCP server named `brief` with command `node` and the absolute path to `plugins/brief/connector/index.ts` as its only argument. Install [the skill](connector/SKILL.md) as `alrai-brief/SKILL.md` in the client's skills directory. Use the same `ALRAI_HOME` as the CLI.

The connector reads immediately. It asks for approval to save a missing page or change settings. If the client has no approval form or the form times out, review `alrai brief pending` and personally approve or cancel by ID. The connector gives the model no approval tool.
