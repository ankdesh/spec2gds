import assert from "node:assert/strict";
import test from "node:test";
import { createAssistantMessage, createToolResultMessage, ToolCallId, type GenerateOptions, type StreamChunk, type ToolSchema } from "@ankdesh/dsh-llm";
import { bedrockToolWire } from "../src/bedrock-tool-wire.js";

const schema = { type: "object", properties: {
  assumptions: { type: "array", items: { type: "string" } },
  operations: { type: "array", items: { type: "object" } },
} };
const circuit: ToolSchema = { name: "prepare_circuit_proposal", description: "", parameters: schema };
const directFlow: ToolSchema = { name: "structured_output", description: "", parameters: schema };
const flow: ToolSchema = { name: "structured_output", description: "", parameters: { properties: { value: schema } } };

async function dispatch(tool: ToolSchema, args: unknown, provider = "amazon-bedrock") {
  const options: GenerateOptions = { provider, model: "test", tools: [tool], messages: [] };
  const raw = JSON.stringify(args);
  const block = { type: "tool-call" as const, name: tool.name, id: ToolCallId("call"), arguments: raw };
  let providerCalls = 0;
  const chunks = await Array.fromAsync(bedrockToolWire(options, async function* (): AsyncIterable<StreamChunk> {
    providerCalls++;
    yield { type: "tool-call-delta", index: 0, id: block.id, name: block.name, argumentsDelta: raw };
    yield { type: "block-end", index: 0, block };
  }));
  assert.equal(providerCalls, 1);
  assert.equal(chunks[0]?.type === "tool-call-delta" && chunks[0].argumentsDelta, raw, "Keep raw provider evidence");
  const end = chunks[1];
  assert.ok(end?.type === "block-end" && end.block.type === "tool-call");
  return JSON.parse(end.block.arguments);
}

test("Bedrock prose assumptions survive Circuit and Spec admission without another model call", async () => {
  const operations = [{ type: "upsert" }];
  assert.deepEqual(await dispatch(circuit, { assumptions: "1. Use the source clock.\n2. Keep the ports.", operations }),
    { assumptions: ["Use the source clock.", "Keep the ports."], operations });
  assert.deepEqual(await dispatch(directFlow, { assumptions: '["Keep SV."]', operations }),
    { assumptions: ["Keep SV."], operations });
  assert.deepEqual(await dispatch(flow, { value: { assumptions: '["Keep SV."]', operations } }),
    { value: { assumptions: ["Keep SV."], operations } });
  assert.deepEqual(await dispatch(circuit, { assumptions: [], operations: JSON.stringify(operations) }),
    { assumptions: [], operations });
  assert.deepEqual(await dispatch(flow, { value: { assumptions: "", operations } }),
    { value: { assumptions: [], operations } });
  assert.deepEqual(await dispatch(flow, { assumptions: "Keep SV.", operations: JSON.stringify(operations) }),
    { assumptions: ["Keep SV."], operations });
});

test("the transport preserves unrelated values and lets schema admission reject other invalid types", async () => {
  for (const assumptions of ['[1]', '{"wrong":true}', '["broken"', [true], ["Already valid."]]) {
    assert.deepEqual(await dispatch(circuit, { assumptions }), { assumptions });
  }
  assert.deepEqual(await dispatch(circuit, { assumptions: "- Pass through." }, "openai"), { assumptions: "- Pass through." });
  assert.deepEqual(await dispatch({ ...circuit, name: "other" }, { assumptions: "- Unrelated." }), { assumptions: "- Unrelated." });
  assert.deepEqual(await dispatch(flow, { value: { assumptions: "Keep SV.", operations: "malformed" } }),
    { value: { assumptions: ["Keep SV."], operations: "malformed" } });
});

test("Circuit wire conversion uses explicit intent and preserves proposed operations", async () => {
  const operation = { type: "add_instance", instance: { id: "u_low", parameter_values: [] } };
  assert.deepEqual(await dispatch(circuit, { unsupported_reason: null, summary: "Place instance", operations: [operation] }), {
    supported: true, unsupported_reason: null, title: "Place instance", summary: "Place instance",
    operations: [{ type: "add_instance", instance: { id: "u_low", parameter_values: {} } }],
  });
  const contradiction = { supported: false, unsupported_reason: "Missing inputs", operations: [{ type: "add_instance", instance: { parameter_values: [5] } }] };
  assert.deepEqual(await dispatch(circuit, contradiction), contradiction);
});

test("Circuit whole-terminal null slices are omitted without changing explicit ranges", async () => {
  const whole = { kind: "instance", instance_id: "u_add", terminal_id: "sum" };
  const range = { kind: "boundary", terminal_id: "bus", slice: { lsb: 32, width: 32 } };
  const batch = { operations: [
    { type: "create_net", net: { id: "sum", endpoints: [{ ...whole, slice: null }, range] } },
    { type: "update_net", net: { id: "existing", endpoints: [{ ...whole, slice: null }] } },
    { type: "connect_endpoint", net_id: "existing", endpoint: { ...whole, slice: null } },
  ] };
  assert.deepEqual(await dispatch(circuit, batch), { operations: [
    { type: "create_net", net: { id: "sum", endpoints: [whole, range] } },
    { type: "update_net", net: { id: "existing", endpoints: [whole] } },
    { type: "connect_endpoint", net_id: "existing", endpoint: whole },
  ] });
});

test("a supported Circuit batch keeps its order and any unsatisfied dependency", async () => {
  const first = { operation_id: "port", type: "add_boundary_terminal" };
  const second = { operation_id: "net", type: "create_net", dependencies: ["port"] };
  const forward = { operation_id: "later", type: "create_net", dependencies: ["missing"] };
  assert.deepEqual(await dispatch(circuit, { supported: true, operations: [first, second, forward] }), {
    supported: true, unsupported_reason: null, operations: [first, { operation_id: "net", type: "create_net" }, forward],
  });
  const encodedNull = { unsupported_reason: "null\n", operations: [first] };
  assert.deepEqual(await dispatch(circuit, encodedNull), { supported: true, unsupported_reason: null, operations: [first] });
  const unsupported = { supported: false, unsupported_reason: "null", operations: [] };
  assert.deepEqual(await dispatch(circuit, unsupported), unsupported);
});

test("Bedrock decodes consecutive assumption arrays and a redundant Circuit payload wrapper", async () => {
  const terminal = { id: "cout", label: "cout", direction: "output", width: 1, category: "port" };
  const nested = { operation_id: "port", type: "add_boundary_terminal", terminal: { terminal } };
  const ambiguous = { ...nested, terminal: { terminal, other: "keep" } };
  assert.deepEqual(await dispatch(circuit, { assumptions: '["Keep the net."]\n["Expose the bit."]', operations: [nested, ambiguous] }), {
    assumptions: ["Keep the net.", "Expose the bit."],
    operations: [{ ...nested, terminal }, ambiguous],
  });
  const delimited = { assumptions: '["Keep req; preserve code."; "Retain valid."]', operations: [] };
  assert.deepEqual(await dispatch(circuit, delimited), { ...delimited, assumptions: ["Keep req; preserve code.", "Retain valid."] });
  const bullets = { assumptions: '[- First item.\n- Second item.]', operations: [] };
  assert.deepEqual(await dispatch(circuit, bullets), { ...bullets, assumptions: ["First item.", "Second item."] });
  const invalid = { assumptions: '["text"]\n[1]', operations: [] };
  assert.deepEqual(await dispatch(circuit, invalid), invalid);
});

test("Circuit operation arrays recover only complete, uniquely identified objects", async () => {
  const operation = { type: "create_net", operation_id: "net" };
  const finished = { operations: [operation] };
  assert.deepEqual(await dispatch(circuit, { operations: "[" + JSON.stringify(operation) }), finished);
  const duplicates = { operations: "[" + [operation, operation].map(value => JSON.stringify(value)).join(",") };
  assert.deepEqual(await dispatch(circuit, duplicates), duplicates);
  const incomplete = { operations: '[{"type":"create_net"' };
  assert.deepEqual(await dispatch(circuit, incomplete), incomplete);
});

test("Bedrock never truncates malformed operation arrays or discards conflicting IDs", async () => {
  const malformed = '[{"type":"add_instance","operation_id":"a"}],{"type":"add_instance","operation_id":"b"}]';
  assert.deepEqual(await dispatch(circuit, { operations: malformed }), { operations: malformed });
  const conflicting = { type: "create_net", id: "first", operation_id: "second" };
  const result = await dispatch(circuit, { supported: false, operations: [conflicting] });
  assert.deepEqual(result.operations, [conflicting]);
});

test("Bedrock preserves unsupported Design fields for schema validation", async () => {
  const operation = {
    type: "create_entity", kind: "design", name: "top",
    description: "Keep this description", parameters: [{ name: "WIDTH", value: "8" }],
  };
  const result = await dispatch(directFlow, { operations: [operation] });
  assert.deepEqual(result.operations, [operation]);
});

test("a missing architecture array delimiter can be recovered when every named interface is present", async () => {
  const properties = { components: { type: "array" }, interfaces: { type: "array" } };
  const tool = { ...flow, parameters: { properties: { value: { type: "object", properties } } } };
  const components = [{ name: "adder" }];
  const group = { component: "adder", ports: [] };
  const interfaces = "[" + JSON.stringify(group);
  assert.deepEqual(await dispatch(tool, { components, interfaces }), { components, interfaces: [group] });
  const incomplete = { components: [...components, { name: "reg" }], interfaces };
  assert.deepEqual(await dispatch(tool, incomplete), incomplete);
});

test("a missing context selection is distinct from a supplied cursor", async () => {
  const tool = { name: "get_bound_context", description: "", parameters: { properties: {
    cursor: { type: "string" }, entity_ids: { type: "array", items: { type: "string" } },
  } } };
  assert.deepEqual(await dispatch(tool, { cursor: null, entity_ids: [] }), {});
  assert.deepEqual(await dispatch(tool, { cursor: "invalid-token", entity_ids: ["component_1"] }),
    { cursor: "invalid-token", entity_ids: ["component_1"] });
});

test("a sole structured flow tool accepts a complete validated JSON response without another request", async () => {
  const options: GenerateOptions = { provider: "amazon-bedrock", model: "test", tools: [directFlow], messages: [] };
  const sample = { assumptions: ["Keep SV."], operations: [{ type: "set_document_title", title: "Updated title" }] };
  const body = "```json\n" + JSON.stringify(sample) + "\n```";
  const dispatchText = (text: string, tools = [directFlow]) => Array.fromAsync(bedrockToolWire({ ...options, tools }, async function* (): AsyncIterable<StreamChunk> {
    yield { type: "block-start", index: 0, blockType: "text" };
    yield { type: "block-end", index: 0, block: { type: "text", text } };
    yield { type: "usage", usage: { inputTokens: 100, outputTokens: 25 } };
    yield { type: "finish", reason: { kind: "stop" } };
  }));
  const recovered = await dispatchText(body);
  assert.deepEqual(recovered[1], { type: "block-end", index: 0, block: { type: "text", text: body } });
  assert.deepEqual(recovered[2], { type: "usage", usage: { inputTokens: 100, outputTokens: 25 } });
  assert.deepEqual(recovered[3], { type: "block-start", index: 1, blockType: "tool-call" });
  const call = recovered[4];
  assert.ok(call?.type === "block-end" && call.block.type === "tool-call");
  assert.deepEqual(JSON.parse(call.block.arguments), sample);
  assert.deepEqual(recovered[5], { type: "finish", reason: { kind: "tool-calls" } });
  const wrappedFlow = { ...flow, parameters: { type: "object", properties: { value: schema },
    required: ["value"], additionalProperties: false } };
  const wrapped = (await dispatchText(body, [wrappedFlow]))[4];
  assert.ok(wrapped?.type === "block-end" && wrapped.block.type === "tool-call");
  assert.deepEqual(JSON.parse(wrapped.block.arguments), { value: sample });
  assert.equal((await dispatchText("I would edit this Spec.")).length, 4);
  assert.equal((await dispatchText('{"operations":"wrong shape"}')).length, 4);
});

test("valid Circuit text becomes a proposal only after the matching context result", async () => {
  const callId = ToolCallId("read");
  const read = createAssistantMessage({ source: { provider: "amazon-bedrock", model: "test" },
    content: [{ type: "tool-call", name: "get_bound_context", id: callId, arguments: "{}" }] });
  const observation = createToolResultMessage({ callId, isError: false, content: [{ type: "text", text: "{}" }] });
  const tool = { ...circuit, parameters: { ...schema, properties: {
    ...schema.properties, supported: { type: "boolean" }, unsupported_reason: { type: "null" },
  }, additionalProperties: false, required: ["assumptions", "operations", "supported", "unsupported_reason"] } };
  const args = { supported: true, unsupported_reason: null, assumptions: [], operations: [{ type: "create_net" }] };
  const dispatch = (messages: GenerateOptions["messages"], value: unknown) => Array.fromAsync(
    bedrockToolWire({ provider: "amazon-bedrock", model: "test", tools: [tool], messages }, async function* () {
      yield { type: "block-start", index: 0, blockType: "text" } as const;
      yield { type: "block-end", index: 0, block: { type: "text", text: JSON.stringify(value) } } as const;
      yield { type: "finish", reason: { kind: "stop" } } as const;
    }));
  const accepted = (await dispatch([read, observation], args))[3];
  assert.ok(accepted?.type === "block-end" && accepted.block.type === "tool-call");
  assert.equal(accepted.block.name, "prepare_circuit_proposal");
  assert.deepEqual(JSON.parse(accepted.block.arguments), args);
  assert.equal((await dispatch([read], args)).length, 3);
  assert.equal((await dispatch([read, observation], { ...args, supported: false })).length, 3);
});

test("Bedrock recovers only equivalent architecture and Circuit display fields", async () => {
  const architectureSchema = {
    type: "object", additionalProperties: false, required: ["components", "interfaces"],
    properties: {
      components: { type: "array", items: { type: "object" } },
      interfaces: { type: "array", items: {
        type: "object", required: ["component", "constant_context"],
        properties: { component: { type: "string" }, constant_context: { type: "string" } },
      } },
    },
  };
  const architectureTool: ToolSchema = {
    ...flow, parameters: { properties: { value: architectureSchema } },
  };
  const components = [{ name: "timer8" }];
  const source = { component: JSON.stringify(components), constant_context: '""',
    interfaces: [{ component: "timer8" }] };
  assert.deepEqual(await dispatch(architectureTool, { value: source }),
    { value: { components, interfaces: [{ component: "timer8", constant_context: "" }] } });
  const mismatch = { ...source, interfaces: [{ component: "other" }] };
  assert.deepEqual(await dispatch(architectureTool, { value: mismatch }), { value: mismatch });

  const operations = [{ type: "add_boundary_terminal" }, { type: "connect_endpoint" }];
  const circuitWithDisplayFields = { ...circuit, parameters: {
    ...schema, properties: { ...schema.properties, title: { type: "string" }, summary: { type: "string" } },
  } };
  assert.deepEqual(await dispatch(circuitWithDisplayFields, { supported: true, operations }),
    { supported: true, unsupported_reason: null, title: "Circuit proposal",
      summary: "add boundary terminal, connect endpoint", operations });
});

test("Bedrock restores the supported flag for an otherwise complete Spec edit", async () => {
  const valueSchema = {
    type: "object", additionalProperties: false, required: ["supported", "unsupported_reason", "operations"],
    properties: {
      supported: { type: "boolean" },
      unsupported_reason: { oneOf: [{ type: "string" }, { type: "null" }] },
      operations: { type: "array", items: { type: "object", required: ["type"], properties: { type: { type: "string", const: "set_entity_metadata" } } } },
    },
  };
  const tool = { ...flow, parameters: { properties: { value: valueSchema } } };
  const value = { unsupported_reason: null, operations: [{ type: "set_entity_metadata", description: "Keep the RTL." }] };
  assert.deepEqual(await dispatch(tool, { value }), { value: { ...value, supported: true } });
  for (const ambiguous of [
    { ...value, operations: [] },
    { ...value, operations: [{ type: "unknown" }] },
    { ...value, unsupported_reason: "Outside the current Spec" },
    { ...value, supported: false },
  ]) {
    assert.deepEqual(await dispatch(tool, { value: ambiguous }), { value: ambiguous });
  }
});

test("Bedrock normalizes metadata drafts while retaining the revision and description", async () => {
  const { nodes } = JSON.parse((await import("node:fs")).readFileSync(
    new URL("../profile/catalog/flows/edit_spec.yaml", import.meta.url), "utf8",
  ));
  const tool = { ...flow, parameters: { properties: { value: nodes.find((node: { id: string }) => node.id === "draft").outputSchema } } };
  const operations = [{ type: "set_entity_metadata", description: "Preserved text. Appended detail." }];
  const value = { unsupported_reason: null, summary: "Append detail", rationale: "Designer requested it.",
    assumptions: "[].", source_revision_hash: "sha256:source", description: operations[0]!.description, operations };
  assert.deepEqual(await dispatch(tool, { value }), { value: {
    supported: true, unsupported_reason: null, title: value.summary, summary: value.summary, rationale: value.rationale,
    assumptions: [], base_source_revision_hash: value.source_revision_hash, operations,
  } });
  const conflictingRevision = { ...value, base_source_revision_hash: "sha256:other" };
  assert.deepEqual(await dispatch(tool, { value: conflictingRevision }), { value: { ...conflictingRevision, assumptions: [] } });
  const distinctDescription = { ...value, description: "Different text" };
  assert.deepEqual(await dispatch(tool, { value: distinctDescription }), { value: { ...distinctDescription, assumptions: [] } });
});

test("Bedrock corrects malformed Circuit operation ID keys without replacing supplied IDs", async () => {
  const operation = { type: "add_boundary_terminal", terminal: { id: "a" } };
  const first = { ...operation, "-operation_id": "add_a" };
  const second = { ...operation, _operation_id: "add_b" };
  const batch = { supported: true, unsupported_reason: null };
  assert.deepEqual(await dispatch(circuit, { ...batch, operations: [first, second] }), {
    ...batch, operations: [{ ...operation, operation_id: "add_a" }, { ...operation, operation_id: "add_b" }],
  });
  for (const operations of [
    [first, { ...operation, operation_id: "add_a" }],
    [{ ...first, operation_id: "explicit" }],
    [{ ...first, _operation_id: "other" }],
  ]) {
    const args = { ...batch, operations };
    assert.deepEqual(await dispatch(circuit, args), args);
  }
});

test("Bedrock recovers only the supplied name and constant context of a single leaf", async () => {
  const architectureSchema = {
    type: "object", additionalProperties: false, required: ["components", "designs", "interfaces"],
    properties: {
      components: { type: "array", items: { type: "object", required: ["name"], properties: { name: { type: "string" } } } },
      designs: { type: "array" },
      interfaces: { type: "array", items: {
        type: "object", required: ["component", "constant_context"],
        properties: { component: { type: "string" }, constant_context: { type: "string" } },
      } },
    },
  };
  const tool = { ...flow, parameters: { properties: { value: architectureSchema } } };
  const timer = { designs: [], interfaces: [{ component: "timer8", constant_context: "" }] };
  assert.deepEqual(await dispatch(tool, { value: timer }), { value: { ...timer, components: [{ name: "timer8" }] } });
  const incrementer = { designs: [], interfaces: [{ component: "inc8" }], constant_context: "" };
  assert.deepEqual(await dispatch(tool, { value: incrementer }), {
    value: { designs: [], components: [{ name: "inc8" }], interfaces: [{ component: "inc8", constant_context: "" }] },
  });
  for (const incomplete of [
    { ...incrementer, constant_context: undefined },
    { ...timer, designs: [{ name: "top" }] },
    { ...timer, interfaces: [...timer.interfaces, { component: "other", constant_context: "" }] },
  ]) {
    const value = JSON.parse(JSON.stringify(incomplete));
    assert.deepEqual(await dispatch(tool, { value }), { value });
  }
});

test("Bedrock repairs matching single-leaf architecture delimiters without losing fields", async () => {
  const { nodes } = JSON.parse((await import("node:fs")).readFileSync(
    new URL("../profile/catalog/flows/architecture.yaml", import.meta.url), "utf8",
  ));
  const tool = { ...flow, parameters: { properties: { value: nodes.find((node: { id: string }) => node.id === "draft").outputSchema } } };
  const component = { name: "fifo", purpose: "Buffer transfers." };
  const group = { component: "fifo", ports: [], parameters: [], constant_context: "" };
  const value = { title: "FIFO", designs: [], components: "[" + JSON.stringify(component).slice(0, -1) + "]}",
    interfaces: "[" + JSON.stringify(group) };
  assert.deepEqual(await dispatch(tool, { value }), { value: { ...value, components: [component], interfaces: [group] } });
  const mismatch = { ...value, interfaces: "[" + JSON.stringify({ ...group, component: "other" }) };
  assert.deepEqual(await dispatch(tool, { value: mismatch }), { value: mismatch });
});

test("Bedrock preserves a description edit when repairing the rationale field name", async () => {
  const { nodes } = JSON.parse((await import("node:fs")).readFileSync(
    new URL("../profile/catalog/flows/edit_spec.yaml", import.meta.url), "utf8",
  ));
  const tool = { ...flow, parameters: { properties: { value: nodes.find((node: { id: string }) => node.id === "draft").outputSchema } } };
  const operations = [{ operation_id: "append", type: "set_entity_metadata",
    entity: { document_id: "doc", entity_kind: "component", entity_id: "counter" }, description: "Original text. Added detail." }];
  assert.deepEqual(await dispatch(tool, { value: { operations, rational: "Explain the saved implementation." } }),
    { value: { operations, rationale: "Explain the saved implementation." } });
  const contradiction = { operations, rational: "First", rationale: "Second" };
  assert.deepEqual(await dispatch(tool, { value: contradiction }), { value: contradiction });
});

test("Bedrock separates architecture assumptions from an encoded adjacent question list", async () => {
  const { nodes } = JSON.parse((await import("node:fs")).readFileSync(
    new URL("../profile/catalog/flows/architecture.yaml", import.meta.url), "utf8",
  ));
  const tool = { ...flow, parameters: { properties: { value: nodes.find((node: { id: string }) => node.id === "draft").outputSchema } } };
  const assumptions = ["The adder is combinational."];
  const value = { title: "Adder", components: [{ name: "adder" }], designs: [], interfaces: [],
    assumptions: JSON.stringify(assumptions) + ', "open_questions": []' };
  assert.deepEqual(await dispatch(tool, { value }), { value: { ...value, assumptions, open_questions: [] } });
  const conflict = { ...value, open_questions: ["Which inputs are signed?"] };
  assert.deepEqual(await dispatch(tool, { value: conflict }), { value: conflict });
});
