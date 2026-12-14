/** Convert between typed NarrativeBlock trees and editable Markdown. */
import type { NarrativeBlock as NarrativeBlockData } from "@spec2gds/document-core";
import { parseMarkdownBlocks, type MarkdownBlock } from "./markdown";

const PRESERVED_BLOCK_TYPES = new Set(["image", "entity_link", "live_view"]);

function sanitizeIdPrefix(prefix: string): string {
  const cleaned = prefix.replace(/[^A-Za-z0-9_.-]/g, "_");
  return /^[A-Za-z_]/.test(cleaned) ? cleaned : `n_${cleaned}`;
}

function emptyNarrativeBlock(
  blockId: string,
  type: NarrativeBlockData["type"],
  overrides: Partial<NarrativeBlockData> = {},
): NarrativeBlockData {
  return {
    block_id: blockId,
    type,
    text: "",
    inlines: [],
    children: [],
    ordered: false,
    rows: [],
    asset_id: "",
    alt_text: "",
    caption: "",
    entity_refs: [],
    renderer_id: "",
    options: {},
    ...overrides,
  };
}

/** Strip projection-only fields (such as entity_labels) before sending a block to Spec transactions. */
export function stripNarrativeProjectionFields(block: NarrativeBlockData): NarrativeBlockData {
  return {
    block_id: block.block_id,
    type: block.type,
    text: block.text ?? "",
    inlines: (block.inlines ?? []).map((inline) => ({
      type: inline.type,
      text: inline.text,
      href: inline.href ?? "",
      entity_ref: inline.entity_ref ?? null,
    })),
    children: (block.children ?? []).map(stripNarrativeProjectionFields),
    ordered: Boolean(block.ordered),
    rows: (block.rows ?? []).map((row) => [...row]),
    asset_id: block.asset_id ?? "",
    alt_text: block.alt_text ?? "",
    caption: block.caption ?? "",
    entity_refs: [...(block.entity_refs ?? [])],
    renderer_id: block.renderer_id ?? "",
    options: block.options ? { ...block.options } : {},
  };
}

function inlinesToMarkdown(block: NarrativeBlockData): string {
  if (!block.inlines?.length) return block.text ?? "";
  return block.inlines
    .map((inline) => {
      if (inline.type === "strong") return `**${inline.text}**`;
      if (inline.type === "emphasis") return `*${inline.text}*`;
      if (inline.type === "code") return `\`${inline.text}\``;
      if (inline.type === "link") {
        const target = inline.entity_ref
          ? `#${inline.entity_ref.entity_kind.replaceAll("_", "-")}-${inline.entity_ref.entity_id}`
          : inline.href;
        return `[${inline.text}](${target})`;
      }
      return inline.text;
    })
    .join("");
}

function escapeTableCell(value: string): string {
  return value.replaceAll("|", "\\|").replace(/\r?\n/g, " ");
}

function serializeBlocks(
  blocks: NarrativeBlockData[],
  headingLevel: number,
  preserved: NarrativeBlockData[],
): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (PRESERVED_BLOCK_TYPES.has(block.type)) {
      preserved.push(stripNarrativeProjectionFields(block));
      continue;
    }
    if (block.type === "section") {
      const hashes = "#".repeat(Math.min(Math.max(headingLevel, 1), 6));
      const body = serializeBlocks(block.children ?? [], Math.min(headingLevel + 1, 6), preserved);
      parts.push(body ? `${hashes} ${block.text}\n\n${body}` : `${hashes} ${block.text}`);
      continue;
    }
    if (block.type === "list") {
      const lines = (block.children ?? []).map((child, index) => {
        const marker = block.ordered ? `${index + 1}.` : "-";
        const text = inlinesToMarkdown(child).trim();
        return `${marker} ${text}`;
      });
      if (lines.length) parts.push(lines.join("\n"));
      continue;
    }
    if (block.type === "table") {
      const rows = block.rows ?? [];
      if (rows.length > 0) {
        const header = `| ${rows[0].map(escapeTableCell).join(" | ")} |`;
        const sep = `| ${rows[0].map(() => "---").join(" | ")} |`;
        const body = rows.slice(1).map((row) => `| ${row.map(escapeTableCell).join(" | ")} |`);
        parts.push([header, sep, ...body].join("\n"));
      }
      continue;
    }
    const text = inlinesToMarkdown(block).trim();
    if (text) parts.push(text);
  }
  return parts.join("\n\n");
}

/** Find a block by block_id anywhere in a narrative block tree. */
export function findNarrativeBlockById(
  blocks: NarrativeBlockData[],
  blockId: string,
): NarrativeBlockData | undefined {
  for (const block of blocks) {
    if (block.block_id === blockId) return block;
    const nested = findNarrativeBlockById(block.children ?? [], blockId);
    if (nested) return nested;
  }
  return undefined;
}

export interface EditableNarrativeDraft {
  title: string;
  markdown: string;
  isSection: boolean;
  preservedTailBlocks: NarrativeBlockData[];
}

/** Convert a NarrativeBlock into an editable title + Markdown draft, preserving non-text children. */
export function narrativeBlockToEditableMarkdown(
  block: NarrativeBlockData,
  sourceBlock?: NarrativeBlockData,
): EditableNarrativeDraft {
  const preservedTailBlocks: NarrativeBlockData[] = [];
  if (block.type === "section") {
    const markdown = serializeBlocks(block.children ?? [], 2, preservedTailBlocks);
    if (sourceBlock) {
      const projectedIds = new Set((block.children ?? []).map((child) => child.block_id));
      for (const sourceChild of sourceBlock.children ?? []) {
        if (!projectedIds.has(sourceChild.block_id) && sourceChild.entity_refs?.length) {
          preservedTailBlocks.push(stripNarrativeProjectionFields(sourceChild));
        }
      }
    }
    return {
      title: block.text ?? "",
      markdown,
      isSection: true,
      preservedTailBlocks,
    };
  }
  return {
    title: "",
    markdown: serializeBlocks([block], 2, preservedTailBlocks),
    isSection: false,
    preservedTailBlocks,
  };
}

function serializeMarkdownBlockToParagraphText(block: MarkdownBlock): string {
  if (block.type === "code") {
    return `\`\`\`${block.language}\n${block.code}\n\`\`\``;
  }
  if (block.type === "hr") {
    return "---";
  }
  if (block.type === "blockquote") {
    return block.blocks
      .map((inner) => serializeMarkdownBlockToParagraphText(inner))
      .join("\n\n")
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n");
  }
  if (block.type === "heading") {
    return `${"#".repeat(block.level)} ${block.text}`;
  }
  if (block.type === "paragraph") {
    return block.text;
  }
  if (block.type === "list") {
    return block.items
      .map((item, idx) => `${block.ordered ? `${idx + 1}.` : "-"} ${item.text}`)
      .join("\n");
  }
  if (block.type === "table") {
    const header = `| ${block.headers.map(escapeTableCell).join(" | ")} |`;
    const sep = `| ${block.headers.map(() => "---").join(" | ")} |`;
    const body = block.rows.map((row) => `| ${row.map(escapeTableCell).join(" | ")} |`);
    return [header, sep, ...body].join("\n");
  }
  return "";
}

/** Parse Markdown text into canonical NarrativeBlock children with XML-ID-safe block_ids. */
export function markdownToNarrativeBlocks(markdown: string, idPrefix: string): NarrativeBlockData[] {
  const safePrefix = sanitizeIdPrefix(idPrefix);
  const parsed = parseMarkdownBlocks(markdown);
  const rootChildren: NarrativeBlockData[] = [];
  const stack: Array<{ level: number; children: NarrativeBlockData[] }> = [{ level: 1, children: rootChildren }];
  let counter = 0;
  const nextId = (kind: string) => `${safePrefix}_${kind}_${++counter}`;

  for (const mdBlock of parsed) {
    if (mdBlock.type === "heading") {
      while (stack.length > 1 && stack[stack.length - 1].level >= mdBlock.level) {
        stack.pop();
      }
      const section = emptyNarrativeBlock(nextId("sec"), "section", {
        text: mdBlock.text || "Section",
      });
      stack[stack.length - 1].children.push(section);
      stack.push({ level: mdBlock.level, children: section.children });
      continue;
    }
    const target = stack[stack.length - 1].children;
    if (mdBlock.type === "list" && mdBlock.items.length > 0) {
      const listId = nextId("list");
      const items = mdBlock.items.map((item, idx) => {
        const subMarkdown = item.children.map(serializeMarkdownBlockToParagraphText).filter(Boolean).join("\n\n");
        const itemText = subMarkdown ? `${item.text}\n${subMarkdown}` : item.text;
        return emptyNarrativeBlock(`${listId}_item_${idx + 1}`, "paragraph", {
          text: itemText,
        });
      });
      target.push(
        emptyNarrativeBlock(listId, "list", {
          ordered: mdBlock.ordered,
          children: items,
        }),
      );
      continue;
    }
    if (mdBlock.type === "table" && mdBlock.headers.length > 0) {
      target.push(
        emptyNarrativeBlock(nextId("tbl"), "table", {
          rows: [mdBlock.headers, ...mdBlock.rows],
        }),
      );
      continue;
    }
    const text = serializeMarkdownBlockToParagraphText(mdBlock).trim();
    if (text) {
      target.push(emptyNarrativeBlock(nextId("p"), "paragraph", { text }));
    }
  }

  return rootChildren;
}

/** Build the upsert_narrative_block or delete_narrative_block transaction payload for an edited block. */
export function buildNarrativeEditResult(
  projectedBlock: NarrativeBlockData,
  title: string,
  markdown: string,
  sourceBlock?: NarrativeBlockData,
  preservedTailBlocks: NarrativeBlockData[] = [],
):
  | { kind: "upsert"; block: NarrativeBlockData }
  | { kind: "delete"; blockId: string } {
  const base = stripNarrativeProjectionFields(sourceBlock ?? projectedBlock);
  if (base.type === "section") {
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      throw new Error("Section title is required.");
    }
    const parsedChildren = markdownToNarrativeBlocks(markdown, `${base.block_id}_c`);
    return {
      kind: "upsert",
      block: {
        ...base,
        text: trimmedTitle,
        inlines: [],
        children: [...parsedChildren, ...preservedTailBlocks],
      },
    };
  }

  const trimmed = markdown.trim();
  if (!trimmed) {
    return { kind: "delete", blockId: base.block_id };
  }
  const parsed = markdownToNarrativeBlocks(trimmed, `${base.block_id}_c`);
  if (parsed.length === 1 && (parsed[0].type === "list" || parsed[0].type === "table")) {
    return {
      kind: "upsert",
      block: {
        ...parsed[0],
        block_id: base.block_id,
        entity_refs: base.entity_refs,
        options: base.options,
      },
    };
  }
  return {
    kind: "upsert",
    block: {
      ...base,
      type: "paragraph",
      text: trimmed,
      inlines: [],
      children: [],
      ordered: false,
      rows: [],
    },
  };
}
