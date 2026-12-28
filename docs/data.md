# Alrai data and memory

Alrai uses Node 24 or later. Run `npm ci`, then `npm run check`. The workspace installs the local `alrai` command in `node_modules/.bin`. From the project root, `npm run alrai -- help` also works. Append `--json` for structured output.

## Start a separate simulation

For a short **live** check, run `npm run smoke` manually. This uses the selected provider for four chat turns in sequence. It approves a synthetic suggestion inside a temporary home, checks recall ten days later, verifies a correction and rebuilds the index. It prints the average time and removes that temporary home. The normal project checks never call a live provider.

The normal home is `Documents/Alrai` under the user's home directory. Set `ALRAI_HOME` to an independent folder for each test or simulated member. Never point a simulation at a real member's files. For example, in PowerShell:

```powershell
$env:ALRAI_HOME = Join-Path ([System.IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
npm run alrai -- clock set 2026-01-01
npm run alrai -- chat "My client Pit wants invoices on the 1st" --session start
npm run alrai -- memory suggestions
$pending = npm run --silent alrai -- memory suggestions --json | ConvertFrom-Json
npm run alrai -- memory accept $pending[0].id
npm run alrai -- clock set 2026-01-11
npm run alrai -- chat "When does Pit want invoices?" --session later
npm run alrai -- chat "Pit now wants them on the 15th" --session later
npm run alrai -- memory show
npm run alrai -- memory suggestions
```

Only accept a suggestion after checking its text. Each chat uses the selected AI provider. Other commands run locally. Without `--session`, chat uses one session per local day. Session names use lower-case letters, digits, hyphens and underscores.

All application timestamps come from `kit.now()`. It reads `ALRAI_NOW`, then the home's saved `.clock`, then the computer clock. Use an ISO date (local midnight) or a timestamp. A timestamp without a zone uses local time. Records keep UTC instants. `kit.localDay()` uses the computer's time zone for calendar days. Unset the override before using `clock set` or `clock reset`. A clock change advances a simulation. It does not roll back data. Use a fresh home to replay a block.

## What owns each record

- **Your memory** lives in `map/`. Every branch is a Markdown page. The main field may have up to three more levels. `map:business/clients/pit` belongs to `map/business/clients/pit.md`. Parent pages are created when a member saves a new branch. Reading, recalling and chatting never create Map pages.
- **Chat** owns `chat/<session>.jsonl`. Each line is a complete exchange with a turn ID, session, UTC timestamp, user input, answer, linked addresses and any separate one-time notice. A fact's source points to a session and turn.
- **Alrai's memory** owns `memory/memory.sqlite`. It stores facts, proposals and their status, turn summaries, references, profile selections and the last reflection day. Session and day episodes group the newest dated summaries up to 1,200 characters. Original exchanges remain in their logs.
- **Plugin tables** belong in one SQLite file per data owner. A row has a stable address, a type, a Map area and optional links. CSV is the interchange format for spreadsheet exports. Each plugin supplies its own records through its commands. It never opens another plugin's database. Adding structure to existing pages is a later member-approved operation.
- **The shared lookup** in `.index/lookup.sqlite` can be removed while Alrai is closed. It contains searchable copies of titles, text, addresses, relative source paths and edges, including previous facts marked as replaced. It is never the only copy. Back up the source folders together while Alrai is closed.

## Daily brief

`alrai brief today` saves one page per local day in `brief/YYYY-MM-DD.md`. Opening today's brief refreshes its events, reminders, to-dos and approval count. The plugin keeps settings, pending requests, saved dates and source links in `brief/brief.sqlite`. It reads other plugins through declared read-only commands. Memory supplies yesterday's facts and its pending count without refreshing the Map or index. Earlier pages stay as saved except for forgotten facts. Opening a day checks its Markdown and any copies in the trash. `alrai brief history` checks all saved pages. See [Daily brief](../plugins/brief/README.md).

## Notes

Notes keeps working documents separate from memory and the Map. Each file in `notes/*.md` holds its title, tags, creation time, pin and archive settings, and Markdown text. New notes use UTF-8. Notes also reads UTF-16 with a byte order mark and Windows-1252. The filename without the extension is its ID. A hand edit changes the version. Run `alrai notes read ID` for the latest version before editing or appending. Delete moves the original file to `notes/.trash/`. Use `alrai notes list --trash` and `alrai notes restore ID` to recover it.

`notes/notes.sqlite` holds a local search index and unapproved requests. List and search pick up file changes. Search reads changed files without writing. List updates or rebuilds the index. Removing this database discards pending requests only. See [Notes](../plugins/notes/README.md) for commands and connector setup.
## Content Studio

`content/content.sqlite` holds ideas, pieces, tags, formats, platforms, stages, planned and posted local dates, published links, versions, trash and pending approvals. Each script lives in `content/scripts/<title>-<id>.md`. Editing the Markdown file changes its script version. Before replacing a non-empty script, Content Studio keeps a copy in `content/scripts/previous/`. Moving a piece to the trash leaves the file in place for recovery. Back up the whole `content/` folder together.
## Deals & clients

`deals/deals.sqlite` owns clients, contact details, deals, timeline entries, the trash, client follow-ups, the last currency used and proposals waiting for approval. IDs distinguish clients with the same name. Priced deals use integer strings in the currency’s minor units. Unpriced leads leave both amount and currency empty. Totals stay separate by stage and currency. Follow-ups, deliveries and payments use local calendar days. Paid and lost clear deal follow-ups. There is no payment ledger.

Chat lists and searches exclude contact details. If you ask chat for one client's email address or phone number, the `contact` tool can send that field to your selected AI provider. If several names match, chat can ask which one using deal titles. The local client picker and trash can show email addresses or phone numbers to distinguish matching names.

`alrai deals export` creates a new `deals/export-YYYY-MM-DD/` folder with `deals.csv`, `clients.csv` and `interactions.csv`. Further copies that day add a number. These local files include contact details and notes. The client ID links the files. Records in the trash are excluded. See [Deals & clients](../plugins/deals/README.md).

## Money

[Money](../plugins/money/README.md) keeps entries, versions, duplicate checks, trash and pending requests in `money/money.sqlite`. Amounts are positive whole minor units with a currency code and a direction. Totals use inclusive local days and keep currencies separate. Only completed entries count. Refunds reduce the corresponding income or spending. Transfers between your accounts have no effect. `alrai money import bank.csv` previews without saving. Confirmed imports can remember the chosen columns, account currency, date order and meaning of positive amounts in `money/columns-*.json`. Each export writes a separate CSV such as `money/money-2027-02.csv`. Money reads no chat, Map or memory records.

## Addresses and links

Addresses start with their owner, for example `map:business/clients/pit`, `memory:f123` or `chat:s45`. Use lower-case Map filenames with hyphens between words. A short Markdown header has a plain title and a JSON array of addresses. The filename determines the address. A page may also use inline links.

```markdown
---
title: Pit
links: ["chat:s45"]
---
Invoices on the 1st
See [[map:business/finance]].
```

Use `alrai map list`, `map show <address>` or `map set <address> "complete page body" [links...]`. Setting a page replaces the body. Hand edits are read again on the next command. Use `links <address>` for links in both directions. Each child links to its parent. Use a full link like `map:business/finance/income`. CLI commands also accept short Map paths with a slash, such as `finance/income`. Bare names fail. Create the target first so the link resolves. A missing target leaves the originating data intact.

`search "words"` uses SQLite FTS5. Each refresh reads source files and updates changed lookup entries. `index rebuild` repopulates the index from all current sources. Alrai replaces a corrupt lookup database automatically. It skips malformed pages and chat lines with a warning and leaves the originals in place. The lookup includes Map pages, chats, memory facts and episodes. New plugins can supply the same `Item` shape to the shared indexing step.

## Two owners, one answer

1. The assistant may suggest an **add**, **change** or **remove** with a reason and a source. `memory suggestions` lists pending changes. Use `memory accept <id>`, `memory accept <id> "edited line"` or `memory reject <id>`. Alrai ignores bullets and spacing when locating a statement. To approve a change or removal, the original statement must still occur exactly once. Other sentences in the paragraph stay intact. If Alrai cannot identify a unique statement, a correction becomes a separate proposed addition. Alrai never offers to remove an unidentified line.
2. The Map wins over Alrai's guesses. An explicit correction from the member in chat takes effect in answers immediately. If the Map still says “1st” and the member says “15th”, use the 15th and mention the discrepancy once. Approval updates the page. A hand edit that replaces the old statement also ends the override. If the page does not exist yet, the correction becomes a proposed addition. Inferred facts cannot supersede explicit facts.
3. **Remember** records a short excerpt and extracted facts after the turn. Each fact carries its own ID, subject address, property key, kind, text, source, creation time, validity interval, successor, confidence and last-use time. A new value for the same property closes the old interval and links it to the successor. A repeated observation reinforces the existing fact.
4. **Recall** ranks current facts with the question, recent turns, Map area, direct links, recency and confidence. It includes a short profile, relevant pages and dated episodes, then fills spare space with recent facts and pages. Summaries tied to superseded facts stay out of current answers. The default estimated memory budget is 2,000 tokens at three UTF-8 bytes per token. The last six exchanges in the session remain available as dated history. A `Related` function may contribute address matches later for meaning search.
5. The provider identifies the property being changed or repeated. Alrai checks that a referenced fact was part of the supplied context. After Forget, an otherwise identical statement with a single changed ordinal day can still match a unique Map line. **Reflect** runs locally on the first command of a new local day, including after missed nights. It consolidates duplicates. Up to six preferences or patterns seen on two or more days, with confidence at least 0.8 and seen in the last 60 days, can enter the profile. Repeated patterns can produce suggestions. Older details lose ranking weight. Use `memory reflect` to run it now.
6. Inspect `memory show`, `memory profile` or `memory episodes`. The CLI prints the fact ID when you accept a card. A turn links to facts supplied to the reply, including the payments listed in an answer. `memory forget <fact-id>` removes that fact, its proposals, its links and every associated summary, including shared summaries. Other facts survive. Earlier versions stay closed. The original transcript remains visible to the member. Linked turns are excluded from future prompts. Forget also removes the unique, unchanged text written by that fact’s accepted card and names the page. It keeps hand edits, ambiguous copies and pre-existing Map lines, and says which page still holds the member’s text. Those lines can still inform replies.

### Dates, payments and approval

- A fact can carry `amount`, `currency`, `flow`, `person` and `role`. Opening an older database adds missing columns in a transaction. All five are nullable text. Existing facts remain readable. Alrai never turns numbers in old prose into transactions.
- An amount is an integer string in hundredths. For example, £12.30 is stored as `1230` with `GBP`. A `payment` has flow `income`, `expense` or `refund`. A `rate` or `percent` can carry an amount without a flow. Measurements and contacts must be grounded in the message. A previous payment never supplies a default currency. Bare amounts stay unlabelled unless the member set an explicit currency preference or identified a known price. A currency-only correction keeps the selected payment’s amount and day.
- The model resolves `valid_from` and `valid_until` against today's local date. Alrai checks these ISO dates against the member's words. The existing `validFrom` and `validUntil` columns store UTC instants. A named date starts at local midnight and the end is exclusive. A scheduled rate change keeps both prices in the proposal. Its predecessor remains current until the new interval starts. Date-specific recall follows the interval for replaced properties. A weekday alone in a question about a recurring activity keeps the current value.
- When asked how much was paid or received, chat lists the payments Alrai remembers with local dates, amounts, currencies and known parties or descriptions. Period income overviews show other payments separately. Only requests for totals need a reminder about the Money plugin, which calculates totals from its own entries. Chat never adds up payments or converts currencies. Sale counts stay as events and prices stay as rates. When the member reports a completed sale, the provider identifies a package total or a quantity with an explicit unit price. The provider labels a stated final amount as `total` or supplies `quantity` and `unit_price`. Code checks them against the member’s words. Only an explicit `unit_price` can produce a calculated payment. If a provider sends only a quantity and an amount, the amount must match the final amount written on a complete receipt. Otherwise Alrai asks for the total. Other numbers cannot supply a missing total. If the figures conflict, Alrai asks for the total. A package size does not multiply the package price. A tentative offer stays searchable as an unconfirmed event with no payment direction or Map proposal. A refund does not establish a price. Price lookups check the item and billing unit and omit superseded Map lines while the correction is pending.
- When the label says expense but a named party appears to have paid, Alrai asks who paid whom. Until answered, the dated event holds the amount, currency and party without a direction. It has no Map card and appears in neither payment list. Confirming the direction keeps the original payment day.
- A payment with a known day but no amount stays as an event with its direction. A later amount can complete that record using the original day when the party and item match. A fresh payment keeps its own date. Incoming receipts go to the unique Income page when it exists. A receipt that identifies an unpaid item by ID, payer and amount replaces its Map line on approval, even when labelled new. A short currency reply can fill a single recent payment missing its currency. A season or weekday in an item name need not set the payment date.
- Payment cards start with the resolved local day. Editing the ISO date (YYYY-MM-DD) at approval updates the payment day and its lookup key together. An invalid or conflicting day leaves the card open. For older approvals, an explicit date heading on the approved line takes precedence when reading the payment. German, Spanish, Dutch, French and Portuguese payment lookups use the language of the request. The provider chooses the language and matching records, while code supplies amounts and dates.
- One order and its payment can span two sentences. If the member gives the count, unit price and amount paid, the amount must occur in the message. Multiplication checks the stated figure and never supplies a missing one. A reply clarifying a day can include a short explanation. The preceding turn in the same chat identifies the open payment.
- A single price lookup searches the whole Map. An overview lists the member’s charges, including dated rates, hand-written price lists and offers on other pages. The model selects relevant Map sentences. Alrai checks each one against the source before displaying it. A fee without a stated amount stays unpriced. A single selected rate ID identifies the service across languages. The billing unit is independent of the calendar period. A refund alone cannot establish a price. Writing tasks can quote prices without triggering a lookup.
- A schedule change can move a weekly appointment to another day or remove the fixed time. Adding a time or qualifying a general rule with a weekday or weekend keeps the original. Approval retires only the matching rule. For a future change the card shows both values and the original remains active until the start date.
- When a selected routine appears on more than one page, each matching page gets a separate approval. An approval edits only the displayed statement on that page. One-off events such as bookings and campaign updates can stay in memory without a Map proposal.
- When both calls classify a message as small talk, it supplies no facts. When only one does, verified payments, prices and statements naming a person can still get Map proposals. Other verified statements stay in memory.
- The model quotes the time range and identifies the direction, party or topic. For a topic it selects matching payment IDs. A single selected receipt can name a different billing month. Lists use inclusive local dates and show refunds separately. Refunds issued to customers are stored as negative income. Refunds received have their own flow. Payments awaiting Map approval and transfers reported in the same turn can appear.
- A repeated payment gets a “counted once” notice. If only one report includes a currency or a surname, Alrai asks whether this is the same payment. A confirmed repeat fills missing details in memory and on a pending card. It leaves approved Map text alone. A repeat with no identifiable payment prompts for clarification. Reply that it was new to add a second payment. Distinct items stay separate even with the same party, amount, currency, direction and day. A match on a different day, including a payment following a recorded sale, needs confirmation unless explicitly identified as new and in a different calendar month. Each uncertain payment has its own question in `memory suggestions`. It keeps its original fields and wording even if the earlier card is edited or dismissed. An answer with no date uses the questioned receipt’s date. Payment lists report how many matching questions still need an answer without counting the unconfirmed payments. Reply in the same chat, or accept the card to save a new payment and its Map line. Dismissing this question leaves the original payment alone. Lists show the item descriptions when the payments would look alike.
- Approving a payment edit rechecks the amount and currency, preserves its direction and updates its lookup key. If the original name is gone, lookups use the approved text. An ambiguous payment amount leaves the card open and the original fact unchanged.
- Rolling days and weeks include today. Rolling months start on the first day of the earliest included calendar month. Quarters follow the calendar year. Alrai asks for dates when a range is unclear, including seasons and open-ended “up to” requests.
- For transfers, a date phrase from the member takes precedence over the model's inferred date. For a single payment the phrase can appear anywhere in the message. With several transfers it must belong to that payment's quote. When the model supplies a converted date instead of the original words, Alrai checks the sentence containing the amount. A full date takes precedence over a weekday. Numeric dates use the member's locale. A new payment without a date defaults to today. An ambiguous period, conflicting weekday or unverified date keeps the amount as `undated` outside dated lists and triggers a request for the day.
- The model identifies new payments, repeats, corrections, added details and payments following sales. Alrai checks the party, direction, amount, currency, day and item. Only a correction can change an existing payment’s amount or currency in chat. A detail adds wording. A correction references a transfer by its ID. If the target is unclear, Alrai asks which payment to correct. A new amount keeps the original payment date unless corrected too. A retraction removes the transfer from payment lists for every period. A statement about a new day, currency or direction counts separately even if the model calls it a change. A refund leaves the original expense intact. An invalid suggested Map path for a verified transfer falls back to the income, expense or refund page for approval.
- Dismissing a suggestion marks the underlying detail as rejected. Alrai keeps the decision for history and excludes the detail from answers, including payment lists. The last version that was approved or kept without a card remains current. With several cards for one rule, dismissing one skips only that page's edit unless all are dismissed. Other facts in the same message stay available and the original chat stays unchanged.

## Assistant boundary

The CLI and hub can call `chat(memory, message, session, provider)` in `@alrai/assistant`. Open a `Memory` with the selected home and close it after use. A long-running caller should refresh it on day changes and after external file edits.

All providers go through pi-ai inside `engines/ai/`. Alrai registers only the chosen provider and its chat and memory models. The installed programs keep their own sign-in.

For local test runs only, `ALRAI_TRACE=1` appends decisions to `ALRAI_HOME/memory/trace.jsonl`. It is off by default. Rows contain turn IDs, candidate and selected IDs, classification labels, validated numbers and dates, source offsets, outcomes, card decisions and times in milliseconds for preparation, reply, lookup, extraction and storage. Private turns are skipped. The trace contains no prompts, free text, credentials or headers and is never sent anywhere. Forget removes the source, uses and card decisions for that fact, along with unlinked rows containing its amount. Unused references in unrelated candidate lists become empty slots. Resetting the test clock or recreating the memory database clears the trace.

**Desktop.** In Settings → AI providers, select a provider and save it. `hub/providers.json` holds the selection, local settings and model names. For an API provider, **Get a key** opens its own key page. Save checks the key with that provider without sending a chat. Ready means the key is saved and readable. Model access and credit limits can still prevent a call. A rejected replacement leaves the previous key in place.

Only the desktop main process stores and retrieves keys. It uses [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage) (DPAPI on Windows) and writes base64 ciphertext to `hub/keys/<provider>.enc`. Alrai refuses to save a key without system encryption. Copying the data home to another PC may require entering the key again. **Remove saved key** deletes the local copy. To revoke the key, use the provider's site.

**Subscriptions / sign-ins.** [Sign in with ChatGPT](https://developers.openai.com/siwc/quickstart) supports eligible Plus and Pro accounts. Approve plan usage to use your plan or credits for chat and memory. Alrai lists the account's visible models in OpenAI's order. It starts with the first choice for chat and prefers a compact model for memory when available. Change either in Settings or use **Refresh models** if your plan changes. Alrai asks the [Responses API](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) to stream replies with storage disabled. A partial reply is discarded if the stream fails before completion. [Manage usage](https://chatgpt.com/settings/usage) opens the plan limits. Alrai never switches to API billing on failure.

[Sign in with OpenRouter](https://openrouter.ai/docs/guides/overview/auth/oauth) gives Alrai an API key billed to your OpenRouter credits. In the desktop, signing in and pasting a key use the same encrypted key slot. Signing out removes the local key. Revoke it on OpenRouter to disable it elsewhere.

Both sign-ins open a browser in the desktop. On another device, use **Copy sign-in link** or the link printed by the CLI. After approval, copy the full final redirect URL from the address bar even if the local callback page cannot load. Paste it only in the pending Alrai prompt. Keep it private.

**CLI.** Select the provider with `ALRAI_PROVIDER`. The CLI reads API keys from its environment and never opens desktop key files. Override either model with `ALRAI_CHAT_MODEL` and `ALRAI_MEMORY_MODEL`. Clear those overrides when switching providers.

Run `alrai login chatgpt` or `alrai login openrouter` from the same data home used for chat. Set `ALRAI_PROVIDER` to `chatgpt` or `openrouter`. ChatGPT login lists the available model IDs. Each explicit sign-in starts a fresh registration through pi. The installation ID stays the same. Use those IDs for the model overrides. Run `alrai logout chatgpt` or `alrai logout openrouter` to remove that CLI sign-in. An explicit `OPENROUTER_API_KEY` takes precedence over a CLI sign-in and remains set after logout.

Each data home has a random installation ID in `.auth/host` shared by the desktop and CLI. Keep this folder private and local to the installation. The desktop stores the ChatGPT session in `.auth/desktop-chatgpt` with Electron safeStorage. CLI sessions live separately in `.auth/cli-chatgpt` and `.auth/cli-openrouter`. Windows protects CLI credentials with the current user's DPAPI. On Unix they are owner-only files (0600) without additional encryption. Empty `.lock` files serialize refresh and sign-out. Each client renews its own ChatGPT session and replaces rotating tokens together. Signing out attempts [remote revocation](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions) and clears the local credentials even if the network is down. Disconnect Alrai in ChatGPT settings if remote revocation could not be confirmed.

- `openai` uses `OPENAI_API_KEY`. The defaults are `gpt-5.4-mini` for chat and `gpt-5.4-nano` for memory.
- `anthropic` uses `ANTHROPIC_API_KEY` with `claude-sonnet-5-6` and `claude-haiku-5-5`. For business use under [Anthropic's commercial terms](https://www.anthropic.com/legal/commercial-terms).
- `openrouter` uses `OPENROUTER_API_KEY` with `openai/gpt-5.4-mini` and `openai/gpt-5.4-nano`. [OpenRouter](https://openrouter.ai/terms) requires users to be 18 or older. Each model's own terms still apply.

- `claude` (default) uses the member's installed `claude` on PATH. Chat uses `claude-sonnet-5-6` and extraction uses `claude-haiku-5-5`. The provider pipes the prompt to [Claude Code print mode](https://code.claude.com/docs/en/cli-reference) with built-in tools and session persistence disabled. Extraction reads the [structured response](https://code.claude.com/docs/en/headless). No Claude SDK is bundled.
- `codex` uses `gpt-6.1-terra` and `gpt-6-luna` through the Codex SDK. Only `engines/ai/` imports it. It starts fresh read-only threads.
- `local` uses the official llama.cpp `llama-server` through its OpenAI-compatible HTTP endpoint. Start the server separately with the chosen model loaded. Alrai never downloads or starts it. For the memory trials, set these values in PowerShell before starting Alrai.

```powershell
$env:ALRAI_PROVIDER = 'local'
$env:ALRAI_LOCAL_URL = 'http://127.0.0.1:9931'
$env:ALRAI_LOCAL_MODEL = 'Qwen3.5-4B-Q4_K_M'
```

The address and model shown are the local defaults. Match the port to your server and the model name to its alias. Chat and memory use the same local model unless overridden. The provider sends both requests to `/v1/chat/completions`, disables thinking for Qwen, and supplies a JSON schema for extraction. It accepts only HTTP on `127.0.0.1`, refuses redirects and reports a stopped server without switching providers.

API usage can cost money. Each API key goes only to its provider's fixed HTTPS endpoint. Redirects are blocked. Choose a memory model that supports structured JSON output.

Alrai never reads or copies login files. The selected provider receives the message, recent turns and recalled context. Its account usage and retention settings apply.

All providers answer first, then make one structured extraction call through `extract`. The hub and plain-text CLI show the first reply before extraction starts. The hub can show partial prose from streaming providers. Partial text is never persisted. ChatGPT uses low reasoning effort for chat and the provider default for memory. CLI help shows the selected models. JSON output waits for a complete turn. The first call can request a payment, price or Map approval lookup. Code resolves it before display. The final payment list can also include new facts recorded in that turn. Extraction receives recent context, known facts and Map addresses. Questions, tasks and small talk supply no facts. A mixed message can supply facts alongside a request. Incidental events can stay in memory without a Map proposal. Common credentials are redacted before prompting and logging, and the model is instructed to flag secrets.

When the first proposals arrive, chat shows one approval notice. More cards can join the pending batch without another reminder. Use `alrai memory suggestions` to see every pending card. An explicit status query uses the actual proposal and Map. Chat cannot approve a change. The reply prompt excludes storage claims. A narrow English fallback suppresses first-person storage and edit confirmations and standalone acknowledgements. If extraction fails, chat still replies with a separate warning. Tests inject a provider and use temporary homes.
