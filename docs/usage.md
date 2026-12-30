# Using DocShelf Web

This guide covers DocShelf Web. For native Markdown editing, recovery,
and desktop document links, use the
[Obsidian plugin guide](https://github.com/oliver-im/docshelf/blob/main/packages/obsidian/README.md).
The apps can [share one shelf](https://github.com/oliver-im/docshelf/blob/main/docs/unification.md),
but browser imports stay in browser storage.

See the [README](https://github.com/oliver-im/docshelf/blob/main/README.md#get-started) for installation.

## Register local documents

Use the header’s **+** button or right-click the shelf, a project heading, or a document and choose **Add…**. Enter file or folder paths, optionally choose a project, preview the discovered documents, then add them. Folders are recursive and update automatically. Local registration requires the running loopback watcher; static sites support public-document imports only. See [adding files and folders](folders.md) for exclusions, version 2 shelves, and update behavior.

To share a project across devices, use **+ → Attach one repository** and select its directory. Only approve folders you trust. HTML may run scripts. For automatic discovery of new clones, approve a dedicated parent where you trust every current and future direct child. See [repository catalogs](repository-catalogs.md).

The web app reads local registrations from the ignored `shelf.local.json` in the
DocShelf checkout. On macOS, `npm run setup` creates a first shelf containing
the README. For a new foreground installation, copy `.github/pages-shelf.json`
to `shelf.local.json` to start with the same example, or copy the empty
`shelf.json` template. Keep an existing local shelf rather than replacing it.

Edit the `artifacts` array in `shelf.local.json`. Keep the README entry if you
want it, and add entries for files that already exist:

```json
{
  "project": "Example Project",
  "source": "../example-project/docs/overview.md",
  "route": "example-project/overview.html",
  "title": "Project overview",
  "description": "An overview of the example project."
}
```

- `source` is relative to the DocShelf checkout and must end in `.html`, `.htm`,
  `.md`, or `.markdown`.
- The source must resolve inside the workspace root: your home directory, unless `DOCSHELF_WORKSPACE` names another directory, absolute or relative to the checkout. Files inside the checkout itself are also allowed. Set that variable for every DocShelf command when using a custom workspace; `npm run setup` records it in the login service.
- `route` is a unique, lowercase path ending in `.html`, even for Markdown.
  Keep routes stable so bookmarks keep working.
- `project` labels the sidebar groups; documents from registered folders nest by subfolder, as described in [folder tree](folders.md#folder-tree). Rows show the source filename; Claude Artifacts show `title`, and Obsidian adds a distinct `title` after the filename.
- `description` is optional; it can be omitted or empty.

The web app creates generated snapshots and never edits original files. Links
between registered sources are rewritten only in generated output. It does not
crawl or serve unregistered neighboring files, including images. The tracked
`shelf.json` stays an empty template; personal registrations belong in
`shelf.local.json`.

The watcher rebuilds when registrations or source documents change. In
`npm run dev`, restart after shelf changes. Choose the document in the sidebar
or search for a word in its contents.

Obsidian can use the same shelf, but it can save local Markdown and explicit HTML wording edits to the originals. Its optional `assets` array does not publish neighboring files in the web app. Public GitHub shelf registrations and absolute source paths are Obsidian-only; keep them out of a shared shelf. See [shared setup and differences](https://github.com/oliver-im/docshelf/blob/main/docs/unification.md).

## Pinned documents and folders

Right-click a document, or open its actions menu, and choose **Pin document**. The **Pinned** section appears above the projects and shows each document's project and folder. The original row stays in its folder with a pin indicator. Choose **Unpin document** from either location to remove the shortcut. Pins follow the source when its title or shelf route changes; temporarily absent documents regain their shortcut when they return.

Right-click a folder, or focus its row and press **Shift+F10**, then choose **Pin folder**. Select its shortcut to reveal and focus the original folder, including collapsed ancestors. Empty registered folders can be pinned too. Folder pins survive single-folder row merging and splitting, and return after temporary absence. Choose **Unpin folder** from the original or shortcut to remove it.

Right-click a project heading, or focus it and press **Shift+F10**, then choose **Pin project**. Its shortcut opens and focuses the original project, including projects with only empty registered folders. Choose **Unpin project** from either location to remove it. Pins follow the exact project name and return after temporary absence; renaming a project creates a different identity. Project, folder, and document pins are independent.

Pins are saved per shelf in this browser. Other tabs at the same site update automatically. Web and Obsidian keep separate pins, and neither writes pins into source documents or the shared shelf file.

## Content and search

| Source | Stored content | Full-text search | Requirements |
| --- | --- | --- | --- |
| Registered local HTML or Markdown | Generated local snapshot; original stays in its project | Yes | File inside the workspace or checkout |
| Browser-imported GitHub Markdown | Source link in browser storage; fetched again on reload | No | Public HTTPS `.md` or `.markdown` file |
| Published Claude Artifact | Claude-hosted cross-origin embed | No | Exact published Artifact URL and DocShelf origin allowed by its owner |

Register only local HTML you trust. Its scripts run in an opaque sandbox in the viewer.
GitHub Markdown is sanitized, but its images and links can contact remote sites.
Keep the server's default loopback binding for a personal shelf. See the
[security policy](https://github.com/oliver-im/docshelf/blob/main/SECURITY.md).

## Browser imports

Use the plus button in the DocShelf header on either the local site or the
hosted GitHub Pages site. Paste a public GitHub Markdown file or published
Claude Artifact URL, optionally give it a name, and DocShelf remembers it in
that browser. Browser imports do not change a shelf file or make the imported
link available to other visitors.

For Markdown, DocShelf accepts only HTTPS `.md` and `.markdown` file URLs on
`github.com` and `raw.githubusercontent.com`. It fetches the public raw file
directly in the browser, omits raw HTML, sanitizes the result, and renders it
with the DocShelf Markdown theme. Relative images resolve from the raw file's
directory, while relative links from a GitHub file-view URL point back into the
same repository. General GitHub pages and arbitrary remote hosts are rejected.
Downloads are limited to 2 MB. Private repositories and authenticated requests
are not supported. GitHub URLs cannot be registered in the web shelf JSON;
that registration type is currently supported only by Obsidian.

Imported Markdown is fetched again after a page reload. It is not copied into
the built site, available offline, or included in full-text search. It retains
DocShelf's source-line selection and permalink behavior, while its repository
remains the source of truth.

### Published Claude Artifacts

Unlike browser-imported Markdown, a published Claude Artifact can also be
included for everyone who uses a built shelf by registering its public link in
the shelf JSON:

```json
{
  "project": "Claude Artifacts",
  "source": "https://claude.ai/public/artifacts/12345678-90ab-cdef-1234-567890abcdef",
  "route": "claude/system-explorer.html",
  "title": "System explorer",
  "description": "An interactive system explorer published from Claude."
}
```

DocShelf accepts only exact HTTPS links of the form
`claude.ai/public/artifacts/<id>` (the `/embed` form is accepted and normalized
too). It embeds Claude's dedicated cross-origin `/embed` page; a Claude chat,
home page, or other arbitrary URL is rejected. The Artifact owner must use
Claude's **Get embed code** settings to add the complete DocShelf origin—such
as `https://shelf.localhost` after normal macOS setup,
`http://shelf.localhost:4321` in direct mode, or `https://oliver-im.github.io`
for the hosted demo—to **Allowed domains**. See Claude's
[publishing and sharing instructions](https://support.claude.com/en/articles/9547008-publish-and-share-artifacts).

Claude remains the content host. These entries are therefore not copied into
DocShelf, included in full-text search, given Markdown source-line links, or
available offline. Unpublishing an Artifact or removing the DocShelf origin
from its allowed domains makes the embedded content unavailable.

## Using the viewer

Choose an artifact in the left sidebar or search results to load it inside
DocShelf. Search results for a section jump to that heading. For local artifacts,
use a modified click or the browser's link menu to open the standalone generated
page.

- `Command/Ctrl+B` toggles the artifact sidebar.

Each sidebar document has a **⋯** actions button, visible on hover or keyboard
focus and always visible on touch devices. Its menu offers **Open in new tab**
and **Copy link**; the selected document's copied link includes its current
section or line selection. GitHub and Claude documents also offer **View source**.
Normal browser right-click actions remain available.

Website links in registered documents open in a new tab by default. Explicit
HTML targets are preserved except for `_self`, which also opens a new tab for
website links. Heading links stay within the current document, and links to
other registered sources navigate the shelf.

When the loopback watcher is running on macOS, registered local files also offer
**Reveal in Finder**, which selects the original source file in its folder.
This action is unavailable on the hosted demo, in Astro dev/preview, on other
operating systems, or when the watcher is bound to a network interface. Use
Enter or Space to open the menu, arrow keys to move between actions, and Escape
to close it. Restart an already-running watcher after updating its server code.

Drag the divider beside the sidebar to change its width. When the divider has
keyboard focus, the arrow keys resize it in smaller steps. The width and
visibility preferences are stored in the browser.

The selected artifact is written to the page URL, so a viewer state can be
bookmarked. For a browser-imported document, that bookmark works in the same
browser because the source link is stored locally; the bookmark alone does not
transfer the import to someone else. The viewer keeps the current document
visible while a selected or updated artifact loads in a hidden frame, then
swaps frames after the new document is ready. While `npm run watch` is running,
local content revisions are checked when the window regains focus and every few
seconds while it remains visible.

Rendered Markdown also supports source-line links. Its gutter shows every source
line, including blank lines and lines omitted from the rendered document. Click
a number to select that exact source line, then Shift-click another number to
extend the range. Gutter positions and selection bands are distributed within
the rendered block; they identify source lines, which may differ from the
visible rows after paragraph wrapping. The range is written to the URL using the familiar
`#L14-L20` form. Use **Copy link** in the document's **⋯** menu in the sidebar
to share the exact artifact and range.

![Markdown source lines 7–11 selected in DocShelf Web, with the Copy link control visible](../public/docshelf-line-range.png)

## Markdown rendering

Registered Markdown artifacts support GitHub-flavored tables, task lists,
strikethrough, heading anchors, syntax-highlighted fenced code, and Mermaid
diagrams. Put Mermaid syntax in a fenced code block with the `mermaid` language
identifier, as on GitHub. DocShelf loads its bundled Mermaid runtime only for
Markdown documents that contain one of these blocks. YAML or TOML frontmatter
is removed from the rendered document; a valid `lang` frontmatter value sets
the HTML document language.

Both registered and browser-imported Markdown use an adapted Tokyo Night
reading theme with a centered, readable text column. Its light or dark appearance
follows DocShelf, including theme changes made while the document is open.
Paragraphs use normal Markdown wrapping: single source newlines flow as spaces,
while blank lines separate paragraphs. Two trailing spaces or a backslash
preserve an intentional line break. Code blocks retain their line breaks.
Browser imports support GitHub-flavored Markdown, heading anchors, and source-line
links, but do not run Mermaid or syntax-highlighting scripts. Existing HTML
artifacts retain their own styles.

Registered Markdown documents with three or more named, authored second-level
headings get an **On this page** outline, including nested third-level headings.
It sits beside the document when there is room and collapses into a sticky menu
on narrower screens. Wide tables scroll independently with a visible hint; focus
a scrolling table to move through its columns with the arrow keys.
Outline links update the viewer URL, so sections can be bookmarked and restored
with Back and Forward. Source-line numbers and permalink selections remain tied
to the original Markdown as the text reflows across these layouts.

Raw HTML inside Markdown is omitted. Use a registered HTML artifact when a
document needs custom markup or scripts. Browser-imported GitHub Markdown
resolves relative images through GitHub's raw file host. A registered local
Markdown artifact cannot load an unregistered neighboring image because
DocShelf does not serve surrounding project directories. Relative image paths
that point into DocShelf's own `public/` directory use the bundled asset, with
the deployment's URL prefix applied. This lets the README's screenshot work in
both a local shelf and the Pages demo.

Obsidian's per-document `assets` list does not change the web app's file-access boundary.
Links to unregistered neighboring Markdown or HTML are not published either;
register the destination or use its public URL.
