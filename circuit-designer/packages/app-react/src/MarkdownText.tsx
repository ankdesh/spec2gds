/* Zero-dependency XSS-safe Markdown renderer for catalog summaries and narratives. */
import type { ReactNode } from "react";

function sanitizeHref(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return undefined;
}

function renderInlineMarkdown(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let partIndex = 0;

  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      nodes.push(text.slice(lastIndex, index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${partIndex++}`;
    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("*") && token.endsWith("*")) {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    } else if (token.startsWith("[")) {
      const linkMatch = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      const label = linkMatch?.[1] ?? token;
      const href = linkMatch ? sanitizeHref(linkMatch[2]) : undefined;
      nodes.push(
        href
          ? <a key={key} href={href} target="_blank" rel="noopener noreferrer">{label}</a>
          : label,
      );
    } else {
      nodes.push(token);
    }
    lastIndex = index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

/**
 * Render Markdown prose safely into React elements without innerHTML injection.
 * Supports headings, paragraphs, unordered/ordered lists, fenced code blocks,
 * inline code, emphasis, and http(s) links.
 */
export function MarkdownText({ content, className }: { content: string; className?: string }) {
  const lines = content.replaceAll("\r\n", "\n").split("\n");
  const blocks: ReactNode[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }

    if (line.trimStart().startsWith("```")) {
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].trimStart().startsWith("```")) {
        codeLines.push(lines[index]);
        index += 1;
      }
      index += 1;
      blocks.push(<pre key={`pre-${blocks.length}`}><code>{codeLines.join("\n")}</code></pre>);
      continue;
    }

    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      const text = renderInlineMarkdown(heading[2], `h-${blocks.length}`);
      if (level === 1) blocks.push(<h4 key={`h-${blocks.length}`}>{text}</h4>);
      else if (level === 2) blocks.push(<h5 key={`h-${blocks.length}`}>{text}</h5>);
      else blocks.push(<h6 key={`h-${blocks.length}`}>{text}</h6>);
      index += 1;
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items: ReactNode[] = [];
      while (index < lines.length && /^\s*[-*]\s+/.test(lines[index])) {
        const itemText = lines[index].replace(/^\s*[-*]\s+/, "");
        items.push(<li key={`li-${items.length}`}>{renderInlineMarkdown(itemText, `ul-${blocks.length}-${items.length}`)}</li>);
        index += 1;
      }
      blocks.push(<ul key={`ul-${blocks.length}`}>{items}</ul>);
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: ReactNode[] = [];
      while (index < lines.length && /^\s*\d+\.\s+/.test(lines[index])) {
        const itemText = lines[index].replace(/^\s*\d+\.\s+/, "");
        items.push(<li key={`li-${items.length}`}>{renderInlineMarkdown(itemText, `ol-${blocks.length}-${items.length}`)}</li>);
        index += 1;
      }
      blocks.push(<ol key={`ol-${blocks.length}`}>{items}</ol>);
      continue;
    }

    const paragraphLines: string[] = [];
    while (
      index < lines.length
      && lines[index].trim()
      && !lines[index].trimStart().startsWith("```")
      && !/^(#{1,4})\s+/.test(lines[index])
      && !/^\s*[-*]\s+/.test(lines[index])
      && !/^\s*\d+\.\s+/.test(lines[index])
    ) {
      paragraphLines.push(lines[index].trim());
      index += 1;
    }
    blocks.push(<p key={`p-${blocks.length}`}>{renderInlineMarkdown(paragraphLines.join(" "), `p-${blocks.length}`)}</p>);
  }

  return <div className={className}>{blocks}</div>;
}
