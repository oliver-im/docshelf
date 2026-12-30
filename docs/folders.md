# Add files and folders

Use **Add…** to register files, folders, or a mixture. In Obsidian, the shelf’s top-level **+**, **DocShelf: Add…** command, or background right-click first asks for a project. Choose an existing project or type a name to create one, then choose files and folders. Right-clicking a project heading or document uses that project directly. On the local web app, use the existing **+** button or right-click Add; its form lets you set the project.

For [repository catalogs](repository-catalogs.md), the selected path determines the destination. Confirm the index before adding or creating documents. Removal updates the owning index and its exclusions. Both apps reject operations that require multiple indexes. The following rules apply within one index.

On macOS, the combined file/folder picker shows the destination project in its title. Select your files or folders and click **Add** in the picker; local shelf additions take effect immediately. Document titles are inferred. Cancelling either chooser leaves the shelf alone and does not create an empty project; selecting something already registered does not duplicate or move it. Other desktop platforms accept paths in a form followed by **Add**. The web app accepts one local path per line followed by **Preview → Add**. Enter absolute paths or paths relative to the local shelf. DocShelf saves each path relative to the index that owns it. An empty folder is still registered and watched. A missing shelf file is created locally; Add never changes the tracked empty template.

Local web additions require the loopback watcher (`npm run watch`). Obsidian sees them when it uses the same shelf and workspace. Static hosting continues to offer public-document imports in browser storage; it cannot register local paths. Restart a running watcher after updating the app code to enable the new endpoint.

Right-click a document and choose **Remove from shelf…**, then confirm with **Remove** or choose **Cancel**. This leaves originals untouched unless you explicitly choose Trash for an eligible individual file in Obsidian. A document from a watched folder is excluded by its exact path from every overlapping registered folder so it does not reappear. Other documents with the same filename stay on the shelf. The local web watcher supports the same action; browser imports can also be removed individually from that browser.

To remove a whole project, right-click its heading and choose **Remove from shelf…**. This removes the project’s watched folders and every document listed under it, including individually added files and remote documents; the confirmation shows how many of each. Originals stay untouched. Other projects’ watched folders exclude the removed folders and files by exact path, so they do not reappear there even when files are added later, and folders registered under other projects stay on the shelf even when they sit inside a removed folder. Both apps support this action; on the web it requires the local watcher.

To remove one folder, right-click its row in the [folder tree](#folder-tree) and choose **Remove from shelf…**. This removes the documents listed under that row, including individually added files, and any of the project’s own watched folders inside it; the confirmation shows how many. Every registered folder that contains it, in any project, excludes it by exact path, so files added to it later stay off the shelf too. Originals stay untouched, and folders registered under other projects inside it stay on the shelf. To restore it, add the folder again or delete its `./` entry from `exclude`. Both apps support this action; on the web it requires the local watcher. Update the Obsidian plugin together with the web app, because older plugin versions do not recognize files inside an excluded folder as removed when saving an open draft.

You can restore a removed local document by adding that file explicitly. Open unsaved Obsidian drafts are kept, with saving blocked until the source is registered again. Re-adding the same source path reconnects open Markdown drafts even if the shelf link changes. For HTML, keep and close the draft if the shelf link changes, then open the re-added report to recover the wording. Review recovered drafts before saving. External changes still require conflict resolution.

In Obsidian, right-click a project heading and choose **Reset to alphabetical** to reset the order of its folders and documents. **Reset project order** resets the order of project headings. Both actions leave shelf registrations unchanged.

## Keep several projects on a focused shelf

A project is a group of registrations, not a request to scan its repository. Use **Add…** to select useful files and document folders and choose a project name (on macOS, the native chooser opens first). Repeat with the same project name to combine files from different locations, or choose another name for the next project. For example, one shelf can hold `workspace/project-a/README.md`, `workspace/project-a/docs/guides`, and `workspace/project-b/reports` under two project headings without registering `workspace` or either repository root. Individual files do not bring in their siblings; watched folders bring in current and future Markdown and HTML descendants.

Prefer individual registrations when only a few documents are useful, and watch a folder when most of its documents belong on the shelf. For an existing broad registration, remove unwanted subfolders or documents with **Remove from shelf…**; exact exclusions keep them out of later discovery. To keep just the current useful documents, remove the broad folder registration, then add those files or narrower folders to the same project. Original files stay in place. Pins provide shortcuts to registered documents and do not change which documents the shelf includes.

## Recursive discovery

Folders include `.md`, `.markdown`, `.html`, and `.htm` documents recursively, including subfolders created later. Markdown front-matter scalar titles or headings outside code blocks and HTML page titles provide names, with filenames as a fallback. Existing individual registrations take precedence, preserving their title, route, project, description, and asset list. Originals stay in their projects.

## Folder tree

Both apps show a project’s folder documents as a tree that mirrors the disk. Each local document sits under the outermost watched folder of its own project that contains it, including individually added files inside that folder. Remote documents and files outside the project’s folders stay at the project root. Explicitly registered folders keep their own rows, named by their basename or by their registered source when names collide. An empty registered folder shows **No documents**, keeps its project heading visible, and remains watched until removed with **Remove from shelf…**. Empty subfolders without their own registration stay hidden. Folders come first, alphabetically, and an unregistered folder whose only content is one unregistered subfolder shares its row, as in `guides/v2`; rows never merge across a registration boundary. The tree only changes how the shelf is displayed: registrations, routes, and files stay the same, and documents cannot be moved between folders.

In Obsidian, folder rows collapse like project headings and remember their state with the workspace. Folder identities stay the same when documents appear or disappear or display labels change, preserving saved state and removal targets. Dragging or **Move up**/**Move down** reorders a document only among the documents in its own folder, and a folder row only among the folders beside it; folders stay above documents. Search results show each document’s folder path after its project. On the web, choosing a document opens any collapsed folders around it.

Hidden descendants and folders named `node_modules`, `dist`, `build`, `coverage`, `vendor`, `target`, `_build`, `site`, or `htmlcov` are skipped. Only local shelf registrations may select a hidden folder directly within the configured workspace. Descendant symlinks are skipped, avoiding cycles and traversal into unrelated trees. Every discovered source must remain inside the selected folder and the existing workspace boundary.

New documents appear automatically, edits update open views and search, and deleted documents leave the catalog. A rename is a removal followed by a new path; path-derived links can change. Generated routes stay stable when titles or contents change. Overlapping folders are deduplicated by canonical source, with the deepest canonical folder taking precedence and alphabetical folder IDs breaking ties. Adding a parent preserves existing child-folder links. Adding a more specific child can move existing documents and change their links; the web preview lists these moves and Obsidian reports their count. Explicit individual entries always win.

Removing a folder registration or source file keeps an open unsaved Obsidian draft and blocks saving it back. Web updates use the existing full build and browser revision checks, which run every three seconds in visible tabs. A catalog change reloads the page after a successful build; content changes refresh the affected document.

## Unread documents

Documents that arrive on the shelf are unread until you open them, like new mail: the name is bold with a dot, and each folder and project containing it shows a dot. This covers files that appear in watched folders and registrations made elsewhere, such as by an agent or in the other app. Everything already on the shelf the first time an app loads it, and anything you add with **Add…** in that app, starts as read. Your own edits never make a document unread; an agent's edit does when the agent [announces it](events.md). Read state follows the source file, so a changed link keeps it, while a renamed file arrives as a new, unread document.

To clear the unread dots for a folder or project, right-click its row and choose **Mark all as read**, above **Remove from shelf…**. This includes documents in collapsed subfolders and is disabled when the group has no unread documents. Documents that arrive later still start unread.

Read state stays on your device and is never written to the shelf file. The web app keeps it per browser. Obsidian vaults in the same local profile share read state for the same shelf. Opening a document in one app does not mark it read in the other. Browser imports are never unread.

## Shelf format

Version 1 shelves remain supported. Adding the first folder upgrades its owning index to version 2. Older apps that only support version 1 reject that format. Update both apps before adding folders to a shared shelf.

```json
{
  "version": 2,
  "directories": [
    {
      "id": "project-docs",
      "source": "../my-project/docs",
      "project": "My project",
      "recursive": true,
      "exclude": ["drafts", "reviews/archive"]
    }
  ],
  "artifacts": []
}
```

Folder IDs are unique lowercase letters, numbers, and hyphens. Keep IDs stable because generated routes use them. `recursive` defaults to `true`; set it to `false` for immediate files only. `exclude` contains relative file or folder paths: a single name matches at any depth, while a multi-part path matches from the selected root. Entries beginning with `./` match one exact file or folder path from that root, including everything inside that folder, and treat punctuation literally; the Remove actions create these entries. Wildcards and traversal are unsupported. Each folder supports up to 2,000 exclusions. To remove a folder, remove its entry from `directories`, or remove its whole project as described above; neither deletes source files.

Discovery is bounded to 100 registered folders, 2,000 documents, 20,000 examined entries per folder, and 32 levels of nesting. If a folder exceeds a scan or document limit, its discoveries are discarded with a warning while explicit entries and other folders remain usable. The folder stays registered and watched; choose a narrower folder or exclusions to restore it. Discovered documents over 8 MB are skipped with a warning. Unreadable subfolders warn with their path and do not stop healthy siblings. Missing folders, including broken symlinks, remain registered so they can recover when restored.

Folder registration adds documents, not an unrestricted asset directory. Local web HTML runs in opaque sandboxed frames; scripts can run but cannot access the shelf DOM, browser storage, or local action endpoints. The loopback watcher and Astro development server also send a sandbox Content-Security-Policy header on raw HTML, including direct document URLs. Static servers (including Astro preview) need equivalent response headers to isolate direct HTML URLs; an iframe attribute alone does not protect standalone pages. Generated, sanitized Markdown retains its existing viewer integration. HTML document links and theme updates use a limited message bridge. APIs requiring a normal origin, including local storage, are unavailable in isolated HTML. Obsidian retains its isolated webviews and each app’s asset policy. For Obsidian images or report assets, use an individual registration with an explicit `assets` list as an override. The web Add API requires loopback access, a same-origin request, and the current session token, with HTML sandboxing providing the origin boundary; it has no source-file write operation.
