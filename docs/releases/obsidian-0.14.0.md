# DocShelf for Obsidian 0.14.0

Keep a project's registrations in a portable `docshelf.json`. Use **DocShelf: Attach one repository…** once per device. For automatic discovery of new clones, **DocShelf: Trust repository root…** approves all current and future direct children of a dedicated parent. The plugin refreshes after pulls. You run Git yourself.

Only trust a dedicated directory you control. HTML reports can run scripts. A child can provide an index even without Git. The approval, pins, read state, settings and drafts stay local.

**Add…**, **Create blank file…** and **Remove from shelf…** use the owning repository's index for repository documents. Check the destination before confirming. The plugin refuses changes that span multiple indexes. Removal keeps originals unless you explicitly choose Trash for an eligible individual file. Removing a registration blocks saving its draft.

Existing version 1 and 2 local shelves need no migration. To share selected entries across devices, preserve routes and folder IDs and change source paths to be relative to the repository. See [setup, migration, conflict handling and limits](https://github.com/oliver-im/docshelf/blob/0.14.0/docs/repository-catalogs.md). Update DocShelf Web separately to 0.3.0 or newer before migrating a shared shelf.

## Install or update

Requires desktop Obsidian **1.13.7 or newer**. Use Community plugins when the update is available. For manual installation, extract `docshelf-0.14.0.zip` and copy the `docshelf` folder to your vault's `.obsidian/plugins/`. For an update, review pending edits and disable DocShelf first. Replace only `main.js`, `manifest.json` and `styles.css`. Keep `data.json` and `recovery/`, then enable DocShelf. `SHA256SUMS` covers the ZIP and standalone assets. Windows and Linux remain unverified.
