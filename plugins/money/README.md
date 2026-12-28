# Money

Money records income, spending, refunds and transfers for one business. It works offline without the hub, a bank connection or an AI provider. It does not convert currencies or give tax advice.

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
- Entries default to done. Planned entries appear in lists and exports. They count only once marked done. Transfers between your accounts never affect income, spending or net.
- A refund received lowers spending. A refund paid lowers income. The refund counts on its own day, under its own category and party. Use the same labels as the original entry to offset it in a breakdown. A refund can make a group or period negative.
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
3. Check every preview row, especially refunds and transfers. Set Kind to `refund` or `transfer` in the CSV if needed. If asked, choose year first (`ymd`), day first (`dmy`) or month first (`mdy`) and a decimal mark (`dot` or `comma`). Use four-digit years and one format per file.
4. Review the rows marked as likely duplicates. Money skips them on import. It checks transaction IDs within each currency when supplied. Without IDs, it compares day, direction, amount, currency, party and note. It checks the file, previous imports, manual entries and the trash. If two identical rows really are separate purchases, give each a distinct Transaction ID before importing or add the missing purchase manually.
5. The preview saves nothing. Repeat with the same options and `--confirm` to read the current file again and import all valid new rows together. If the file changed, preview it again first. An invalid or ambiguous format stops the entire import.

## Files and approvals

`Documents/Alrai/money/money.sqlite` holds entries, versions, duplicate checks, trash and pending requests. `ALRAI_HOME` overrides `Documents/Alrai`. Each export writes a new `money/entries-*.csv` with active entries and their notes. It protects spreadsheet text that starts like a formula. Keep the database for a full backup, including trash. Use a separate home and `ALRAI_NOW` or `alrai clock` for simulations.

Register a local stdio MCP server named `money` using `node` and the absolute path to `plugins/money/connector/index.ts`. Install [the skill](connector/SKILL.md) as `alrai-money/SKILL.md` in Claude Code or Codex. Use the same home in all clients. Use the CLI to keep a bank file local. The connector takes CSV text supplied by the member and cannot open a path.

The connector reads immediately. It asks for approval before any change, including export. Without a supported approval form, a request waits in Money. A pending import includes the submitted CSV until approved or cancelled. Review requests with `alrai money pending`, then personally run `alrai money approve ID` or `alrai money cancel ID`. A stale request cannot overwrite a newer edit.
