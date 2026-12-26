# Planner

Planner stores events, to-dos, repeat exceptions and pending requests in `Documents/Alrai/planner/planner.sqlite`. SQLite keeps a change and its approval together even when the CLI and hub are open at once. The plan uses local calendar dates and wall times. A 10:00 call stays at 10:00 when you travel. Monthly dates fall on the last day of shorter months, then return to the original date. Events can end at midnight. Reminders use minutes before the start. When Alrai opens, it also shows missed reminders for items that have not started yet.

## Command line

From the repository root with Node 24 or later, run `npm ci`. Use `npm run alrai -- planner help` or the workspace `alrai` command. These commands do not need a running hub or AI provider.

```sh
alrai planner today
alrai planner list 2026-12-28 2027-01-03
alrai planner add "Call about the shed" 2026-12-28 15:00 --minutes 45 --reminder 15
alrai planner add "Print insurance" 2026-12-28 --todo --repeat weekly
alrai planner add "Review market open" 2026-12-28 09:00 --todo --repeat weekdays
alrai planner add "Research new shoes" --todo
alrai planner search "shed" --json
alrai planner move ID 2026-12-29 10:00
alrai planner done ID --on 2026-12-28
```

Use IDs returned by add, list or search. For repeats, `--on` selects a single occurrence. The default is the next event or the most recent due date for a repeating to-do. Checking that date advances CLI search to the next outstanding date, even after several missed repeats. The hub keeps the tick visible on the day you finish the task. Uncheck it or choose **Undo** to reopen it. Older finished tasks fold under **Done**. New ticks record the local completion date in the existing exception state (`done:YYYY-MM-DD`). Older ticks (`done`) use the due date for grouping. A moved occurrence becomes an independent item. Turning off a repeat keeps the selected item and earlier dates, including their completion history. Weekday repeats run Monday through Friday. Untimed, nonrepeating to-dos can omit the date and appear under **To-dos**.

Use `alrai planner pending` to review proposals, then `alrai planner approve ID` or `alrai planner cancel ID`. A stale proposal cannot overwrite a newer edit.

## Claude Code or Codex

Register a local stdio MCP server named `planner` with command `node` and one argument, the absolute path to `plugins/planner/connector/index.ts`. Install [the skill](connector/SKILL.md) as `alrai-planner/SKILL.md` in your client's skills directory. Use the same `ALRAI_HOME` environment variable for all clients if you override the default. The connector starts no HTTP listener.

The connector reads immediately. It asks for approval through the client's form when supported. If the form is unavailable or times out, the proposal waits in the hub and CLI. Retrying an identical pending proposal returns its existing ID. The model has no approval command. Hub chat does not read or change Planner. On Home, **Plan my day** opens today’s schedule directly.
