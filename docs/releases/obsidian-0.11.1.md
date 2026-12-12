# DocShelf for Obsidian 0.11.1: desktop beta

This patch makes recovery safer when you edit wording in a local HTML report. DocShelf checks the current shelf when you open **Edit text** and again before saving. A report removed or excluded from the shelf cannot be edited through an old catalog.

- **Keep draft and close** preserves the latest wording for review. **Discard draft** explicitly clears it from pending recovery. Neither action changes the report.
- If recovery storage fails, ordinary navigation and tab close keep the live editor open. Use **Retry draft storage** or **Copy draft wording**. A crash or forced close can still lose wording typed since the last checkpoint.
- Recovered edits now match exact source spans and the original contents. Pending HTML drafts from 0.11.0 can still be copied, but they cannot be applied automatically. Use **Edit text** to copy their wording, then discard the draft and re-enter the wording on the intended passages.

DocShelf Web stays read-only. Shelf registrations, Markdown recovery, and the minimum Obsidian version are unchanged.

## Install or update

Requires desktop Obsidian **1.13.7 or newer**. Check for updates in Community plugins, or extract `docshelf-0.11.1.zip` and copy its `docshelf` folder into your vault's `.obsidian/plugins/` directory. Before a manual update, review pending edits and disable the plugin. Keep `data.json` and `recovery/` when replacing the install files, then re-enable DocShelf. `SHA256SUMS` covers the ZIP and standalone assets.
