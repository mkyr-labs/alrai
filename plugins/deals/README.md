# Deals & clients

Keep track of who you work with, where each deal stands and when to follow up. The plugin works locally without the hub or a running AI provider.

## In the hub

Open **Deals & clients** from the rail. Start with **New client**, then add a deal on the client's page.

- **Pipeline** shows each stage's totals by currency and each open deal's next date. In **All deals**, the **Open** total excludes paid and lost deals and follows your search. Select a stage to see its own totals. Choose a deal's stage to move it, its title to edit it or its client name to open the client page. With the keyboard, choose a stage with the arrows and confirm with Enter. You can add a new client without leaving a deal draft.
- **Clients** lets you search, edit contacts, set a follow-up before you have a deal, and log or correct a call, meeting or message. You can find Søren by typing `soren`. For matching names, the local client picker and Trash show an email address, latest deal, phone number or client type.
- **Follow-ups** shows client reminders, deal reminders, deliveries and payments through today, oldest first. Choose a date to reschedule. **Done** lets you log what happened and choose another follow-up in one step. Both fields are optional. Change the stage when delivered or paid.
- Use **Undo** after a change, or open **Trash** to restore a removed record later. The export button saves a private CSV copy after confirmation. Choose **Open folder** to see those files.

Chat proposals appear under **Needs your OK**. You can review deals in **Pipeline** and new or returning clients in **Clients**. A deal marked **New client** adds the client and deal together when you choose **Approve**. **Restore client** brings the client back from Trash with their history and saves any deal shown on the card. **Cancel** changes nothing.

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
- A deal starts as a **lead** unless you give `--stage`. Choose lead, talking, agreed, delivering, delivered, paid or lost. Delivered ends delivery reminders. Paid and lost close the deal and clear its follow-up. There is no payment ledger.
- Leave out the value and currency for an unpriced lead. It appears as **No price yet** and stays out of totals. The hub remembers the last currency used. Enter amounts as `1500.00`, `1,500.00` or `1500,00`. The plugin uses [ISO 4217 minor units](https://www.six-group.com/en/products-services/financial-information/market-reference-data/data-standards.html) and rejects extra decimal places. For example, 1500.00 USD is stored as the integer string `150000`, 1500 JPY as `1500` and 1.250 KWD as `1250`. The pipeline totals each currency separately within its stage.
- Dates use local calendar days in YYYY-MM-DD. Add `--follow-up 2027-01-15` to `client-add` to schedule a call before opening a deal. Run `due` for all reminders and deadlines through today. Use `follow-up CLIENT 2027-01-20 --note "Sent proposal"` or `follow-up DEAL clear` when done.

## Propose a deal by name

Run `alrai deals propose "Video" --client "Nike" --value 2000 --currency EUR` and check `alrai deals pending`. Use the same options as `add`. Approve or cancel with the request ID.

Deals matches the full name, ignoring case and extra spaces. Nike and Nike Inc stay separate. If more than one active client has the same name, choose a client ID. If the only match is in Trash, approval restores that client and saves the deal together.

If someone adds the client while a deal is waiting, Deals replaces the card with one showing the existing client. Use the updated card or the new ID from `alrai deals pending`. A separate request to create the same new client goes out of date.

## Correct or undo a change

- Run `client-edit CLIENT --name "New name"` or change the same contact fields as on creation. An empty string clears an optional contact field.
- Use `log-edit INTERACTION "Corrected note"` to keep the original timeline date.
- Run `edit DEAL --title "New title"`, `edit DEAL --value 1800.00 --currency USD` or `edit DEAL --deliver-by 2027-02-10 --payment-due clear`. Dates also accept `--follow-up`.
- Use the `version` from a JSON result with `--version NUMBER` when editing from a previous read. A stale change is refused. Direct CLI commands without a version act on the current record in one transaction. The connector requires the version for edits, moves and deletions. A restore request needs only the ID and saves the current version for approval.
- Use `delete ID --confirm` for a deal or timeline entry. Move active deals to the trash before using `client-delete CLIENT --confirm`. The timeline stays attached to the client and returns when you restore the client. Run `trash` to see removed records, then `restore ID` to bring one back. Restore the client before separately removed deals or interactions.
- **Delete forever** in Trash or `alrai deals purge ID --yes` permanently removes one record. Removing a client also deletes their timeline, follow-ups and trashed deals. Removing a deal deletes its follow-up and keeps the client’s timeline.

## Storage and privacy

Everything lives in `Documents/Alrai/deals/deals.sqlite` including contact details, follow-ups, the last currency, the trash and pending requests. Set `ALRAI_HOME` to use another data home. Reads on an unused plugin create no files. The plugin never opens another plugin’s database or sends email.

Each export creates a new `deals/export-YYYY-MM-DD/` folder under the same home. More exports that day add a number such as `-2`. **These files contain contact details and notes.** Keep them private. Records in the trash are excluded.

- `clients.csv` contains client names, types, email addresses, phone numbers, notes and follow-up dates.
- `deals.csv` contains titles, stages, amounts, currencies and key dates. For 500.00 USD, `value` is 500.00 and `valueMinor` is 50000. Import both columns as text to preserve very large amounts.
- `interactions.csv` contains timeline entries and their timestamps.

The client ID links all three files. Deals and interactions also show the client's name. Commas, quotes and line breaks stay inside their fields. For spreadsheet safety, values starting with `=`, `+`, `-` or `@` get a leading apostrophe except for phone numbers made of digits, spaces, plus signs, dashes and brackets. The database keeps the original text.

Use the local CLI for private contact lookups, for example `alrai deals contact CLIENT email` or `alrai deals contact CLIENT phone`. Keep its output private. Shell history may retain command arguments. Avoid putting contact details into terminal logs or shared scripts.

## Claude Code or Codex

Register a local stdio MCP server named `deals` using `node` with the absolute path to `plugins/deals/connector/index.ts` as its sole argument. Install [the skill](connector/SKILL.md) as `alrai-deals/SKILL.md` in your client's skills directory. Use the same data home for the connector and the CLI.

The connector can read `overview` immediately. It shows a short list of clients and open deals, with urgent deals first, then the newest. It includes IDs, versions, dates, stage totals for all matches and counts of results left out. Set `query` to part of a name or title. Choose the `due`, `paid`, `lost` or `all` view as needed. Chat lists and searches omit email, phone, notes and timeline entries.

If you explicitly ask chat for one client's email address or phone number, the `contact` tool can share just that field with your AI provider. If several names match, the question, client lookup and approval show the same clue. It can be a recent deal title, even after the deal closes, or a follow-up date. The connector cannot read saved notes or timeline entries.

When adding a client in chat, a full name match updates the existing client, ignoring case and extra spaces. If the only match is in Trash, approval restores that client. The card shows the old and new values for each change. Approval appends new notes and keeps omitted details. If another approval creates or restores the client first, the card in Clients shows any remaining changes. If nothing needs changing, there’s no card to approve. To add a second client with the same name, use **+ New client** in Clients. To keep contact details off your AI provider, enter them locally instead.

All changes, including exports, wait for a member to review them locally with `alrai deals pending` and run `alrai deals approve ID` or `alrai deals cancel ID`. The connector cannot approve requests. It tells you if the same request is already waiting. In hub chat, a retry within the same message reuses the pending ID. A new message creates a separate request.

If a deal or client changes before approval, the hub and `pending` explain why the request is out of date. The hub offers only Cancel. Ask again to review the change against the latest details. Approval always checks again before saving.
