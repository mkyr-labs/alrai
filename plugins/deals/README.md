# Deals & clients

Keep track of who you work with, where each deal stands and when to follow up. The plugin works locally without the hub or a running AI provider.

## In the hub

Open **Deals & clients** from the rail. Start with **New client**, then add a deal on the client's page.

- **Pipeline** shows each stage's totals by currency. Select a stage to filter. Choose a deal's stage to move it, its title to edit it or its client name to open the client page.
- **Clients** lets you search, edit contact details and log calls, meetings or messages on the timeline.
- **Follow-ups** shows overdue items first. Choose a date to reschedule or **Done** to clear the follow-up. This leaves the deal's stage unchanged.
- Use **Undo** after a change, or open **Trash** to restore a removed record later. The export button saves a private CSV copy after confirmation.

Chat proposals appear under **Needs your OK**. Check the details before choosing **Approve** or **Cancel**.

## Follow a sponsorship

From the repository root with Node 24 or later, run `npm ci`. Use the workspace `alrai` command or `npm run alrai -- deals help`. Replace CLIENT and DEAL with the IDs shown after adding a client and a deal. Append `--json` for structured output.

```sh
alrai deals client-add "Northwind Studio" --kind company --email studio@example.invalid
alrai deals clients
alrai deals add "Q1 sponsorship" --client CLIENT --value 1500.00 --currency USD --deliver-by 2027-02-01 --payment-due 2027-03-01
alrai deals move DEAL agreed
alrai deals log CLIENT "Call: wants 3 videos"
alrai deals follow-up DEAL 2027-01-10
alrai deals due
alrai deals client CLIENT
alrai deals pipeline
alrai deals export
```

- A client can be a person or company. Omit `--kind` to leave it unspecified. Add `--phone` or `--notes` as needed. `clients "words"` filters by name. Use an ID or a unique name for one client. Each new client gets a separate ID, even when names match. `client CLIENT` shows local contact details, deals and the timeline, newest interaction first.
- A deal starts as a **lead** unless you give `--stage`. Choose lead, talking, agreed, delivering, delivered, paid or lost. Paid only changes the stage. There is no payment ledger.
- Give both a value and a currency. The plugin uses [ISO 4217 minor units](https://www.six-group.com/en/products-services/financial-information/market-reference-data/data-standards.html) and rejects extra decimal places. For example, 1500.00 USD is stored as the integer string `150000`, 1500 JPY as `1500` and 1.250 KWD as `1250`. The pipeline totals each currency separately within its stage.
- Dates are local calendar days in YYYY-MM-DD. `due` shows every scheduled follow-up through today, oldest first. Reschedule it or use `follow-up DEAL clear` when done. Moving stages leaves the follow-up in place. Delivery and payment dates are separate from follow-ups.

## Correct or undo a change

- Run `client-edit CLIENT --name "New name"` or change the same contact fields as on creation. An empty string clears an optional contact field.
- Run `edit DEAL --title "New title"`, `edit DEAL --value 1800.00 --currency USD` or `edit DEAL --deliver-by 2027-02-10 --payment-due clear`. Dates also accept `--follow-up`.
- Use the `version` from a JSON result with `--version NUMBER` when editing from a previous read. A stale change is refused. Direct CLI commands without a version act on the current record in one transaction. The connector requires the version for edits, moves and deletions. A restore request needs only the ID and saves the current version for approval.
- Use `delete ID --confirm` for a deal or timeline entry. Move active deals to the trash before using `client-delete CLIENT --confirm`. The timeline stays attached to the client and returns when you restore the client. Run `trash` to see removed records, then `restore ID` to bring one back. Restore the client before separately removed deals or interactions.

## Storage and privacy

Everything lives in `Documents/Alrai/deals/deals.sqlite` including contact details, the trash and pending requests. Set `ALRAI_HOME` to use another data home. Reads on an unused plugin create no files. The plugin never opens another plugin’s database or sends email.

Each export creates a new `deals/export-YYYY-MM-DD-<id>/` folder under the same home. **These files contain contact details and notes.** Keep them private. Records in the trash are excluded.

- `clients.csv` contains client names, types, email addresses, phone numbers and notes.
- `deals.csv` contains titles, stages, amounts, currencies and key dates. For 500.00 USD, `value` is 500.00 and `valueMinor` is 50000. Import both columns as text to preserve very large amounts.
- `interactions.csv` contains timeline entries and their timestamps.

The client ID links all three files. Commas, quotes and line breaks stay inside their fields. For spreadsheet safety, values starting with `=`, `+`, `-` or `@` get a leading apostrophe, including international phone numbers. The database keeps the original text.

Use the local CLI for private contact lookups, for example `alrai deals contact CLIENT email` or `alrai deals contact CLIENT phone`. Keep its output private. Shell history may retain command arguments. Avoid putting contact details into terminal logs or shared scripts.

## Claude Code or Codex

Register a local stdio MCP server named `deals` using `node` with the absolute path to `plugins/deals/connector/index.ts` as its sole argument. Install [the skill](connector/SKILL.md) as `alrai-deals/SKILL.md` in your client's skills directory. Use the same data home for the connector and the CLI.

The connector can read `overview` immediately. It returns client names and types, deal titles and client names, IDs, versions, stages, amounts, dates and IDs of due deals. Filter by one client using an ID or an unambiguous name. Lists and searches omit email, phone, notes and timeline entries.

If you explicitly ask chat for one client's email address or phone number, the `contact` tool can share just that field with your AI provider. It asks you to choose an ID if the name is ambiguous. The connector cannot read saved notes or timeline entries.

When adding a client in chat, you can include an email address, phone number and notes in your request. Check these fields in the approval summary before saving. To keep them off your AI provider, enter them locally instead.

All changes, including exports, wait for a member to review them locally with `alrai deals pending` and run `alrai deals approve ID` or `alrai deals cancel ID`. The connector cannot approve requests. It tells you if the same request is already waiting. In hub chat, a retry within the same message reuses the pending ID. A new message creates a separate request. A stale request can be cancelled and submitted again after a fresh read.
