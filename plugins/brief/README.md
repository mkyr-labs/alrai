# Daily brief

Open Daily brief in the hub to see today’s page. Alrai checks at startup and once a minute while open. It saves one page at the selected local time or when you open Alrai later that day. No AI provider is needed.

## In the hub

- Select a saved day in **History** or change the month. Select **Today** to return. Linked entries open the Planner item or memory fact. Older pages without links remain readable.
- Use **Settings** for the time and sections. **Undo** restores your previous settings if they have not changed again.
- **Create today’s brief** saves the page early. Its **Undo** moves the unchanged file to `brief/.trash/` and skips automatic creation for that day. You can still create another brief manually.
- Chat requests to save a brief or change settings appear under **Needs your OK**. Approve or cancel them there or in the chat.

## Command line

From the project root, use Node 24 or later and run `npm ci`. Use the workspace `alrai` command or `npm run alrai -- brief today`. This saves today’s brief once or shows the saved page, even with the hub closed. Append `--json` for structured results.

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
- **To-dos** shows open overdue items first, then items due today. Spare rows show tasks completed today with a tick. The count of additional tasks includes only open ones. Planner counts a missed repeat once. Undated tasks stay in Planner.
- **Needs your OK** counts pending memory suggestions and requests in Daily brief, Planner, Notes, Content, Deals and Money. Only installed plugins that allow read-only access to pending requests count.
- **What Alrai learned yesterday** shows new facts recorded on the previous local day, leaving out expired or replaced facts.

Each list shows up to six entries, then the number left. Long lines are shortened. Open the source for full details. Planner and memory can both be empty.

If a source can’t be read, the affected section names it. Saved Planner entries stay visible with a warning until Planner is available again. Approval counts include only the sources that responded correctly. If Alrai can’t save a brief, choose **Try again** after checking the Daily brief folder.

## Files and privacy

Under `Documents/Alrai/brief/`, each `YYYY-MM-DD.md` holds the page itself. `brief.sqlite` holds the history dates, creation times, Planner and memory links, Undo details, settings and pending requests. A hash identifies each unchanged generated line so handwritten or edited bullets stay intact. Pages without saved links are left alone. `ALRAI_HOME` overrides the Alrai folder. The brief follows the local day from the computer clock, `alrai clock` or `ALRAI_NOW`.

Opening today’s brief updates the events, reminders, to-dos and approval count in the page and its Markdown file. The hub refreshes them on focus and after changes. Handwritten notes stay in place. Earlier days stay as they were, except for forgotten facts.

A correction or expiry leaves the original fact wording intact. Only an explicit Forget record lets Daily brief remove a generated memory line. A missing or newly created memory database leaves saved facts intact.

`today` and `show` check the requested day, including copies in the trash. The hub checks the selected day and the month visible in History. Run `alrai brief history` to check every saved brief at once. Until that check, a file opened directly can still contain the old text. To exclude memory from future pages, omit `learned` from the section list.

## Claude Code or Codex

Register a local stdio MCP server named `brief` with command `node` and the absolute path to `plugins/brief/connector/index.ts` as its only argument. Install [the skill](connector/SKILL.md) as `alrai-brief/SKILL.md` in the client's skills directory. Use the same `ALRAI_HOME` as the CLI.

The connector reads immediately. It asks for approval to save a missing page or change settings. If the client has no approval form or the form times out, review `alrai brief pending` and personally approve or cancel by ID. The connector gives the model no approval tool.
