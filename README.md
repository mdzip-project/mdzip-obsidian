# MDZip for Obsidian

Export a note, its images and the notes it links to as one .zip file. Or save it as .mdz: it's the same file either way. No attachments folder to zip up by hand, and no broken image links on the other end.

MDZip (`.mdz`) is Markdown without the loose ends. It's a ZIP of plain Markdown, so anyone can open it: with any unzip tool, in Obsidian with this plugin, or in [any MDZip app](https://mdzip.org/apps). And this plugin opens `.mdz` files right in Obsidian, so you can keep a note and its pictures together as one file and edit it like any other note.

![An .mdz open in Obsidian, with its documents and images listed in the Archive contents pane](https://raw.githubusercontent.com/mdzip-project/mdzip-obsidian/main/docs/images/welcome.webp)

## What you can do

- **Export a note to share.** Right-click a note and choose **Export as .mdz or .zip…**. You get one file holding the note, its images and attachments, plus the notes it links to if you like. If the note shows images from the web, it offers to download them into the file too. Save it as `.mdz` or `.zip`: it's the same file either way, so the person you send it to can just unzip it. Nothing in your vault changes.
- **Keep a note and its images together.** Choose **Convert to MDZip** (or paste an image and choose **Convert**), and the note and its pictures live in one `.mdz` that you keep editing like any other note. Images from the web can go in too, if you say so.
- **Open `.mdz` files people send you.** Drop one into your vault and click it. Live preview, source mode, reading view, properties and hotkeys work as usual.
- **Search, link and graph them.** MDZip search looks inside every archive, and archive documents appear in the graph linked to your notes.
- **On your phone too.** Works in Obsidian's mobile app.

## Get started

1. In Obsidian, open **Settings → Community plugins → Browse**, search for **MDZip**, then install and enable it.
2. Right-click a note and choose **Export as .mdz or .zip…** to make a file to share.
3. Or right-click a note and choose **Convert to MDZip** to keep it as an `.mdz` in your vault.
4. Or drop an `.mdz` you already have into your vault and click it.

## Edit it like a normal note

Click an `.mdz` in the file explorer and it opens in Obsidian's editor. Edits save back into the file automatically. Paste or drop an image and it's stored inside the `.mdz`, not in your vault.

![A trail guide with a header picture and a table of trails, all stored in one .mdz](https://raw.githubusercontent.com/mdzip-project/mdzip-obsidian/main/docs/images/trail-guide.webp)

## Whole projects in one file

An `.mdz` can hold a folder of documents. The **Archive contents** pane shows them as a tree: add, rename, move and delete files there, and links between documents follow when you move them. The search box in the pane finds text in that archive.

![The Archive contents pane searching one archive for "water", with matching lines grouped by document](https://raw.githubusercontent.com/mdzip-project/mdzip-obsidian/main/docs/images/archive-contents.webp)

## Search every archive

**MDZip search** looks inside every `.mdz` in your vault as you type, and opens a result at the matching line.

![MDZip search listing 11 matches across 6 documents in two archives](https://raw.githubusercontent.com/mdzip-project/mdzip-obsidian/main/docs/images/search.webp)

## In the graph, linked to your notes

Every document inside every archive shows up in Obsidian's graph. Link from a note to `Project.mdz/docs/design.md`, or from inside an archive out to the notes next to it.

![Obsidian's graph showing regular notes and the documents inside two archives, linked together](https://raw.githubusercontent.com/mdzip-project/mdzip-obsidian/main/docs/images/graph.webp)

## On your phone too

It works in Obsidian's mobile app as well as on desktop.

![The trail guide and its Archive contents pane on a phone](https://raw.githubusercontent.com/mdzip-project/mdzip-obsidian/main/docs/images/phone.webp)

## Limits

Converted notes live inside an `.mdz`, and Obsidian's core features only index `.md` files. So:

- Obsidian's own search, quick switcher and backlinks don't look inside archives. MDZip search and the **Archive links** panel cover them.
- When you move a file inside an archive, links to it from regular notes aren't updated. Links between documents inside the archive are.
- Deleting a file inside an archive can't be undone, because Obsidian's trash doesn't see it. MDZip asks first.

Exporting doesn't have these limits. Your notes stay as `.md` files, and the `.mdz` is a copy.

## Privacy

MDZip works on your device and collects nothing. It goes online only when you ask it to download a note's images from the web into an `.mdz`, and then only to the websites those images come from. It writes outside your vault only when you export to a folder you choose. [Details](https://github.com/mdzip-project/mdzip-obsidian/blob/main/docs/guide.md#privacy).

## Learn more

- [Full guide](https://github.com/mdzip-project/mdzip-obsidian/blob/main/docs/guide.md): every feature, command and setting
- [MDZip for Obsidian on mdzip.org](https://mdzip.org/obsidian): the plugin's page, with a tour of exporting, editing and linking
- [MDZip.org](https://mdzip.org): what MDZip is and the other tools that open `.mdz` files
- [Report a bug or ask for a feature](https://github.com/mdzip-project/mdzip-obsidian/issues)

## Install from a release

Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/mdzip-project/mdzip-obsidian/releases/latest) into your vault's `.obsidian/plugins/mdzip/` folder, reload Obsidian and turn on MDZip under **Settings → Community plugins**. The release files are built on GitHub from this repository and carry an [artifact attestation](https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations/using-artifact-attestations-to-establish-provenance-for-builds); `gh attestation verify main.js --repo mdzip-project/mdzip-obsidian` checks one.

## Development

```bash
npm install        # install dependencies
npm run dev        # watch mode (rebuilds on change)
npm run build      # production build
npm test           # link resolution (the spec's link fixture), link extraction, graph and link-index tests
npm run test:app   # the plugin inside a real Obsidian, on the test vault (see scripts/app-tests/README.md)
```

To work on it inside a vault, clone this repository into `.obsidian/plugins/mdzip`, run `npm install` and `npm run build`, and enable it under **Settings → Community plugins**.

Built on [`@mdzip/core-js`](https://github.com/mdzip-project/mdzip-core-js) and the [MDZip spec](https://github.com/mdzip-project/mdzip-spec).
