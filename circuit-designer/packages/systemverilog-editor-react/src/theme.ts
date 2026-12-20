import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";

export type SystemVerilogColorScheme = "light" | "dark";

const editorChromeTheme = EditorView.theme({
  "&": {
    color: "var(--sv-editor-fg, inherit)",
    backgroundColor: "var(--sv-editor-bg, transparent)",
    fontSize: "var(--sv-editor-font-size, 13px)",
    lineHeight: "var(--sv-editor-line-height, 1.5)",
    fontFamily: "var(--sv-editor-font-family, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace)",
  },
  ".cm-content": {
    padding: "10px 0",
    caretColor: "var(--sv-editor-cursor, currentColor)",
    fontFamily: "var(--sv-editor-font-family, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace)",
  },
  ".cm-scroller": {
    overflow: "auto",
    fontFamily: "var(--sv-editor-font-family, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace)",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--sv-editor-cursor, currentColor)",
    borderLeftWidth: "2px",
  },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
    backgroundColor: "var(--sv-editor-selection, rgba(58, 174, 216, 0.28))",
  },
  ".cm-gutters": {
    backgroundColor: "var(--sv-editor-gutter-bg, transparent)",
    color: "var(--sv-editor-gutter-fg, inherit)",
    borderRight: "1px solid var(--sv-editor-border, rgba(128, 128, 128, 0.25))",
    minWidth: "42px",
  },
  ".cm-activeLine": {
    backgroundColor: "var(--sv-editor-active-line, rgba(128, 128, 128, 0.08))",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "var(--sv-editor-active-gutter-bg, rgba(128, 128, 128, 0.14))",
    color: "var(--sv-editor-active-gutter-fg, inherit)",
  },
  "&.cm-focused .cm-matchingBracket, &.cm-focused .cm-nonmatchingBracket": {
    backgroundColor: "var(--sv-editor-bracket-bg, rgba(58, 174, 216, 0.22))",
    outline: "1px solid var(--sv-editor-bracket-outline, rgba(58, 174, 216, 0.6))",
    borderRadius: "2px",
  },
  ".cm-panels": {
    backgroundColor: "var(--sv-editor-panel-bg, var(--sv-editor-gutter-bg, #1f2430))",
    color: "var(--sv-editor-fg, inherit)",
    borderTop: "1px solid var(--sv-editor-border, rgba(128, 128, 128, 0.25))",
  },
  ".cm-panels input, .cm-panels button": {
    fontSize: "12px",
  },
  ".cm-tooltip": {
    backgroundColor: "var(--sv-editor-panel-bg, var(--sv-editor-gutter-bg, #1f2430))",
    color: "var(--sv-editor-fg, inherit)",
    border: "1px solid var(--sv-editor-border, rgba(128, 128, 128, 0.35))",
    borderRadius: "4px",
  },
  ".cm-tooltip-lint": {
    padding: "4px 6px",
  },
  ".cm-diagnostic-error": {
    borderLeft: "3px solid var(--sv-editor-error, #ef4444)",
  },
  ".cm-diagnostic-warning": {
    borderLeft: "3px solid var(--sv-editor-warning, #f59e0b)",
  },
});

const lightHighlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword], color: "#1d4ed8", fontWeight: "600" },
  { tag: [tags.typeName, tags.className, tags.standard(tags.typeName)], color: "#0f766e" },
  { tag: [tags.number, tags.integer, tags.float, tags.bool], color: "#b45309" },
  { tag: [tags.string, tags.character], color: "#15803d" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "#64748b", fontStyle: "italic" },
  { tag: [tags.operator, tags.punctuation, tags.bracket], color: "#334155" },
  { tag: [tags.macroName, tags.meta, tags.processingInstruction], color: "#7e22ce" },
  { tag: [tags.variableName, tags.name], color: "#0f172a" },
  { tag: [tags.function(tags.variableName), tags.labelName], color: "#0369a1" },
  { tag: tags.invalid, color: "#dc2626", textDecoration: "underline wavy" },
]);

const darkHighlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword], color: "#7dd3fc", fontWeight: "600" },
  { tag: [tags.typeName, tags.className, tags.standard(tags.typeName)], color: "#5eead4" },
  { tag: [tags.number, tags.integer, tags.float, tags.bool], color: "#fcd34d" },
  { tag: [tags.string, tags.character], color: "#86efac" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "#94a3b8", fontStyle: "italic" },
  { tag: [tags.operator, tags.punctuation, tags.bracket], color: "#cbd5e1" },
  { tag: [tags.macroName, tags.meta, tags.processingInstruction], color: "#c4b5fd" },
  { tag: [tags.variableName, tags.name], color: "#e2e8f0" },
  { tag: [tags.function(tags.variableName), tags.labelName], color: "#67e8f9" },
  { tag: tags.invalid, color: "#fca5a5", textDecoration: "underline wavy" },
]);

export function systemVerilogTheme(colorScheme: SystemVerilogColorScheme): Extension {
  return [
    editorChromeTheme,
    syntaxHighlighting(colorScheme === "light" ? lightHighlight : darkHighlight, { fallback: true }),
    EditorView.theme({}, { dark: colorScheme === "dark" }),
  ];
}
