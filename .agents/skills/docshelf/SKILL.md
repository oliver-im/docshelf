---
name: docshelf
description: Register finished documents or explicitly selected folders in DocShelf, preserving originals and returning links for the configured apps.
---

# DocShelf

## Find the shared shelf

Use `DOCSHELF_ROOT`, the current DocShelf repository, or an unambiguous sibling
checkout. Read its `AGENTS.md` and the registration instructions for the configured
app: `docs/usage.md` for DocShelf Web or `packages/obsidian/README.md` for Obsidian.
If no checkout is identifiable, ask where DocShelf is installed.

For DocShelf Web, use the checkout's ignored `shelf.local.json` (or existing
legacy `artifacts.local.json`). Create it from the empty `shelf.json` only when
neither local shelf exists. Never put private registrations in the tracked template.

For Obsidian, find the intended vault's
`.obsidian/plugins/docshelf/data.json`. `shelfPath` is absolute or relative to
that vault, defaulting to `shelf.local.json`. Respect an explicitly supplied
shelf path. Do not guess between multiple vaults or change a vault's settings
to make it use a different shelf. Both apps can point to the same file at the
web checkout root. Separate configured shelves are not automatically synchronized.

## Identify the owning index

Read `docs/repository-catalogs.md` and the configured local shelf first. The local shelf lists individual directory approvals in `trustedRepositories` and optional discovery parents in `trustedRepositoryRoots`. An individual approval covers one directory identity and its top-level index, never its siblings. Do not grant trust as part of ordinary registration. Never scan the user's home or infer permission from a checkout or project label. Every current and future direct child of an approved parent can supply an index. HTML may run scripts.

For an attached repository, use only its existing `docshelf.json`. For a path under an approved parent, use the direct child's existing `docshelf.json`. Keep the source relative to that index, use forward slashes and check both workspace and repository containment. Never use parent traversal, symlinks, hidden paths, absolute sources or GitHub URLs in a repository index. If the index is missing, invalid or ambiguous, report it. Do not create a local duplicate or attach a root as a fallback. Keep device-only registrations and approvals in the local shelf. Keep pins, read state, settings and recovery out of all repository indexes.

Check for existing canonical sources, routes and overlapping folders across the combined shelf. Preserve existing routes and folder IDs during migration. Use the shared registration helpers in `packages/local/shelf.mjs` for Add and Remove. For a new file or folder, call `prepareAddition({ shelfPath, roots, sources: [absolutePath], project })` with the local shelf and the canonical shelf directory and workspace as roots. Verify the returned `shelfFile` is the intended owner. Use `commitAddition(prepared)` for an immediate addition, or `addToShelf(options, prepared.revision)` after a delay. Pass the absolute source to the links command to obtain the assigned route. Never overwrite a generated route to match a naming convention. Stop on conflicts or changes spanning multiple indexes. Never commit or publish an index as part of registration.

## Register the document

For a folder request, read `docs/folders.md` in the checkout. Add a version 2 `directories` entry for the explicitly selected folder, preserving existing registrations and stable folder IDs. Discovery is recursive by default; honor requested exclusions. Do not enumerate the folder into individual entries. For a file already discovered through a registered folder, use its existing resolved route unless the user requests a metadata or asset override. Do not register its parent implicitly when the user asked only for that file. Both apps must support version 2 before using directories in a shared shelf.

Resolve the source from the explicit request or the finished document just
created. Ask if ambiguous. Register after authoring and verification; this skill
does not author or restyle source documents. The optional [HTML theme](references/theme.md)
is a separate authoring resource.

Preserve existing entries and update a matching source instead of duplicating it. Infer the project and title. Preserve the existing route when updating a document. A concise factual description is optional. Keep source paths relative to the owning index. For a shared local shelf, keep the local file at the web checkout root. Reread before writing if the shelf changed concurrently. Never edit the source, commit local registrations, or edit generated files.

Local `.md`, `.markdown`, `.html`, and `.htm` files and exact published Claude Artifact URLs work in both apps. Preserve each app's configured containment boundary; do not widen it to admit an unrelated file. The web root is controlled by `DOCSHELF_WORKSPACE`; Obsidian's saved `workspaceRoot` is relative to the shelf directory. Both default to the user's home directory. The checkout/shelf directory is also allowed. Resolve symlinks before checking containment.

For shared shelves, keep the web-compatible relative source and lowercase route
shape. Obsidian-only shelves also accept absolute paths and public GitHub Markdown
URLs. The web app imports GitHub Markdown into browser storage, not shelf JSON;
do not add a GitHub registration to a shared shelf. Read `docs/unification.md`
in the checkout before using host-specific features.
Obsidian's optional `assets` lists individual files beneath the source directory;
it does not make those neighboring files available to the web app.

A Claude Artifact must be an exact published `claude.ai/public/artifacts/<id>`
link. For the web app's embed, the owner must allow the installed DocShelf origin
in Claude's **Get embed code → Allowed domains**. Obsidian opens it at top level
and does not require that embed setting. Never download or modify the artifact.

## Verify and return links

For DocShelf Web, determine the actual installed site from configuration or a verified running server. Normal macOS setup uses `https://shelf.localhost/`. Direct mode uses `http://shelf.localhost:<port>/` (default 4321). Preserve any mount path. Before editing, probe its `/__docshelf/status` endpoint and record `instanceId` and `generation` if available. Let an existing watcher rebuild. Never start a second watcher or remove locks. Poll for up to 150 seconds for a newer terminal `ready` or `failed` generation, allowing a replacement instance. Check `warning` for skipped registrations even on a successful build. Report failures with useful bounded details. After ready, verify the route. Without a watcher, run `npm run check` and `npm run build:web`. Do not install a daemon.

For Obsidian, validate from the unified repository root:

```sh
npm run validate:shelf --workspace obsidian-docshelf -- /absolute/shelf.local.json --workspace /absolute/workspace --vault name-or-id
```

Use the configured workspace, and saved `vaultId` when present, otherwise the
vault name. Validation does not launch Obsidian or prove its viewer opened.

For a shared shelf, print both links with:

```sh
npm run links -- project/document.html --site https://shelf.localhost/ --vault name-or-id --lines 7-11
```

Omit `--lines` for the whole document and `--vault` when Obsidian is not configured.
Use the real site address; the command does not infer or start a server. For an
Obsidian-only shelf, use the validator's URLs. Add an ordered positive `lines`
range when requested. URI keys are `vault`, `source`, and `lines`; never `path`,
which Obsidian consumes before dispatch. Encode spaces as `%20`, not `+`.
Obsidian links name a physical source and vault. Regenerate them after moving a clone. Return local source references as `/absolute/file.md:7-11`. All line links are
positional; editing can move the passage. State which apps were actually verified.

## Announce later edits

After you edit a document that is already on the shelf, such as in response to the reader's feedback, run `node <checkout>/scripts/event.mjs updated /absolute/file.md --agent <your name>` so both apps show it unread. Add `--summary "<one line>"` when useful, and `--shelf` and `--workspace` for a shelf outside the checkout. Unregistered files are skipped, and a repeated announcement is harmless. See `docs/events.md` in the checkout, including the Claude Code hook that announces edits automatically.
