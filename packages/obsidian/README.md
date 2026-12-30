# DocShelf for Obsidian

Edit registered local Markdown in Obsidian's native editor, browse and edit static wording in HTML reports, search project documents, and copy source-line references. Files stay in their original project folders; DocShelf does not create mirrored vault notes.

[![Latest DocShelf for Obsidian release, including betas](https://img.shields.io/github/v/release/oliver-im/docshelf?include_prereleases&sort=semver&filter=%21v%2A&style=for-the-badge&label=Obsidian&labelColor=24283b&color=7045b3)](https://github.com/oliver-im/docshelf/releases) [![Download DocShelf for Obsidian ZIP](../../public/obsidian-download.svg)][obsidian-download]

## Install

Requires desktop Obsidian **1.13.7 or later**. Open the [community listing](https://community.obsidian.md/plugins/docshelf) for the installation link and current review scorecard. The full packaged runtime suite for this **desktop beta** passes on macOS with Obsidian 1.16.2. Earlier focused shared-read checks cover Obsidian 1.13.7. Windows and Linux are not yet verified.

**[Download DocShelf for Obsidian ZIP][obsidian-download]** · [Release notes][obsidian-release]

Packaged builds install without Node.js, Git, or DocShelf Web. For manual installation, extract the ZIP, copy its `docshelf` folder into `<vault>/.obsidian/plugins/`, and enable **DocShelf** in Community plugins.

To build the same package from the unified repository root (Node.js 24 or later):

```sh
npm ci
npm run package:obsidian
```

The ZIP is written to `packages/obsidian/dist/release/docshelf-X.Y.Z.zip`, using the plugin version. You can also copy `packages/obsidian/dist/docshelf/` directly into `<vault>/.obsidian/plugins/`.

Open **DocShelf: Open shelf** from the command palette, then use **+** or **DocShelf: Add…** to add files and folders. On macOS, select your files or folders in Finder first, click **Choose**, then accept the suggested project, choose an existing project, or type a new name. Adding from an existing project skips project selection. On other desktop platforms, choose a project and enter file or folder paths. DocShelf creates the local shelf file if needed. Select `docshelf.json` by itself to review attaching one repository rather than adding a document. Create blank files using the toolbar or commands; configure an existing shelf via **DocShelf: Configure shelf**. You can also use the [registration skill](../../.agents/skills/docshelf/SKILL.md) or [edit the shelf JSON](#register-documents). To use an existing shelf, open **DocShelf: Configure shelf** and enter its absolute path or a path relative to the vault. For a source-checkout example, use the absolute path to `packages/obsidian/examples/shelf.json`.

Under **Display**, **Readable line length** limits the text column's width.
It applies immediately and shares Obsidian's vault-wide preference, so it also
affects ordinary Markdown notes. It is also available in **Settings → DocShelf**.

An existing DocShelf Web `shelf.local.json` can be used in place: its
relative source paths continue to resolve against its containing directory.
The plugin does not start or change the web app's server.

Read status belongs to the shelf on this device. All updated DocShelf installations in the same Obsidian profile share it when configured with the same absolute shelf path, including windows open at the same time. Opening a document or choosing **Mark all as read** clears its dots in every vault using that shelf. New documents and [agent-announced updates](../../docs/events.md) still become unread. DocShelf Web keeps its own browser read status.

On the first load after upgrading, DocShelf merges the existing vault histories for that shelf. It checks pending announcements before merging, so an older vault's read flag cannot hide a newer unread update. Legacy records remain intact; later loads use the shared record. Update the plugin in each vault to use the shared status. The record and event-log position stay in Obsidian's local profile storage, outside the shelf and vault files, and do not sync to other devices.

## Update an existing plugin

Extract the new plugin ZIP, or update this checkout and run `npm ci` followed by `npm run package:obsidian`. Save or review pending Markdown edits, then disable DocShelf in the vault's Community plugins settings. Copy `main.js`, `manifest.json`, `styles.css`, `LICENSE`, and `THIRD_PARTY_NOTICES.txt` from the extracted `docshelf` folder (or `packages/obsidian/dist/docshelf/`) into the existing `<vault>/.obsidian/plugins/docshelf/` directory and re-enable the plugin.

Keep the installed `data.json` and `recovery/` directory; do not replace or delete the whole plugin directory. Your configured shelf and original documents stay in place. The packaging command only creates distribution files. The plugin and web app are updated separately; see the [shared-shelf guide](../../docs/unification.md#update-existing-installations). The standard three-file Obsidian installation also carries the full license notices inside `main.js`.

## Register documents

To follow a project across devices, select `docshelf.json` using **Add…** or choose **DocShelf: Attach one repository…** to select the folder, then approve only that repository’s index. To discover new clones automatically, use **DocShelf: Trust repository root…** for a dedicated parent. All current and future direct children of that parent can supply an index. Only trust folders you control. HTML may run scripts. The plugin watches these indexes and their registered documents. Review the destination before changing a repository. See [repository catalogs](../../docs/repository-catalogs.md) for setup, migration, conflicts and limits.

Use the shelf’s **+** button, **DocShelf: Add…**, or **Add…** from a right-click menu. On macOS, the top-level action opens Finder for files, folders, or a mixture, then lets you accept the suggested project, choose another existing project, or type a new name. Right-clicking a project heading or document uses that project directly and registers the selection after clicking **Add** in Finder. Repository changes require confirmation. Cancelling either chooser makes no changes. Other platforms accept paths in the Add form. Use the adjacent **Create blank file…** action (also in right-click menus and the command palette) to choose a project and save a new Markdown or HTML file, register it and open it. Existing files are never overwritten. File creation and Trash validate local paths and identities immediately before acting, but portable filesystem and OS Trash calls are not atomic against another process concurrently replacing the selected path. Use trusted local directories. Folders include supported documents recursively and update automatically. Existing individual registrations keep their titles and links. See [adding files and folders](../../docs/folders.md) for exclusions, limits, and version 2 shelves.

The default shelf is `shelf.local.json` in your vault. Create it using the
empty-state button or copy the empty `shelf.json` template. Edit registrations
with your editor or an agent. DocShelf watches the shelf and registered files.
Missing or unreadable sources and assets are reported without stopping other
documents from refreshing. Their registrations stay on the shelf so they can
recover when the files return. The shelf validation command requires files registered directly in the local shelf to be available. It reports repository problems in `warnings`.

```json
{
  "version": 1,
  "artifacts": [
    {
      "project": "Example project",
      "source": "../example-project/docs/review.md",
      "route": "example/review.html",
      "title": "Project review"
    },
    {
      "project": "Example project",
      "source": "../example-project/reports/status.html",
      "route": "example/status.html",
      "title": "Status report",
      "description": "An interactive project status report.",
      "assets": ["assets/chart.js", "assets/report.css", "assets/logo.svg"]
    }
  ]
}
```

- `source` is absolute or relative to the shelf JSON file. Supported local
  extensions are `.md`, `.markdown`, `.html`, and `.htm`.
- `route` is a stable, unique relative `.html` path, including for Markdown.
- `project` labels the sidebar group. Document rows show the source filename, followed by a muted `title` when it says more than the filename. Claude Artifacts, which have no filename, show `title` alone.
- Optional `description` adds searchable metadata. It may be omitted or empty.
  Search results use it as an excerpt when document contents are unavailable.
- Optional `assets` lists individual files relative to the source document's
  directory. Only these assets are served. Nested paths are allowed; `..`,
  hidden paths, wildcards, and directory registration are not.
  Supported extensions are `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.avif`,
  `.svg`, `.ico`, `.css`, `.js`, `.mjs`, `.json`, `.csv`, `.txt`, `.woff`,
  `.woff2`, `.ttf`, and `.otf`.
- Sources and assets must resolve inside **Workspace root** or the shelf file's directory. The default workspace is your home folder, so you can add documents from anywhere in it. To keep the shelf to certain projects, set a narrower folder, using an absolute path or one relative to the shelf directory. Symlinks are checked on reads, and a refused path is named with the allowed folders.
- Local documents are limited to 8 MB, individual assets to 16 MB, and shelf
  JSON to 2 MB. A shelf supports 2,000 documents and 500 assets per document.

Relative links between registered documents open in DocShelf. Images in local
Markdown use the same explicit `assets` list. A sibling image or stylesheet
is not exposed merely because a registered document refers to it.
Registered image changes and asset-list updates refresh open Markdown embeds,
including when the editor has unsaved text. The refresh preserves that buffer
and its undo history.

For a shelf shared with the web app, use relative sources and lowercase
`.html` routes, and keep GitHub URLs out of the shelf JSON. The web app ignores
`assets` and keeps GitHub imports in browser storage. See
[shared setup and differences](../../docs/unification.md).

## Source-line links

In native Live Preview, edit the text normally or click a number in the left
gutter to select a source reference. Shift-click another number to extend the
range. This highlights the passage without moving the text cursor or changing
the document. **DocShelf: Copy document link** and the header's link icon copy
that range. You can also select text in the editor. With neither kind of
selection, the link opens the whole document:

```text
obsidian://docshelf?vault=My%20vault&source=%2Fprojects%2Fexample%2Freview.md&lines=7-11
```

**DocShelf: Copy source reference** produces `/projects/example/review.md:7-11`
for an agent. The quote icon in the document header does the same thing.
Links open only registered sources. They use `source`, because Obsidian
intercepts `path` before dispatching to plugin handlers.
Spaces must be encoded as `%20`, not `+`, because Obsidian uses percent decoding
instead of form-query decoding.

By default links identify the vault by name. If multiple vaults share a name,
copy the intended vault's ID from the vault switcher and put it in **Vault ID
for links**. The plugin must be enabled in the destination vault.

Local Markdown range links open the native editor with the requested lines
selected. GitHub Markdown retains the read-only viewer with individual line
controls; HTML range links open its read-only Source view. These are positional
links; later edits may move the passage. Out-of-bounds ranges are reported.

Select text in a local HTML report to reference its source. DocShelf highlights the blocks the selection spans, such as paragraphs, list items, headings, or table cells, with a faint tint and a bar along their left edge, and the footer shows their source lines with **Clear selection**. A copy button beside the first highlighted line copies the source reference and leaves the selection in place. A double- or triple-click that slips into the space below a block stops at that block instead of selecting the next one. The header's quote and link icons then copy that range, and switching to Source view selects the same lines. Right-click a block, or inside the selection, for the same **Copy DocShelf link**, **Copy source reference**, and **Reveal source** menu as Markdown, with **Copy** first when text is selected. This menu always uses Obsidian's own style, even with native menus on. Content that report scripts create falls back to the nearest element written in the file. This works with report scripts disabled, but not for published Claude Artifacts, which DocShelf does not serve.

Use **Edit text** in a registered local HTML tab to open a static copy-edit view. Click outlined wording in a heading, paragraph, or caption, or focus it and press **Enter**. Wording before, inside, and after common inline formatting and links has separate fields. **Save** updates those text ranges in the original UTF-8 HTML file without changing the surrounding markup or link URLs. **Keep draft and close** saves a private recovery copy, and **Discard draft** closes the editor without keeping the draft pending. Neither action changes the original. Reading view still runs the original report under its existing settings. The edit preview does not run report scripts or load external styles or images, so it may look different.

Only static wording with an exact source range is editable. Inline code stays visible but read-only. Navigation, forms, scripts, charts, generated sections, and remote documents are not editable here. If a generator produces the file, edit the generator’s source to keep the change after a rebuild. DocShelf checks the current shelf before opening the editor or saving. If the original changed, it keeps the draft and does not overwrite the detected change. Reopen **Edit text** to review a matched draft. Drafts from 0.11.0 and drafts that no longer match the source are copy-only. To start fresh, copy any wording you want to keep, then choose **Discard draft**. Drafts and previous versions live in the plugin’s private recovery folder, not the shelf or source project.

If draft storage fails, DocShelf blocks ordinary navigation and tab close while the latest text is still in the editor. Use **Retry draft storage** or **Copy draft wording**. A forced close or crash can still lose text entered after the last checkpoint. DocShelf Web does not edit originals.

In an HTML report, the code icon in the document header switches to Source view and the book icon returns to the report. Read-only views show a compact footer only while lines are selected, report scripts are disabled, or a document cannot load.

Rendered tables show their actual source range, such as
**17–20**, in the gutter. Clicking it references that whole block. Wrapped text
keeps its original source-line number. Source mode exposes individual table rows
and frontmatter lines. Click the same number or block again to clear it when
it is the entire selection; clicking within a larger selection selects just
that line or block. Shift-click continues extending the range. You can also use
**Clear selection** or **Escape**. Gutter buttons support Space/Enter and arrow-key
navigation, with Shift-arrow extending the range. References track source
positions as you edit and are saved with the pane's workspace state.

Selected source ranges form one continuous highlight, including rendered blocks and intervening whitespace. Right-click inside it or on any line number for the same menu: **Copy DocShelf link**, **Copy source reference**, and **Reveal source**. Copy actions use the highlighted range when clicked inside it, or the clicked line/block otherwise. The highlight and editing cursor stay in place. **Reveal source** shows the original file in your system file manager. Left-click text to resume editing normally.

## Edit local Markdown

Click a local Markdown document in the shelf and start typing. This uses
Obsidian's actual `MarkdownView`, including Live Preview, source mode, reading
mode, formatting commands, undo/redo, and native editor extensions. Changes
autosave to the registered original file; **Cmd/Ctrl+S** also saves. A compact
footer appears while saving, when source lines are selected, or when a problem
needs attention. Otherwise it is hidden and reserves no space.
Existing local Markdown reader tabs migrate when restored.
The source-line gutter works in both Live Preview and source mode. Use the
pane's **…** menu to toggle **Reading view**, or **Source mode** while editing.
Turn Source mode off to return to Live Preview. These changes preserve the
external document and its draft; no vault note is created. The toolbar keeps
**Reveal source**, **Copy source reference**, and **Copy DocShelf link** visible.
The gear beside **…** opens **Configure DocShelf**, including the readable line
length preference.

Clean editors refresh after external file changes. If a file changes while you
have unsaved edits, DocShelf keeps your buffer and stops saving. **Review
changes** compares the current file and your edits. You can merge in that dialog,
choose **Save edited version**, or choose **Use disk version**. Saving checks the
file again, so an external change made while the dialog is open also conflicts.
Missing files and removed registrations cannot be recreated by autosave.
When the same registered source becomes available again with unchanged contents,
autosave resumes. Recovered drafts still require review before saving.

After **Remove from shelf…**, add the same file again to reconnect its open drafts. Drafts follow the source path even if re-adding changes the shelf route. Reopening the document can also recover a closed draft; recovery review and external-change checks still apply. See [adding and removing documents](../../docs/folders.md).

Before saving, DocShelf keeps the original snapshot and edited text under
`.obsidian/plugins/docshelf/recovery/`. Each editor pane has its own JSON metadata
record referring to a baseline file and a draft text file. The baseline is reused
until it changes; superseded checkpoint files are removed only after their
replacement is persisted. Older, self-contained JSON records still load.
While typing, recovery is checkpointed at most once every 150 ms, and immediately
before saving or closing the pane. A crash can lose typing since the latest
checkpoint; source writes always wait for recovery to be persisted.
Pending edits are recovered when the document reopens, including plugin reloads;
review is required before writing a recovered draft. A successful save retains
the preceding snapshot and edited text until the next edit in that pane. Choosing
the disk version archives the old draft. **DocShelf: Reveal Markdown recovery
files** opens their location. These records contain document contents and remain
on disk until you remove them; they are not part of shelf registrations.

Writes preserve the file's inode, permissions, UTF-8 BOM, and LF/CRLF convention.
Invalid UTF-8 and documents over 8 MB are rejected. Conflict checks and recovery
reduce data-loss risk, but separate editors do not share a filesystem lock;
exactly simultaneous writes are not guaranteed to be conflict-free.

External refreshes do not become local undo steps. Earlier local undo history is
mapped through the update; history overlapping externally replaced text may no
longer be undoable. This prevents Undo from silently restoring an older file over
an agent's changes.

The editor has no vault `TFile`: native text editing works, but features and
plugins that require a vault file (backlinks, graph,
vault file operations, Obsidian Sync) are not enabled for external documents.
Relative document links still require registration; image embeds still use the
explicit asset list. Remote sources remain read-only. Local HTML uses its separate **Edit text** view.

## Search and remote sources

The sidebar and **DocShelf: Search documents** search titles, filenames, project names, descriptions, and local Markdown/HTML contents. Script and style contents are excluded. Search indexing uses at most 16,777,216 extracted text characters per refresh and 200,000 extracted characters per document. Raw HTML, scripts, styles, and embedded data do not consume the text budget. The search cache retains bounded extracted text and file revisions rather than full sources; editor and server reads still use the original files. Documents whose bounded text does not fit the remaining total budget keep metadata search, while later smaller documents can still fit. When a search is active, a muted **Limited text search** note appears beside the sidebar result count or in the search dialog if any document text is omitted, shortened, or unavailable. Hover over the note for the limits and affected counts. The note takes no space while browsing and stays separate from source or shelf errors.

With no search query, documents are grouped by their registered project label and shown as compact rows with a file-type icon and title. Documents from watched folders nest under folder rows that mirror the disk. Empty registered folders remain visible with a **No documents** label and can be removed through the same menu; see [folder tree](../../docs/folders.md#folder-tree). Long titles are truncated; hover over a row to see its full title and source type. Descriptions stay hidden while browsing. Search results include short content excerpts. Click a project heading or folder row to collapse or expand it, or drag a project heading to reorder projects. Drag a document row to reorder it within its project folder, or a folder row among the folders beside it. Right-click a heading, folder, or document (or press **Shift+F10** while it is focused) for **Move up** and **Move down**. Project heading menus offer **Reset to alphabetical** for the folders and documents inside that project and **Reset project order** for the headings themselves. Project, folder, and document menus include **Remove from shelf…** with confirmation; a local document can optionally move its original to the system Trash. The checkbox is off by default, and an externally changed original, open unsaved editor, regular Obsidian Markdown tab, or pending recovery draft blocks moving it to Trash; folder, project and remote document removal is registration-only. Removing a project removes its watched folders and all of its documents from the shelf, and removing a folder keeps files added to it later off the shelf too. Obsidian saves orders and collapse state with the workspace; new projects and documents follow their saved lists alphabetically. Document orders use stable registration routes, so renaming a title preserves its position. Reordering does not change registrations or source files, and documents cannot be dragged between projects or folders. Search shows matches across all projects, including collapsed ones, ordered by relevance with dragging disabled. Local file changes refresh automatically. Missing local documents disappear from the regular document list and search without deleting their registration, and reappear when restored. Expand the muted unavailable count under a project to remove a stale registration. Open unsaved drafts remain protected; permission and other genuine failures are still reported. For a manual refresh or setup, use **DocShelf: Reload shelf and documents** or **DocShelf: Configure shelf** in Obsidian's command palette.

Open the sort icon beside the search field. Choose **Alphabetical** to browse by displayed name or **Last modified** to show the newest local files first, each within its existing project or folder. Files with the same modification time, and files with unknown times such as remote sources, use alphabetical order. Unknown times appear last. Projects, folders, pinned shortcuts, and search relevance keep their existing order. Return to **Manual** to restore the saved order and enable reordering again. Obsidian saves the sort choice with the workspace, not in the shared shelf.

The `source` field also accepts:

- Public GitHub Markdown file URLs, including
  `https://github.com/owner/repo/blob/main/README.md` and the corresponding
  `raw.githubusercontent.com` URL. Content downloads when opened, is cached in
  memory, and then enters search. **Reload** refreshes the download. Downloads
  enforce a streaming 2 MB limit; raw HTML is omitted and rendering sanitized.
- Exact published Claude Artifact URLs such as
  `https://claude.ai/public/artifacts/<uuid>`. These open as remote pages in a
  separate webview. Their content is not downloaded or included in full-text
  search; only the registered metadata is searchable.

There is no arbitrary remote HTML import. Remote views depend on the service
being reachable and allowing the public page to load.

## File access and network disclosure

DocShelf reads explicitly registered files outside the vault so project-owned documents can stay in their original folders. Native Markdown editing and explicit HTML wording edits write to the registered original file after recovery and conflict checks. The HTML reading and Source views, remote sources, and assets are read-only. The plugin also writes settings, private recovery records and the local shelf. Confirmed repository registrations change the owning `docshelf.json`. **Create blank file…** creates a new original. Optional Trash moves an eligible original after removing its registration.

Interactive HTML runs in a separate, nonpersistent Electron webview session
with Node disabled, context isolation, sandboxing, and web security. It loads
through a plugin-owned server bound to `127.0.0.1` on an OS-assigned port. The
server has document-specific URL tokens, strict Host checks, CSP, bounded
reads, and an explicit file allowlist. A report's token grants access only to
that report and its listed assets. Cross-document navigation links cannot be
used to read the destination's contents. It provides no write API and closes on
plugin unload. Report code receives no privileged plugin bridge. This avoids
using `file://` or Obsidian's `app://` resource origin for reports.

Local reports stay in their viewer when following external HTTP(S) links; those links open in the system browser. Citation links from HTML reports to registered documents open in the same DocShelf tab and use Obsidian's Back and Forward buttons. Same-report anchors remain in the page. Popups are disabled. Unrelated shelf errors do not reset a report's interactive state. Reloading the same report preserves its viewer session, including localStorage. Opening a different report or reassigning its route to a different source starts a fresh session, so reports do not inherit each other's browser storage. These sessions are not persisted across application restarts.

Back and Forward restore the document and its saved view state. Registered HTML links retain query parameters, such as an observation date, through reloads and Back/Forward; following a different query on the same report creates a history entry. Returning to an HTML report loads it again; transient script state and manual scroll position are not restored. Native Markdown uses Obsidian's cursor and scroll restoration. A Markdown conflict can leave its tab after its exact pending draft is verified in recovery storage. Returning restores that draft and requires review before saving. If recovery storage fails, navigation stops and the unsaved text stays in the editor; Obsidian may already have advanced its history position.

Registered HTML can run its own scripts and load HTTPS resources or contact
remote services named by the report. Disable **Run HTML scripts** to view it
without script execution; remote images and styles can still load. Markdown
images may also use HTTPS. Public GitHub imports contact
`raw.githubusercontent.com`; Claude views contact `claude.ai` and resources
loaded by that page. DocShelf adds no telemetry or account requirement.

External documents are not indexed by core Obsidian search, backlinks, or graph,
and do not join Obsidian Sync. This plugin is desktop-only. Mirroring and mobile
support are outside this version's scope. Local Markdown uses Obsidian's native
rendering; the read-only GitHub viewer displays Mermaid fences as code.

## Pinned documents and folders

Right-click a document, or focus its row and press **Shift+F10**, then choose **Pin document**. The **Pinned** section above the projects shows a shortcut with its project and folder. The document stays in its original folder with a pin indicator. Choose **Unpin document** from either row to remove the shortcut. Pins survive restarts and title or route changes, and temporarily absent documents regain their shortcut when they return. Pins are stored per shelf in this device's Obsidian profile, shared between vault windows using that shelf, and separate from web pins.

Right-click a folder, or focus its row and press **Shift+F10**, then choose **Pin folder**. Select its shortcut to reveal and focus the original folder, including collapsed ancestors. Empty registered folders can be pinned too. Folder pins survive single-folder row merging and splitting, and return after temporary absence. Choose **Unpin folder** from the original or shortcut to remove it.

Right-click a project, or focus its heading and press **Shift+F10**, then choose **Pin project**. Its shortcut opens and focuses that project. Projects with only empty registered folders can be pinned too. Choose **Unpin project** from either location to remove it. Project pins follow the exact project name and return after temporary absence; renaming a project creates a different identity. Project, folder, and document pins are independent and never pin or unpin one another.

![Pinned document above the projects, with a pin indicator on its original row](../../docs/images/document-pins.png)

## Develop and verify

Install with `npm ci` at the repository root using Node 24 or later. The commands
below run from `packages/obsidian/`; from the root, add `--workspace obsidian-docshelf`.

```sh
npm test
npm run check
npm run build
npm run test:obsidian
```

The runtime test starts a separate Obsidian process with a disposable home directory, profile, vault, external fixtures, and a mock keychain, so it neither replaces a running Obsidian's command-line socket nor uses your keychain. It covers UI interactions, copied links, actual Obsidian URI dispatch, live refresh, HTML isolation, script-free mode, and unload cleanup. Screenshots and results are written under ignored `.local/runtime/`. It does not install into your existing vault. On another installation, set `OBSIDIAN_EXECUTABLE` and `OBSIDIAN_BUNDLE_DIRECTORY`; the runner currently defaults to macOS paths. It refuses to run on Windows, or on Linux with `XDG_RUNTIME_DIR` set, where Obsidian's command-line socket cannot be moved. `DOCSHELF_KEEP_TEST_PROFILE=1` keeps the disposable profile and fixtures after the run. Build first: the runtime runner copies the existing `main.js` into its test vault.

For a packaged release, run `npm run package:obsidian` at the repository root, then `npm run test:package --workspace obsidian-docshelf` and `npm run test:obsidian:package --workspace obsidian-docshelf`. The first verifies archive contents, release assets, embedded licenses, and checksums. The second installs the ZIP in a disposable vault and exercises plugin-file replacement with existing settings and a pending recovery draft. See the [release guide](../../docs/releasing.md#package-the-obsidian-plugin).

`npm run dev` rebuilds the plugin bundle when source code changes. Reload the
plugin in Obsidian to pick up a new bundle. `npm run validate:shelf --
/absolute/path/to/shelf.local.json --workspace /absolute/workspace` validates a
shelf without launching Obsidian.

From the repository root, run `npm run test:all`, `npm run check:all`, and
`npm run build:all` before handing off changes. These include the web app, shared
helpers, and plugin; they do not run the actual Obsidian runtime suite.

The shared registration skill lives at the repository root in
[`.agents/skills/docshelf/`](../../.agents/skills/docshelf/SKILL.md). It can return
web app and Obsidian links from the same shelf; see [shared setup and differences](../../docs/unification.md).

### Try a change in your vault

Write your vault's path to `packages/obsidian/.local/dev-vault`, which Git ignores, or set `DOCSHELF_DEV_VAULT`. Then run `npm run install:local`. It rebuilds, replaces `main.js`, `manifest.json`, and `styles.css` in that vault's existing DocShelf installation, and reloads the plugin in the running Obsidian through its command line interface (**Settings → General → Advanced → Command line interface**). Settings and recovery drafts stay in place. It refuses a vault without DocShelf installed, and it skips the reload unless Obsidian already has the vault open, because the command line interface would open it.

The installer stages the new build and backups before replacing any installed file. A failed replacement restores files already replaced; if restoration also fails, the error names the directory holding the original files for manual recovery. The three-file update is not atomic across a process crash.

## License

MIT. URL and line-range helpers are shared with the web app through `@docshelf/core`. Each build embeds the plugin's MIT license and the full license and notice texts of bundled dependencies in `main.js`. Packaging also includes separate `LICENSE` and `THIRD_PARTY_NOTICES.txt` files. These notices accompany both the ZIP and the standard three-file Obsidian installation.
See the repository [security policy](../../SECURITY.md) and
[plugin architecture](docs/architecture.md) for the file-access boundaries.

[obsidian-download]: https://github.com/oliver-im/docshelf/releases/download/0.14.3/docshelf-0.14.3.zip
[obsidian-release]: https://github.com/oliver-im/docshelf/releases/tag/0.14.3
