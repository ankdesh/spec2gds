/* Pure placement and batch helpers for creating and instantiating local Components. */
import type {
  CircuitDocument,
  CircuitIncrementalPlacementAlgorithm,
  CircuitOperation,
  ComponentDefinition,
  NodeGeometry,
} from "@spec2gds/circuit-core";
import {
  DEFAULT_INSTANCE_HEIGHT,
  DEFAULT_INSTANCE_WIDTH,
  defaultLayoutRegistry,
  type LayoutResult,
} from "@spec2gds/circuit-layout";

export { DEFAULT_INSTANCE_HEIGHT, DEFAULT_INSTANCE_WIDTH };

/**
 * Compute pinned canvas coordinates for a newly created Component's Instance.
 * Uses the canvas context-menu point when present, or delegates to the selected
 * incremental placement algorithm.
 */
export function computeNewInstanceGeometry(
  document: CircuitDocument,
  layout?: LayoutResult,
  placementPoint?: { x: number; y: number },
  incrementalPlacement: CircuitIncrementalPlacementAlgorithm = "fixed-grid",
  peerInstanceIds?: string[],
): NodeGeometry {
  return defaultLayoutRegistry.getIncrementalPlacer(incrementalPlacement).placeNew({
    document,
    layout,
    placementPoint,
    peerInstanceIds,
    width: DEFAULT_INSTANCE_WIDTH,
    height: DEFAULT_INSTANCE_HEIGHT,
  });
}

/**
 * Build an atomic draft batch that defines a Component, instantiates it,
 * and records its canvas geometry as a single undoable operation.
 */
export function buildCreateAndPlaceOperations(params: {
  component: ComponentDefinition;
  instanceId: string;
  geometry: NodeGeometry;
  operationId: (prefix: string) => string;
}): CircuitOperation[] {
  const { component, instanceId, geometry, operationId } = params;
  return [
    {
      operation_id: operationId("component"),
      type: "add_component",
      component,
    },
    {
      operation_id: operationId("instance"),
      type: "add_instance",
      instance: {
        id: instanceId,
        label: instanceId,
        component_id: component.id,
        parameter_values: {},
      },
    },
    {
      operation_id: operationId("geometry"),
      type: "set_instance_geometry",
      instance_id: instanceId,
      geometry,
    },
  ];
}
