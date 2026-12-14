import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MarkdownContent, parseMarkdownBlocks, safeHref } from "../src/markdown";

describe("safeHref", () => {
  it("allows http, https, fragment, and asset links while blocking dangerous schemes", () => {
    expect(safeHref("#design-top")).toBe("#design-top");
    expect(safeHref("/assets/diagram.png")).toBe("/assets/diagram.png");
    expect(safeHref("https://example.com/docs_(v1)")).toBe("https://example.com/docs_(v1)");
    expect(safeHref("http://localhost:8080/path")).toBe("http://localhost:8080/path");
    expect(safeHref("javascript:alert(1)")).toBeUndefined();
    expect(safeHref("java\tscript:alert(1)")).toBeUndefined();
    expect(safeHref("data:text/html,<script>alert(1)</script>")).toBeUndefined();
    expect(safeHref("vbscript:msgbox(1)")).toBeUndefined();
  });
});

describe("MarkdownContent", () => {
  it("renders headings, paragraphs, inline code, bold, italic, and snake_case identifiers safely", () => {
    const html = renderToStaticMarkup(
      <MarkdownContent
        markdown={[
          "# Functional Specification",
          "",
          "Use `clk_i` and **active-low** `rst_ni` for *synchronous* operation of multiply_operator.",
        ].join("\n")}
      />,
    );
    expect(html).toContain("<h1>Functional Specification</h1>");
    expect(html).toContain("<code>clk_i</code>");
    expect(html).toContain("<strong>active-low</strong>");
    expect(html).toContain("<em>synchronous</em>");
    expect(html).toContain("multiply_operator");
    expect(html).not.toContain("<em>operator</em>");
  });

  it("renders unordered, ordered, and nested lists", () => {
    const html = renderToStaticMarkup(
      <MarkdownContent
        markdown={[
          "- `a_i` (in, `W-1:0`): First operand.",
          "  1. Unsigned when `SIGNED=0`",
          "  2. Signed when `SIGNED=1`",
          "- `product_o` (out, `(2*W)-1:0`): Product.",
        ].join("\n")}
      />,
    );
    expect(html).toContain("<ul>");
    expect(html).toContain("<ol>");
    expect(html).toContain("<code>a_i</code>");
    expect(html).toContain("<code>SIGNED=0</code>");
  });

  it("renders pipe tables and fenced code blocks", () => {
    const html = renderToStaticMarkup(
      <MarkdownContent
        markdown={[
          "| Port | Direction | Width |",
          "| :--- | :---: | ---: |",
          "| `clk_i` | in | `1` |",
          "",
          "```sv",
          "assign product_o = a_i * b_i;",
          "```",
        ].join("\n")}
      />,
    );
    expect(html).toContain("<table class=\"spec-markdown__table\">");
    expect(html).toContain("<th style=\"text-align:left\">Port</th>");
    expect(html).toContain("<th style=\"text-align:center\">Direction</th>");
    expect(html).toContain("<th style=\"text-align:right\">Width</th>");
    expect(html).toContain("<td style=\"text-align:left\"><code>clk_i</code></td>");
    expect(html).toContain("<pre class=\"spec-markdown__pre\"><code class=\"language-sv\">assign product_o = a_i * b_i;</code></pre>");
  });

  it("escapes HTML and blocks XSS links without dangerouslySetInnerHTML", () => {
    const html = renderToStaticMarkup(
      <MarkdownContent
        markdown={[
          "<script>alert(1)</script> <img src=x onerror=alert(2)>",
          "",
          "[click me](javascript:alert(3)) and [safe](https://example.com)",
        ].join("\n")}
      />,
    );
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("javascript:");
    expect(html).toContain("<span>click me</span>");
    expect(html).toContain("href=\"https://example.com\"");
  });

  it("handles unmatched asterisks without hanging", () => {
    const blocks = parseMarkdownBlocks("Value *unmatched and **unclosed and * spaced");
    expect(blocks).toEqual([{ type: "paragraph", text: "Value *unmatched and **unclosed and * spaced" }]);
    const html = renderToStaticMarkup(<MarkdownContent markdown="Value *unmatched and **unclosed and * spaced" />);
    expect(html).toContain("Value *unmatched and **unclosed and * spaced");
  });
});
