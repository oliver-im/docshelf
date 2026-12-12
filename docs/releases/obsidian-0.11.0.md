# DocShelf for Obsidian 0.11.0: desktop beta

**Edit wording without opening HTML source.** Open a registered local HTML report in DocShelf and choose **Edit text**. Click an outlined heading, paragraph, or caption, type the replacement, and save. DocShelf changes only the targeted text in the original file, then returns to the report in the same tab. Cancel leaves the original unchanged.

- The edit preview is static and works on eligible plain-text spans in UTF-8 HTML. Scripts, external styles and images are not loaded in edit mode. Rich markup, scripted text, charts and remote reports are not editable. Edit the upstream template if a generator will replace the report.
- DocShelf checks that the original hasn't changed before writing. Conflicting drafts stay available to review or copy rather than overwriting a newer file.
- The browser-based DocShelf shelf remains read-only. Existing shelves, routes, settings, pins and Markdown recovery records are unchanged.

## Install or update

Requires desktop Obsidian **1.13.7 or newer**. Check for updates in Community plugins, or extract `docshelf-0.11.0.zip` and copy its `docshelf` folder into your vault's `.obsidian/plugins/` directory. For a manual update, review any pending edits and disable the plugin before replacing its install files. Keep `data.json` and `recovery/`, then re-enable DocShelf. `SHA256SUMS` covers the ZIP and standalone assets.
