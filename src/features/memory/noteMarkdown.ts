import { canvasTextParts, findFolderByTitle, shortenUrl } from "./folderLinks";

type FolderRef = {
  id: string;
  title: string;
};

const HEADING_RE = /^(#{1,3})\s+(.+)$/;
const TASK_RE = /^[-*]\s+\[([ xX])\]\s+(.*)$/;
const UL_RE = /^[-*]\s+(.+)$/;
const OL_RE = /^(\d+)\.\s+(.+)$/;
const FENCE_RE = /^```/;

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderMarks(text: string) {
  return escapeHtml(text)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
}

function folderLinkHtml(title: string, folders: FolderRef[]) {
  const safe = escapeHtml(title);
  const folder = findFolderByTitle(folders, title);
  if (!folder) return `<span class="memory-folder-link is-missing">${safe}</span>`;
  return `<button type="button" class="memory-folder-link" data-folder-title="${safe}" data-link-folder="${escapeHtml(folder.id)}">${safe}</button>`;
}

function urlHtml(url: string) {
  const href = escapeHtml(url);
  const label = escapeHtml(shortenUrl(url));
  return `<button type="button" class="memory-url-link" data-url="${href}" title="${href}">${label}</button>`;
}

function renderRich(text: string, folders: FolderRef[]) {
  return canvasTextParts(text)
    .map((part) => {
      if (part.url) return urlHtml(part.url);
      if (part.title) return folderLinkHtml(part.title, folders);
      return renderMarks(part.text);
    })
    .join("");
}

function renderInline(text: string, folders: FolderRef[]) {
  const chunks: string[] = [];
  const codeRe = /`([^`\n]+)`/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = codeRe.exec(text))) {
    if (match.index > last) chunks.push(renderRich(text.slice(last, match.index), folders));
    chunks.push(`<code class="memory-md-code">${escapeHtml(match[1])}</code>`);
    last = match.index + match[0].length;
  }
  if (last < text.length) chunks.push(renderRich(text.slice(last), folders));
  return chunks.join("");
}

function isBlockStart(line: string) {
  return (
    FENCE_RE.test(line) ||
    HEADING_RE.test(line) ||
    TASK_RE.test(line) ||
    UL_RE.test(line) ||
    OL_RE.test(line)
  );
}

export function renderNoteMarkdown(value: string, folders: FolderRef[]) {
  const lines = value.replace(/\r\n/g, "\n").split("\n");
  const html: string[] = [];
  let index = 0;
  let taskIndex = 0;
  let blanks = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      blanks += 1;
      index += 1;
      continue;
    }
    if (blanks > 0 && html.length > 0) {
      html.push(`<div class="memory-md-blank" style="height:${blanks * 1.55}em"></div>`);
    }
    blanks = 0;
    if (FENCE_RE.test(line)) {
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !FENCE_RE.test(lines[index])) {
        body.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      html.push(`<pre class="memory-md-pre"><code>${escapeHtml(body.join("\n"))}</code></pre>`);
      continue;
    }
    const heading = line.match(HEADING_RE);
    if (heading) {
      const level = heading[1].length;
      html.push(`<h${level} class="memory-md-h">${renderInline(heading[2], folders)}</h${level}>`);
      index += 1;
      continue;
    }
    if (TASK_RE.test(line) || UL_RE.test(line)) {
      const items: string[] = [];
      const tasks = TASK_RE.test(line);
      while (index < lines.length) {
        const current = lines[index];
        const task = current.match(TASK_RE);
        const item = current.match(UL_RE);
        if (tasks) {
          if (!task) break;
          const checked = task[1].toLowerCase() === "x";
          items.push(
            `<li class="memory-md-task-item"><button type="button" class="memory-md-task${
              checked ? " is-on" : ""
            }" data-task="${taskIndex}" aria-pressed="${checked ? "true" : "false"}"></button><span>${renderInline(
              task[2],
              folders,
            )}</span></li>`,
          );
          taskIndex += 1;
        } else {
          if (!item || TASK_RE.test(current)) break;
          items.push(`<li>${renderInline(item[1], folders)}</li>`);
        }
        index += 1;
      }
      html.push(`<ul class="memory-md-list${tasks ? " is-task" : ""}">${items.join("")}</ul>`);
      continue;
    }
    const ordered = line.match(OL_RE);
    if (ordered) {
      const items: string[] = [];
      while (index < lines.length) {
        const item = lines[index].match(OL_RE);
        if (!item) break;
        items.push(`<li>${renderInline(item[2], folders)}</li>`);
        index += 1;
      }
      html.push(`<ol class="memory-md-list">${items.join("")}</ol>`);
      continue;
    }
    const para: string[] = [];
    while (index < lines.length && lines[index].trim() && !isBlockStart(lines[index])) {
      para.push(renderInline(lines[index], folders));
      index += 1;
    }
    html.push(`<p class="memory-md-p">${para.join("<br>")}</p>`);
  }
  return html.join("");
}

export type MarkdownEdit = {
  value: string;
  start: number;
  end: number;
};

export function applyMarkdownWrap(
  value: string,
  start: number,
  end: number,
  mark: string,
): MarkdownEdit {
  const from = Math.max(0, Math.min(start, end));
  const to = Math.max(start, end);
  const selected = value.slice(from, to);
  if (!selected) return { value, start: from, end: to };
  const selectedWrapped =
    mark === "*"
      ? selected.startsWith("*") &&
        selected.endsWith("*") &&
        !selected.startsWith("**") &&
        !selected.endsWith("**") &&
        selected.length >= 2
      : selected.startsWith(mark) &&
        selected.endsWith(mark) &&
        selected.length >= mark.length * 2;
  if (selectedWrapped) {
    const inner = selected.slice(mark.length, selected.length - mark.length);
    return {
      value: `${value.slice(0, from)}${inner}${value.slice(to)}`,
      start: from,
      end: from + inner.length,
    };
  }
  const aroundWrapped =
    mark === "*"
      ? value[from - 1] === "*" &&
        value[to] === "*" &&
        value[from - 2] !== "*" &&
        value[to + 1] !== "*"
      : value.slice(from - mark.length, from) === mark &&
        value.slice(to, to + mark.length) === mark;
  if (aroundWrapped) {
    return {
      value: `${value.slice(0, from - mark.length)}${selected}${value.slice(to + mark.length)}`,
      start: from - mark.length,
      end: to - mark.length,
    };
  }
  return {
    value: `${value.slice(0, from)}${mark}${selected}${mark}${value.slice(to)}`,
    start: from + mark.length,
    end: to + mark.length,
  };
}

function lineBounds(value: string, start: number, end: number) {
  const fromSel = Math.max(0, Math.min(start, end));
  const toSel = Math.max(start, end);
  const from = value.lastIndexOf("\n", Math.max(0, fromSel - 1)) + 1;
  let to = toSel;
  if (toSel > fromSel && value[toSel - 1] === "\n") to = toSel - 1;
  const nextBreak = value.indexOf("\n", to);
  return { from, to: nextBreak < 0 ? value.length : nextBreak };
}

export function applyMarkdownBlock(
  value: string,
  start: number,
  end: number,
  kind: "heading" | "list" | "task",
): MarkdownEdit {
  const { from, to } = lineBounds(value, start, end);
  const block = value.slice(from, to);
  const next = block
    .split("\n")
    .map((line) => {
      const stripped = line.replace(
        /^\s*(#{1,3}\s+|[-*]\s+\[[ xX]\]\s+|[-*]\s+|\d+\.\s+)/,
        "",
      );
      if (kind === "heading") return `# ${stripped}`;
      if (kind === "task") return `- [ ] ${stripped}`;
      return `- ${stripped}`;
    })
    .join("\n");
  return {
    value: `${value.slice(0, from)}${next}${value.slice(to)}`,
    start: from,
    end: from + next.length,
  };
}

export function toggleNoteTask(value: string, taskIndex: number) {
  let seen = 0;
  return value
    .split("\n")
    .map((line) => {
      const match = line.match(/^(\s*[-*]\s+\[)([ xX])(\]\s+.*)$/);
      if (!match) return line;
      if (seen !== taskIndex) {
        seen += 1;
        return line;
      }
      seen += 1;
      const next = match[2] === " " ? "x" : " ";
      return `${match[1]}${next}${match[3]}`;
    })
    .join("\n");
}
