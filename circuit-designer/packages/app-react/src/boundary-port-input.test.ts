import { expect, it } from "vitest";
import { simpleDocumentFixture } from "@spec2gds/circuit-core";
import { parseBoundaryPortWidth, portConnectionError } from "./boundary-port-input";

it("accepts the supported numeric and symbolic wire shapes", () => {
  expect(parseBoundaryPortWidth("16")).toBe(16);
  expect(parseBoundaryPortWidth("7:0")).toBe("[7:0]");
  expect(parseBoundaryPortWidth("[DATA_WIDTH-1:0]")).toBe("[DATA_WIDTH-1:0]");
  expect(parseBoundaryPortWidth("DATA_WIDTH")).toBe("DATA_WIDTH");
});

it("rejects empty, fractional, negative, zero, and unsafe numeric widths", () => {
  for (const value of ["", "0", "-1", "1.5", "9007199254740992"]) expect(() => parseBoundaryPortWidth(value)).toThrow();
});

it("explains how to enter a scalar and rejects an incomplete bracketed range", () => {
  expect(() => parseBoundaryPortWidth("0")).toThrow("Use 1 for a scalar port.");
  expect(() => parseBoundaryPortWidth("[15:]0")).toThrow("Close the wire range with a bracket.");
});

it("rejects newly incompatible connections affected by a port edit", () => {
  const before = simpleDocumentFixture();
  const after = structuredClone(before);
  const terminals = new Set(["producer_0:data"]);
  after.components[0].terminals[0].label = "renamed";
  expect(portConnectionError(before, after, terminals)).toBeUndefined();
  after.components[0].terminals[0].direction = "input";
  expect(portConnectionError(before, after, terminals)).toContain("needs a driving port");
  after.components[0].terminals[0].direction = "output";
  after.components[0].terminals[0].width = "[7:0]";
  expect(portConnectionError(before, after, terminals)).toMatch(/different widths/);
  expect(portConnectionError(after, after, terminals)).toBeUndefined();
});
