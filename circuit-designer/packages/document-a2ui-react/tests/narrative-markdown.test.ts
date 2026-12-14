import { describe, expect, it } from "vitest";
import type { NarrativeBlock } from "@spec2gds/document-core";
import {
  buildNarrativeEditResult,
  markdownToNarrativeBlocks,
  narrativeBlockToEditableMarkdown,
  stripNarrativeProjectionFields,
} from "../src/narrative-markdown";

const baseBlock = (overrides: Partial<NarrativeBlock>): NarrativeBlock => ({
  block_id: "block_1",
  type: "paragraph",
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
});

describe("narrative-markdown", () => {
  it("strips entity_labels recursively before sending to Spec transactions", () => {
    const projected = baseBlock({
      block_id: "sec_1",
      type: "section",
      text: "Imported Multiply",
      entity_labels: { "component:comp_1": { name: "Multiply", anchor: "component-comp_1" } },
      children: [
        baseBlock({
          block_id: "p_1",
          text: "Details",
          entity_labels: { "component:comp_1": { name: "Multiply", anchor: "component-comp_1" } },
        }),
      ],
    });
    const stripped = stripNarrativeProjectionFields(projected);
    expect("entity_labels" in stripped).toBe(false);
    expect("entity_labels" in stripped.children[0]).toBe(false);
  });

  it("round-trips a section block with headings, lists, and tables while preserving entity_refs and special children", () => {
    const compRef = { document_id: "doc", entity_id: "comp_mul", entity_kind: "component" as const };
    const section = baseBlock({
      block_id: "import_mul_narrative",
      type: "section",
      text: "Imported Multiply",
      entity_refs: [compRef],
      children: [
        baseBlock({
          block_id: "sec_purpose",
          type: "section",
          text: "Purpose",
          children: [baseBlock({ block_id: "p_purpose", text: "Multiply two `W`-bit operands." })],
        }),
        baseBlock({
          block_id: "sec_ports",
          type: "section",
          text: "Port Directions and Widths",
          children: [
            baseBlock({
              block_id: "list_ports",
              type: "list",
              children: [
                baseBlock({ block_id: "item_a", text: "`a_i`: Multiplicand" }),
                baseBlock({ block_id: "item_b", text: "`b_i`: Multiplier" }),
              ],
            }),
          ],
        }),
        baseBlock({
          block_id: "img_block",
          type: "image",
          asset_id: "asset_diag",
          alt_text: "Block diagram",
        }),
      ],
    });

    const draft = narrativeBlockToEditableMarkdown(section);
    expect(draft.isSection).toBe(true);
    expect(draft.title).toBe("Imported Multiply");
    expect(draft.preservedTailBlocks).toHaveLength(1);
    expect(draft.preservedTailBlocks[0].block_id).toBe("img_block");
    expect(draft.markdown).toContain("## Purpose");
    expect(draft.markdown).toContain("- `a_i`: Multiplicand");

    const updated = buildNarrativeEditResult(
      section,
      "Multiply Specification",
      `${draft.markdown}\n\n## Latency\n\n0 cycles.`,
      section,
      draft.preservedTailBlocks,
    );
    expect(updated.kind).toBe("upsert");
    if (updated.kind === "upsert") {
      expect(updated.block.text).toBe("Multiply Specification");
      expect(updated.block.entity_refs).toEqual([compRef]);
      expect(updated.block.children.map((c) => [c.type, c.text])).toEqual([
        ["section", "Purpose"],
        ["section", "Port Directions and Widths"],
        ["section", "Latency"],
        ["image", ""],
      ]);
      for (const child of updated.block.children) {
        expect(child.block_id).toMatch(/^[A-Za-z_][A-Za-z0-9_.-]*$/);
      }
    }
  });

  it("deletes non-section blocks when cleared and updates paragraphs with Markdown", () => {
    const compRef = { document_id: "doc", entity_id: "comp_timer", entity_kind: "component" as const };
    const paragraph = baseBlock({
      block_id: "block_timer_desc",
      type: "paragraph",
      text: "Original text.",
      entity_refs: [compRef],
    });

    const deleted = buildNarrativeEditResult(paragraph, "", "   ", paragraph);
    expect(deleted).toEqual({ kind: "delete", blockId: "block_timer_desc" });

    const updated = buildNarrativeEditResult(
      paragraph,
      "",
      "Uses `clk_i` and **prescaler**.",
      paragraph,
    );
    expect(updated.kind).toBe("upsert");
    if (updated.kind === "upsert") {
      expect(updated.block.block_id).toBe("block_timer_desc");
      expect(updated.block.entity_refs).toEqual([compRef]);
      expect(updated.block.text).toBe("Uses `clk_i` and **prescaler**.");
    }
  });

  it("generates XML-ID-compatible block IDs even when prefix starts with a digit", () => {
    const blocks = markdownToNarrativeBlocks("## Intro\n\nHello", "123:bad");
    expect(blocks[0].block_id).toMatch(/^[A-Za-z_][A-Za-z0-9_.-]*$/);
  });
});
