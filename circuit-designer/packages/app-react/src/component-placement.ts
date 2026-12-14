/* Pure placement and batch helpers for creating and instantiating local Components. */
import type {
  CircuitDocument,
  CircuitOperation,
  ComponentDefinition,
  NodeGeometry,
} from "@spec2gds/circuit-core";
import type { LayoutResult } from "@spec2gds/circuit-layout";

export const DEFAULT_INSTANCE_WIDTH = 180;
export const DEFAULT_INSTANCE_HEIGHT = 100;
const DEFAULT_ORIGIN_X = 80;
const DEFAULT_ORIGIN_Y = 80;
const COLUMN_STEP_X = 220;
const ROW_STEP_Y = 140;
const GRID_COLUMNS = 4;
const CLEARANCE = 20;

function snapToGrid(value: number, grid: number): number {
  return Math.round(value / grid) * grid;
}

function overlaps(a: NodeGeometry, b: NodeGeometry, margin = CLEARANCE): boolean {
  return (
    a.x < b.x + b.width + margin
    && a.x + a.width + margin > b.x
    && a.y < b.y + b.height + margin
    && a.y + a.height + margin > b.y
  );
}

/**
 * Compute pinned canvas coordinates for a newly created Component's Instance.
 * Uses the canvas context-menu point when present, or finds non-overlapping
 * grid-aligned coordinates relative to existing placed nodes.
 */
export function computeNewInstanceGeometry(
  document: CircuitDocument,
  layout?: LayoutResult,
  placementPoint?: { x: number; y: number },
): NodeGeometry {
  const grid = document.layout.grid_size || 20;
  if (placementPoint) {
    return {
      x: snapToGrid(placementPoint.x - DEFAULT_INSTANCE_WIDTH / 2, grid),
      y: snapToGrid(placementPoint.y - DEFAULT_INSTANCE_HEIGHT / 2, grid),
      width: DEFAULT_INSTANCE_WIDTH,
      height: DEFAULT_INSTANCE_HEIGHT,
      pinned: true,
    };
  }

  const occupiedById = new Map<string, NodeGeometry>();
  for (const [id, geometry] of Object.entries(layout?.layout.node_geometry ?? {})) {
    occupiedById.set(id, geometry);
  }
  for (const [id, geometry] of Object.entries(document.layout.instance_geometry)) {
    occupiedById.set(id, geometry);
  }
  const occupied: NodeGeometry[] = [
    ...occupiedById.values(),
    ...Object.values(layout?.boundary_geometry ?? {}),
  ];

  for (let row = 0; ; row += 1) {
    for (let col = 0; col < GRID_COLUMNS; col += 1) {
      const candidate: NodeGeometry = {
        x: snapToGrid(DEFAULT_ORIGIN_X + col * COLUMN_STEP_X, grid),
        y: snapToGrid(DEFAULT_ORIGIN_Y + row * ROW_STEP_Y, grid),
        width: DEFAULT_INSTANCE_WIDTH,
        height: DEFAULT_INSTANCE_HEIGHT,
        pinned: true,
      };
      if (!occupied.some((box) => overlaps(candidate, box))) {
        return candidate;
      }
    }
  }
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
