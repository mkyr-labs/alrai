# Alrai plugin contract

Put each plugin in `plugins/<id>/`. The hub build discovers the repository’s
`plugin.json` files. Rebuild the hub after adding one. It never searches a
member’s data folder for code. Only trusted, bundled code runs in the hub.

## Manifest and entry

Use the folder name as the ID (lowercase letter, then lowercase letters,
digits or hyphens). The package is `@alrai/<id>`. Export `.` from `./index.ts`,
`./manifest` from `./plugin.json` and, for a screen, `./screen` from
`./screen/index.tsx`. See `plugins/planner/` and the small Echo example in
`hub/tests/fixtures/echo/`.

```json
{
  "id": "echo", "name": "Echo", "version": "1.0.0", "reads": [],
  "screen": "@alrai/echo/screen", "icon": "M4 5h16v11H9l-5 4z",
  "commands": {
    "say": {
      "description": "Repeat a word.",
      "tool": true, "requiresApproval": false, "readOnly": true,
      "arguments": { "word": { "type": "string", "minLength": 1, "maxLength": 32 } },
      "required": ["word"]
    }
  }
}
```

In `index.ts`, export one command function named after the ID, or use a
default export. `home` is the Alrai data root. The input combines the command
name and its declared fields. Return plain data or a promise of it. Throw
a helpful error without paths or secrets if the job fails.

```ts
export function echo(home: string, input: { command: "say", word: string }) {
  return input.word
}
```

Each command declares a description, `tool`, `requiresApproval`, `arguments`
(JSON Schema properties) and `required` (an array, possibly empty).
The hub checks the command and validates its arguments as an object with
`additionalProperties: false`. The field `command` is reserved. The engine
checks business rules and permissions for every caller.

Keep the work in `engine/`. Supply `cli/` and an MCP `connector/` with a
`SKILL.md` for Claude Code and Codex. All clients use the same commands
and data in `Documents/Alrai/<id>/` or `ALRAI_HOME/<id>/`. Follow
[the file rules](data.md) and use only kit or engines for shared code.

List cross-plugin reads in `reads` as `plugin.command` and use the kit's `readPlugin` helper.
The target command must declare `readOnly: true` and `requiresApproval: false`.
Reads never create folders, files or tables. Missing data gives an empty result.
Only the plugin engine makes these calls. A screen can run only its own commands.

Call `readPlugin<T>(home, manifest, "planner.list", { from: day })`
from `@alrai/kit`. This interface is synchronous, so a command offered for
cross-plugin reads must return its data synchronously. An unavailable target
returns `undefined`. An undeclared read throws. Standalone clients resolve
workspace packages. In the bundled hub the host first loads the caller and
its permitted read targets, then supplies a reader through `withPluginReader`
for the duration of that call. It uses the actual caller’s bundled `reads`,
the target’s flags and argument schema, and the same data root. A nested
read gets the new caller’s permissions. Bundled reads never load packages
from disk as a fallback.

## Screens

Omit `screen` for an engine-only plugin. All plugins appear in Settings →
Plugins. A screen also gets a rail button. Set `screen` to
`@alrai/<id>/screen` and `icon` to the path data (`d`) of one 24 × 24 SVG
line icon. The hub supplies the stroke and uses a grid if the icon is absent.
Default-export a React component from `screen/index.tsx`. It loads on first
use in the middle column. Follow [the design](design.md), scope your CSS,
and take the props you need.

```ts
type ScreenProps = {
  run(command: string, args?: Record<string, unknown>): Promise<unknown>
  open(address: string): void
  openLink(url: string): Promise<void>
  reveal(path: string): Promise<void>
  target?: string
  at: string
  refreshCount: number
  busy: boolean
  refresh(): Promise<void>
  change(job: () => Promise<unknown>, message?: string, onError?: (message: string) => void): Promise<boolean>
  setNotice(text: string, undo?: () => void): void
  setView(label: string): void
  Editor: React.ComponentType<{
    title: string, submit: string, children: React.ReactNode, save(): Promise<void>,
    close(): void, disabled?: boolean, dirty?: boolean, danger?: boolean
  }>
}
```

`at` is the current ISO timestamp. `refreshCount` increases after each successful
hub refresh, including focus and approval changes. Use it to reload live data
even when the pretend clock is frozen. Call `run("say", { word: "Hello" })`
without a plugin ID. A member’s explicit save or action is approval for
that command. Never run changes on mount or from model output. Use
`change(() => run(...), "Saved.")` for a button that should lock during
saving, refresh the hub and report success or failure. Use `busy` to disable
buttons. `Editor` handles form errors and closing. After a successful
`run` in its `save` callback, call `refresh()` and `setNotice(...)`.
In the main screen, call `setView(label)` when the active tab changes to show a
short name after the plugin name in the top bar. Pass an empty string to clear
it. The hub clears it on exit. Review cards do not receive this prop.

Reload your screen’s own data as needed. Never import hub code, use
`window.alrai`, or reach into another plugin.

Use `open(address)` for a navigation link. Use `approvals` for Needs your OK,
`planner:todos` for Planner’s to-dos, `memory:` for Alrai’s memory, `planner:<id>` for an item,
`planner:YYYY-MM-DD` for a local calendar day, `memory:<id>` for a fact or
summary, `map:<path>` for a page and `chat:<session>` for an existing chat.
For example, `open("planner:2026-12-28")` opens that day. This prop only
navigates. It does not dispatch commands or open URLs.

Call `openLink(url)` or `reveal(path)` directly in a member's click handler,
before any await. The desktop opens HTTP and HTTPS links in the browser.
Give `reveal` a relative path inside **your** plugin's data folder, such as
`"exports"`, `"meeting.md"` or `"."` for the folder itself. It opens folders
and Markdown files, and shows other files in the file manager. Absolute
paths, parent steps and links are refused. Handle a rejected call on screen.

To join **Search everything** (Ctrl+K), declare a `search` command with
`readOnly: true`, `requiresApproval: false` and a string argument `query`.
Return an array of `{ id, title, detail }` strings in the order to display.
The palette shows up to 12 items per plugin with a short plain text detail.
Choosing one opens a fresh screen with that item's ID in `target`. Select
it on mount, including the right view if it is archived.

Planner also declares `calendar: true`. The first such screen provides
Home’s agenda through `view({ day?, itemId? })`, search through `search({ query })`,
and alerts through `reminders({ since?, catchUp })`. Its extra `calendar`
prop carries the view, date, mode and focused item with their controls
(see Planner’s `ScreenProps`). Other screens omit this flag.

## Scheduled command

The optional top-level `schedule` field in `plugin.json` names one local
command. For example, use `"schedule": { "command": "tick", "every": "1m" }`.
Declare `tick` under `commands` with `requiresApproval: false`, no required
arguments and normally `tool: false`. Use a bare command name. Approval
queue operations and commands requiring approval cannot be scheduled.

The hub runs the command with no arguments after first paint, then every
minute while open. A background worker runs schedules in order, skips
overlapping ticks and logs failures without interrupting the member.
The plugin checks whether work is due and prevents duplicates across
restarts. Return `{ notice: "Your Daily brief is ready." }` for a normal
plain-text notice and a hub refresh, or omit `notice` to stay quiet.
An open screen can reload its own data when the refreshed `at` changes.

## Chat, connectors and approvals

Publish only `tool: true` commands to the model. Validate the same fields
in the connector. A command with `requiresApproval: false` runs directly.
If a result exceeds 16,000 JSON characters, chat stops and asks for a
narrower request. It never gives the model a partial record to edit.
For a change, set `requiresApproval: true`. Both chat and the connector
must use the plugin’s same persistent queue and four `tool: false` commands.

1. `propose({ change: { command, ...args } })` validates the proposed
   change and returns `{ id }` without applying it. If the manifest declares
   optional `session` and `turn` strings on `propose`, chat supplies them.
2. `pending({})` returns an array of `{ id, summary, session?, turn?, stale? }`.
   Use a stable string ID and a plain-language summary showing exactly
   what will change, including old → new values. For an outdated request,
   set `stale` to a short reason such as “This piece changed after the request.”
   The hub shows the reason and only Cancel, even for plugins with a custom
   review card. Check again in `approve` before writing. The hub checks for new
   connector requests while open. It skips plugins with no data folder.
3. `approve({ id })` checks the saved version and applies that request
   once, atomically. Reject stale or already resolved requests.
4. `cancel({ id })` discards only the request. Both decisions belong to
   the member. Never expose a decision as a model tool.

The hub supplies a review card under **Needs your OK**. For extra controls
like Planner’s alternate time, set `review` to `@alrai/<id>/screen/Review`
and default-export `screen/Review.tsx`. It receives the screen props and
`item`, the full pending record. A connector may also accept a direct
member decision through MCP elicitation. Without a decision the request
stays pending for the hub or CLI.
