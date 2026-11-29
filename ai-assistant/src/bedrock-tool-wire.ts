/** Decode list fields that Bedrock serializes as text before native schema admission. */
import { randomUUID } from "node:crypto";
import { ToolCallId, type GenerateOptions, type StreamChunk, type ToolSchema } from "@ankdesh/dsh-llm";
import { validateJsonSchemaValue, type JsonSchemaNode } from "@ankdesh/dsh-tools";
import { isRecord } from "./types.js";

function argumentsRecord(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function assumptionsList(text: string): string[] | undefined {
  const trimmed = text.trim();
  if (!trimmed) return [];
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    if (/^[\[{"]/.test(trimmed)) return undefined;
    const lines = trimmed.split(/\r?\n/).filter(line => line.trim());
    return lines.every(line => /^\s*(?:[-*•]|\d+[.)])\s+/.test(line))
      ? lines.map(line => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim())
      : [trimmed];
  }
  return Array.isArray(value) && value.every(item => typeof item === "string") ? value : undefined;
}

function properties(schema: unknown): Record<string, unknown> {
  return isRecord(schema) && isRecord(schema.properties) ? schema.properties : {};
}

function arrayFields(schema: unknown): string[] {
  return Object.entries(properties(schema))
    .filter(([, field]) => isRecord(field) && field.type === "array")
    .map(([key]) => key);
}

function jsonArray(text: string): unknown[] | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function selectedPayload(tool: ToolSchema): { schema: unknown; nested: boolean } | undefined {
  if (tool.name === "prepare_circuit_proposal" || tool.name === "get_bound_context") return { schema: tool.parameters, nested: false };
  if (tool.name === "structured_output") {
    // The native flow runner flattens simple object schemas into tool arguments.
    if (arrayFields(tool.parameters).length) return { schema: tool.parameters, nested: false };
    return { schema: properties(tool.parameters).value, nested: true };
  }
  return undefined;
}

function circuitWireFields(value: Record<string, unknown>): boolean {
  let changed = false;
  // Bedrock can omit these redundant fields even when it describes a supported batch.
  if (!Object.hasOwn(value, "title") && typeof value.summary === "string" && value.summary.trim()) {
    value.title = value.summary;
    changed = true;
  }
  if (!Array.isArray(value.operations)) return changed;
  if (!Object.hasOwn(value, "supported") && value.unsupported_reason === null && value.operations.length > 0) {
    value.supported = true;
    changed = true;
  }
  for (const operation of value.operations) {
    if (isRecord(operation) && operation.type === "add_instance" && isRecord(operation.instance)
      && Array.isArray(operation.instance.parameter_values) && operation.instance.parameter_values.length === 0) {
      operation.instance.parameter_values = {};
      changed = true;
    }
  }
  return changed;
}

export async function* bedrockToolWire(
  options: GenerateOptions,
  next: () => AsyncIterable<StreamChunk>,
): AsyncIterable<StreamChunk> {
  if (options.provider !== "amazon-bedrock" || !options.tools?.length) {
    yield* next();
    return;
  }
  const schemas = new Map(options.tools.map(tool => [tool.name, selectedPayload(tool)]));
  const soleTool = options.tools.length === 1 && options.tools[0]?.name === "structured_output" ? options.tools[0] : undefined;
  let highestIndex = -1;
  let calledTool = false;
  const completedText: string[] = [];
  for await (const chunk of next()) {
    if (soleTool) {
      if ("index" in chunk) highestIndex = Math.max(highestIndex, chunk.index);
      if (chunk.type === "tool-call-delta" || (chunk.type === "block-end" && chunk.block.type === "tool-call")) calledTool = true;
      if (chunk.type === "block-end" && chunk.block.type === "text" && chunk.block.text.trim()) completedText.push(chunk.block.text);
      if (chunk.type === "finish" && chunk.reason.kind === "stop" && !calledTool && completedText.length === 1) {
        const body = completedText[0]!.trim();
        const json = /^```(?:json)?\s*\n([\s\S]+)\n```$/i.exec(body)?.[1] ?? body;
        const args = argumentsRecord(json);
        if (args && validateJsonSchemaValue(soleTool.parameters as JsonSchemaNode, args).length === 0) {
          yield { type: "block-end", index: highestIndex + 1, block: { type: "tool-call",
            id: ToolCallId("spec-json-" + randomUUID()), name: soleTool.name, arguments: JSON.stringify(args) } };
          yield { type: "finish", reason: { kind: "tool-calls" } };
          continue;
        }
      }
    }
    if (chunk.type !== "block-end" || chunk.block.type !== "tool-call") {
      yield chunk;
      continue;
    }
    const selected = schemas.get(chunk.block.name);
    const fields = arrayFields(selected?.schema);
    const args = fields.length ? argumentsRecord(chunk.block.arguments) : undefined;
    const value = selected?.nested ? args?.value : args;
    let changed = false;
    if (isRecord(value)) {
      for (const field of fields) {
        if (typeof value[field] !== "string") continue;
        const decoded = field === "assumptions" ? assumptionsList(value[field]) : jsonArray(value[field]);
        if (decoded === undefined) continue;
        value[field] = decoded;
        changed = true;
      }
      if (chunk.block.name === "prepare_circuit_proposal" && circuitWireFields(value)) changed = true;
      if (chunk.block.name === "get_bound_context") {
        if (value.cursor === null) { delete value.cursor; changed = true; }
        if (Array.isArray(value.entity_ids) && value.entity_ids.length === 0) {
          delete value.entity_ids;
          changed = true;
        }
      }
    }
    yield changed ? { ...chunk, block: { ...chunk.block, arguments: JSON.stringify(args) } } : chunk;
  }
}
