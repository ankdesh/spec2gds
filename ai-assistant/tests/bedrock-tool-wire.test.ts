import assert from "node:assert/strict";
import test from "node:test";
import { ToolCallId, type GenerateOptions, type StreamChunk, type ToolSchema } from "@ankdesh/dsh-llm";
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
  const dispatchText = (text: string) => Array.fromAsync(bedrockToolWire(options, async function* (): AsyncIterable<StreamChunk> {
    yield { type: "block-end", index: 0, block: { type: "text", text } };
    yield { type: "finish", reason: { kind: "stop" } };
  }));
  const recovered = await dispatchText(body);
  assert.deepEqual(recovered[0], { type: "block-end", index: 0, block: { type: "text", text: body } });
  const call = recovered[1];
  assert.ok(call?.type === "block-end" && call.block.type === "tool-call");
  assert.deepEqual(JSON.parse(call.block.arguments), sample);
  assert.deepEqual(recovered[2], { type: "finish", reason: { kind: "tool-calls" } });
  assert.equal((await dispatchText("I would edit this Spec.")).length, 2);
  assert.equal((await dispatchText('{"operations":"wrong shape"}')).length, 2);
});
