# Content Studio

Save ideas, develop scripts and plan what to publish. Content Studio works locally without the hub, a model or a platform account. It never uploads or posts anything.

## In the hub

Open **Content Studio** from the rail. In **Ideas**, capture a topic with **New idea**. Select **Develop** to choose a format and platform, then write the script. In **Pipeline**, open a card to edit details, schedule a piece or record its published link. **Calendar** shows a week or month and can filter by platform.

On a piece, use **Current script** to preview a previous version. **Restore version** opens it for review. **Save as current** keeps a copy of the draft it replaces. To undo a mistaken posting, choose **Undo posted status** on the piece. **Trash** lets you restore deleted ideas and pieces.

Choose a day in **Calendar** to schedule a ready piece. A missed day shows **Overdue** until you change the schedule or record the post.

Use **Copy to another platform** on a piece or run `alrai content copy ID --platform Instagram`. The copy has its own script, no dates and no link. Work in scripting stays in scripting. Other copies start ready to schedule. Editing one script leaves the other alone.

If a script changed while you were writing, choose **See latest** to compare drafts. **Save mine as current** keeps the other draft in **Previous versions**. The dates there show when each draft was set aside.

You can also ask for a change in chat. Review the proposed change under **Needs your OK**. Approve saves it and Cancel leaves your content unchanged.

## From idea to post

Run `npm ci` at the repository root with Node 24 or later. Use the workspace `alrai` command or `npm run alrai -- content help`. Replace ID below with the ID from the idea. It stays the same as the idea becomes a piece. Add `--json` for structured output.

```sh
alrai content idea "3 mistakes new traders make" --tag trading
alrai content ideas --tag trading
alrai content develop ID --format short-video --platform tiktok
alrai content script-write ID --file draft.md
alrai content script ID
alrai content stage ID ready
alrai content schedule ID 2027-01-05 --platform youtube
alrai content calendar --week --day 2027-01-05
alrai content posted ID --link https://example.org/my-video
alrai content calendar --month --platform youtube
```

Choose `post`, `short-video`, `long-video` or `thread`. Developing an idea starts a blank script at the **scripting** stage. Use `alrai content pieces` to find work in progress or published pieces. Filter with `--stage` or `--platform`. You can add `--version NUMBER` to an idea or piece change to check the version shown in the list.

Use `alrai content edit ID --title "A better hook" --tag trading --version NUMBER` to correct an idea or piece. Include only the details you want to change. Use `--tag=` to clear the tag. A developed piece also accepts `--format` and `--platform`. Renaming a piece keeps the original script filename and its previous drafts.

Use `stage ID scripting` to return to drafting or `stage ID ready` when you finish. Either clears the planned day. Use `schedule` to set or change the day. The current platform stays unless you specify another.

After publishing, record the link with `posted ID --link https://example.org/my-video`. Add `--day YYYY-MM-DD` for an earlier local date. Otherwise the first posting date is the day you requested the change, even if approval comes later. Correct an existing entry with `posted ID --day 2027-01-05` or `posted ID --link https://example.org/corrected`. To undo a mistaken entry, use `stage ID ready` or `stage ID scripting`. This clears the posting date, link and planned day in Content Studio. The public post stays untouched.

The calendar starts on Monday for a week and on the first day for a month. Use `--day YYYY-MM-DD` to see the period containing that date. A posted piece appears once on its actual posting day. Its original planned day stays in the record.

## Files and recovery

The default folder is `Documents/Alrai/content/`. Set `ALRAI_HOME` to change the parent folder. Back up the entire content folder together.

- `content.sqlite` holds titles, tags, formats, platforms, stages, planned days, posted days and links, versions, trash and pending proposals.
- `scripts/<title>-<id>.md` holds each script in UTF-8. You can edit it in any text editor. Keep the filename and location. The ID lets two pieces share a title.
- `scripts/previous/<title>-<id>-v<number>.md` keeps the old draft before Content Studio replaces any non-empty script. The save message gives the exact path. To recover a draft, use that file as the input to `script-write` with the current script version.

For a first draft, give `script-write` a non-empty UTF-8 Markdown file. To **replace** a script, read it first with `alrai content script ID --json`. Pass the exact `version` from that response to `alrai content script-write ID --file draft.md --version SCRIPT_VERSION`. This checks the piece and the file contents, including edits from another editor. If either changed, reread the script and reconcile your draft before saving.

Use `alrai content delete ID --confirm` to move a piece or idea to the trash. The script stays on disk. List deleted items with `alrai content trash` and bring one back with `alrai content restore ID`. **Delete forever** in Trash or `alrai content purge ID --yes` permanently removes the item, its script and its previous drafts. Copies made for other platforms stay intact.

## Claude Code or Codex

Register a local stdio MCP server named `content` with command `node` and one argument, the absolute path to `plugins/content/connector/index.ts`. Install [the skill](connector/SKILL.md) as `alrai-content/SKILL.md` in your client's skills directory. Use the same `ALRAI_HOME` for each client.

The connector reads immediately and proposes changes for approval. It accepts script text and cannot import a local draft file. When the client supports forms, review and accept or decline there. Otherwise use **Needs your OK** in the hub or run `alrai content pending`, then `alrai content approve ID` or `alrai content cancel ID` with the request ID. Only the member can make this decision. Repeated proposals share a pending request. A stale request cannot replace a newer edit.
