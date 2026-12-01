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

function bulletList(text: string): string[] | undefined {
  const lines = text.split(/\r?\n/).filter(line => line.trim());
  const bullet = /^\s*(?:[-*•]|\d+[.)])\s+/;
  if (!lines.length || !lines.every(line => bullet.test(line))) return undefined;
  return lines.map(line => line.replace(bullet, "").trim());
}

function assumptionsList(text: string): string[] | undefined {
  const trimmed = text.trim();
  if (!trimmed) return [];
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    if (/^[\[{"]/.test(trimmed)) {
      const commaSeparated = trimmed.replace(/"(?:[^"\\]|\\.)*"|;/g, token => token === ";" ? "," : token);
      const single = jsonArray(commaSeparated);
      if (single?.every((item): item is string => typeof item === "string")) return single;
      const arrays = trimmed.split(/\r?\n/).filter(line => line.trim()).map(jsonArray);
      if (arrays.every((array): array is string[] => !!array && array.every(item => typeof item === "string"))) return arrays.flat();
      return trimmed.startsWith("[") && trimmed.endsWith("]") ? bulletList(trimmed.slice(1, -1)) : undefined;
    }
    return bulletList(trimmed) ?? [trimmed];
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

function finishRecordList(text: string): unknown[] | undefined {
  const source = text.trim();
  return source.startsWith("[") && source.endsWith("}") ? jsonArray(source + "]") : undefined;
}

function completeInterfaceList(text: string, components: unknown): unknown[] | undefined {
  if (!Array.isArray(components) || !components.length) return undefined;
  const list = finishRecordList(text);
  if (!list || list.length !== components.length) return undefined;
  const expected = new Set(components.map(component => isRecord(component) ? component.name : undefined));
  return expected.size === components.length && list.every(item =>
    isRecord(item) && typeof item.component === "string" && expected.delete(item.component)) ? list : undefined;
}

function circuitOperationList(text: string): unknown[] | undefined {
  const complete = jsonArray(text);
  if (complete) return complete;
  const list = finishRecordList(text);
  if (!list) return undefined;
  const ids = new Set<string>();
  for (const item of list) {
    if (!isRecord(item) || typeof item.type !== "string" || typeof item.operation_id !== "string"
      || !item.operation_id || ids.has(item.operation_id)) return undefined;
    ids.add(item.operation_id);
  }
  return list;
}

function architectureWireFields(value: Record<string, unknown>, schema: unknown): boolean {
  const fields = properties(schema);
  if (!fields.components || !fields.interfaces || Object.hasOwn(value, "components")
    || typeof value.component !== "string" || !Array.isArray(value.interfaces) || value.interfaces.length !== 1) return false;
  const components = jsonArray(value.component);
  const group = value.interfaces[0];
  if (!components || components.length !== 1 || !isRecord(components[0]) || !isRecord(group)
    || typeof components[0].name !== "string" || components[0].name !== group.component
    || Object.hasOwn(group, "constant_context") || typeof value.constant_context !== "string") return false;
  const constantContext = value.constant_context === '""' ? "" : value.constant_context;
  const candidate = { ...value, components, interfaces: [{ ...group, constant_context: constantContext }] };
  delete (candidate as Record<string, unknown>).component;
  delete (candidate as Record<string, unknown>).constant_context;
  if (validateJsonSchemaValue(schema as JsonSchemaNode, candidate).length) return false;
  delete value.component;
  delete value.constant_context;
  Object.assign(value, candidate);
  return true;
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

function circuitWireFields(value: Record<string, unknown>, schema: unknown): boolean {
  let changed = false;
  // Bedrock can omit these redundant fields even when it describes a supported batch.
  if (!Object.hasOwn(value, "title") && typeof value.summary === "string" && value.summary.trim()) {
    value.title = value.summary;
    changed = true;
  }
  if (!Array.isArray(value.operations)) return changed;
  if (properties(schema).title && properties(schema).summary
    && value.supported === true && value.operations.length && value.operations.every(operation =>
    isRecord(operation) && typeof operation.type === "string" && /^[a-z_]+$/.test(operation.type))) {
    if (!Object.hasOwn(value, "summary")) {
      const types = [...new Set(value.operations.map(operation => operation.type.replaceAll("_", " ")))];
      value.summary = types.join(", ");
      changed = true;
    }
    if (!Object.hasOwn(value, "title")) {
      value.title = "Circuit proposal";
      changed = true;
    }
  }
  if (value.supported !== false && value.operations.length > 0
    && typeof value.unsupported_reason === "string" && value.unsupported_reason.trim() === "null") {
    value.unsupported_reason = null;
    changed = true;
  }
  if (!Object.hasOwn(value, "supported") && value.unsupported_reason === null && value.operations.length > 0) {
    value.supported = true;
    changed = true;
  }
  if (!Object.hasOwn(value, "unsupported_reason") && value.supported === true && value.operations.length > 0) {
    value.unsupported_reason = null;
    changed = true;
  }
  const preceding = new Set<string>();
  for (const operation of value.operations) {
    if (!isRecord(operation)) continue;
    // The service applies batches in array order. Preserve any dependence
    // that cannot be represented by the order already supplied.
    if (Array.isArray(operation.dependencies) && operation.dependencies.every(id => typeof id === "string" && preceding.has(id))) {
      delete operation.dependencies;
      changed = true;
    }
    if (typeof operation.operation_id === "string") preceding.add(operation.operation_id);
    for (const field of ["terminal", "instance", "net", "endpoint", "component"]) {
      const wrapped = operation[field];
      if (isRecord(wrapped) && Object.keys(wrapped).length === 1 && isRecord(wrapped[field])) {
        operation[field] = wrapped[field];
        changed = true;
      }
    }
    if (operation.type === "add_instance" && isRecord(operation.instance)
      && Array.isArray(operation.instance.parameter_values) && operation.instance.parameter_values.length === 0) {
      operation.instance.parameter_values = {};
      changed = true;
    }
    const endpoints = operation.type === "create_net" || operation.type === "update_net"
      ? (isRecord(operation.net) && Array.isArray(operation.net.endpoints) ? operation.net.endpoints : [])
      : operation.type === "connect_endpoint" || operation.type === "disconnect_endpoint" ? [operation.endpoint] : [];
    for (const endpoint of endpoints) {
      if (isRecord(endpoint) && (endpoint.kind === "instance" || endpoint.kind === "boundary") && endpoint.slice === null) {
        delete endpoint.slice;
        changed = true;
      }
    }
  }
  return changed;
}

function toolForStructuredText(options: GenerateOptions): ToolSchema | undefined {
  const tools = options.tools ?? [];
  if (tools.length === 1 && tools[0]?.name === "structured_output") return tools[0];
  const circuit = tools.find(tool => tool.name === "prepare_circuit_proposal");
  const read = options.messages.at(-2)?.content.find(block => block.type === "tool-call" && block.name === "get_bound_context");
  if (read?.type !== "tool-call") return undefined;
  const lastMessage = options.messages.at(-1);
  const observed = lastMessage?.role === "tool" && !lastMessage.isError && lastMessage.toolCallId === read.id;
  return observed ? circuit : undefined;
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
  const textTool = toolForStructuredText(options);
  let highestIndex = -1;
  let calledTool = false;
  const completedText: string[] = [];
  for await (const chunk of next()) {
    if (textTool) {
      if ("index" in chunk) highestIndex = Math.max(highestIndex, chunk.index);
      if (chunk.type === "tool-call-delta" || (chunk.type === "block-end" && chunk.block.type === "tool-call")) calledTool = true;
      if (chunk.type === "block-end" && chunk.block.type === "text" && chunk.block.text.trim()) completedText.push(chunk.block.text);
      if (chunk.type === "finish" && chunk.reason.kind === "stop" && !calledTool && completedText.length === 1) {
        const body = completedText[0]!.trim();
        const json = /^```(?:json)?\s*\n([\s\S]+)\n```$/i.exec(body)?.[1] ?? body;
        const parsed = argumentsRecord(json);
        const circuit = textTool.name === "prepare_circuit_proposal";
        if (circuit && parsed && typeof parsed.operations === "string") {
          parsed.operations = circuitOperationList(parsed.operations) ?? parsed.operations;
        }
        if (circuit && (parsed?.supported !== true || !Array.isArray(parsed.operations) || !parsed.operations.length)) {
          yield chunk;
          continue;
        }
        if (circuit && parsed) circuitWireFields(parsed, textTool.parameters);
        const schema = textTool.parameters as JsonSchemaNode;
        const wrapped = !circuit && parsed && !Object.hasOwn(parsed, "value") && Object.hasOwn(properties(schema), "value")
          ? { value: parsed } : undefined;
        const args = parsed && !validateJsonSchemaValue(schema, parsed).length ? parsed
          : wrapped && !validateJsonSchemaValue(schema, wrapped).length ? wrapped : undefined;
        if (args) {
          const index = highestIndex + 1;
          yield { type: "block-start", index, blockType: "tool-call" };
          yield { type: "block-end", index, block: { type: "tool-call",
            id: ToolCallId("spec-json-" + randomUUID()), name: textTool.name, arguments: JSON.stringify(args) } };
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
    const value = selected?.nested && args && Object.hasOwn(args, "value") ? args.value : args;
    let changed = false;
    if (isRecord(value)) {
      for (const field of fields) {
        if (typeof value[field] !== "string") continue;
        const encoded = value[field];
        const decoded = field === "assumptions" ? assumptionsList(encoded)
          : chunk.block.name === "prepare_circuit_proposal" && field === "operations" ? circuitOperationList(encoded)
          : jsonArray(encoded) ?? (chunk.block.name === "structured_output" && field === "interfaces"
            ? completeInterfaceList(encoded, value.components) : undefined);
        if (decoded === undefined) continue;
        value[field] = decoded;
        changed = true;
      }
      if (chunk.block.name === "prepare_circuit_proposal" && circuitWireFields(value, selected?.schema)) changed = true;
      if (chunk.block.name === "structured_output" && architectureWireFields(value, selected?.schema)) changed = true;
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
