import assert from "node:assert/strict";
import test from "node:test";
import { approvedComponentInterface, componentFlowOperations } from "../src/spec-flows.js";

const ports = [{ name: "a", direction: "in", range: "7:0", description: "Port purpose" }, { name: "sum", direction: "out", range: "8:0", description: "Port purpose" }];
const plan = { components: [{ name: "ApprovedAdder" }], designs: [], interfaces: [{ component: "ApprovedAdder", ports, parameters: [], constant_context: "" }] };
const draft = { name: "ApprovedAdder", ports, parameters: [], description: "Retains the carry.", systemverilog: "assign sum = {1'b0, a};" };

test("authoring receives the exact approved Component interface without mutable aliases", () => {
  const contract = approvedComponentInterface(plan);
  assert.deepEqual(contract, { name: "ApprovedAdder", ports, parameters: [], constant_context: "" });
  contract.ports[0].range = null;
  assert.equal(ports[0].range, "7:0");
  assert.throws(() => approvedComponentInterface({ ...plan, interfaces: [] }), /exact interface/);
  assert.throws(() => approvedComponentInterface({ ...plan, interfaces: [...plan.interfaces, ...plan.interfaces] }), /exact interface/);
});

test("a draft cannot rename the approved Component or change approved port widths", () => {
  assert.throws(() => componentFlowOperations("doc", plan, { ...draft, name: "OtherAdder" }, "request"), /exactly.*ApprovedAdder/);
  assert.throws(() => componentFlowOperations("doc", plan, { ...draft, ports: [{ ...ports[0], range: "0:7" }, ports[1]] }, "request"), /approved exact interface/);
  const operations = componentFlowOperations("doc", plan, draft, "request");
  assert.equal(operations[0].name, "ApprovedAdder");
  assert.equal(operations[0].systemverilog, draft.systemverilog);
});

test("equal-width ranges cannot replace the approved bounds or direction", () => {
  const ports = [{ name: "A", direction: "in", range: "4:1", description: "First operand" }];
  const plan = { components: [{ name: "offset" }], designs: [], interfaces: [{ component: "offset", ports, parameters: [], constant_context: "" }] };
  const draft = { name: "offset", ports, parameters: [], description: "Offset interface", systemverilog: "wire unused_A = &A;" };
  const operations = componentFlowOperations("doc", plan, draft, "offset");
  assert.deepEqual((operations[0].ports as any[])[0], { ...ports[0], family: "wire" });
  for (const range of ["3:0", "1:4"]) assert.throws(() => componentFlowOperations("doc", plan, { ...draft, ports: [{ ...ports[0], range }] }, "offset"), /approved exact interface/);
  assert.throws(() => componentFlowOperations("doc", plan, { ...draft, ports: [{ ...ports[0], name: "a" }] }, "offset"), /approved exact interface/);
});

test("stored parameters and constant dependencies are copied into one atomic batch", () => {
  const ports = [{ name: "A", direction: "in", range: "LAST:BASE", description: "Operand" }];
  const parameters = [{ name: "WIDTH", rtl_type: "int unsigned", value: "4", description: "Operand width" }];
  const constant_context = "localparam int BASE=1, LAST=WIDTH;";
  const plan = { components: [{ name: "parameterized" }], designs: [], interfaces: [{ component: "parameterized", ports, parameters, constant_context }] };
  const draft = { name: "parameterized", ports, parameters, description: "Parameterized", systemverilog: "wire unused_A = &A;" };
  const operations = componentFlowOperations("doc", plan, draft, "p");
  assert.equal(operations[0].systemverilog, constant_context + "\n" + draft.systemverilog);
  assert.deepEqual(operations.find(operation => operation.type === "upsert_parameter")?.parameter, parameters[0]);
  assert.throws(() => componentFlowOperations("doc", plan, { ...draft, parameters: [{ ...parameters[0], value: "8" }] }, "p"), /approved exact interface/);
});

test("Component creation keeps approved port wording when the draft rephrases it", () => {
  const approved = { name: "rinc", direction: "in", range: null, description: "Read when empty is low." };
  const plan = { components: [{ name: "fifo" }], designs: [], interfaces: [{
    component: "fifo", ports: [approved], parameters: [], constant_context: "",
  }] };
  const operations = componentFlowOperations("doc", plan, {
    name: "fifo", ports: [{ ...approved, description: "Read request." }], parameters: [],
    description: "FIFO", systemverilog: "logic state;",
  }, "request");
  assert.deepEqual(operations[0].ports, [{ ...approved, family: "wire" }]);
});

test("published flow definitions pass the real Harness schema and instruction loader", async () => {
  const { readFileSync, readdirSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { join } = await import("node:path");
  const { parseFlowYaml } = await import("@ankdesh/ankdesh-flow-yaml");
  const root = fileURLToPath(new URL("../profile/catalog/flows", import.meta.url));
  for (const file of readdirSync(root).filter(file => file.endsWith(".yaml"))) {
    const definition = parseFlowYaml(readFileSync(join(root, file), "utf8"), file, 1_000_000,
      instruction => readFileSync(join(root, instruction), "utf8"));
    const updated: Record<string, string> = {
      "architecture.yaml": "3.0.3",
      "add_component.yaml": "3.0.4",
      "component_content.yaml": "3.0.2",
      "create_spec_with_component.yaml": "3.0.4",
      "edit_spec.yaml": "3.0.8",
    };
    assert.equal(definition.version, updated[file] ?? "3.0.0");
  }
});

test("the published wire and narrative examples satisfy the current service schema", async () => {
  const { readFileSync } = await import("node:fs");
  const { parseServiceOperationContract, validateServiceOperations } = await import("../src/service-operation-schema.js");
  const text = readFileSync(new URL("../profile/catalog/flows/prompts/edit.md", import.meta.url), "utf8");
  const port = JSON.parse(text.match(/port object has this shape: (\{[^\n]+\})\./)![1]);
  const contract = parseServiceOperationContract(JSON.parse(readFileSync(new URL("./fixtures/spec-document-operation-contract.json", import.meta.url), "utf8")));
  assert.doesNotThrow(() => validateServiceOperations(contract, [{ operation_id: "range", type: "upsert_component_port", component: { document_id: "doc", entity_kind: "component", entity_id: "component" }, port }]));
  const block = JSON.parse(text.match(/a block such as (\{[^\n]+\})\./)![1]);
  const narrative = { operation_id: "note", type: "upsert_narrative_block", block };
  assert.doesNotThrow(() => validateServiceOperations(contract, [narrative]));
  assert.throws(() => validateServiceOperations(contract, [{ ...narrative, block: { ...block, title: "Unexpected" } }]), /published schema/);
});

test("cosmetic range brackets cannot cause an approved creation to fail", () => {
  const ports = [{ name: "A", direction: "in", range: "[4:1]", description: "Operand" }];
  const plan = { components: [{ name: "offset" }], designs: [], interfaces: [{ component: "offset", ports, parameters: [], constant_context: "" }] };
  const draft = { name: "offset", ports: [{ ...ports[0], range: "4:1" }], parameters: [], description: "Offset", systemverilog: "wire unused_A = &A;" };
  const operations = componentFlowOperations("doc", plan, draft, "offset");
  assert.equal((operations[0].ports as any[])[0].range, "[4:1]");
});

test("the content prompt keeps interface constants in host context rather than a new draft field", async () => {
  const { readFileSync } = await import("node:fs");
  const prompt = readFileSync(new URL("../profile/catalog/flows/prompts/component.md", import.meta.url), "utf8");
  assert.match(prompt, /Do not return a constant_context field/);
  assert.ok(!prompt.includes("in constant_context."));
});

test("omitted parameters default to empty array when approved interface has no parameters", () => {
  const operations = componentFlowOperations("doc", plan, { name: "ApprovedAdder", ports, description: "Retains carry.", systemverilog: "assign sum = {1'b0, a};" }, "request");
  assert.equal(operations[0].name, "ApprovedAdder");
});

test("omitted parameters are rejected when approved interface requires parameters", () => {
  const parameters = [{ name: "WIDTH", rtl_type: "int unsigned", value: "4", description: "Operand width" }];
  const paramPlan = { components: [{ name: "ApprovedAdder" }], designs: [], interfaces: [{ component: "ApprovedAdder", ports, parameters, constant_context: "" }] };
  assert.throws(() => componentFlowOperations("doc", paramPlan, { name: "ApprovedAdder", ports, description: "Retains carry.", systemverilog: "assign sum = {1'b0, a};" }, "request"), /approved exact interface/);
});

test("Component authoring blocks an asynchronous edge on an approved synchronous reset", () => {
  const counterPorts = [
    { name: "clk", direction: "in", range: null, description: "Clock input" },
    { name: "rst_n", direction: "in", range: null, description: "Synchronous active-low reset input" },
    { name: "count", direction: "out", range: "11:0", description: "Counter output" },
  ];
  const counterPlan = {
    components: [{ name: "counter" }], designs: [],
    interfaces: [{ component: "counter", ports: counterPorts, parameters: [], constant_context: "" }],
  };
  const synchronous = "always_ff @(posedge clk) if (!rst_n) count <= 12'd0; else count <= count + 12'd1;";
  const asynchronous = synchronous.replace("posedge clk", "posedge clk or negedge rst_n");
  const content = { name: "counter", ports: counterPorts, parameters: [], description: "12-bit wrapping counter." };
  assert.throws(() => componentFlowOperations("spec", counterPlan, { ...content, systemverilog: asynchronous }, "edit"), /approved synchronous reset rst_n/);
  const withComment = "// negedge rst_n is not in the event control.\n" + synchronous;
  assert.equal(componentFlowOperations("spec", counterPlan, { ...content, systemverilog: withComment }, "edit")[0]?.systemverilog, withComment);
});
