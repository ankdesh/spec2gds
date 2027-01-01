import { describe, expect, it } from "vitest";
import { applyOperations, CircuitDraft, ConnectionChoiceRequired, planBusConnection, planConnection, sameConnectionEndpoint, simpleDocumentFixture, type CircuitOperation, type NetEndpoint } from "../src/index";

const pin = (instance_id: string): NetEndpoint => ({ kind: "instance", instance_id, terminal_id: "data" });
const options = { operationId: "connect", netId: "new_net", label: "new net" };
function fanoutFixture() {
  const document = simpleDocumentFixture();
  document.design.instances.push({ ...document.design.instances[1], id: "consumer_1", label: "Second sink" });
  return document;
}

describe("manual connection planning", () => {
  it("extends the same net and records one undoable action", () => {
    const document = fanoutFixture();
    const draft = new CircuitDraft(document, "1");
    const operation = planConnection(document, [pin("producer_0"), pin("consumer_1")], options)!;
    expect(operation.type).toBe("connect_endpoint");
    expect(draft.apply(operation).filter(item => item.severity === "error")).toEqual([]);
    expect(draft.document.design.nets).toHaveLength(1);
    expect(draft.document.design.nets[0]).toMatchObject({ id: "data", label: "data" });
    expect(draft.document.design.nets[0].endpoints).toHaveLength(3);
    expect(draft.undo()).toEqual(document);
    expect(draft.redo().design.nets[0].endpoints).toHaveLength(3);
    expect(document.design.nets[0].endpoints).toHaveLength(2);
  });

  it("adds a selected dialog endpoint and treats duplicates as no-ops", () => {
    const document = fanoutFixture();
    expect(planConnection(document, [pin("consumer_1")], { ...options, existingNetId: "data" }))
      .toMatchObject({ type: "connect_endpoint", net_id: "data", endpoint: pin("consumer_1") });
    expect(planConnection(document, [pin("producer_0"), pin("consumer_0")], options)).toBeUndefined();
  });

  it("rejects a second driver and mismatched widths without changing source", () => {
    const document = fanoutFixture();
    document.design.instances.push({ ...document.design.instances[0], id: "producer_1" });
    const before = structuredClone(document);
    expect(() => planConnection(document, [pin("producer_1")], { ...options, existingNetId: "data" })).toThrow(/source/i);
    document.components[1].terminals[0].width = 8;
    expect(() => planConnection(document, [pin("consumer_1")], { ...options, existingNetId: "data" })).toThrow(/width/i);
    document.components[1].terminals[0].width = 1;
    expect(document).toEqual(before);
  });

  it("requires explicit bus-net choice and preserves numeric slices", () => {
    const document = fanoutFixture();
    document.components[0].terminals[0].width = 8;
    document.design.nets[0].endpoints[0].slice = { lsb: 4, width: 1 };
    expect(() => planConnection(document, [pin("producer_0"), pin("consumer_1")], options)).toThrow(ConnectionChoiceRequired);
    expect(planConnection(document, [pin("consumer_1")], { ...options, existingNetId: "data" }))
      .toMatchObject({ type: "connect_endpoint", net_id: "data" });
  });

  it("compares literal ranges by bit count and keeps the declared bounds", () => {
    const document = simpleDocumentFixture();
    document.design.nets = [];
    document.components[0].terminals[0].width = "[4:11]";
    document.components[1].terminals[0].width = 16;
    const [source, target] = [pin("producer_0"), pin("consumer_0")];
    expect(() => planConnection(document, [source, target], options)).toThrow(/different widths/);
    expect(planConnection(document, [source, { ...target, slice: { lsb: 8, width: 8 } }], options)?.type).toBe("create_net");
    expect(() => planConnection(document, [{ ...source, slice: { lsb: 8, width: 1 } }, target], options)).toThrow(/exceeds/);
    document.components[1].terminals[0].width = "[7:0]";
    expect(planConnection(document, [source, target], options)?.type).toBe("create_net");
    expect(document.components[0].terminals[0].width).toBe("[4:11]");
  });

  it("reproduces scalar-to-bit and independent-offset connections successfully", () => {
    const document = fanoutFixture();
    document.design.nets = [];
    document.components[1].terminals[0].width = 65;
    const endpoints = [pin("producer_0"), { ...pin("consumer_0"), slice: { lsb: 64, width: 1 } }];
    const operation = planConnection(document, endpoints, options)!;
    expect(operation).toMatchObject({ type: "create_net", net: { endpoints } });
    expect(sameConnectionEndpoint(document, pin("producer_0"), { ...pin("producer_0"), slice: { lsb: 0, width: 1 } })).toBe(true);
    expect(() => planConnection(document, [pin("producer_0"), { ...pin("consumer_0"), slice: { lsb: 65, width: 1 } }], options)).toThrow(/exceeds/i);
  });

  it("does not remove locked route geometry when extending a net", () => {
    const document = fanoutFixture();
    const route = { vertices: [{ id: "p", kind: "endpoint" as const, point: { x: 0, y: 0 }, locked: true }], segments: [] };
    expect(() => planConnection(document, [pin("consumer_1")], { ...options, existingNetId: "data", route })).toThrow(/Unlock/);
    expect(document.design.nets[0].endpoints).toHaveLength(2);
  });

  it("does not merge separate nets or reuse an already driven sink", () => {
    const document = fanoutFixture();
    document.design.instances.push({ ...document.design.instances[0], id: "producer_1" });
    document.design.nets.push({ id: "other", label: "other", endpoints: [pin("producer_1"), pin("consumer_1")] });
    expect(() => planConnection(document, [pin("producer_0"), pin("consumer_1")], options)).toThrow(/different nets/);
    expect(() => planConnection(document, [pin("consumer_1")], { ...options, existingNetId: "data" })).toThrow(/more than one net/);
  });
});

const boundary = (terminal_id: string): NetEndpoint => ({ kind: "boundary", terminal_id });

describe("bus range planning", () => {
  it("preserves gaps between explicit Concatenate offsets and rejects overlap", () => {
    const document = simpleDocumentFixture();
    document.design.boundary_terminals = [
      { id: "a", label: "a", direction: "input", width: 8 },
      { id: "c", label: "c", direction: "input", width: 8 },
      { id: "b", label: "b", direction: "output", width: 32 },
    ];
    const request = { kind: "concatenate" as const, sources: [boundary("a"), boundary("c")], target: boundary("b") };
    const planned = planBusConnection(document, { ...request, destinationOffsets: [16, 0] }, "concatenate");
    expect(planned.mappings.map(map => map.target.slice)).toEqual([{ lsb: 16, width: 8 }, { lsb: 0, width: 8 }]);
    expect(planned.operations).toHaveLength(2);
    expect(() => planBusConnection(document, { ...request, destinationOffsets: [4, 0] }, "overlap")).toThrow(/overlap/);
  });

  it("converts an exact wire slice to a packed member and rejects a change that would lose a connection", () => {
    const document = simpleDocumentFixture();
    document.design.boundary_terminals = [
      { id: "data", label: "data", direction: "input", width: 8 },
      { id: "sink", label: "sink", direction: "output", width: 4 },
    ];
    document.design.nets = [{ id: "part", label: "part", endpoints: [
      { ...boundary("data"), slice: { lsb: 4, width: 4 } }, boundary("sink"),
    ] }];
    const operations: CircuitOperation[] = [{ type: "convert_boundary_port", operation_id: "split", terminal_id: "data", type_id: "data_t",
      ranges: [{ name: "header", lsb: 4, width: 4 }, { name: "payload", lsb: 0, width: 4 }],
    }];
    const result = applyOperations(document, operations);
    expect(result.candidate?.design.nets[0].endpoints).toEqual([boundary("data_header"), boundary("sink")]);
    expect(result.candidate?.struct_types?.data_t.members.map(member => member.name)).toEqual(["header", "payload"]);
    document.design.nets[0].endpoints[0].slice = { lsb: 2, width: 4 };
    const rejected = applyOperations(document, operations);
    expect(rejected.candidate).toBeUndefined();
    expect(rejected.diagnostics[0].message).toContain("Connection part");
    expect(document.design.boundary_terminals[0].struct_type).toBeUndefined();
  });
});
