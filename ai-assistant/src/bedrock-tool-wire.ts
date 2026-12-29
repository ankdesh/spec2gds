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
  if (!trimmed || trimmed === "[].") return [];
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
  const repaired = repairOperationArray(text);
  if (!repaired) return undefined;
  const complete = jsonArray(text);
  if (complete) return complete;
  const ids = new Set<string>();
  for (const item of repaired) {
    const opId = isRecord(item) ? (typeof item.operation_id === "string" ? item.operation_id : typeof item.id === "string" ? item.id : undefined) : undefined;
    if (!isRecord(item) || typeof item.type !== "string" || !opId || ids.has(opId)) return undefined;
    ids.add(opId);
  }
  return repaired;
}

/** Accept complete arrays or a single missing closing bracket without dropping content. */
function repairOperationArray(text: string): unknown[] | undefined {
  return jsonArray(text) ?? finishRecordList(text);
}

/** Trim accidental leading/trailing whitespace on keys emitted by Bedrock models. */
function trimObjectKeys(value: unknown): boolean {
  if (Array.isArray(value)) {
    let changed = false;
    for (const item of value) if (trimObjectKeys(item)) changed = true;
    return changed;
  }
  if (!isRecord(value)) return false;
  let changed = false;
  for (const key of Object.keys(value)) {
    const trimmed = key.trim();
    const targetKey = trimmed && trimmed !== "__proto__" && trimmed !== key && !Object.hasOwn(value, trimmed) ? trimmed : key;
    if (targetKey !== key) {
      value[targetKey] = value[key];
      delete value[key];
      changed = true;
    }
    if (trimObjectKeys(value[targetKey])) changed = true;
  }
  return changed;
}

function specDraftWireFields(value: Record<string, unknown>, schema: unknown): boolean {
  let changed = false;
  const fields = properties(schema);
  if (fields.operations && fields.rationale && !Object.hasOwn(value, "rationale") && typeof value.rational === "string") {
    value.rationale = value.rational;
    delete value.rational;
    changed = true;
  }
  if (fields.assumptions && isRecord(fields.assumptions) && fields.assumptions.type === "array" && typeof value.assumptions === "string") {
    const decoded = assumptionsList(value.assumptions);
    if (decoded !== undefined) { value.assumptions = decoded; changed = true; }
  }
  if (fields.operations && !Object.hasOwn(value, "supported") && typeof value.status === "string") {
    const normalizedStatus = value.status.trim().toLowerCase();
    if (normalizedStatus === "supported" || normalizedStatus === "unsupported") {
      value.supported = normalizedStatus === "supported";
      delete value.status;
      changed = true;
    }
  }
  if (fields.operations && value.supported === true && value.unsupported_reason === "") {
    value.unsupported_reason = null;
    changed = true;
  }
  if (fields.title && value.supported === true && (typeof value.title !== "string" || !value.title.trim())
    && typeof value.summary === "string" && value.summary.trim()) {
    value.title = value.summary.trim().slice(0, 120);
    changed = true;
  }
  if (Array.isArray(value.operations)) {
    for (const op of value.operations) {
      if (!isRecord(op)) continue;
      if (typeof op.type !== "string") {
        if (typeof op.op === "string" && op.op.trim()) {
          op.type = op.op;
          delete op.op;
          changed = true;
        } else if (typeof op.kind === "string" && /^(?:create_entity|set_entity_metadata|upsert_|delete_|set_internal_design|set_narrative_entity_links|reorder_)/.test(op.kind)) {
          op.type = op.kind;
          delete op.kind;
          changed = true;
        }
      }

    }
  }
  if (fields.supported && fields.unsupported_reason && fields.operations
    && value.unsupported_reason === null && Array.isArray(value.operations) && value.operations.length) {
    const candidate = { ...value };
    if (!Object.hasOwn(candidate, "supported") && !Object.hasOwn(candidate, "status")) candidate.supported = true;
    if (candidate.supported === true && !Object.hasOwn(candidate, "title")
      && typeof candidate.summary === "string" && candidate.summary.trim()) {
      candidate.title = candidate.summary.trim().slice(0, 120);
    }
    // Preserve the revision check when the model copies the context field name.
    if (fields.base_source_revision_hash && !fields.source_revision_hash
      && typeof candidate.source_revision_hash === "string"
      && (!Object.hasOwn(candidate, "base_source_revision_hash") || candidate.base_source_revision_hash === candidate.source_revision_hash)) {
      candidate.base_source_revision_hash = candidate.source_revision_hash;
      delete candidate.source_revision_hash;
    }
    // Some metadata edits repeat the exact operation text at the draft level.
    if (!fields.description && typeof candidate.description === "string"
      && value.operations.length === 1 && isRecord(value.operations[0])
      && value.operations[0].type === "set_entity_metadata" && value.operations[0].description === candidate.description) {
      delete candidate.description;
    }
    if (!validateJsonSchemaValue(schema as JsonSchemaNode, candidate).length) {
      if (!Object.hasOwn(candidate, "source_revision_hash") && Object.hasOwn(value, "source_revision_hash")) {
        delete value.source_revision_hash;
        changed = true;
      }
      if (!Object.hasOwn(candidate, "description") && Object.hasOwn(value, "description")) {
        delete value.description;
        changed = true;
      }
      if (Object.keys(candidate).some(key => candidate[key] !== value[key])) changed = true;
      Object.assign(value, candidate);
    }
  }
  return changed;
}

function architectureWireFields(value: Record<string, unknown>, schema: unknown): boolean {
  const fields = properties(schema);
  if (fields.components && fields.interfaces && typeof value.components === "string") {
    const source = value.components.trim();
    const components = jsonArray(source) ?? (source.startsWith("[{") && source.endsWith("]}")
      ? jsonArray(source.slice(0, -2) + "}]") : undefined);
    const interfaces = typeof value.interfaces === "string"
      ? jsonArray(value.interfaces) ?? completeInterfaceList(value.interfaces, components)
      : value.interfaces;
    if (components?.length === 1 && isRecord(components[0]) && Array.isArray(interfaces) && interfaces.length === 1
      && isRecord(interfaces[0]) && components[0].name === interfaces[0].component
      && !validateJsonSchemaValue(schema as JsonSchemaNode, { ...value, components, interfaces }).length) {
      Object.assign(value, { components, interfaces });
      return true;
    }
  }
  if (fields.components && fields.assumptions && fields.open_questions && typeof value.assumptions === "string") {
    // Some responses serialize these two neighboring architecture fields together.
    const decoded = argumentsRecord(`{"assumptions":${value.assumptions}}`);
    if (decoded && Object.keys(decoded).length === 2 && Array.isArray(decoded.assumptions)
      && Array.isArray(decoded.open_questions)
      && (!Object.hasOwn(value, "open_questions") || JSON.stringify(value.open_questions) === JSON.stringify(decoded.open_questions))
      && !validateJsonSchemaValue(schema as JsonSchemaNode, { ...value, ...decoded }).length) {
      Object.assign(value, decoded);
      return true;
    }
  }
  if (!fields.components || !fields.interfaces || !Array.isArray(value.interfaces) || value.interfaces.length !== 1) return false;
  const group = value.interfaces[0];
  if (!isRecord(group) || typeof group.component !== "string" || !group.component.trim()) return false;

  const candidate = { ...value };
  if (!Object.hasOwn(value, "components")) {
    if (typeof value.component === "string") {
      const components = jsonArray(value.component);
      if (!components || components.length !== 1 || !isRecord(components[0]) || components[0].name !== group.component) return false;
      candidate.components = components;
      delete candidate.component;
    } else if (!Object.hasOwn(value, "component") && Array.isArray(value.designs) && value.designs.length === 0) {
      // In a single-leaf plan the one interface already supplies the required Component name.
      candidate.components = [{ name: group.component }];
    }
  }
  if (!Object.hasOwn(group, "constant_context") && typeof value.constant_context === "string") {
    const constantContext = value.constant_context === '""' ? "" : value.constant_context;
    candidate.interfaces = [{ ...group, constant_context: constantContext }];
    delete candidate.constant_context;
  }
  if (candidate.components === value.components && candidate.interfaces === value.interfaces) return false;
  if (validateJsonSchemaValue(schema as JsonSchemaNode, candidate).length) return false;
  if (!Object.hasOwn(candidate, "component")) delete value.component;
  if (!Object.hasOwn(candidate, "constant_context")) delete value.constant_context;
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
  const idAliases = ["-operation_id", "_operation_id"];
  const withCanonicalIds = value.operations.map(operation => {
    if (!isRecord(operation)) return operation;
    const aliases = idAliases.filter(alias => Object.hasOwn(operation, alias));
    const [alias] = aliases;
    if (!alias || aliases.length !== 1 || Object.hasOwn(operation, "operation_id") || Object.hasOwn(operation, "id")) return operation;
    const id = operation[alias];
    if (typeof id !== "string" || !id.trim()) return operation;
    const candidate: Record<string, unknown> = { ...operation, operation_id: id };
    delete candidate[alias];
    return candidate;
  });
  let operations = value.operations;
  if (withCanonicalIds.some((operation, index) => operation !== operations[index])) {
    const ids = withCanonicalIds.filter(isRecord).map(operation => operation.operation_id ?? operation.id).filter(id => typeof id === "string");
    if (new Set(ids).size === ids.length) {
      operations = withCanonicalIds;
      value.operations = operations;
      changed = true;
    }
  }
  const preceding = new Set<string>();
  for (const operation of operations) {
    if (!isRecord(operation)) continue;
    // Bedrock models frequently emit "id" instead of or alongside "operation_id" on Circuit operations.
    if (typeof operation.id === "string" && (operation.operation_id === undefined || operation.operation_id === operation.id)) {
      if (operation.operation_id === undefined) operation.operation_id = operation.id;
      delete operation.id;
      changed = true;
    }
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
      if (chunk.type === "finish" && chunk.reason.kind === "stop" && !calledTool && completedText.length >= 1) {
        const body = completedText.join("\n").trim();
        const json = /^```(?:json)?\s*\n([\s\S]+)\n```$/i.exec(body)?.[1]?.trim() ?? body;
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
        if (!circuit && parsed) {
          const selected = selectedPayload(textTool);
          const value = selected?.nested && Object.hasOwn(parsed, "value") ? parsed.value : parsed;
          if (isRecord(value)) {
            specDraftWireFields(value, selected?.schema);
            architectureWireFields(value, selected?.schema);
          }
        }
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
    const shouldInspect = fields.length > 0 || chunk.block.name === "structured_output"
      || chunk.block.name === "prepare_circuit_proposal" || chunk.block.name === "flow_edit_spec"
      || chunk.block.name === "get_bound_context";
    const args = shouldInspect ? argumentsRecord(chunk.block.arguments) : undefined;
    const value = selected?.nested && args && Object.hasOwn(args, "value") ? args.value : args;
    let changed = false;
    if (isRecord(value)) {
      if ((chunk.block.name === "structured_output" || chunk.block.name === "prepare_circuit_proposal")
        && trimObjectKeys(value)) changed = true;
      for (const field of fields) {
        if (typeof value[field] === "string") {
          const encoded = value[field];
          const decoded = field === "assumptions" ? assumptionsList(encoded)
            : chunk.block.name === "prepare_circuit_proposal" && field === "operations" ? circuitOperationList(encoded)
            : chunk.block.name === "structured_output" && field === "operations" ? repairOperationArray(encoded)
            : jsonArray(encoded) ?? (field === "open_questions" && encoded.trim() === "[]]" ? [] : undefined)
              ?? (chunk.block.name === "structured_output" && field === "interfaces"
              ? completeInterfaceList(encoded, value.components) : undefined);
          if (decoded !== undefined) {
            value[field] = decoded;
            changed = true;
          }
        }
        if ((field === "operations" || field === "assumptions")
          && Array.isArray(value[field]) && value[field].some(Array.isArray)) {
          value[field] = value[field].flat();
          changed = true;
        }
      }
      if (chunk.block.name === "prepare_circuit_proposal" && circuitWireFields(value, selected?.schema)) changed = true;
      if (chunk.block.name === "structured_output" && specDraftWireFields(value, selected?.schema)) changed = true;
      if (chunk.block.name === "structured_output" && architectureWireFields(value, selected?.schema)) changed = true;
      if (chunk.block.name === "get_bound_context") {
        if (value.cursor === null || value.cursor === "") { delete value.cursor; changed = true; }
        if (Array.isArray(value.entity_ids) && value.entity_ids.length === 0) {
          delete value.entity_ids;
          changed = true;
        }
      }
    }
    yield changed ? { ...chunk, block: { ...chunk.block, arguments: JSON.stringify(args) } } : chunk;
  }
}
