import { describe, expect, it } from "vitest";
import {
  CircuitDraft,
  simpleDocumentFixture,
  type CircuitOperationBatch,
  type CircuitProposalCreateRequest,
} from "@spec2gds/circuit-core";
import { EphemeralCircuitSessionBackend } from "../src/session-backend";

describe("ephemeral circuit session backend", () => {
  it("normalizes admitted names, rejects equivalent names, and preserves identity on rename", async () => {
    const first = simpleDocumentFixture();
    first.label = "Straße";
    first.components[0].label = "Timer";
    first.components[1].label = "timer";
    const second = { ...simpleDocumentFixture(), document_id: "second", label: "STRASSE" };
    const backend = new EphemeralCircuitSessionBackend({ documents: [first, second] });
    expect((await backend.get("second")).document.label).toBe("STRASSE 2");
    const before = await backend.get(first.document_id);
    expect(before.document.components.map(item => item.label)).toEqual(["Timer", "timer 2"]);
    const third = { ...simpleDocumentFixture(), document_id: "third", label: "ＳＴＲＡＳＳＥ" };
    expect((await backend.create(third, "duplicate-name")).status).toBe("rejected");
    const batch: CircuitOperationBatch = {
      request_id: "rename-document", expected_revision: before.revision,
      operations: [{ operation_id: "rename", type: "set_document_label", label: "  Readable timer  " }],
    };
    const result = await backend.commit(first.document_id, batch);
    expect(result.status).toBe("accepted");
    expect(result.snapshot?.document.label).toBe("Readable timer");
    expect(result.snapshot?.document.design).toEqual(before.document.design);
    expect(result.snapshot?.document.document_id).toBe(first.document_id);
    expect((await backend.commit(first.document_id, batch)).snapshot?.revision).toBe(result.snapshot?.revision);
    expect((await backend.export(first.document_id, { format: "json" })).filename).toBe("readable-timer.circuit.json");
  });

  it("commits atomically, guards revisions, and replays request ids", async () => {
    const backend = new EphemeralCircuitSessionBackend({ documents: [simpleDocumentFixture()] });
    const snapshot = await backend.get("fixture_simple");
    const batch: CircuitOperationBatch = {
      request_id: "rename_1",
      expected_revision: snapshot.revision,
      operations: [{
        operation_id: "rename_instance",
        type: "update_instance",
        instance: {
          ...snapshot.document.design.instances[0],
          label: "Renamed producer",
        },
      }],
    };
    const committed = await backend.commit("fixture_simple", batch);
    expect(committed.status).toBe("accepted");
    expect(committed.snapshot?.revision).toBe("2");
    expect((await backend.commit("fixture_simple", batch)).snapshot?.revision).toBe("2");
    expect((await backend.preview("fixture_simple", { ...batch, request_id: "other" })).status).toBe("conflict");
  });

  it("rejects a proposal preview for a missing endpoint without changing the Circuit", async () => {
    const document = simpleDocumentFixture();
    const backend = new EphemeralCircuitSessionBackend({ documents: [document] });
    const before = await backend.get(document.document_id);
    const rejected = await backend.preview(document.document_id, {
      request_id: "invalid-endpoint",
      expected_revision: before.revision,
      operations: [{
        operation_id: "connect_missing",
        type: "connect_endpoint",
        net_id: before.document.design.nets[0].id,
        endpoint: { kind: "instance", instance_id: "missing_instance", terminal_id: "bogus_pin" },
      }],
    });
    expect(rejected.status).toBe("rejected");
    expect(rejected.diagnostics.some(item => item.severity === "error" && /missing_instance|bogus_pin/.test(item.message))).toBe(true);
    expect((await backend.get(document.document_id))).toEqual(before);
  });

  it("allows a draft owner to save and rejects other commits while locked", async () => {
    const backend = new EphemeralCircuitSessionBackend({ documents: [simpleDocumentFixture()] });
    const lease = await backend.acquireLease("fixture_simple", "canvas");
    const snapshot = await backend.get("fixture_simple");
    const batch: CircuitOperationBatch = {
      request_id: "move_1",
      expected_revision: snapshot.revision,
      operations: [{
        operation_id: "move",
        type: "set_instance_geometry",
        instance_id: "producer_0",
        geometry: { x: 40, y: 80, width: 180, height: 100 },
      }],
    };
    expect((await backend.commit("fixture_simple", batch)).status).toBe("locked");
    expect((await backend.commit("fixture_simple", batch, lease.lease_id)).status).toBe("accepted");
    await backend.releaseLease("fixture_simple", lease.lease_id);
  });

  it("marks proposals stale and deletes them after a decision", async () => {
    const backend = new EphemeralCircuitSessionBackend({ documents: [simpleDocumentFixture()] });
    const snapshot = await backend.get("fixture_simple");
    const proposal: CircuitProposalCreateRequest = {
      proposal_id: "proposal_1",
      document_id: "fixture_simple",
      base_revision: snapshot.revision,
      title: "Move producer",
      summary: "Move the producer.",
      batch: {
        request_id: "proposal_batch_1",
        expected_revision: snapshot.revision,
        operations: [{
          operation_id: "proposal_move",
          type: "set_instance_geometry",
          instance_id: "producer_0",
          geometry: { x: 100, y: 100, width: 180, height: 100 },
        }],
      },
    };
    const saved = await backend.submitProposal(proposal);
    expect(saved.status).toBe("pending");
    expect(saved.created_at).toBeTruthy();
    expect(await backend.listProposals("fixture_simple")).toHaveLength(1);
    expect((await backend.decideProposal("fixture_simple", "proposal_1", "accept"))?.status).toBe("accepted");
    expect(await backend.listProposals("fixture_simple")).toHaveLength(0);
  });

  it("retains a proposal when acceptance is blocked by an edit lease", async () => {
    const backend = new EphemeralCircuitSessionBackend({ documents: [simpleDocumentFixture()] });
    const snapshot = await backend.get("fixture_simple");
    await backend.submitProposal({
      proposal_id: "proposal_locked",
      document_id: "fixture_simple",
      base_revision: snapshot.revision,
      title: "Move producer",
      summary: "Move the producer while another editor has the lease.",
      batch: {
        request_id: "proposal_locked_batch",
        expected_revision: snapshot.revision,
        operations: [{
          operation_id: "proposal_locked_move",
          type: "set_instance_geometry",
          instance_id: "producer_0",
          geometry: { x: 120, y: 100, width: 180, height: 100 },
        }],
      },
    });
    const lease = await backend.acquireLease("fixture_simple", "canvas");
    expect(
      (await backend.decideProposal("fixture_simple", "proposal_locked", "accept"))?.status,
    ).toBe("locked");
    expect(await backend.listProposals("fixture_simple")).toHaveLength(1);
    await backend.releaseLease("fixture_simple", lease.lease_id);
    expect(
      (await backend.decideProposal("fixture_simple", "proposal_locked", "accept"))?.status,
    ).toBe("accepted");
    expect(await backend.listProposals("fixture_simple")).toHaveLength(0);
  });

  it("exports portable JSON, deterministic SVG, and PNG", async () => {
    const backend = new EphemeralCircuitSessionBackend({ documents: [simpleDocumentFixture()] });
    const json = await backend.export("fixture_simple", { format: "json" });
    const svg = await backend.export("fixture_simple", { format: "svg" });
    const png = await backend.export("fixture_simple", { format: "png" });
    expect(json.filename).toBe("simple.circuit.json");
    expect(String(json.data)).toContain('"protocol_version": "circuit-designer.v1"');
    expect(String(svg.data)).toContain("<svg");
    expect(String(svg.data)).toContain('data-instance-id="producer_0"');
    expect([...png.data as Uint8Array].slice(0, 8)).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  });

  it("numbers filename collisions after transliteration without changing identity", async () => {
    const first = { ...simpleDocumentFixture(), label: "Café" };
    const second = { ...simpleDocumentFixture(), document_id: "second", label: "Cafe" };
    const backend = new EphemeralCircuitSessionBackend({ documents: [first, second] });
    expect((await backend.export(first.document_id, { format: "json" })).filename).toBe("cafe.circuit.json");
    expect((await backend.export(second.document_id, { format: "json" })).filename).toBe("cafe-2.circuit.json");
    expect((await backend.get(second.document_id)).document.label).toBe("Cafe");
  });

  it("takes over only the expected lease and rejects displaced writers", async () => {
    const backend = new EphemeralCircuitSessionBackend({ documents: [simpleDocumentFixture()] });
    const first = await backend.acquireLease("fixture_simple", "first-tab");
    await expect(backend.acquireLease("fixture_simple", "second-tab")).rejects.toMatchObject({ code: "lock_conflict" });
    const second = await backend.takeOverLease("fixture_simple", first.lease_id, "second-tab");
    expect(second.lease_id).not.toBe(first.lease_id);
    await expect(backend.takeOverLease("fixture_simple", first.lease_id, "third-tab")).rejects.toMatchObject({ code: "lock_conflict" });
    await expect(backend.renewLease("fixture_simple", first.lease_id)).rejects.toMatchObject({ code: "lock_conflict" });
    await expect(backend.releaseLease("fixture_simple", first.lease_id)).rejects.toMatchObject({ code: "lock_conflict" });
    const draft = new CircuitDraft((await backend.get("fixture_simple")).document, "1");
    draft.apply({ operation_id: "rename", type: "set_document_label", label: "Displaced write" });
    expect((await backend.commit("fixture_simple", draft.toBatch("stale"), first.lease_id)).status).toBe("locked");
    expect((await backend.get("fixture_simple")).document.label).toBe("simple");
    expect((await backend.getLease("fixture_simple"))?.lease_id).toBe(second.lease_id);
  });

  it("leaves the existing lease intact when the refreshed source is invalid", async () => {
    const backend = new EphemeralCircuitSessionBackend({ documents: [simpleDocumentFixture()] });
    const first = await backend.acquireLease("fixture_simple", "first-tab");
    const invalid = { ...simpleDocumentFixture(), document_id: "wrong-document" };
    await expect(backend.takeOverLease("fixture_simple", first.lease_id, "second-tab", 900, invalid)).rejects.toMatchObject({ code: "validation_failed" });
    expect(await backend.getLease("fixture_simple")).toEqual(first);
  });

  it("expires and reacquires whole-document leases", async () => {
    let current = new Date("2026-01-01T00:00:00.000Z");
    const backend = new EphemeralCircuitSessionBackend({
      documents: [simpleDocumentFixture()],
      now: () => current,
    });
    const first = await backend.acquireLease("fixture_simple", "first", 1);
    expect((await backend.getLease("fixture_simple"))?.lease_id).toBe(first.lease_id);
    current = new Date("2026-01-01T00:00:02.000Z");
    expect(await backend.getLease("fixture_simple")).toBeNull();
    const second = await backend.acquireLease("fixture_simple", "second", 1);
    expect(second.owner_id).toBe("second");
    expect(second.lease_id).not.toBe(first.lease_id);
  });
});
