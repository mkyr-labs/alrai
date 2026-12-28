# Money

Money records income, spending, refunds and transfers for one business. It works offline without the hub, a bank connection or an AI provider. It does not convert currencies or give tax advice.

## In the hub

Open **Money** in the side bar. **Entries** starts on this month, newest first. The hub remembers your chosen period and switches dates to show payments saved outside it. Search for a name, category, note, amount or currency. **Filters** narrows the list by type, status and currency. **New entry** reuses the last currency and the most recent Income or Spending choice. A familiar name suggests a category you can change. Select an entry to edit it. Use **Undo** after saving, or **Trash** to restore a deleted entry from any date.

**Totals** shares the period from **Entries**. Choose **Overview**, **Category** or **Paid to / from**. **Left over** is income minus spending. Each currency stays separate. Categories with the most activity come first within each currency. Search and list filters do not affect totals or exports.

In **Import CSV**, choose a file and answer any format questions. Choose whether positive amounts mean purchases or money in when the file uses signs to show the direction. Mark refunds and transfers in the preview. Use **Review matches** to jump to each undecided payment, choose **Keep** or **Skip**, then check the suggested categories and counts. **Undo** moves the whole import to the trash. If any imported entry has since changed, Money leaves the entire batch alone.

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

**Delete forever** in Trash or `alrai money purge ID --yes` permanently removes the entry. Future imports no longer match that bank row against it.

## Bring in a bank CSV

```sh
alrai money import bank.csv
alrai money import bank.csv --date-order dmy --decimal comma --currency EUR --positive in
alrai money import bank.csv --date-order dmy --decimal comma --currency EUR --positive in --confirm
alrai money export --year 2027
```

1. Choose a local UTF-8 CSV with a header. Commas, semicolons and tabs can separate columns. Quote cells containing the separator, a line break or a quote. Double quotes inside quoted cells.
2. Include Date and Amount, or Date with separate Debit and Credit columns (fill one per row). Include Currency or give a fallback code with `--currency`. Optional columns are Direction, Kind, Category, Party, Note, Status and Transaction ID. With no payee column, Description supplies the name. Purpose or Verwendungszweck supplies the note.
3. If the headings differ, choose columns by name with `--date-column Buchungstag --amount-column Betrag --description-column Verwendungszweck`. You can also set `--currency-column`. Money remembers these choices for the same headings after confirmation. Use four-digit years and one format per file. If asked, choose year first (`ymd`), day first (`dmy`) or month first (`mdy`) and a decimal mark (`dot` or `comma`).
4. If the file uses signs alone, use `--positive in` for positive deposits or `--positive out` for positive purchases. Negative amounts go the other way. Mark refunds with `--refunds 4,7` and transfers with `--transfers 5`. Marking a refund reverses its direction only when every amount is positive and you chose purchases. Check both counts. Use `--suggest-categories` to fill missing categories from previous payments to or from the same name.
5. Compare matches with saved entries, including manual entries and trash. Each saved entry matches at most one row. Two identical coffees in one file both count. Planned and completed payments are separate. Money checks transaction IDs, then looks for the same amount, currency and direction. The same bank row on the same day defaults to **Skip** even after you rename the payee. Other same-day matches default to **Skip** when the saved name is blank or one name contains the other, ignoring case. Different bank IDs and payments up to three days apart need review.
6. Use the row numbers from the preview, such as `--keep 4,7` or `--skip 3,6`. Every undecided match needs a choice before confirming or requesting approval. The preview saves nothing. Repeat the same options with `--confirm` to import, including any saved `--date-order` and `--positive` choices shown in the preview. Money reads the file again, so preview it again first if it changed.

## Files and approvals

`Documents/Alrai/money/money.sqlite` holds entries, versions, duplicate checks, trash and pending requests. `ALRAI_HOME` overrides `Documents/Alrai`. After a confirmed import, `columns-*.json` files in the same folder remember the selected columns, fallback currency, date order and what the signs mean. Files with the same headings share these settings. A date like 25/03 establishes day first and replaces an older choice when you confirm. Money asks about direction again if the amounts change between all positive, all negative and a mix of both. Check the preview and choose **Change** beside any setting that differs for another account.

Each export writes a new file such as `money-2027-02.csv` with active entries and their notes. A second export adds a number to the filename. Money protects spreadsheet text that starts like a formula. Keep the database for a full backup, including trash. Use a separate home and `ALRAI_NOW` or `alrai clock` for simulations.

Register a local stdio MCP server named `money` using `node` and the absolute path to `plugins/money/connector/index.ts`. Install [the skill](connector/SKILL.md) as `alrai-money/SKILL.md` in Claude Code or Codex. Use the same home in all clients. Use the CLI to keep a bank file local. The connector takes CSV text supplied by the member and cannot open a path.

The connector reads immediately. It asks for approval before any change, including export. Without a supported approval form, a request waits in Money. A pending import includes the submitted CSV until approved or cancelled. Review requests with `alrai money pending`, then personally run `alrai money approve ID` or `alrai money cancel ID`. A stale request cannot overwrite a newer edit.
