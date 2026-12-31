# DocShelf

Review coding-agent reports, design docs, and specs across your repos without moving the originals. DocShelf brings your Markdown, HTML, and published Claude Artifacts into one shelf, with links to exact lines in Markdown.

**[Try the live demo](https://oliver-im.github.io/docshelf/)** · **[Install for Obsidian](#install-the-obsidian-plugin)**

[![Latest DocShelf for Obsidian release, including betas](https://img.shields.io/github/v/release/oliver-im/docshelf?include_prereleases&sort=semver&filter=%21v%2A&style=for-the-badge&label=Obsidian&labelColor=24283b&color=7045b3)](https://github.com/oliver-im/docshelf/releases) [![Download DocShelf for Obsidian ZIP](public/obsidian-download.svg)][obsidian-download]

https://github.com/user-attachments/assets/c36997fb-03c5-4080-876f-6658b897e660

## Key features

- **A shelf across projects.** Add files or folders where they live, and view their Markdown and HTML in Obsidian or in the browser. Folders are discovered recursively and update automatically.
- **Repository catalogs.** [Attach one repository](docs/repository-catalogs.md) on each device or approve a dedicated parent for automatic discovery of new clones. Projects keep their registrations in `docshelf.json`. Both apps refresh after you pull changes. Only trust projects you control. HTML may run scripts.
- **Pins and sorting.** In Obsidian, pin documents, folders, and projects for quick access. Sort documents within their groups by **Manual**, **Alphabetical**, or **Last modified**.
- **Read and unread status.** Obsidian vaults using the same shelf in one local profile share read status. Use **Mark all as read** on a folder or project to clear its unread indicators at once. The browser keeps its own read status.
- **Exact-line links and source references.** Select Markdown source lines and copy a permalink in either app. In Obsidian, select text in a local HTML report to copy a reference to the corresponding source lines.
- **Edit in place with Obsidian.** Edit registered Markdown in the native editor or revise wording in local HTML reports, including link labels and emphasized text. Changes save to the originals; nothing moves into your vault.

## Why DocShelf?

Project notes, design documents, and agent-generated reports belong beside the work they describe. But as they spread across repositories, finding and reading them becomes a chore. DocShelf brings the documents you choose into one shelf, while also providing a way to select the lines, similar to GitHub permalink, to easily discuss the exact content with the agent.

## Choose your app

Use either app independently, or [point both at the same shelf](https://github.com/oliver-im/docshelf/blob/main/docs/unification.md#use-one-shelf).

### DocShelf Web

Read Markdown, search across your local documents, and link to exact source lines. Runs as a local web app, without opening Obsidian. The web app never edits your originals.

![DocShelf Web at shelf.localhost, displaying Markdown with selected source lines](public/docshelf-web-markdown.jpg)

### DocShelf for Obsidian

Bring project documents into Obsidian without copying them into your vault. Edit local Markdown in the native editor or open a local HTML report in **Edit text** mode. Both save changes to the original file, check for conflicts, and protect unsaved work with recovery drafts.

![DocShelf for Obsidian showing the project shelf and lines 11–13 selected in a Markdown PR review](public/docshelf-obsidian.png)

## Browse HTML in either app

Open HTML reports alongside your Markdown notes. Reports keep their own layout, styling, and interactive elements in both apps. In Obsidian, **Edit text** can revise plain wording or wording inside and around inline formatting and links without changing the surrounding markup or link destinations. Scripts and generated content are not editable.

![The same HTML report displayed side by side in DocShelf Web (left) and DocShelf for Obsidian (right)](public/docshelf-html-comparison.svg)

[Web screenshot](https://github.com/oliver-im/docshelf/blob/main/public/docshelf-web-html.jpg) · [Obsidian screenshot](https://github.com/oliver-im/docshelf/blob/main/public/docshelf-obsidian-html.jpg)

## Get started

Packaged Obsidian builds install without Git, Node.js, or the web app; see [Install the Obsidian plugin](#install-the-obsidian-plugin). To build from source or run the web app, install **Git and Node.js 24 or newer** and clone DocShelf beside the projects you want to catalog:

```sh
mkdir -p ~/workspace
cd ~/workspace
git clone https://github.com/oliver-im/docshelf.git
cd docshelf
npm ci
```

Then follow the setup for your app.

### Set up the web app

On macOS:

```sh
npm run setup
```

Open **[https://shelf.localhost/](https://shelf.localhost/)** when setup finishes. Your first shelf includes this README. Choose a document in the sidebar or use search to find a passage. DocShelf starts automatically when you log in; setup asks before administrator access or certificate trust changes.

For a foreground server on other platforms or without automatic startup, use `npm run watch`. See the [web app setup guide](https://github.com/oliver-im/docshelf/blob/main/docs/local-server.md) for the address, first-shelf setup, and troubleshooting. The web app requires a filesystem with symbolic-link support; Windows is not yet verified.

### Install the Obsidian plugin

Requires **desktop Obsidian 1.13.7 or later**. Open the [community listing](https://community.obsidian.md/plugins/docshelf) for the installation link and current review scorecard. The full packaged runtime suite for this **desktop beta** passes on macOS with Obsidian 1.16.2. Earlier focused shared-read checks cover Obsidian 1.13.7. Windows and Linux are not yet verified.

**[Download DocShelf for Obsidian ZIP][obsidian-download]** · [Release notes][obsidian-release]

For manual installation, extract the ZIP and copy its `docshelf` folder into `<vault>/.obsidian/plugins/`. Enable **DocShelf** in Community plugins.

To produce that ZIP from this checkout:

```sh
npm run package:obsidian
```

The ZIP is written to `packages/obsidian/dist/release/docshelf-X.Y.Z.zip`, using the plugin version. You can also install the folder at `packages/obsidian/dist/docshelf/` directly. When updating, disable DocShelf and copy the new files into the existing plugin folder, preserving `data.json` and `recovery/`.

Open **DocShelf: Open shelf** from the command palette and use **Add…** to choose files, folders, or a mixture in Finder, then accept the suggested project or choose another. Right-clicking a project or document uses that project directly. To attach a repository, select its `docshelf.json` by itself and confirm. On other desktop platforms, choose a project and enter paths. For a repository change, confirm the destination index. To use an existing shelf, choose it in **DocShelf: Configure shelf**. See [adding files and folders](docs/folders.md) for recursive discovery and the shared shelf format.

DocShelf reads explicitly registered files outside the vault so documents can remain in their project folders. In Obsidian, local Markdown and explicit HTML wording edits save to the originals; settings and private recovery copies stay in the plugin directory. Interactive HTML runs through an isolated viewer and a token-protected loopback server. Reports and Markdown images may load HTTPS resources; GitHub Markdown uses `raw.githubusercontent.com`, and published Claude Artifacts use `claude.ai` and resources loaded by that page. There is no telemetry or account requirement. See [file access and network disclosure](packages/obsidian/README.md#file-access-and-network-disclosure).

## Add documents with your agent

Install the very lightweight `docshelf` skill to add the documents to DocShelf easily:

```sh
npx skills add oliver-im/docshelf --skill docshelf -g
```

After creating a report or note, ask your agent:

> Add this report to DocShelf.

The skill registers the original file, preserves existing shelf entries, checks the result, and returns links for your configured apps. It can also return a source-line reference for a specific passage.

When an agent later edits a document for you, it can mark the document unread in both apps. A Claude Code hook does this after every edit Claude makes, and other agents can run the same command. See [agent edits and the event log](docs/events.md).

To register documents manually, follow the [web app registration guide](https://github.com/oliver-im/docshelf/blob/main/docs/usage.md#register-local-documents) or [Obsidian registration guide](https://github.com/oliver-im/docshelf/blob/main/packages/obsidian/README.md#register-documents).

## Guides

- [DocShelf Web: navigation, line links, and remote imports](https://github.com/oliver-im/docshelf/blob/main/docs/usage.md)
- [Using both apps with one shelf](https://github.com/oliver-im/docshelf/blob/main/docs/unification.md)
- [Development and verification](https://github.com/oliver-im/docshelf/blob/main/docs/local-server.md#development-and-verification)
- [Contributing](CONTRIBUTING.md)
- [Releasing DocShelf](https://github.com/oliver-im/docshelf/blob/main/docs/releasing.md)
- [Security and file access](https://github.com/oliver-im/docshelf/blob/main/SECURITY.md)

## License

MIT. Themes adapt Tokyo Night for Obsidian; the optional HTML theme also includes matcha.css. See the [third-party notices](https://github.com/oliver-im/docshelf/blob/main/THIRD_PARTY_NOTICES.md).

[obsidian-download]: https://github.com/oliver-im/docshelf/releases/download/0.14.5/docshelf-0.14.5.zip
[obsidian-release]: https://github.com/oliver-im/docshelf/releases/tag/0.14.5
