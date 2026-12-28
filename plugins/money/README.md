# Money

Money records income, spending, refunds and transfers for one business. It works offline without the hub, a bank connection or an AI provider. It does not convert currencies or give tax advice.

## In the hub

Open **Money** in the side bar. **Ledger** shows the newest entries first. Search for a party, category, note, amount or currency. **Filters** narrows the list by type, status and currency. Choose **New entry** to add a payment, or select an entry to edit it. Use **Undo** after saving, or **Trash** to restore a deleted entry.

**Totals** shares the ledger’s date range. Choose **Overview**, **Category** or **Party**. Each currency stays separate. Search and list filters do not affect totals or exports.

In **Import CSV**, choose a file and answer any format questions. Tick **Keep** beside a possible match to include it. Check the counts before importing. If saved entries changed the matches, review the file again. **Undo** moves the whole import to the trash. If any imported entry has since changed, Money leaves the entire batch alone.

Chat shows proposed changes under **Needs your OK**. Check the amount, direction, currency and date before approving. Cancel leaves the ledger unchanged.

## Record and check entries

Use Node 24 or later and run `npm ci` at the repository root. Run the workspace `alrai` command or use `npm run alrai -- money help`. Add `--json` for structured results.

```sh
alrai money add in 1200.00 USD --party "Northwind" --category sponsorship --day 2027-02-02
alrai money add out 49.99 EUR --category software
alrai money add in 9.99 EUR --kind refund --category software
alrai money add out 200 USD --kind transfer --note "To savings"
alrai money add in 500 USD --status planned
alrai money list --month 2027-02
alrai money totals --month 2027-02
alrai money totals --so-far --by category
alrai money totals --from 2027-02-01 --to 2027-02-14 --by party
```

- Enter a positive amount and the direction money moved. Use a decimal point without thousands separators. Money rejects extra decimal places. For example, enter 1200 for JPY or 1.234 for KWD.
- The default day is today on the local calendar. Omit dates for all entries, use `--month` or `--year` for a whole period, or give either or both inclusive endpoints. `--so-far` covers the first day of this month through today.

## What counts in totals

Run `alrai money totals --help` for the same rules at the command line.

- Entries default to done. Planned entries appear in lists and exports. They count only when you mark them done.
- Refunds you receive lower spending. Refunds you pay lower income. Both count on the day of the refund, under its own category and party. Use the same labels as the original entry to offset it in a breakdown. A refund can make a group or period negative.
- Transfers between your own accounts never change totals.
- Net is income minus spending, separately for each currency. Totals come from whole minor units. JSON gives these as integer strings and also gives formatted totals as decimal strings.

Use the ID and current version shown by `list`. For example, `v1` means `--version 1`. Every change advances the version. Refresh the list if someone else changed the entry.

```sh
alrai money edit ID --version 1 --status done --day 2027-02-06
alrai money edit ID --version 2 --amount 510.50 --note "Final payment"
alrai money delete ID --version 3 --confirm
alrai money list --trash
alrai money restore ID --version 4
```

## Bring in a bank CSV

```sh
alrai money import bank.csv
alrai money import bank.csv --date-order dmy --decimal comma --currency EUR
alrai money import bank.csv --date-order dmy --decimal comma --currency EUR --confirm
alrai money export --year 2027
```

1. Choose a local UTF-8 CSV with a header. Commas, semicolons and tabs can separate columns. Quote cells containing the separator, a line break or a quote. Double quotes inside quoted cells.
2. Include Date and Amount, or Date with separate Debit and Credit columns (fill one per row). Negative amounts go out. Positive amounts come in unless Direction says out. Include Currency or give a fallback code with `--currency`. Optional columns are Direction, Kind, Category, Party, Note, Status and Transaction ID. Payee and Description work for Party and Note.
3. Check the money in and money out counts and any unused columns. A card file may list purchases as positive amounts with a separate Type column. Money ignores Type. For these purchases, set Direction to `out` before importing. Set Kind to `refund` or `transfer` if needed. If asked, choose year first (`ymd`), day first (`dmy`) or month first (`mdy`) and a decimal mark (`dot` or `comma`). Use four-digit years and one format per file.
4. Review the rows marked as likely duplicates. Money compares each row only with saved entries, including manual entries and the trash. Each saved entry can match once. Two identical coffees in one file both count. If one is already saved, Money flags one and imports the other. Planned and completed payments are separate. Money checks bank transaction IDs together with the currency, direction, amount and status. Without IDs, it compares day, direction, amount, currency, status, party and note.
5. To include a flagged row, use the row number shown in the preview. For example, `alrai money import bank.csv --keep 4,7` previews keeping rows 4 and 7. Other flagged rows will be skipped.
6. The preview saves nothing. Repeat with the same options, including any `--keep` choices, and add `--confirm` to import. Money reads the file again, so preview it again first if it changed. An invalid or ambiguous format stops the entire import.

## Files and approvals

`Documents/Alrai/money/money.sqlite` holds entries, versions, duplicate checks, trash and pending requests. `ALRAI_HOME` overrides `Documents/Alrai`. Each export writes a new `money/entries-*.csv` with active entries and their notes. It protects spreadsheet text that starts like a formula. Keep the database for a full backup, including trash. Use a separate home and `ALRAI_NOW` or `alrai clock` for simulations.

Register a local stdio MCP server named `money` using `node` and the absolute path to `plugins/money/connector/index.ts`. Install [the skill](connector/SKILL.md) as `alrai-money/SKILL.md` in Claude Code or Codex. Use the same home in all clients. Use the CLI to keep a bank file local. The connector takes CSV text supplied by the member and cannot open a path.

The connector reads immediately. It asks for approval before any change, including export. Without a supported approval form, a request waits in Money. A pending import includes the submitted CSV until approved or cancelled. Review requests with `alrai money pending`, then personally run `alrai money approve ID` or `alrai money cancel ID`. A stale request cannot overwrite a newer edit.
