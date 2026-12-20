import type {
  CircuitGraphView as CircuitGraphSnapshot,
  CircuitRoutingQuality,
  NodeGeometry,
  TerminalPlacement,
} from "@spec2gds/circuit-core";
import type { InstancePlacer, LayoutAlgorithmDescriptor, NodePlacementOptions } from "../interfaces";
import {
  DEFAULT_COMPONENT_GAP,
  DEFAULT_INTRA_RANK_GAP_EXTRA,
  DEFAULT_NODE_ORIGIN,
  DEFAULT_RANK_GAP_EXTRA,
  directedOwners,
  nodeDimensions,
  restorePreservedAndResolveCollisions,
  snapToGrid,
  weakComponents,
  weightedDirectedEdges,
} from "./placement-helpers";

interface DirectedEdge {
  source: string;
  target: string;
  weight: number;
  sourcePortOrder: number;
  targetPortOrder: number;
}

interface LayerNode {
  id: string;
  virtual: boolean;
}

const SWEEP_COUNTS: Record<CircuitRoutingQuality, number> = {
  fast: 4,
  balanced: 12,
  best: 24,
};

const ALIGNMENT_PASSES: Record<CircuitRoutingQuality, number> = {
  fast: 2,
  balanced: 4,
  best: 6,
};

const PORT_ORDER_TIE_WEIGHT = 0.01;
const VIRTUAL_PREFIX = "__dummy__:";

/** Eades-Lin-Smyth greedy cycle breaking preserving forward flow and deterministic ID order. */
function breakCycles(nodeIds: string[], edges: DirectedEdge[]): DirectedEdge[] {
  const remaining = new Set(nodeIds);
  const outWeight = new Map<string, number>(nodeIds.map((id) => [id, 0]));
  const inWeight = new Map<string, number>(nodeIds.map((id) => [id, 0]));
  for (const edge of edges) {
    outWeight.set(edge.source, (outWeight.get(edge.source) ?? 0) + edge.weight);
    inWeight.set(edge.target, (inWeight.get(edge.target) ?? 0) + edge.weight);
  }
  const leftOrder: string[] = [];
  const rightOrder: string[] = [];
  const removeNode = (id: string) => {
    remaining.delete(id);
    for (const edge of edges) {
      if (edge.source === id && remaining.has(edge.target)) {
        inWeight.set(edge.target, (inWeight.get(edge.target) ?? 0) - edge.weight);
      } else if (edge.target === id && remaining.has(edge.source)) {
        outWeight.set(edge.source, (outWeight.get(edge.source) ?? 0) - edge.weight);
      }
    }
  };

  while (remaining.size) {
    const sorted = [...remaining].sort();
    const sinks = sorted.filter((id) => (outWeight.get(id) ?? 0) === 0);
    if (sinks.length) {
      for (const sink of sinks) {
        rightOrder.push(sink);
        removeNode(sink);
      }
      continue;
    }
    const sources = sorted.filter((id) => (inWeight.get(id) ?? 0) === 0);
    if (sources.length) {
      for (const source of sources) {
        leftOrder.push(source);
        removeNode(source);
      }
      continue;
    }
    let best = sorted[0];
    let bestDelta = (outWeight.get(best) ?? 0) - (inWeight.get(best) ?? 0);
    for (const id of sorted.slice(1)) {
      const delta = (outWeight.get(id) ?? 0) - (inWeight.get(id) ?? 0);
      if (delta > bestDelta) {
        best = id;
        bestDelta = delta;
      }
    }
    leftOrder.push(best);
    removeNode(best);
  }

  const position = new Map<string, number>();
  [...leftOrder, ...rightOrder.reverse()].forEach((id, index) => position.set(id, index));

  const dagEdges = new Map<string, DirectedEdge>();
  for (const edge of edges) {
    const forward = (position.get(edge.source) ?? 0) < (position.get(edge.target) ?? 0);
    const source = forward ? edge.source : edge.target;
    const target = forward ? edge.target : edge.source;
    const sourcePortOrder = forward ? edge.sourcePortOrder : edge.targetPortOrder;
    const targetPortOrder = forward ? edge.targetPortOrder : edge.sourcePortOrder;
    const key = `${source}\u0000${target}`;
    const existing = dagEdges.get(key);
    if (existing) {
      existing.weight += edge.weight;
    } else {
      dagEdges.set(key, { source, target, weight: edge.weight, sourcePortOrder, targetPortOrder });
    }
  }
  return [...dagEdges.values()].sort((a, b) => a.source.localeCompare(b.source) || a.target.localeCompare(b.target));
}

/** Assign compact acyclic layers via longest-path forward pass plus sink pull-right pass. */
function assignLayers(nodeIds: string[], dagEdges: DirectedEdge[]): Map<string, number> {
  const incoming = new Map<string, string[]>(nodeIds.map((id) => [id, []]));
  const outgoing = new Map<string, string[]>(nodeIds.map((id) => [id, []]));
  const inDegree = new Map<string, number>(nodeIds.map((id) => [id, 0]));
  for (const edge of dagEdges) {
    outgoing.get(edge.source)!.push(edge.target);
    incoming.get(edge.target)!.push(edge.source);
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
  }

  const topo: string[] = [];
  const queue = nodeIds.filter((id) => (inDegree.get(id) ?? 0) === 0).sort();
  while (queue.length) {
    const current = queue.shift()!;
    topo.push(current);
    for (const next of outgoing.get(current) ?? []) {
      const remaining = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, remaining);
      if (remaining === 0) {
        queue.push(next);
        queue.sort();
      }
    }
  }

  const layer = new Map<string, number>(nodeIds.map((id) => [id, 0]));
  for (const id of topo) {
    const preds = incoming.get(id) ?? [];
    if (preds.length) {
      layer.set(id, Math.max(...preds.map((pred) => (layer.get(pred) ?? 0) + 1)));
    }
  }

  // Pull nodes with outgoing edges closer to their earliest consumer to keep parallel inputs aligned.
  for (let i = topo.length - 1; i >= 0; i -= 1) {
    const id = topo[i];
    const succs = outgoing.get(id) ?? [];
    if (!succs.length) continue;
    const minSucc = Math.min(...succs.map((succ) => layer.get(succ) ?? 0));
    const current = layer.get(id) ?? 0;
    if (minSucc - 1 > current) {
      layer.set(id, minSucc - 1);
    }
  }

  return layer;
}

/** Insert virtual dummy nodes along edges spanning more than one layer. */
function buildLayeredGraph(
  nodeIds: string[],
  dagEdges: DirectedEdge[],
  layerMap: Map<string, number>,
): { layers: LayerNode[][]; edges: DirectedEdge[]; dummyNodes: Set<string> } {
  const maxLayer = Math.max(0, ...nodeIds.map((id) => layerMap.get(id) ?? 0));
  const layers: LayerNode[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const id of [...nodeIds].sort()) {
    layers[layerMap.get(id) ?? 0].push({ id, virtual: false });
  }
  const dummyNodes = new Set<string>();
  const expanded: DirectedEdge[] = [];
  let dummySeq = 0;

  for (const edge of dagEdges) {
    const startLayer = layerMap.get(edge.source) ?? 0;
    const endLayer = layerMap.get(edge.target) ?? 0;
    if (endLayer - startLayer <= 1) {
      expanded.push(edge);
      continue;
    }
    let prev = edge.source;
    for (let l = startLayer + 1; l < endLayer; l += 1) {
      const dummyId = `${VIRTUAL_PREFIX}${dummySeq++}`;
      dummyNodes.add(dummyId);
      layers[l].push({ id: dummyId, virtual: true });
      expanded.push({
        source: prev,
        target: dummyId,
        weight: edge.weight,
        sourcePortOrder: prev === edge.source ? edge.sourcePortOrder : 0,
        targetPortOrder: 0,
      });
      prev = dummyId;
    }
    expanded.push({
      source: prev,
      target: edge.target,
      weight: edge.weight,
      sourcePortOrder: 0,
      targetPortOrder: edge.targetPortOrder,
    });
  }

  return { layers, edges: expanded, dummyNodes };
}

function countAdjacentCrossings(
  upper: LayerNode[],
  lower: LayerNode[],
  edges: DirectedEdge[],
): number {
  const upperPos = new Map(upper.map((node, index) => [node.id, index]));
  const lowerPos = new Map(lower.map((node, index) => [node.id, index]));
  const between = edges.filter((edge) => upperPos.has(edge.source) && lowerPos.has(edge.target));
  let crossings = 0;
  for (let i = 0; i < between.length; i += 1) {
    const a = between[i];
    const au = upperPos.get(a.source)!;
    const al = lowerPos.get(a.target)!;
    for (let j = i + 1; j < between.length; j += 1) {
      const b = between[j];
      const bu = upperPos.get(b.source)!;
      const bl = lowerPos.get(b.target)!;
      if ((au < bu && al > bl) || (au > bu && al < bl)) {
        crossings += a.weight * b.weight;
      }
    }
  }
  return crossings;
}

function totalCrossings(layers: LayerNode[][], edges: DirectedEdge[]): number {
  let count = 0;
  for (let l = 0; l < layers.length - 1; l += 1) {
    count += countAdjacentCrossings(layers[l], layers[l + 1], edges);
  }
  return count;
}

function sortLayerByBarycenter(
  layer: LayerNode[],
  fixedLayer: LayerNode[],
  edges: DirectedEdge[],
  direction: "forward" | "backward",
): void {
  const fixedPos = new Map(fixedLayer.map((node, index) => [node.id, index]));
  const currentPos = new Map(layer.map((node, index) => [node.id, index]));
  const scores = new Map<string, number>();

  for (const node of layer) {
    let weightedSum = 0;
    let totalWeight = 0;
    for (const edge of edges) {
      if (direction === "forward" && edge.target === node.id && fixedPos.has(edge.source)) {
        weightedSum += (fixedPos.get(edge.source)! + edge.sourcePortOrder * PORT_ORDER_TIE_WEIGHT) * edge.weight;
        totalWeight += edge.weight;
      } else if (direction === "backward" && edge.source === node.id && fixedPos.has(edge.target)) {
        weightedSum += (fixedPos.get(edge.target)! + edge.targetPortOrder * PORT_ORDER_TIE_WEIGHT) * edge.weight;
        totalWeight += edge.weight;
      }
    }
    scores.set(node.id, totalWeight > 0 ? weightedSum / totalWeight : currentPos.get(node.id)!);
  }

  layer.sort((a, b) => {
    const diff = (scores.get(a.id) ?? 0) - (scores.get(b.id) ?? 0);
    if (Math.abs(diff) > 1e-6) return diff;
    return (currentPos.get(a.id) ?? 0) - (currentPos.get(b.id) ?? 0) || a.id.localeCompare(b.id);
  });
}

function minimizeCrossings(
  layers: LayerNode[][],
  edges: DirectedEdge[],
  sweepCount: number,
): LayerNode[][] {
  const working = layers.map((layer) => [...layer]);
  let best = working.map((layer) => [...layer]);
  let bestCount = totalCrossings(working, edges);

  for (let sweep = 0; sweep < sweepCount && bestCount > 0; sweep += 1) {
    if (sweep % 2 === 0) {
      for (let l = 1; l < working.length; l += 1) {
        sortLayerByBarycenter(working[l], working[l - 1], edges, "forward");
      }
    } else {
      for (let l = working.length - 2; l >= 0; l -= 1) {
        sortLayerByBarycenter(working[l], working[l + 1], edges, "backward");
      }
    }
    const candidateCount = totalCrossings(working, edges);
    if (candidateCount < bestCount) {
      bestCount = candidateCount;
      best = working.map((layer) => [...layer]);
    }
  }
  return best;
}

/** Deterministic zero-dependency Sugiyama placer tuned for RTL dataflow schematics. */
export class SugiyamaPlacer implements InstancePlacer {
  readonly descriptor: LayoutAlgorithmDescriptor<"sugiyama-fast"> = {
    id: "sugiyama-fast",
    label: "Sugiyama Layered",
    description: "Cycle breaking, compact layering, barycenter crossing reduction, and aligned coordinates.",
    availability: "builtin",
    costTier: "medium",
  };

  place(
    graph: CircuitGraphSnapshot,
    placements: Record<string, TerminalPlacement>,
    options: NodePlacementOptions,
  ): Record<string, NodeGeometry> {
    const { adjacency } = directedOwners(graph);
    const allEdges = weightedDirectedEdges(graph);
    const components = weakComponents(graph.nodes.map((node) => node.id), adjacency);
    const result: Record<string, NodeGeometry> = {};
    const sweepCount = SWEEP_COUNTS[options.routingQuality];
    const alignPasses = ALIGNMENT_PASSES[options.routingQuality];
    const intraGap = options.spacing + DEFAULT_INTRA_RANK_GAP_EXTRA;
    const rankGap = options.spacing + DEFAULT_RANK_GAP_EXTRA;
    let componentOffset = DEFAULT_NODE_ORIGIN;

    for (const component of components) {
      const nodeSet = new Set(component);
      const componentEdges = allEdges.filter((edge) => nodeSet.has(edge.source) && nodeSet.has(edge.target));
      const dagEdges = breakCycles(component, componentEdges);
      const layerMap = assignLayers(component, dagEdges);
      const layered = buildLayeredGraph(component, dagEdges, layerMap);
      const orderedLayers = minimizeCrossings(layered.layers, layered.edges, sweepCount);

      const dims = new Map<string, Pick<NodeGeometry, "width" | "height">>();
      for (const id of component) {
        dims.set(id, nodeDimensions(graph, placements, id, options.nodeWidth, options.nodeHeight));
      }

      const secondarySize = (node: LayerNode): number => {
        if (node.virtual) return 0;
        const size = dims.get(node.id)!;
        return options.direction === "RIGHT" ? size.height : size.width;
      };
      const primarySize = (node: LayerNode): number => {
        if (node.virtual) return 0;
        const size = dims.get(node.id)!;
        return options.direction === "RIGHT" ? size.width : size.height;
      };

      // Initial stacked secondary centers for every layer, skipping dummy placeholders in real spacing.
      const centerByNode = new Map<string, number>();
      const primaryByLayer: number[] = [];
      let primary = DEFAULT_NODE_ORIGIN;
      for (const layer of orderedLayers) {
        primaryByLayer.push(primary);
        let cursor = componentOffset;
        let maxPrimary = 0;
        for (const node of layer) {
          if (node.virtual) {
            centerByNode.set(node.id, cursor);
            continue;
          }
          const span = secondarySize(node);
          centerByNode.set(node.id, cursor + span / 2);
          cursor += span + intraGap;
          maxPrimary = Math.max(maxPrimary, primarySize(node));
        }
        primary += maxPrimary + rankGap;
      }

      // Median neighbor alignment passes straighten multi-stage dataflow paths.
      for (let pass = 0; pass < alignPasses; pass += 1) {
        const forward = pass % 2 === 0;
        const start = forward ? 1 : orderedLayers.length - 2;
        const end = forward ? orderedLayers.length : -1;
        const step = forward ? 1 : -1;
        for (let l = start; l !== end; l += step) {
          const layer = orderedLayers[l];
          const desired = new Map<string, number>();
          for (const node of layer) {
            const neighborCenters: number[] = [];
            for (const edge of layered.edges) {
              if (forward && edge.target === node.id && centerByNode.has(edge.source)) {
                for (let w = 0; w < edge.weight; w += 1) neighborCenters.push(centerByNode.get(edge.source)!);
              } else if (!forward && edge.source === node.id && centerByNode.has(edge.target)) {
                for (let w = 0; w < edge.weight; w += 1) neighborCenters.push(centerByNode.get(edge.target)!);
              }
            }
            if (neighborCenters.length) {
              neighborCenters.sort((a, b) => a - b);
              const mid = Math.floor(neighborCenters.length / 2);
              const target = neighborCenters.length % 2 === 1
                ? neighborCenters[mid]
                : (neighborCenters[mid - 1] + neighborCenters[mid]) / 2;
              desired.set(node.id, target);
            } else {
              desired.set(node.id, centerByNode.get(node.id)!);
            }
          }

          // Enforce non-overlap in the layer order using a forward sweep.
          const realNodes = layer.filter((node) => !node.virtual);
          let minEdge = componentOffset;
          for (const node of realNodes) {
            const span = secondarySize(node);
            const startPos = Math.max(minEdge, (desired.get(node.id) ?? minEdge) - span / 2);
            centerByNode.set(node.id, startPos + span / 2);
            minEdge = startPos + span + intraGap;
          }
          // Shift virtual dummies smoothly along their desired center.
          for (const node of layer) {
            if (node.virtual) centerByNode.set(node.id, desired.get(node.id) ?? centerByNode.get(node.id)!);
          }
        }
      }

      // Normalize component minimum secondary position to componentOffset.
      const realIds = component.filter((id) => dims.has(id));
      let minStart = Number.POSITIVE_INFINITY;
      for (const id of realIds) {
        const span = options.direction === "RIGHT" ? dims.get(id)!.height : dims.get(id)!.width;
        minStart = Math.min(minStart, (centerByNode.get(id) ?? componentOffset) - span / 2);
      }
      const shift = Number.isFinite(minStart) ? componentOffset - minStart : 0;

      let componentExtent = componentOffset;
      orderedLayers.forEach((layer, layerIndex) => {
        const layerPrimary = primaryByLayer[layerIndex];
        let prevEnd = Number.NEGATIVE_INFINITY;
        for (const node of layer) {
          if (node.virtual) continue;
          const size = dims.get(node.id)!;
          const secondarySpan = options.direction === "RIGHT" ? size.height : size.width;
          const desiredStart = (centerByNode.get(node.id) ?? componentOffset) - secondarySpan / 2 + shift;
          const clampedStart = Math.max(desiredStart, prevEnd);
          const snappedSecondary = snapToGrid(clampedStart, options.gridSize);
          const snappedPrimary = snapToGrid(layerPrimary, options.gridSize);
          result[node.id] = options.direction === "RIGHT"
            ? { x: snappedPrimary, y: snappedSecondary, ...size, pinned: false }
            : { x: snappedSecondary, y: snappedPrimary, ...size, pinned: false };
          prevEnd = snappedSecondary + secondarySpan + intraGap;
          componentExtent = Math.max(componentExtent, snappedSecondary + secondarySpan);
        }
      });
      componentOffset = snapToGrid(componentExtent + options.spacing + DEFAULT_COMPONENT_GAP, options.gridSize);
    }

    return restorePreservedAndResolveCollisions(graph, result, options);
  }
}
