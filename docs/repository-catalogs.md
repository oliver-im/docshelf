# Repository catalogs

Keep a project's document list in `docshelf.json` at the top of its repository. Both apps combine these indexes with the registrations in the local shelf. You can clone the project at a different path on another device and keep the same web routes.

## Attach one repository

Use this option when the repository has unrelated neighbors. The local shelf stores one directory’s path and filesystem identity in `trustedRepositories`. DocShelf watches that directory’s `docshelf.json` and the documents it registers. It does not search siblings or nested directories for more indexes.

**Only approve a repository whose future changes you trust.** HTML can run scripts and contact remote services. A pull or branch switch can change the index and the files it lists.

1. Update both apps if they [share a shelf](unification.md#use-one-shelf). Keep the current shelf and workspace settings.
2. Clone the repository inside the workspace. Verify its top-level `docshelf.json` and the documents it lists.
3. In Web, open **+**, choose **Attach one repository**, enter the absolute repository directory and choose **Preview**. In Obsidian, use **Add…** and select `docshelf.json` by itself, or run **DocShelf: Attach one repository…** and select the repository directory.
4. Check the path and choose **Attach repository**. One approval covers both apps if they share the shelf. Repeat on each device.

Use a real directory and a regular index file. Approval and registration previews expire if the index changes, even when another file with identical contents replaces it. After approval, Git can atomically replace the index inside the same directory. A symbolic link or a different directory at the same path cannot inherit approval. To disconnect, remove its object from the local `trustedRepositories` array. After a move or a fresh clone, remove the old approval and attach the new location.

On macOS, new attachments use the volume UUID, directory inode and creation time when available. DocShelf uses the system stat and diskutil tools to identify the volume. Older approvals and filesystems without a volume UUID use the device number, which can change at restart. If DocShelf cannot verify an attachment, check the directory and its index, then choose **Attach one repository** again to renew that path. A preview alone leaves the approval unchanged. Update both apps before sharing a shelf with UUID approvals. Older versions cannot verify them.

## Optional automatic discovery under a dedicated parent

**Only choose a dedicated folder where you trust every current and future child.** HTML may run scripts and contact remote services. Anyone who can change a repository, including through a branch switch or a pull, can change its registrations. Even a child without a `.git` directory can supply an index. Keep untrusted downloads, forks and checkouts elsewhere.

1. Update both apps if they [share a shelf](unification.md#use-one-shelf). Keep the local shelf and existing workspace settings.
2. Choose a real directory inside the permitted workspace or shelf directory. For example, with `/workspace/trusted/example/docshelf.json`, choose `/workspace/trusted`. Do not select your home directory, its parents, or the repository itself.
3. In the loopback web app, open **+**, select **Trust all repositories in a dedicated folder**, enter the absolute parent path, and choose **Preview**. In Obsidian, use **DocShelf: Trust repository root…** and select the parent folder.
4. Review the path and choose **Trust folder**. When both apps use the same local shelf, one approval covers both. Otherwise configure each shelf separately.

The approval adds one local setting. You can also set it directly in `shelf.local.json` (or the existing legacy `artifacts.local.json`). Merge the setting into the existing object. Keep this file private and specific to this device.

```json
{
  "version": 1,
  "artifacts": [],
  "trustedRepositoryRoots": ["/workspace/trusted"]
}
```

Keep trusted parents and individual attachments separate. DocShelf rejects overlapping approvals. Remove a path from this list to stop discovery there. To disconnect one repository, move it out of the trusted parent. Neither action changes its index or sources. Finish outstanding edits first. Do not put approvals in a repository index, the tracked `shelf.json` template, or a shelf shared with untrusted writers.

## Create a repository index

Save this example as `docshelf.json` in the repository directory. The example keeps the report at a fixed route and discovers Markdown and HTML in `guides`. Omit the folder entry if you want only individual documents. To start empty, use `{"version":2,"artifacts":[],"directories":[]}`.

```json
{
  "version": 2,
  "artifacts": [
    {
      "project": "Example",
      "source": "docs/report.html",
      "route": "example/report.html",
      "title": "Report"
    }
  ],
  "directories": [
    {
      "id": "example-guides",
      "project": "Example",
      "source": "guides",
      "exclude": ["drafts"]
    }
  ]
}
```

- Resolve sources from the directory containing this index. Use forward slashes and visible paths inside the repository. Absolute paths, parent traversal, symbolic links, hidden paths and [ignored folders](folders.md#folder-tree) are excluded. A folder source of `.` selects the entire repository subject to the same exclusions.
- Use `.md`, `.markdown`, `.html` or `.htm` files, or an exact published Claude Artifact URL. Keep GitHub Markdown in browser imports or an Obsidian-only local shelf. Listed `assets` remain Obsidian-only and must stay beneath their document's directory.
- Keep each explicit `route` unique across the shelf, lowercase and ending in `.html`, even for Markdown. Each segment starts with a letter or digit and may also contain dots, underscores or hyphens. Keep folder IDs stable and distinctive across repositories. Generated routes depend on the folder ID and the path within that folder.
- Individual registrations override folder discovery within the same index. See [folder rules](folders.md) for `recursive`, exact exclusions and limits. The file-only version 1 format also works.

Review index changes just like other repository changes. Share the index through your usual Git workflow. DocShelf never runs Git, copies an index into another shelf, or commits your changes. Pins, read state, sorting, settings and recovery drafts stay local.

## Refresh and conflicts

The web watcher and running plugin check attached indexes and approved parents about every two seconds. They watch registered files and selected folders for content changes. After you clone, move, switch branches or run `git pull`, allow time for refresh and the web rebuild. Restart `npm run dev` after changing registrations. Static hosting has no discovery or write controls.

A missing repository drops out until it returns. A missing explicit document keeps its registration. Web skips the unavailable document and Obsidian lists it under unavailable documents. Inspect warnings for invalid indexes, paths, limits and conflicts. The local shelf takes precedence. A duplicate source appears once. If two repositories claim the same route or one route would be a directory for the other, DocShelf hides the conflicting routes in both repositories. This also applies to a second clone or Git worktree. Both indexes remain read-only through Add and Remove until you resolve the conflict. Keep only one copy attached or move the other copy outside approved parents. Other documents stay available.

Discovery checks at most 16 non-overlapping parents, 512 direct entries per parent and 64 indexes in total. A parent over the entry limit is skipped. Each index is limited to 2 MB and each repository document to 8 MB. The combined shelf supports 100 watched folders and 2,000 documents. Discovery skips hidden, ignored and symlinked children and never searches deeper for indexes.

## Add, create and remove

**Add** chooses the index by the selected path. Review the displayed destination before confirming a repository change. A project name groups documents and can span repositories. Adding outside approved repositories and parents uses the local shelf. Choose a new local label if the selected project exists only in a repository. Inside a trusted parent, create a valid child index first. DocShelf will not silently fall back to a local registration there. Existing device-only entries stay local.

Obsidian's **Create blank file…** checks ownership before exclusive creation. A file already covered by a watched folder follows that registration. If registration fails after creation, the empty file can remain on disk.

**Remove from shelf…** updates the owning index. It removes explicit entries and writes exact exclusions where needed to prevent rediscovery. Removing a folder or project never deletes originals. Only Obsidian can optionally move an individual local original to Trash. This is off by default. Open edits, pending recovery and changed files block Trash. A failed Trash action can leave the registration removed and the original in place.

Both apps reject a selection or removal that would require changing multiple indexes, including a shared project or overlapping folders. Use separate actions within each index or review the indexes manually. The apps lock and recheck the local shelf and destination before replacing the index. Retry a stale preview. Avoid concurrent Git changes during writes. External programs and the system Trash do not share DocShelf's locks.

## Migrate without changing links

Existing version 1 and 2 shelves work without migration. Discovery starts only after opt-in. Upgrade both apps before moving any entries. Older apps cannot display repository registrations.

1. Back up the local shelf and resolve pending drafts.
2. Copy only the intended registrations into the owning repository's index. Leave the local entries in place for comparison. Rewrite each local `source` relative to that index. Preserve the original `route`, `title`, `project`, optional fields, folder IDs and exclusions. Do not regenerate routes with **Remove** and **Add**.
3. Attach only the intended repository. Compare the sources, routes and metadata in both apps. During overlap the local entries win and duplicates produce warnings.
4. Delete only the verified migrated entries from the local JSON. Check that both apps show the expected routes and no conflicts. Keep the backup until verification succeeds.

Use `npm run links -- project/document.html --site <site> --vault <vault>` to check a route and its physical source. Web bookmarks follow the stable routes. Obsidian source links and some local preferences refer to physical paths. After moving a clone, copy new source links as needed. A draft for an old path does not automatically transfer to a different clone.
