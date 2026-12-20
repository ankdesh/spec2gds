import type { NodeGeometry } from "@spec2gds/circuit-core";
import type { IncrementalPlacementContext, IncrementalPlacer, LayoutAlgorithmDescriptor } from "../interfaces";
import { boxesOverlap, snapToGrid } from "./placement-helpers";

export const DEFAULT_INSTANCE_WIDTH = 180;
export const DEFAULT_INSTANCE_HEIGHT = 100;
export const DEFAULT_ORIGIN_X = 80;
export const DEFAULT_ORIGIN_Y = 80;
export const COLUMN_STEP_X = 220;
export const ROW_STEP_Y = 140;
export const GRID_COLUMNS = 4;
export const INCREMENTAL_CLEARANCE = 20;

export function collectOccupiedBoxes(context: IncrementalPlacementContext): {
  byId: Map<string, NodeGeometry>;
  all: NodeGeometry[];
} {
  const byId = new Map<string, NodeGeometry>();
  for (const [id, geometry] of Object.entries(context.layout?.layout.node_geometry ?? {})) {
    byId.set(id, geometry);
  }
  for (const [id, geometry] of Object.entries(context.document.layout.instance_geometry)) {
    byId.set(id, geometry);
  }
  const all = [
    ...byId.values(),
    ...Object.values(context.layout?.boundary_geometry ?? {}),
  ];
  return { byId, all };
}

/** Deterministic 4-column grid scan placer for newly inserted Instances. */
export class FixedGridIncrementalPlacer implements IncrementalPlacer {
  readonly descriptor: LayoutAlgorithmDescriptor<"fixed-grid"> = {
    id: "fixed-grid",
    label: "Fixed Grid Scan",
    description: "Places new Instances in the first non-overlapping slot of a 4-column grid.",
    availability: "builtin",
    costTier: "fast",
  };

  placeNew(context: IncrementalPlacementContext): NodeGeometry {
    const grid = context.document.layout.grid_size || 20;
    const width = context.width ?? DEFAULT_INSTANCE_WIDTH;
    const height = context.height ?? DEFAULT_INSTANCE_HEIGHT;

    if (context.placementPoint) {
      return {
        x: snapToGrid(context.placementPoint.x - width / 2, grid),
        y: snapToGrid(context.placementPoint.y - height / 2, grid),
        width,
        height,
        pinned: false,
      };
    }

    const { all: occupied } = collectOccupiedBoxes(context);
    for (let row = 0; ; row += 1) {
      for (let col = 0; col < GRID_COLUMNS; col += 1) {
        const candidate: NodeGeometry = {
          x: snapToGrid(DEFAULT_ORIGIN_X + col * COLUMN_STEP_X, grid),
          y: snapToGrid(DEFAULT_ORIGIN_Y + row * ROW_STEP_Y, grid),
          width,
          height,
          pinned: false,
        };
        if (!occupied.some((box) => boxesOverlap(candidate, box, INCREMENTAL_CLEARANCE))) {
          return candidate;
        }
      }
    }
  }
}
