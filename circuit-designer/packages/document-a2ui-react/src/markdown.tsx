/** Zero-dependency, XSS-safe Markdown parser and React renderer.
 * Renders directly to React elements without dangerouslySetInnerHTML. */
import React, { Fragment } from "react";

type TextAlignment = "left" | "center" | "right" | undefined;

type MarkdownListItem = {
  text: string;
  children: MarkdownBlock[];
};

export type MarkdownBlock =
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { type: "code"; language: string; code: string }
  | { type: "hr" }
  | { type: "blockquote"; blocks: MarkdownBlock[] }
  | { type: "table"; headers: string[]; alignments: TextAlignment[]; rows: string[][] }
  | { type: "list"; ordered: boolean; start: number; items: MarkdownListItem[] }
  | { type: "paragraph"; text: string };

const HEADING_PATTERN = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*$/;
const FENCE_PATTERN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HR_PATTERN = /^ {0,3}(?:(\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/;
const BLOCKQUOTE_PATTERN = /^ {0,3}>\s?(.*)$/;
const UNORDERED_LIST_PATTERN = /^( *)([-*+])\s+(.*)$/;
const ORDERED_LIST_PATTERN = /^( *)(\d+)[.)]\s+(.*)$/;
const TABLE_SEPARATOR_CELL_PATTERN = /^:?-{3,}:?$/;
const ESCAPABLE_CHARS = new Set(["\\", "`", "*", "_", "{", "}", "[", "]", "(", ")", "#", "+", "-", ".", "!", "|", "~"]);

/** Validate a hyperlink URL, rejecting dangerous schemes such as javascript: or data:. */
export function safeHref(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return undefined;
  if (trimmed.startsWith("#") || trimmed.startsWith("/assets/")) return trimmed;
  try {
    const base = typeof window !== "undefined" ? window.location.origin : "https://spec2hw.invalid";
    const parsed = new URL(trimmed, base);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? trimmed : undefined;
  } catch {
    return undefined;
  }
}

function isWordChar(ch: string | undefined): boolean {
  return Boolean(ch && /[A-Za-z0-9]/.test(ch));
}

function isWhitespace(ch: string | undefined): boolean {
  return !ch || /\s/.test(ch);
}

function findClosingDelimiter(text: string, start: number, delim: string, requireBoundary: boolean): number {
  let i = start;
  while (i < text.length) {
    if (text[i] === "\\" && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (text[i] === "`") {
      const tickRun = countRun(text, i, "`");
      const closeTick = findClosingBackticks(text, i + tickRun, tickRun);
      if (closeTick !== -1) {
        i = closeTick + tickRun;
        continue;
      }
      i += tickRun;
      continue;
    }
    if (text[i] === delim[0]) {
      const run = countRun(text, i, delim[0]);
      if (run === delim.length || (delim.length === 1 && run === 3)) {
        const prev = i > 0 ? text[i - 1] : undefined;
        const next = text[i + delim.length];
        if (!isWhitespace(prev) && (!requireBoundary || !isWordChar(next))) {
          return i;
        }
      }
      i += run;
      continue;
    }
    i += 1;
  }
  return -1;
}

function countRun(text: string, start: number, ch: string): number {
  let count = 0;
  while (start + count < text.length && text[start + count] === ch) {
    count += 1;
  }
  return count;
}

function findClosingBackticks(text: string, start: number, length: number): number {
  let i = start;
  while (i < text.length) {
    if (text[i] === "`") {
      const run = countRun(text, i, "`");
      if (run === length) return i;
      i += run;
      continue;
    }
    i += 1;
  }
  return -1;
}

function parseLinkAt(text: string, start: number): { label: string; href: string; end: number } | null {
  if (text[start] !== "[") return null;
  let i = start + 1;
  let bracketDepth = 1;
  while (i < text.length && bracketDepth > 0) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (ch === "`") {
      const run = countRun(text, i, "`");
      const close = findClosingBackticks(text, i + run, run);
      i = close !== -1 ? close + run : i + run;
      continue;
    }
    if (ch === "[") bracketDepth += 1;
    else if (ch === "]") bracketDepth -= 1;
    i += 1;
  }
  if (bracketDepth !== 0 || text[i] !== "(") return null;
  const label = text.slice(start + 1, i - 1);
  let j = i + 1;
  while (j < text.length && /\s/.test(text[j])) j += 1;
  let parenDepth = 1;
  let urlEnd = -1;
  let inTitle = false;
  let titleQuote = "";
  let rawUrlEnd = -1;
  while (j < text.length) {
    const ch = text[j];
    if (ch === "\\" && j + 1 < text.length) {
      j += 2;
      continue;
    }
    if (inTitle) {
      if (ch === titleQuote) inTitle = false;
      j += 1;
      continue;
    }
    if (ch === "(") {
      parenDepth += 1;
    } else if (ch === ")") {
      parenDepth -= 1;
      if (parenDepth === 0) {
        urlEnd = j;
        if (rawUrlEnd === -1) rawUrlEnd = j;
        break;
      }
    } else if ((ch === '"' || ch === "'") && rawUrlEnd !== -1) {
      inTitle = true;
      titleQuote = ch;
    } else if (/\s/.test(ch) && rawUrlEnd === -1) {
      rawUrlEnd = j;
    }
    j += 1;
  }
  if (urlEnd === -1) return null;
  let href = text.slice(i + 1, rawUrlEnd).trim();
  if (href.startsWith("<") && href.endsWith(">")) {
    href = href.slice(1, -1).trim();
  }
  if (!href) return null;
  return { label, href, end: urlEnd + 1 };
}

/** Render inline Markdown constructs (code, links, bold, italic) as XSS-safe React nodes. */
export function renderInlineMarkdown(text: string, keyPrefix = "md"): React.ReactNode {
  if (!text) return text;
  const nodes: React.ReactNode[] = [];
  let buffer = "";
  let i = 0;
  let keyIndex = 0;

  const flush = () => {
    if (buffer) {
      nodes.push(buffer);
      buffer = "";
    }
  };

  while (i < text.length) {
    const ch = text[i];

    if (ch === "\\" && i + 1 < text.length && ESCAPABLE_CHARS.has(text[i + 1])) {
      buffer += text[i + 1];
      i += 2;
      continue;
    }

    if (ch === "`") {
      const run = countRun(text, i, "`");
      const close = findClosingBackticks(text, i + run, run);
      if (close !== -1) {
        flush();
        let code = text.slice(i + run, close);
        if (code.length >= 2 && code.startsWith(" ") && code.endsWith(" ") && code.trim().length > 0) {
          code = code.slice(1, -1);
        }
        nodes.push(<code key={`${keyPrefix}-code-${keyIndex++}`}>{code}</code>);
        i = close + run;
        continue;
      }
      buffer += text.slice(i, i + run);
      i += run;
      continue;
    }

    if (ch === "[") {
      const link = parseLinkAt(text, i);
      if (link) {
        flush();
        const safe = safeHref(link.href);
        const child = renderInlineMarkdown(link.label, `${keyPrefix}-link-${keyIndex}`);
        if (safe) {
          const isExternal = /^https?:/i.test(safe);
          nodes.push(
            <a
              href={safe}
              key={`${keyPrefix}-a-${keyIndex++}`}
              rel={isExternal ? "noopener noreferrer" : undefined}
              target={isExternal ? "_blank" : undefined}
            >
              {child}
            </a>,
          );
        } else {
          nodes.push(<span key={`${keyPrefix}-span-${keyIndex++}`}>{child}</span>);
        }
        i = link.end;
        continue;
      }
    }

    if (ch === "*" || ch === "_") {
      const run = countRun(text, i, ch);
      const requireBoundary = ch === "_";
      const prev = i > 0 ? text[i - 1] : undefined;
      if (!requireBoundary || !isWordChar(prev)) {
        let matched = false;
        for (const len of [3, 2, 1] as const) {
          if (run < len) continue;
          const delim = ch.repeat(len);
          const next = text[i + len];
          if (isWhitespace(next) || next === ch) continue;
          const close = findClosingDelimiter(text, i + len, delim, requireBoundary);
          if (close > i + len) {
            flush();
            const inner = renderInlineMarkdown(text.slice(i + len, close), `${keyPrefix}-em-${keyIndex}`);
            const key = `${keyPrefix}-fmt-${keyIndex++}`;
            if (len === 3) {
              nodes.push(<strong key={key}><em>{inner}</em></strong>);
            } else if (len === 2) {
              nodes.push(<strong key={key}>{inner}</strong>);
            } else {
              nodes.push(<em key={key}>{inner}</em>);
            }
            i = close + len;
            matched = true;
            break;
          }
        }
        if (matched) continue;
      }
      buffer += text.slice(i, i + run);
      i += run;
      continue;
    }

    buffer += ch;
    i += 1;
  }

  flush();
  if (nodes.length === 0) return "";
  if (nodes.length === 1 && typeof nodes[0] === "string") return nodes[0];
  return nodes;
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let current = "";
  let inCode = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === "\\" && i + 1 < trimmed.length && trimmed[i + 1] === "|") {
      current += "|";
      i += 1;
      continue;
    }
    if (ch === "`") inCode = !inCode;
    if (ch === "|" && !inCode) {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseTableAlignments(line: string): TextAlignment[] | null {
  if (!line.includes("|") && !line.trim().startsWith("-")) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const alignments: TextAlignment[] = [];
  for (const cell of cells) {
    if (!TABLE_SEPARATOR_CELL_PATTERN.test(cell)) return null;
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    alignments.push(left && right ? "center" : right ? "right" : left ? "left" : undefined);
  }
  return alignments;
}

function matchListLine(line: string): { indent: number; ordered: boolean; start: number; text: string } | null {
  const ul = line.match(UNORDERED_LIST_PATTERN);
  if (ul) {
    return { indent: ul[1].length, ordered: false, start: 1, text: ul[3] };
  }
  const ol = line.match(ORDERED_LIST_PATTERN);
  if (ol) {
    return { indent: ol[1].length, ordered: true, start: Number.parseInt(ol[2], 10) || 1, text: ol[3] };
  }
  return null;
}

function isBlockStart(lines: string[], index: number): boolean {
  const line = lines[index];
  if (!line.trim()) return true;
  if (HEADING_PATTERN.test(line)) return true;
  if (FENCE_PATTERN.test(line)) return true;
  if (HR_PATTERN.test(line)) return true;
  if (BLOCKQUOTE_PATTERN.test(line)) return true;
  if (matchListLine(line)) return true;
  if (index + 1 < lines.length && line.includes("|") && parseTableAlignments(lines[index + 1]) !== null) return true;
  return false;
}

/** Parse Markdown text into structured block AST nodes without HTML passthrough. */
export function parseMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }

    const fence = line.match(FENCE_PATTERN);
    if (fence) {
      const marker = fence[1];
      const fenceChar = marker[0];
      const fenceLen = marker.length;
      const language = fence[2].trim().split(/\s+/)[0] ?? "";
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const closing = lines[i].match(/^ {0,3}(`{3,}|~{3,})\s*$/);
        if (closing && closing[1][0] === fenceChar && closing[1].length >= fenceLen) {
          i += 1;
          break;
        }
        codeLines.push(lines[i]);
        i += 1;
      }
      blocks.push({ type: "code", language, code: codeLines.join("\n") });
      continue;
    }

    const heading = line.match(HEADING_PATTERN);
    if (heading) {
      const level = heading[1].length as 1 | 2 | 3 | 4 | 5 | 6;
      const text = (heading[2] ?? "").replace(/\s+#+\s*$/, "").trim();
      blocks.push({ type: "heading", level, text });
      i += 1;
      continue;
    }

    if (HR_PATTERN.test(line)) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    if (i + 1 < lines.length && line.includes("|")) {
      const alignments = parseTableAlignments(lines[i + 1]);
      if (alignments) {
        const headers = splitTableRow(line);
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
          const row = splitTableRow(lines[i]);
          while (row.length < headers.length) row.push("");
          rows.push(row.slice(0, headers.length));
          i += 1;
        }
        blocks.push({ type: "table", headers, alignments, rows });
        continue;
      }
    }

    if (BLOCKQUOTE_PATTERN.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const qm = lines[i].match(BLOCKQUOTE_PATTERN);
        if (!qm) break;
        quoteLines.push(qm[1]);
        i += 1;
      }
      blocks.push({ type: "blockquote", blocks: parseMarkdownBlocks(quoteLines.join("\n")) });
      continue;
    }

    const listStart = matchListLine(line);
    if (listStart) {
      const baseIndent = listStart.indent;
      const ordered = listStart.ordered;
      const start = listStart.start;
      const items: MarkdownListItem[] = [];

      while (i < lines.length) {
        if (!lines[i].trim()) {
          let lookahead = i + 1;
          while (lookahead < lines.length && !lines[lookahead].trim()) lookahead += 1;
          const nextItem = lookahead < lines.length ? matchListLine(lines[lookahead]) : null;
          if (nextItem && nextItem.indent >= baseIndent && (nextItem.indent > baseIndent || nextItem.ordered === ordered)) {
            i = lookahead;
            continue;
          }
          break;
        }
        const item = matchListLine(lines[i]);
        if (!item || item.indent < baseIndent || (item.indent === baseIndent && item.ordered !== ordered)) {
          break;
        }
        const itemLines = [item.text];
        const nestedLines: string[] = [];
        i += 1;
        while (i < lines.length) {
          const cur = lines[i];
          if (!cur.trim()) {
            let lookahead = i + 1;
            while (lookahead < lines.length && !lines[lookahead].trim()) lookahead += 1;
            if (lookahead < lines.length) {
              const nextMatch = matchListLine(lines[lookahead]);
              if (nextMatch && nextMatch.indent > baseIndent) {
                nestedLines.push("");
                i += 1;
                continue;
              }
            }
            break;
          }
          const subItem = matchListLine(cur);
          if (subItem) {
            if (subItem.indent > baseIndent) {
              nestedLines.push(cur.slice(Math.min(subItem.indent, baseIndent + 2)));
              i += 1;
              continue;
            }
            break;
          }
          if (isBlockStart(lines, i) && !/^ {2,}/.test(cur)) {
            break;
          }
          if (nestedLines.length > 0) {
            nestedLines.push(cur.replace(/^ {1,4}/, ""));
          } else {
            itemLines.push(cur.trim());
          }
          i += 1;
        }
        items.push({
          text: itemLines.join(" ").trim(),
          children: nestedLines.length > 0 ? parseMarkdownBlocks(nestedLines.join("\n")) : [],
        });
      }

      blocks.push({ type: "list", ordered, start, items });
      continue;
    }

    const paraLines: string[] = [line.trimEnd()];
    i += 1;
    while (i < lines.length && !isBlockStart(lines, i)) {
      paraLines.push(lines[i].trimEnd());
      i += 1;
    }
    blocks.push({ type: "paragraph", text: paraLines.join("\n") });
  }

  return blocks;
}

/** Return true when text represents a single plain paragraph suitable for inline rendering inside list items. */
export function isPlainSingleParagraph(markdown: string): boolean {
  const blocks = parseMarkdownBlocks(markdown);
  return blocks.length === 1 && blocks[0].type === "paragraph" && !blocks[0].text.includes("\n");
}

function renderParagraphText(text: string, keyPrefix: string): React.ReactNode {
  const lines = text.split("\n");
  if (lines.length === 1) return renderInlineMarkdown(lines[0], keyPrefix);
  const parts: React.ReactNode[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const hardBreak = lines[i].endsWith("  ");
    const content = hardBreak ? lines[i].slice(0, -2) : lines[i];
    parts.push(<Fragment key={`${keyPrefix}-line-${i}`}>{renderInlineMarkdown(content.trim(), `${keyPrefix}-${i}`)}</Fragment>);
    if (i < lines.length - 1) {
      parts.push(hardBreak ? <br key={`${keyPrefix}-br-${i}`} /> : " ");
    }
  }
  return parts;
}

function renderBlocks(blocks: MarkdownBlock[], keyPrefix: string): React.ReactNode {
  return blocks.map((block, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (block.type) {
      case "heading": {
        const HeadingTag = `h${block.level}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
        return <HeadingTag key={key}>{renderInlineMarkdown(block.text, key)}</HeadingTag>;
      }
      case "code":
        return (
          <pre className="spec-markdown__pre" key={key}>
            <code className={block.language ? `language-${block.language}` : undefined}>{block.code}</code>
          </pre>
        );
      case "hr":
        return <hr key={key} />;
      case "blockquote":
        return <blockquote key={key}>{renderBlocks(block.blocks, key)}</blockquote>;
      case "table":
        return (
          <div className="spec-table-scroll" key={key}>
            <table className="spec-markdown__table">
              <thead>
                <tr>
                  {block.headers.map((header, cellIndex) => (
                    <th key={`${key}-h-${cellIndex}`} style={block.alignments[cellIndex] ? { textAlign: block.alignments[cellIndex] } : undefined}>
                      {renderInlineMarkdown(header, `${key}-h-${cellIndex}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rowIndex) => (
                  <tr key={`${key}-r-${rowIndex}`}>
                    {row.map((cell, cellIndex) => (
                      <td key={`${key}-r-${rowIndex}-c-${cellIndex}`} style={block.alignments[cellIndex] ? { textAlign: block.alignments[cellIndex] } : undefined}>
                        {renderInlineMarkdown(cell, `${key}-r-${rowIndex}-c-${cellIndex}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case "list": {
        const ListTag = block.ordered ? "ol" : "ul";
        return (
          <ListTag key={key} start={block.ordered && block.start !== 1 ? block.start : undefined}>
            {block.items.map((item, itemIndex) => (
              <li key={`${key}-i-${itemIndex}`}>
                {item.text ? renderInlineMarkdown(item.text, `${key}-i-${itemIndex}`) : null}
                {item.children.length > 0 ? renderBlocks(item.children, `${key}-i-${itemIndex}-sub`) : null}
              </li>
            ))}
          </ListTag>
        );
      }
      case "paragraph":
        return <p key={key}>{renderParagraphText(block.text, key)}</p>;
    }
  });
}

/** Render Markdown safely into styled React elements for Spec Editor and Component library. */
export function MarkdownContent({ markdown, className = "" }: { markdown: string; className?: string }) {
  const blocks = parseMarkdownBlocks(markdown);
  if (blocks.length === 0) return null;
  return (
    <div className={className ? `spec-markdown ${className}` : "spec-markdown"}>
      {renderBlocks(blocks, "md")}
    </div>
  );
}
