# Alrai: rules for agents

Alrai is a free, open-source AI assistant hub (MIT). Apps plug into it, and every app also works on its own.

## Layout
- `kit/` shared basics every app uses. Depends on nothing else here.
- `engines/` shared background engines with no screen (AI, speech, web). Use `kit/` only.
- `apps/<name>/` one folder per app. Uses `kit/` and `engines/`, never another app.
- `hub/` the Alrai desktop app. Talks to apps only through their `app.json` commands.
- `catalog/` the list of apps the app store shows.
- `scripts/` build, release and the separation check.

## Rules
1. **No app reaches into another app.** Not its code, not its data folder. Apps ask each other through commands.
2. **Every app works without the hub:** from the command line and from Claude Code or Codex (connector + skill file), on the same data.
3. **Code does the work, the AI only picks commands.** One command does one whole job.
4. **Users' data is plain files** in their own folder per app (`Documents/Alrai/<app>/`). Deleting one app's folder breaks nothing else.
5. **Only MIT, Apache-2.0, ISC or BSD building blocks.** Nothing copied from other apps. Keep their notices in `NOTICE.md`.
6. **Nothing personal.** No owner names, keys, accounts or private data in this repo.
7. Work lands on `daily`. `main` changes only on the owner's "ship".
