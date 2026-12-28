# Notes

Keep quick notes, meeting minutes, ideas and longer documents as Markdown. Notes never puts anything in memory or the Map. The command line and connector use the same local files and work without the hub.

## In Alrai

Open **Notes**, press Ctrl+N, write your note and press Ctrl+S. Leave the title blank to use the first line. Add tags below the text. Start typing to see tags you have used before.

The reading view shows headings, lists, tables, links, emphasis and code. Tick a checkbox to save that change. **Edit** opens the original text with the cursor at the end. If someone saved a newer version while you were writing, you can save your draft as a separate note.

Use **Active**, **Pinned**, **Archived** or **Trash** to choose a list. Pinned notes stay at the top of **Active**. Press Ctrl+F to search that list by title, text or tag. Use Ctrl+K anywhere in the hub to find active and archived notes. Use **All tags** to narrow the results or click a tag under a note’s title. **Undo** reverses the last change while the confirmation is visible. You can also restore a deleted note from **Trash** later. To remove the Markdown file permanently, choose **Delete forever** in Trash or run `alrai notes purge ID --yes`. This cannot be undone.

Chat can read notes on request. Changes proposed by chat or the connector appear under **Needs your OK**. Review the change and choose **Approve** or **Cancel**.

## Command line

With the workspace installed, run `alrai notes help` or `npm run alrai -- notes help` from the repository root. Add `--json` for structured results. Replace `ID` and `VERSION` with the values shown by the last command.

```sh
alrai notes add "Sponsor call" --text "Send a quote by Friday." --tag deals --tag meetings
alrai notes list --tag deals
alrai notes search "sponsor Friday"
alrai notes read ID --json
alrai notes append ID "Ask about the launch date." --version VERSION
alrai notes edit ID --title "Sponsor follow-up" --version VERSION
alrai notes tag ID urgent
alrai notes pin ID
alrai notes list --pinned
alrai notes archive ID
alrai notes list --archived
alrai notes delete ID --confirm
alrai notes list --trash
alrai notes restore ID
```

- List shows active notes by default. Search checks every word across titles, tags and text, including archived notes. Both show the newest notes first. Filters can be combined. Use `--trash` to list, search or read deleted notes.
- Append starts a new line. With edit, `--text` replaces **all** the text. Omit it to keep the body. Both commands need the latest version. After a conflict, read the note again and check the new text before retrying.
- Use `tag ID urgent --remove` to remove that tag, `pin ID --undo` to unpin or `archive ID --undo` to return a note to the active list. These changes, delete and restore also accept `--version`.

## Files and recovery

The folder is `Documents/Alrai/notes/` or `notes/` under `ALRAI_HOME`. Back up the folder while Alrai is closed.

- Each `.md` file holds a complete note. The filename without `.md` is its ID. A short suffix distinguishes matching titles. Editing the title keeps the ID. Renaming the file by hand changes it.
- New notes use UTF-8. Notes also reads UTF-16 with a byte order mark and Windows-1252 (ANSI). Reading never rewrites the file. Changes keep the original encoding unless it cannot represent the new text. Adding an emoji to an ANSI file, for example, saves it as UTF-8.
- The header holds the title, tags, UTC creation time, pinned and archived flags. The Markdown body starts after the second `---`. Save in any text editor. For tags you can use `["deals", "ideas"]`, `[deals, ideas]`, `deals, ideas`, a single tag or an empty line after `tags:`.
- List and search refresh on the next call. Files without a usable header use the filename and last modified date. A broken header or unreadable file shows a warning (`problem` in JSON). Use **Open file** to fix it in your editor. You can still move a damaged note to Trash and restore it without changing its contents.
- Delete moves the file into `.trash/`. Restore moves the same file back, including any archive or pin settings. If another file occupies the destination, both stay in place.
- `notes.sqlite` holds the search index and approval queue. If you delete it with Alrai closed, search reads the files directly and the next list rebuilds the index. **Pending requests are lost.** Saved notes, including deleted notes in the trash, stay intact.

## Claude Code or Codex

Register a local stdio MCP server named `notes` with command `node` and one argument, the absolute path to `plugins/notes/connector/index.ts`. Install [the skill](connector/SKILL.md) as `alrai-notes/SKILL.md` in your client's skills directory. If you set `ALRAI_HOME`, use the same value for both clients.

Reading works immediately. A proposed change needs your approval. If the client cannot show the approval form or it times out, run `alrai notes pending`, then `alrai notes approve REQUEST_ID` or `alrai notes cancel REQUEST_ID`. A repeated proposal keeps the same request ID while pending.

Approving a tag, pin or archive request changes just that setting on the latest note. Edit, append, delete and restore requests need the version you reviewed. If the note changed, cancel the request and ask again.
