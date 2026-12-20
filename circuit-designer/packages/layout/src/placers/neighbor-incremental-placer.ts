import type { NodeGeometry } from "@spec2gds/circuit-core";
import type { IncrementalPlacementContext, IncrementalPlacer, LayoutAlgorithmDescriptor } from "../interfaces";
import { boxesOverlap, snapToGrid } from "./placement-helpers";
import {
  collectOccupiedBoxes,
  COLUMN_STEP_X,
  DEFAULT_INSTANCE_HEIGHT,
  DEFAULT_INSTANCE_WIDTH,
  DEFAULT_ORIGIN_X,
  DEFAULT_ORIGIN_Y,
  FixedGridIncrementalPlacer,
  INCREMENTAL_CLEARANCE,
  ROW_STEP_Y,
} from "./fixed-grid-incremental-placer";

const MAX_SPIRAL_RADIUS = 16;

/** Connectivity-aware incremental placer positioning new Instances near peers or the design frontier. */
export class NeighborAwareIncrementalPlacer implements IncrementalPlacer {
  readonly descriptor: LayoutAlgorithmDescriptor<"neighbor-aware"> = {
    id: "neighbor-aware",
    label: "Neighbor-Aware",
    description: "Places new Instances beside connected peers or the active frontier without moving existing blocks.",
    availability: "builtin",
    costTier: "fast",
  };

  private readonly fallback = new FixedGridIncrementalPlacer();

  placeNew(context: IncrementalPlacementContext): NodeGeometry {
    const grid = context.document.layout.grid_size || 20;
    const width = context.width ?? DEFAULT_INSTANCE_WIDTH;
    const height = context.height ?? DEFAULT_INSTANCE_HEIGHT;

    if (context.placementPoint) {
      return this.fallback.placeNew(context);
    }

    const { byId, all: occupied } = collectOccupiedBoxes(context);
    if (!occupied.length) {
      return { x: snapToGrid(DEFAULT_ORIGIN_X, grid), y: snapToGrid(DEFAULT_ORIGIN_Y, grid), width, height, pinned: false };
    }

    const peers = (context.peerInstanceIds ?? [])
      .map((id) => byId.get(id))
      .filter((box): box is NodeGeometry => Boolean(box));

    const direction = context.document.layout.direction;
    let anchorX: number;
    let anchorY: number;
    if (peers.length) {
      const avgCenterX = peers.reduce((sum, box) => sum + box.x + box.width / 2, 0) / peers.length;
      const avgCenterY = peers.reduce((sum, box) => sum + box.y + box.height / 2, 0) / peers.length;
      anchorX = direction === "RIGHT" ? Math.max(...peers.map((box) => box.x + box.width)) + INCREMENTAL_CLEARANCE * 3 : avgCenterX - width / 2;
      anchorY = direction === "RIGHT" ? avgCenterY - height / 2 : Math.max(...peers.map((box) => box.y + box.height)) + INCREMENTAL_CLEARANCE * 3;
    } else {
      // Place along the active trailing frontier aligned with the first node's row/column.
      const instances = [...byId.values()];
      const maxX = Math.max(...instances.map((box) => box.x + box.width));
      const maxY = Math.max(...instances.map((box) => box.y + box.height));
      const minX = Math.min(...instances.map((box) => box.x));
      const minY = Math.min(...instances.map((box) => box.y));
      anchorX = direction === "RIGHT" ? maxX + INCREMENTAL_CLEARANCE * 3 : minX;
      anchorY = direction === "RIGHT" ? minY : maxY + INCREMENTAL_CLEARANCE * 3;
    }

    const baseX = snapToGrid(anchorX, grid);
    const baseY = snapToGrid(anchorY, grid);

    // Search expanding rings around the preferred anchor so placement stays compact and deterministic.
    for (let radius = 0; radius <= MAX_SPIRAL_RADIUS; radius += 1) {
      const candidates: Array<{ x: number; y: number; dist: number }> = [];
      for (let dx = -radius; dx <= radius; dx += 1) {
        for (let dy = -radius; dy <= radius; dy += 1) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
          const x = baseX + dx * COLUMN_STEP_X;
          const y = baseY + dy * ROW_STEP_Y;
          if (x < DEFAULT_ORIGIN_X || y < DEFAULT_ORIGIN_Y) continue;
          candidates.push({ x, y, dist: Math.abs(dx) + Math.abs(dy) });
        }
      }
      candidates.sort((a, b) => a.dist - b.dist || a.y - b.y || a.x - b.x);
      for (const slot of candidates) {
        const candidate: NodeGeometry = {
          x: snapToGrid(slot.x, grid),
          y: snapToGrid(slot.y, grid),
          width,
          height,
          pinned: false,
        };
        if (!occupied.some((box) => boxesOverlap(candidate, box, INCREMENTAL_CLEARANCE))) {
          return candidate;
        }
      }
    }

    return this.fallback.placeNew(context);
  }
}
