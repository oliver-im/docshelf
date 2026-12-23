# DocShelf for Obsidian 0.13.0: desktop beta

- **Remove from shelf…** confirms registration removal. For ordinary local documents, optionally move the original to the system Trash. The checkbox is off by default. Changed originals, open edits, and pending recovery drafts prevent Trash; project, folder, and remote removal never deletes an original.
- **Create blank file…** creates a new Markdown or HTML file, registers it, and opens it. Existing files are never overwritten. Files created inside watched folders follow their existing project registration.
- Temporarily missing sources disappear from regular browse and search results and return automatically when restored. Expand a project's unavailable count to remove a stale registration without deleting any file.

DocShelf Web is unchanged.

## Install or update

Requires desktop Obsidian **1.13.7 or newer**. Use the Community plugins update when available. For an existing manual install, review pending edits and disable DocShelf, then extract `docshelf-0.13.0.zip` and replace `main.js`, `manifest.json`, and `styles.css` in your vault’s `.obsidian/plugins/docshelf/` directory. Keep `data.json` and `recovery/`, then re-enable DocShelf. For a fresh install, copy the extracted `docshelf` folder into `.obsidian/plugins/` and enable it. `SHA256SUMS` covers the ZIP and standalone assets.
