<p align="center">
  <b>English</b> · <a href="./usage.ru.md">Русский</a>
</p>

# How to use Sensa

A short guide to the main screens and the actions that are easy to miss. The shortcuts below are the defaults; you can change them in **Settings → Shortcuts**.

## Save

**Save** on the left, or `Ctrl+N`, opens a new entry. You can set a title, text, tags, and attach files right away. An empty folder can be saved too.

Right-click empty space in the folder list to open Save. Right-click a folder and choose **Create subfolder** to save a new entry inside it.

## Memory

Folders are listed on the left. If you open **Memory** without choosing a folder, the list appears on the left and the previous screen stays on the right. Nested folders expand with the arrow on the right of the row. Drag a folder to move it up or down among folders at the same level. To make a subfolder, right-click a folder and choose **Create subfolder**. A root folder can be pinned from its menu.

Inside a folder is a canvas for text, photos, music, video, and files. You can drag them around and change their size.

Useful actions:

- Drop files from the computer into a folder, or paste with `Ctrl+V`.
- Double-click text to edit it.
- Text can use Markdown: `# heading`, `- list`, `- [ ] task`, `**bold**`, `*italic*`, `` `code` ``. While editing, the marks stay visible. After you leave edit mode, the text is shown formatted.
- To skip the marks, select text while editing and right-click: Bold, Italic, Heading, List, Task, and Code are in the menu.
- `Ctrl` and click selects several objects. A marquee can select several at once.
- `Ctrl` + mouse wheel, or `+` / `-`, resizes the selected object or the one under the cursor.
- `Ctrl+C` copies the selection, including a photo, so you can paste it into another app.
- `Ctrl+F` finds inside the open folder.
- `Ctrl+K` searches folders, text, tags, and files.
- `Ctrl+O` opens a folder by title.
- `Ctrl+D` while editing text inserts a folder link.
- Right-click empty canvas or an object to open the menu.

A link to another folder is written as `[[folder title]]`. Hover to preview it, click to open the folder, or right-click to follow the link. If other folders link to the open one, backlinks appear at the bottom. A file can be dragged into another folder or forwarded from its menu.

To open several folders at once, drag a folder from the list onto the canvas. Up to four folders can sit side by side. Clicking one folder in the list keeps only that folder open.

Music keeps playing if you leave the folder. A mini player appears at the top right: pause, next track from that folder, and shared volume.

## Ask

**Search** shows the memory graph and finds entries from a query.

- **Overview** groups folders by tag. The number next to a tag is how many folders use it.
- **All** shows the folders themselves and the links between them.
- **Local** puts one folder in the center and shows its neighbors: links, parent, and subfolders. It uses the last opened folder, or the first folder in the list if none was opened. Switch folders with **Folder**, or click a neighbor.
- **Tags** and **Folder** first show up to 50 items. If there are more, **Load more** appears at the bottom.
- One click on a folder in **Overview** or **All** selects it and highlights neighbors. On the local graph, a click moves the center to that folder.
- Double-click opens the folder in Memory. Right-click offers **Open folder** and **Open folder local graph**.

**Chat** answers from your memory. You can attach files. Answers need your own API key in settings.

## Timeline

Save history by day. Pick a date range. A live entry opens that folder in Memory.

## Tools

Convert photos, video, audio, and documents, and generate QR codes, passwords, and UUIDs. Copy the result or save it.

## Settings

- **Appearance** — language and theme.
- **API** — your own AI. One provider can keep several keys, with one active.
- **S3** — your own bucket for files. Files already stored locally can be moved to the cloud.
- **Shortcuts** — your own keys for search, save, and other actions.

## Tags

Tags stay as you write them, for example `#idea` or `#vacation`. They are used for search and for the graph: folders that share a tag are grouped together.
