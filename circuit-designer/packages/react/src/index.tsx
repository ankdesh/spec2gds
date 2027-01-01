import { useCanvasWheel } from "./canvas-wheel";
import { CircuitFrame } from "./CircuitFrame";
import { canvasArrowOffset } from "./canvas-navigation";
import type { CircuitWheelBindings } from "@spec2gds/circuit-core";
/** Circuit canvas presentation and input gestures over public document/layout types.
 * Selection and transient drag previews are UI state. Emit requested edits to
 * the host instead of treating screen coordinates as authoritative connectivity.
 * Stable terminal/net IDs connect rendered geometry back to logical elements. */
import {
  Fragment,
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ForwardedRef,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  Controls,
  Handle,
  NodeResizer,
  getViewportForBounds,
  Position,
  ReactFlow,
  SelectionMode,
  useReactFlow,
  useViewport,
  useNodesInitialized,
  useUpdateNodeInternals,
  type Edge,
  type EdgeChange,
  type EdgeProps,
  type Node,
  type NodeChange,
  type NodeProps,
  type ReactFlowInstance,
  type Viewport,
} from "@xyflow/react";
import type {
  CircuitDiff,
  CircuitDocument,
  CircuitGraphView as CircuitGraphSnapshot,
  CircuitNodeView as CircuitNode,
  CircuitTerminalView as CircuitTerminal,
  DiagramLayoutView as DiagramLayout,
  NetRoute,
  NodeGeometry,
  TerminalPlacement,
  Diagnostic,
  CircuitTimingV1,
  CycleEdgeMarkerV1,
  CircuitTimingAnalysis,
} from "@spec2gds/circuit-core";
import {
  ensureRouteIds,
  insertRouteBend,
  moveRouteSegment,
  moveRouteVertex,
  removeRouteBend,
  projectDocument,
  circuitTerminalDisplayLabel,
  compactCircuitTerminalLabel,
  componentTitlePresentation,
  sortedCycleEdges,
  stageLabel,
  timingNetLabels,
  circuitFrameGeometry,
  computePortDropTarget,
  CIRCUIT_FRAME_HEADER_HEIGHT,
  groupTerminalsByStruct,
  isSideCollapsed,
  MIN_INSTANCE_HEIGHT,
  MIN_INSTANCE_WIDTH,
  terminalEdgeOffset,
  type CircuitContainerPresentation,
} from "@spec2gds/circuit-core";
import { layoutCircuitDocument } from "@spec2gds/circuit-layout";

export type CircuitCanvasSelectionItem = { kind: "node" | "boundary" | "net" | "cycle-edge"; id: string };
export type CircuitCanvasSelection = CircuitCanvasSelectionItem[];
export type CircuitConnectionRejectionReason = "same_terminal" | "invalid_target";
export type CircuitCanvasPoint = { x: number; y: number };

export type CircuitCanvasContextTarget =
  | { kind: "canvas" }
  | { kind: "node"; nodeId: string }
  | { kind: "boundary"; terminalId: string }
  | { kind: "terminal"; terminalId: string; parent: { kind: "node" | "boundary"; id: string } }
  | { kind: "net"; netId: string }
  | { kind: "route-segment"; netId: string; segmentId: string }
  | { kind: "route-vertex"; netId: string; vertexId: string; vertexKind: "bend" | "junction" }
  | { kind: "cycle-edge"; edgeId: string }
  | { kind: "fsm-state"; stateId: string }
  | { kind: "fsm-transition"; stateId: string; transitionId: string };

export interface CircuitCanvasContextMenuRequest {
  target: CircuitCanvasContextTarget;
  clientPoint: CircuitCanvasPoint;
  flowPoint: CircuitCanvasPoint;
  keyboard: boolean;
  focusTarget?: HTMLElement | SVGElement;
}

export interface CircuitDesignerCanvasHandle {
  zoomIn: () => void;
  zoomOut: () => void;
  fitView: () => void;
  centerSelection: () => void;
  pan: (direction: "left" | "right" | "up" | "down") => void;
  cancelPendingConnection: () => void;
}

export function circuitSelectionsEqual(left: CircuitCanvasSelection, right: CircuitCanvasSelection): boolean {
  if (left.length !== right.length) return false;
  const keys = new Set(left.map((item) => `${item.kind}:${item.id}`));
  return right.every((item) => keys.has(`${item.kind}:${item.id}`));
}

export function terminalDisplayLabel(terminal: Pick<CircuitTerminal, "label" | "width">): string {
  return circuitTerminalDisplayLabel(terminal);
}

export interface CircuitDesignerCanvasProps {
  graph: CircuitGraphSnapshot;
  layout: DiagramLayout;
  boundaryGeometry?: Record<string, NodeGeometry>;
  containerGeometry?: NodeGeometry;
  container?: CircuitContainerPresentation | false;
  onAddBoundaryPort?: () => void;
  onOpenAssistant?: () => void;
  assistantDisabled?: boolean;
  assistantTooltip?: string;
  canAddBoundaryPort?: boolean;
  addBoundaryPortDisabledReason?: string;
  componentLabels?: Record<string, string>;
  selection?: CircuitCanvasSelection;
  onSelectionChange?: (selection: CircuitCanvasSelection) => void;
  onOpenInstance?: (id: string) => void;
  editable?: boolean;
  onNodeGeometryChanges?: (changes: Record<string, NodeGeometry>) => void;
  onTogglePinInstance?: (nodeId: string) => void;
  onReorderTerminal?: (terminalId: string, side: TerminalPlacement["side"], slotIndex: number, offset?: number) => void;
  movingPort?: string;
  onFinishPortMove?: () => void;
  onToggleStructPort?: (terminalId: string) => void;
  collapsedStructPorts?: ReadonlySet<string>;
  onConnectTerminals?: (sourceTerminalId: string, targetTerminalId: string) => void;
  onConnectionRejected?: (reason: CircuitConnectionRejectionReason) => void;
  canEditPort?: (terminalId: string) => boolean;
  onEditPort?: (terminalId: string, anchor: HTMLElement) => void;
  gridSize?: number;
  allowViewportNavigation?: boolean;
  fitViewOnInit?: boolean;
  onNetRouteChange?: (netId: string, route: NetRoute) => void;
  rendererRegistry?: CircuitCanvasRendererRegistry;
  elementStatus?: {
    nodes?: Record<string, "added" | "removed" | "changed">;
    nets?: Record<string, "added" | "removed" | "changed">;
  };
  viewport?: Viewport;
  onViewportChange?: (viewport: Viewport) => void;
  showInlineViewportControls?: boolean;
  viewportPanMouseButtons?: Array<0 | 1 | 2>;
  viewportPanActivationKeyCode?: string | string[] | null;
  wheelBindings?: CircuitWheelBindings;
  useDefaultEscapeBinding?: boolean;
  onContextMenuRequest?: (request: CircuitCanvasContextMenuRequest) => void;
  timing?: CircuitTimingV1;
  showTimingOverlay?: boolean;
  onCycleEdgeChange?: (edge: CycleEdgeMarkerV1) => void;
  onCanvasPointClick?: (point: CircuitCanvasPoint) => void;
  timingAnalysis?: CircuitTimingAnalysis;
  onInspectTimingNet?: (netId: string) => void;
}

type CircuitNodeData = {
  circuitNode: CircuitNode;
  componentLabel?: string;
  geometry: NodeGeometry;
  terminals: CircuitTerminal[];
  placements: Record<string, TerminalPlacement>;
  rendererRegistry?: CircuitCanvasRendererRegistry;
  editable: boolean;
  occupiedTerminalIds: Set<string>;
  pendingTerminalId?: string;
  onTerminalActivate: (terminalId: string) => void;
  onOpenInstance?: () => void;
  onTogglePin?: () => void;
  canTogglePin?: boolean;
  onReorderTerminal?: (terminalId: string, side: TerminalPlacement["side"], slotIndex: number) => void;
  onToggleStructPort?: (terminalId: string) => void;
  collapsedStructPorts?: ReadonlySet<string>;
  canResize?: boolean;
  gridSize?: number;
  containerGeometry?: NodeGeometry;
  onNodeResize?: (geometry: NodeGeometry) => void;
  onNodeResizeEnd?: (geometry: NodeGeometry) => void;
  canEditPort?: (terminalId: string) => boolean;
  onEditPort?: (terminalId: string, anchor: HTMLElement) => void;
  contextTarget: Extract<CircuitCanvasContextTarget, { kind: "node" | "boundary" }>;
  onTerminalContextMenu: (
    target: Extract<CircuitCanvasContextTarget, { kind: "terminal" }>,
    anchor: CircuitContextAnchor,
  ) => void;
};

type CircuitContextAnchor = {
  clientPoint: { x: number; y: number };
  focusTarget?: HTMLElement | SVGElement;
  keyboard: boolean;
};

type CircuitFlowNode = Node<CircuitNodeData, "circuit">;
type CircuitEdgeData = {
  route: NetRoute;
  label: string;
  kind: string;
  routeEditable: boolean;
  gridSize: number;
  onRouteChange?: (route: NetRoute) => void;
  onContextMenu?: (
    target: Extract<CircuitCanvasContextTarget, { kind: "route-segment" | "route-vertex" }>,
    anchor: CircuitContextAnchor,
  ) => void;
};
type CircuitFlowEdge = Edge<CircuitEdgeData, "circuit">;

const positions = { NORTH: Position.Top, EAST: Position.Right, SOUTH: Position.Bottom, WEST: Position.Left };

export interface CircuitCanvasRendererProps {
  node: CircuitNode;
}

export class CircuitCanvasRendererRegistry {
  private readonly renderers = new Map<string, (props: CircuitCanvasRendererProps) => ReactNode>();

  register(key: string, renderer: (props: CircuitCanvasRendererProps) => ReactNode): void {
    this.renderers.set(key, renderer);
  }

  renderer(key: string): ((props: CircuitCanvasRendererProps) => ReactNode) | undefined {
    return this.renderers.get(key);
  }
}

export const defaultCircuitCanvasRenderers = new CircuitCanvasRendererRegistry();
for (const key of ["and", "nand", "or", "nor", "xor", "xnor", "not", "buffer", "mux", "register", "constant", "splitter", "combiner"]) {
  defaultCircuitCanvasRenderers.register(key, () => <span aria-hidden="true" className={`cd-node__symbol cd-node__symbol--${key}`} />);
}

function CircuitNodeView({ data, id, selected }: NodeProps<CircuitFlowNode>) {
  const updateNodeInternals = useUpdateNodeInternals();
  const [portDropPreview, setPortDropPreview] = useState<{
    terminalId: string;
    visualSide: TerminalPlacement["side"];
    placementSide: TerminalPlacement["side"];
    slotIndex: number;
    x: number;
    y: number;
  }>();
  const portDropPreviewRef = useRef<typeof portDropPreview>();
  const [draggingPortId, setDraggingPortId] = useState<string>();
  const suppressPortClickRef = useRef(false);
  const portDragRef = useRef<{
    terminalId: string;
    groupIds: Set<string>;
    pointerId: number;
    startX: number;
    startY: number;
    moved: boolean;
  }>();
  const collapsedStructs = data.collapsedStructPorts ?? new Set<string>();
  const isBoundary = data.contextTarget.kind === "boundary";
  useEffect(() => updateNodeInternals(id), [id, selected, data.terminals, data.placements, data.geometry.width, data.geometry.height, collapsedStructs, updateNodeInternals]);
  const rendererKey = data.circuitNode.component_vlnv ?? "generic";
  const customRenderer = data.rendererRegistry?.renderer(rendererKey);
  const symbolRenderer = defaultCircuitCanvasRenderers.renderer(rendererKey);
  const fullTitle = data.componentLabel || data.circuitNode.component_id;
  const description = `${fullTitle} · Instance ${data.circuitNode.label}`;
  const { zoom } = useViewport();
  const title = componentTitlePresentation(data.geometry.width, data.geometry.height, zoom);
  const pinned = data.geometry.pinned === true;

  const sideGroups = useMemo(() => {
    const map: Record<TerminalPlacement["side"], CircuitTerminal[]> = { NORTH: [], EAST: [], SOUTH: [], WEST: [] };
    for (const terminal of data.terminals) {
      const side = data.placements[terminal.id]?.side ?? "SOUTH";
      map[side].push(terminal);
    }
    for (const items of Object.values(map)) {
      items.sort((a, b) => (data.placements[a.id]?.order ?? 0) - (data.placements[b.id]?.order ?? 0) || a.id.localeCompare(b.id));
    }
    return map;
  }, [data.terminals, data.placements]);

  const beginPortDrag = (terminal: CircuitTerminal, event: ReactPointerEvent<HTMLElement>) => {
    if (!data.editable || !data.onReorderTerminal || event.button !== 0) return;
    if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target instanceof Element && event.target.closest("button")) return;
    const groupParentId = terminal.member_of ?? (terminal.struct_type ? terminal.id : undefined);
    const groupIds = new Set<string>([terminal.id]);
    if (groupParentId) {
      groupIds.add(groupParentId);
      for (const item of data.terminals) {
        if (item.member_of === groupParentId) groupIds.add(item.id);
      }
    }
    suppressPortClickRef.current = false;
    portDragRef.current = {
      terminalId: groupParentId ?? terminal.id,
      groupIds,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.stopPropagation();
  };

  const movePortDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = portDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) return;
    if (!drag.moved) {
      drag.moved = true;
      setDraggingPortId(drag.terminalId);
    }
    const nodeEl = event.currentTarget.closest(".cd-node");
    const rect = isBoundary
      ? nodeEl?.closest(".react-flow__viewport")?.querySelector(".cd-design-frame")?.getBoundingClientRect()
      : nodeEl?.getBoundingClientRect();
    if (!rect) return;
    const box = isBoundary && data.containerGeometry
      ? data.containerGeometry
      : { x: 0, y: 0, width: data.geometry.width, height: data.geometry.height };
    const pointerPoint = {
      x: box.x + (event.clientX - rect.left) / zoom,
      y: box.y + (event.clientY - rect.top) / zoom,
    };
    const target = computePortDropTarget(
      box,
      pointerPoint,
      data.terminals,
      data.placements,
      isBoundary,
      drag.groupIds,
    );
    const nextPreview = {
      terminalId: drag.terminalId,
      visualSide: target.visualSide,
      placementSide: target.placementSide,
      slotIndex: target.slotIndex,
      x: target.previewPoint.x - box.x,
      y: target.previewPoint.y - box.y,
    };
    portDropPreviewRef.current = nextPreview;
    setPortDropPreview(nextPreview);
    event.stopPropagation();
  };

  const endPortDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = portDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const preview = portDropPreviewRef.current;
    portDropPreviewRef.current = undefined;
    portDragRef.current = undefined;
    setPortDropPreview(undefined);
    setDraggingPortId(undefined);
    if (drag.moved && preview && data.onReorderTerminal) {
      suppressPortClickRef.current = true;
      event.stopPropagation();
      event.preventDefault();
      data.onReorderTerminal(drag.terminalId, preview.placementSide, preview.slotIndex);
    }
  };

  const renderTerminalPair = (
    terminal: CircuitTerminal,
    side: TerminalPlacement["side"],
    overrideOffset?: number,
    hideVisual?: boolean,
  ) => {
    const placement = data.placements[terminal.id] ?? { side, order: 0, locked: false };
    const vertical = side === "EAST" || side === "WEST";
    const offset = overrideOffset ?? terminalEdgeOffset(data.geometry, placement);
    const style = vertical ? { top: offset } : { left: offset };
    const displayLabel = terminalDisplayLabel(terminal);
    const labelLimit = isBoundary ? 26 : 13;
    const widthLabel = compactCircuitTerminalLabel({ ...terminal, label: "" }, labelLimit);
    const shortLabel = compactCircuitTerminalLabel(terminal, labelLimit);
    const occupied = data.occupiedTerminalIds.has(terminal.id);
    const pending = data.pendingTerminalId === terminal.id;
    const isStructParent = Boolean(terminal.struct_type);
    const canEditPort = data.canEditPort?.(terminal.id);
    const editPort = (event: ReactMouseEvent<HTMLElement> | ReactKeyboardEvent<HTMLElement>) => {
      if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
      event.stopPropagation();
      data.onEditPort?.(terminal.id, event.currentTarget);
    };
    const activateFromKeyboard = (event: ReactKeyboardEvent<HTMLElement>) => {
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
        event.preventDefault();
        event.stopPropagation();
        const bounds = event.currentTarget.getBoundingClientRect();
        data.onTerminalContextMenu({
          kind: "terminal",
          terminalId: terminal.id,
          parent: data.contextTarget.kind === "node"
            ? { kind: "node", id: data.contextTarget.nodeId }
            : { kind: "boundary", id: data.contextTarget.terminalId },
        }, {
          clientPoint: { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 },
          focusTarget: event.currentTarget,
          keyboard: true,
        });
        return;
      }
      if (event.key !== "Enter" || !data.editable) return;
      event.preventDefault();
      event.stopPropagation();
      data.onTerminalActivate(terminal.id);
    };
    const handlePortKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
      if (event.altKey && data.editable && data.onReorderTerminal) {
        const list = sideGroups[side];
        const idx = list.findIndex(t => t.id === terminal.id);
        if (event.key === "ArrowUp" && vertical && idx > 0) {
          event.preventDefault(); event.stopPropagation(); data.onReorderTerminal(terminal.id, side, idx - 1); return;
        }
        if (event.key === "ArrowDown" && vertical && idx < list.length - 1) {
          event.preventDefault(); event.stopPropagation(); data.onReorderTerminal(terminal.id, side, idx + 1); return;
        }
        if (event.key === "ArrowLeft" && !vertical && idx > 0) {
          event.preventDefault(); event.stopPropagation(); data.onReorderTerminal(terminal.id, side, idx - 1); return;
        }
        if (event.key === "ArrowRight" && !vertical && idx < list.length - 1) {
          event.preventDefault(); event.stopPropagation(); data.onReorderTerminal(terminal.id, side, idx + 1); return;
        }
      }
      if (canEditPort && !isStructParent && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        editPort(event);
      }
    };
    const isCollapsedStruct = isStructParent && collapsedStructs.has(terminal.id);
    const isDraggingThis = Boolean(draggingPortId && (draggingPortId === terminal.id || draggingPortId === terminal.member_of));
    const draggableLabel = Boolean(data.editable && data.onReorderTerminal);
    const handleLabelClick = (event: ReactMouseEvent<HTMLElement>) => {
      if (suppressPortClickRef.current) {
        suppressPortClickRef.current = false;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (canEditPort && !isStructParent) editPort(event);
    };
    return <Fragment key={terminal.id}>
      {!hideVisual && (
        <span
          className={[
            `cd-node__port-label cd-node__port-label--${side.toLowerCase()}`,
            (canEditPort || draggableLabel || isStructParent) && "nodrag nopan",
            draggableLabel && "cd-node__port-label--draggable",
            isDraggingThis && "cd-node__port-label--dragging",
            isStructParent && "cd-node__port-label--struct",
            isCollapsedStruct && "cd-struct-port-collapsed",
          ].filter(Boolean).join(" ")}
          style={style}
          title={isStructParent ? `${displayLabel} (${terminal.struct_type}) · Double-click to ${isCollapsedStruct ? "expand" : "collapse"}` : displayLabel}
          aria-label={isStructParent ? `${displayLabel} structured port` : canEditPort ? `Edit port ${displayLabel}` : displayLabel}
          tabIndex={0}
          role={canEditPort && !isStructParent ? "button" : undefined}
          aria-haspopup={canEditPort && !isStructParent ? "dialog" : undefined}
          onClick={handleLabelClick}
          onDoubleClick={isStructParent && data.onToggleStructPort ? (event) => {
            event.preventDefault();
            event.stopPropagation();
            data.onToggleStructPort?.(terminal.id);
          } : undefined}
          onPointerDown={(event) => beginPortDrag(terminal, event)}
          onPointerMove={movePortDrag}
          onPointerUp={endPortDrag}
          onPointerCancel={endPortDrag}
          onKeyDown={event => {
            if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) activateFromKeyboard(event);
            else handlePortKeyDown(event);
          }}
          onContextMenu={event => {
            event.preventDefault();
            event.stopPropagation();
            data.onTerminalContextMenu({
              kind: "terminal", terminalId: terminal.id,
              parent: data.contextTarget.kind === "node"
                ? { kind: "node", id: data.contextTarget.nodeId }
                : { kind: "boundary", id: data.contextTarget.terminalId },
            }, { clientPoint: { x: event.clientX, y: event.clientY }, focusTarget: event.currentTarget, keyboard: false });
          }}
        >
          <span className="cd-node__port-name">{isCollapsedStruct ? terminal.label : shortLabel.slice(0, shortLabel.length - widthLabel.length)}</span>
          <span className="cd-node__port-width">{isCollapsedStruct ? ` [${terminal.struct_members?.length ?? ""}]` : widthLabel}</span>
          {canEditPort && isStructParent && (
            <button
              type="button"
              className="cd-struct-port-edit nodrag nopan"
              aria-label={`Edit structured port ${displayLabel}`}
              title={`Edit structured port ${displayLabel}`}
              onClick={editPort}
            >✎</button>
          )}
        </span>
      )}
      <Handle
        id={terminalHandleId(terminal.id)}
        type="source"
        position={positions[side]}
        style={hideVisual
          ? { ...style, opacity: 0, pointerEvents: "none", width: 2, height: 2 }
          : { ...style, pointerEvents: "all" }}
        className={[occupied && "cd-terminal--occupied", pending && "cd-terminal--pending", isCollapsedStruct && "cd-handle--struct-collapsed"].filter(Boolean).join(" ") || undefined}
        title={occupied ? `${displayLabel} · drag to extend its net` : `${displayLabel} · drag to connect`}
        aria-label={occupied ? `${displayLabel}, already connected` : `${displayLabel}, connection terminal`}
        aria-disabled={!data.editable || hideVisual}
        role="button"
        tabIndex={hideVisual ? -1 : 0}
        isConnectable={data.editable && !hideVisual}
        onKeyDown={activateFromKeyboard}
        onClick={canEditPort && !isStructParent ? editPort : undefined}
        onDoubleClick={isStructParent && data.onToggleStructPort ? (event) => {
          event.preventDefault();
          event.stopPropagation();
          data.onToggleStructPort?.(terminal.id);
        } : undefined}
        data-terminal-id={terminal.id}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          data.onTerminalContextMenu({
            kind: "terminal",
            terminalId: terminal.id,
            parent: data.contextTarget.kind === "node"
              ? { kind: "node", id: data.contextTarget.nodeId }
              : { kind: "boundary", id: data.contextTarget.terminalId },
          }, {
            clientPoint: { x: event.clientX, y: event.clientY },
            focusTarget: event.currentTarget,
            keyboard: false,
          });
        }}
      />
    </Fragment>;
  };

  const hasNorthPorts = !isBoundary && sideGroups.NORTH.length > 0;
  return (
    <div
      className={isBoundary
        ? "cd-node cd-node--boundary"
        : ["cd-node", pinned && "cd-node--pinned nodrag nopan", hasNorthPorts && "cd-node--has-north-ports", data.geometry.height <= MIN_INSTANCE_HEIGHT && "cd-node--compact", data.canResize && !pinned && "cd-node--resizable"].filter(Boolean).join(" ")}
      title={isBoundary ? undefined : description}
    >
      {!isBoundary && data.canResize && !pinned && (
        <NodeResizer
          isVisible={true}
          minWidth={MIN_INSTANCE_WIDTH}
          minHeight={MIN_INSTANCE_HEIGHT}
          lineClassName="cd-node-resizer-line"
          handleClassName="cd-node-resizer-handle"
          onResize={(_event, params) => {
            data.onNodeResize?.({
              x: params.x,
              y: params.y,
              width: Math.max(MIN_INSTANCE_WIDTH, params.width),
              height: Math.max(MIN_INSTANCE_HEIGHT, params.height),
              pinned: false,
            });
          }}
          onResizeEnd={(_event, params) => {
            const g = data.gridSize ?? 20;
            const snap = (v: number) => Math.round(v / g) * g;
            data.onNodeResizeEnd?.({
              x: snap(params.x),
              y: snap(params.y),
              width: Math.max(MIN_INSTANCE_WIDTH, snap(params.width)),
              height: Math.max(MIN_INSTANCE_HEIGHT, snap(params.height)),
              pinned: false,
            });
          }}
        />
      )}
      {!isBoundary && <>
        <div className="cd-node__title" tabIndex={0} aria-label={description} title={description}
          onKeyDown={event => {
            if (event.key !== "Enter" || !data.onOpenInstance) return;
            event.preventDefault();
            event.stopPropagation();
            data.onOpenInstance();
          }}
          data-caption-visible={title.visible} style={{ fontSize: title.fontSize, visibility: title.visible ? "visible" : "hidden" }}>
          {!customRenderer && symbolRenderer?.({ node: data.circuitNode })}<span className="cd-node__component-name">{data.circuitNode.label}</span>
        </div>
        {(pinned || (data.canTogglePin && data.onTogglePin)) && (
          <button
            type="button"
            className={`cd-node__pin-badge nodrag nopan${pinned ? " cd-node__pin-badge--active" : ""}`}
            aria-label={pinned ? `Unpin ${data.circuitNode.label}` : `Pin ${data.circuitNode.label}`}
            aria-pressed={pinned}
            disabled={!data.canTogglePin || !data.onTogglePin}
            title={pinned ? "Pinned (position and size locked). Click to unpin." : "Pin Instance position and size"}
            onClick={(event) => {
              event.stopPropagation();
              data.onTogglePin?.();
            }}
          >
            <svg width="11" height="11" viewBox="0 0 16 16" fill={pinned ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9.5 2.5 13.5 6.5l-2 1-2.5 2.5-.5 2.5-2-2-3 3-.5-.5 3-3-2-2 2.5-.5L9 4.5z" />
            </svg>
          </button>
        )}
        <span className="cd-node__name-tooltip" aria-hidden="true" style={{ fontSize: title.fontSize, maxWidth: 320 / zoom }}>{description}</span>
        {customRenderer?.({ node: data.circuitNode })}
      </>}
      {(Object.entries(sideGroups) as Array<[TerminalPlacement["side"], CircuitTerminal[]]>).map(([side, sideTerminals]) => {
        if (!sideTerminals.length) return null;
        const vertical = side === "EAST" || side === "WEST";
        const visibleTerminals = sideTerminals.filter(t => !(t.member_of && collapsedStructs.has(t.member_of)));
        const sideCompact = !isBoundary && isSideCollapsed(data.geometry, side, visibleTerminals.length);
        if (sideCompact) {
          const midOffset = (vertical ? data.geometry.height : data.geometry.width) / 2;
          const names = visibleTerminals.map(terminalDisplayLabel).join(", ");
          const pillStyle = vertical ? { top: midOffset } : { left: midOffset };
          return <Fragment key={`collapsed:${side}`}>
            <span
              className={`cd-node__port-group-collapsed cd-node__port-group-collapsed--${side.toLowerCase()} nodrag nopan`}
              style={pillStyle}
              title={`${visibleTerminals.length} ports collapsed: ${names}. Enlarge Instance to expand.`}
              aria-label={`${visibleTerminals.length} collapsed ports on ${side.toLowerCase()} side: ${names}`}
            >
              {visibleTerminals.length}
            </span>
            {sideTerminals.map(terminal => renderTerminalPair(terminal, side, midOffset, true))}
          </Fragment>;
        }
        const items = groupTerminalsByStruct(sideTerminals, collapsedStructs);
        return <Fragment key={`side:${side}`}>
          {items.map(item => {
            if (item.kind === "wire") {
              return renderTerminalPair(item.terminal, side);
            }
            if (item.collapsed) {
              const parentPlacement = data.placements[item.parent.id] ?? { side, order: 0, locked: false };
              const parentOffset = terminalEdgeOffset(data.geometry, parentPlacement);
              return <Fragment key={`struct:${item.parent.id}`}>
                {renderTerminalPair(item.parent, side, parentOffset, false)}
                {item.members.map(member => renderTerminalPair(member, side, parentOffset, true))}
              </Fragment>;
            }
            const groupTerminals = [item.parent, ...item.members];
            const offsets = groupTerminals.map(t => terminalEdgeOffset(data.geometry, data.placements[t.id] ?? { side, order: 0, locked: false }));
            const pad = 9;
            const borderOffset = 1.5;
            const minOff = Math.min(...offsets) - pad - borderOffset;
            const maxOff = Math.max(...offsets) + pad - borderOffset;
            const boxStyle = vertical
              ? { top: minOff, height: Math.max(pad * 2, maxOff - minOff) }
              : { left: minOff, width: Math.max(pad * 2, maxOff - minOff) };
            return <Fragment key={`struct:${item.parent.id}`}>
              <div
                className={`cd-struct-port-box cd-struct-port-box--${side.toLowerCase()} nodrag nopan`}
                style={boxStyle}
                title={`${item.parent.label} : ${item.parent.struct_type ?? "struct"} — Double-click to collapse`}
                onDoubleClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  data.onToggleStructPort?.(item.parent.id);
                }}
              />
              {groupTerminals.map(t => renderTerminalPair(t, side))}
            </Fragment>;
          })}
        </Fragment>;
      })}
      {portDropPreview && !isBoundary && (
        <span
          className={`cd-port-drop-indicator cd-port-drop-indicator--${portDropPreview.visualSide.toLowerCase()}`}
          style={{ left: portDropPreview.x, top: portDropPreview.y }}
          aria-hidden="true"
        />
      )}
    </div>
  );
}

export function terminalHandleId(terminalId: string, _type?: "source" | "target"): string {
  return terminalId;
}

export function terminalIdFromHandle(handleId: string | null | undefined): string | undefined {
  return handleId || undefined;
}

export interface BuildCircuitFlowEdgeOptions {
  routeEditableNetId?: string;
  gridSize?: number;
  onNetRouteChange?: (netId: string, route: NetRoute) => void;
}

export function buildCircuitFlowEdges(graph: CircuitGraphSnapshot, netRoutes: Record<string, NetRoute>, options: BuildCircuitFlowEdgeOptions = {}): CircuitFlowEdge[] {
  const nodeId = (terminalId: string) => graph.terminals.find((terminal) => terminal.id === terminalId)?.node_id
    ?? (terminalId.startsWith("boundary:") ? terminalId : `boundary:${terminalId}`);
  return graph.nets.flatMap((net) => {
    const route = netRoutes[net.id];
    if (!route || net.endpoints.length < 2) return [];
    const sourceTerminalId = net.endpoints[0].terminal_id;
    const targetTerminalId = net.endpoints[1].terminal_id;
    return [{
      id: net.id,
      type: "circuit",
      source: nodeId(sourceTerminalId),
      target: nodeId(targetTerminalId),
      sourceHandle: terminalHandleId(sourceTerminalId, "source"),
      targetHandle: terminalHandleId(targetTerminalId, "target"),
      data: {
        route: ensureRouteIds(route), label: net.label, kind: net.kind,
        routeEditable: options.routeEditableNetId === net.id,
        gridSize: options.gridSize ?? 20,
        onRouteChange: options.onNetRouteChange ? (nextRoute) => options.onNetRouteChange?.(net.id, nextRoute) : undefined,
      },
      selectable: true,
    }];
  });
}

function CircuitEdgeView({ id: netId, data, selected }: EdgeProps<CircuitFlowEdge>) {
  if (!data) return null;
  const { screenToFlowPosition } = useReactFlow();
  const [draft, setDraft] = useState(() => ensureRouteIds(data.route));
  const draftRef = useRef(draft);
  const drag = useRef<{ kind: "segment" | "vertex"; id: string; pointerId: number; startRoute: NetRoute }>();
  useEffect(() => {
    const next = ensureRouteIds(data.route);
    setDraft(next); draftRef.current = next;
  }, [data.route]);
  const updateDraft = (next: NetRoute) => { draftRef.current = next; setDraft(next); };
  const vertices = new Map(draft.vertices.map((vertex) => [vertex.id, vertex]));
  const degrees = new Map(draft.vertices.map((vertex) => [vertex.id, 0]));
  for (const segment of draft.segments) {
    degrees.set(segment.from_vertex, (degrees.get(segment.from_vertex) ?? 0) + 1);
    degrees.set(segment.to_vertex, (degrees.get(segment.to_vertex) ?? 0) + 1);
  }
  const flowPoint = (event: { clientX: number; clientY: number }) => screenToFlowPosition({ x: event.clientX, y: event.clientY });
  const openContextMenu = (
    event: ReactMouseEvent<SVGElement> | ReactKeyboardEvent<SVGElement>,
    target: Extract<CircuitCanvasContextTarget, { kind: "route-segment" | "route-vertex" }>,
    keyboard: boolean,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const bounds = event.currentTarget.getBoundingClientRect();
    const clientPoint = keyboard
      ? { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 }
      : { x: (event as ReactMouseEvent<SVGElement>).clientX, y: (event as ReactMouseEvent<SVGElement>).clientY };
    data.onContextMenu?.(target, { clientPoint, focusTarget: event.currentTarget, keyboard });
  };
  const contextKey = (event: ReactKeyboardEvent<SVGElement>, target: Extract<CircuitCanvasContextTarget, { kind: "route-segment" | "route-vertex" }>) => {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) openContextMenu(event, target, true);
  };
  const startDrag = (event: ReactPointerEvent<SVGElement>, kind: "segment" | "vertex", id: string, locked = false) => {
    if (!data.routeEditable || locked) return;
    event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { kind, id, pointerId: event.pointerId, startRoute: draftRef.current };
  };
  const moveDrag = (event: ReactPointerEvent<SVGElement>) => {
    if (!drag.current || drag.current.pointerId !== event.pointerId) return;
    const point = flowPoint(event);
    const next = drag.current.kind === "segment"
      ? moveRouteSegment(drag.current.startRoute, drag.current.id, (() => {
          const segment = drag.current!.startRoute.segments.find((item) => item.id === drag.current?.id)!;
          const start = drag.current!.startRoute.vertices.find((vertex) => vertex.id === segment.from_vertex)!;
          const end = drag.current!.startRoute.vertices.find((vertex) => vertex.id === segment.to_vertex)!;
          return start.point.y === end.point.y ? point.y : point.x;
        })(), data.gridSize)
      : moveRouteVertex(drag.current.startRoute, drag.current.id, point, data.gridSize);
    updateDraft(next);
  };
  const endDrag = (event: ReactPointerEvent<SVGElement>) => {
    if (!drag.current || drag.current.pointerId !== event.pointerId) return;
    event.stopPropagation(); drag.current = undefined;
    data.onRouteChange?.(draftRef.current);
  };
  return (
    <g className={selected ? "cd-net cd-net--selected" : "cd-net"}>
      {draft.segments.map((segment, index) => {
        const start = vertices.get(segment.from_vertex)!.point;
        const end = vertices.get(segment.to_vertex)!.point;
        const movable = !segment.locked
          && vertices.get(segment.from_vertex)?.kind !== "endpoint"
          && vertices.get(segment.to_vertex)?.kind !== "endpoint";
        const segmentId = segment.id ?? `segment:${index}`;
        return <Fragment key={segmentId}>
          <path d={`M ${start.x} ${start.y} L ${end.x} ${end.y}`} className={segment.locked ? "cd-net__segment cd-net__segment--locked" : "cd-net__segment"} />
          <path
            d={`M ${start.x} ${start.y} L ${end.x} ${end.y}`}
            aria-label={`Route segment ${segmentId}`}
            className={data.routeEditable ? "cd-net__hit-segment" : "cd-net__hit-segment cd-net__hit-segment--readonly"}
            data-segment-id={segmentId}
            data-movable={movable}
            onContextMenu={(event) => openContextMenu(event, { kind: "route-segment", netId, segmentId }, false)}
            onKeyDown={(event) => contextKey(event, { kind: "route-segment", netId, segmentId })}
            onPointerDown={(event) => startDrag(event, "segment", segmentId, segment.locked)}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            role="button"
            tabIndex={0}
            onDoubleClick={(event) => {
              if (!data.routeEditable) return;
              event.stopPropagation();
              const next = insertRouteBend(draftRef.current, segmentId, flowPoint(event), data.gridSize);
              updateDraft(next); data.onRouteChange?.(next);
            }}
          />
        </Fragment>;
      })}
      {draft.vertices.filter((vertex) => vertex.kind === "junction" && (degrees.get(vertex.id) ?? 0) >= 3).map((vertex) => (
        <circle
          aria-label={`Route junction ${vertex.id}`}
          className="cd-net__junction"
          cx={vertex.point.x}
          cy={vertex.point.y}
          key={vertex.id}
          onContextMenu={(event) => openContextMenu(event, { kind: "route-vertex", netId, vertexId: vertex.id, vertexKind: "junction" }, false)}
          onKeyDown={(event) => contextKey(event, { kind: "route-vertex", netId, vertexId: vertex.id, vertexKind: "junction" })}
          r="3.5"
          role="button"
          tabIndex={0}
        />
      ))}
      {!selected && draft.vertices.filter((vertex) => vertex.kind === "bend").map((vertex) => (
        <circle
          aria-label={`Route bend ${vertex.id}`}
          className="cd-net__vertex-context-target"
          cx={vertex.point.x}
          cy={vertex.point.y}
          key={`context:${vertex.id}`}
          onContextMenu={(event) => openContextMenu(event, { kind: "route-vertex", netId, vertexId: vertex.id, vertexKind: "bend" }, false)}
          onKeyDown={(event) => contextKey(event, { kind: "route-vertex", netId, vertexId: vertex.id, vertexKind: "bend" })}
          r="7"
          role="button"
          tabIndex={0}
        />
      ))}
      {selected && draft.vertices.filter((vertex) => vertex.kind !== "endpoint").map((vertex) => (
        <circle
          aria-label={`Route ${vertex.kind} ${vertex.id}`}
          key={`handle:${vertex.id}`}
          cx={vertex.point.x} cy={vertex.point.y} r="5"
          className={vertex.locked || !data.routeEditable ? "cd-net__route-handle cd-net__route-handle--locked" : "cd-net__route-handle"}
          data-vertex-id={vertex.id}
          onContextMenu={(event) => openContextMenu(event, { kind: "route-vertex", netId, vertexId: vertex.id, vertexKind: vertex.kind as "bend" | "junction" }, false)}
          onKeyDown={(event) => contextKey(event, { kind: "route-vertex", netId, vertexId: vertex.id, vertexKind: vertex.kind as "bend" | "junction" })}
          onPointerDown={(event) => startDrag(event, "vertex", vertex.id, vertex.locked)}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          role="button"
          tabIndex={0}
          onDoubleClick={(event) => {
            if (!data.routeEditable) return;
            event.stopPropagation();
            const next = removeRouteBend(draftRef.current, vertex.id);
            updateDraft(next); data.onRouteChange?.(next);
          }}
        />
      ))}
    </g>
  );
}

export function connectionRejectionReason(
  graph: CircuitGraphSnapshot,
  sourceTerminalId: string,
  targetTerminalId: string,
): CircuitConnectionRejectionReason | undefined {
  if (sourceTerminalId === targetTerminalId) return "same_terminal";
  const terminalIds = new Set(graph.terminals.map((terminal) => terminal.id));
  if (!terminalIds.has(sourceTerminalId) || !terminalIds.has(targetTerminalId)) return "invalid_target";
  // The application resolves existing-net membership and numeric slices. A
  // connected pin is also a valid starting point for a fan-out gesture.
  return undefined;
}

interface CycleEdgeOverlayProps {
  timing: CircuitTimingV1;
  viewport: Viewport;
  editable: boolean;
  selectedId?: string;
  gridSize: number;
  canvasRef: RefObject<HTMLDivElement | null>;
  onSelect: (edgeId: string) => void;
  onChange?: (edge: CycleEdgeMarkerV1) => void;
  onContextMenu: (target: CircuitCanvasContextTarget, anchor: CircuitContextAnchor) => void;
  analysis?: CircuitTimingAnalysis;
  onInspectNet?: (netId: string) => void;
  layout: DiagramLayout;
}

function CycleEdgeOverlay({ timing, viewport, editable, selectedId, gridSize, canvasRef, onSelect, onChange, onContextMenu, analysis, layout, onInspectNet }: CycleEdgeOverlayProps) {
  const drag = useRef<{ pointerId: number; edge: CycleEdgeMarkerV1 }>();
  const [preview, setPreview] = useState<Record<string, number>>({});
  const edges = sortedCycleEdges(timing);
  const clientToFlowX = (clientX: number) => {
    const bounds = canvasRef.current?.getBoundingClientRect();
    return Math.round(((clientX - (bounds?.left ?? 0) - viewport.x) / viewport.zoom) / gridSize) * gridSize;
  };
  return <div className="cd-cycle-edges" aria-label="Cycle edges">
    {edges.length ? <span className="cd-cycle-edge__leading-stage" style={{ left: viewport.x + 8 }}>
      {stageLabel(timing, 0)}
    </span> : null}
    {edges.map((edge, index) => {
      const x = preview[edge.id] ?? edge.x;
      const selected = selectedId === edge.id;
      return <button
        aria-label={`${edge.label ?? `Cycle edge ${index + 1}`}, starts ${edge.next_stage_label ?? `Stage ${index + 1}`}`}
        aria-pressed={selected}
        className={`cd-cycle-edge${selected ? " cd-cycle-edge--selected" : ""}${edge.locked ? " cd-cycle-edge--locked" : ""}`}
        data-cycle-edge-id={edge.id}
        key={edge.id}
        onClick={(event) => { event.stopPropagation(); onSelect(edge.id); }}
        onContextMenu={(event) => {
          event.preventDefault(); event.stopPropagation(); onSelect(edge.id);
          onContextMenu({ kind: "cycle-edge", edgeId: edge.id }, {
            clientPoint: { x: event.clientX, y: event.clientY }, focusTarget: event.currentTarget, keyboard: false,
          });
        }}
        onKeyDown={(event) => {
          if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
          event.preventDefault(); event.stopPropagation();
          const bounds = event.currentTarget.getBoundingClientRect();
          onContextMenu({ kind: "cycle-edge", edgeId: edge.id }, {
            clientPoint: { x: bounds.left + bounds.width / 2, y: bounds.top + 28 }, focusTarget: event.currentTarget, keyboard: true,
          });
        }}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.stopPropagation(); onSelect(edge.id);
          if (!editable || edge.locked || !onChange) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { pointerId: event.pointerId, edge };
        }}
        onPointerMove={(event) => {
          if (drag.current?.pointerId !== event.pointerId) return;
          setPreview((current) => ({ ...current, [edge.id]: clientToFlowX(event.clientX) }));
        }}
        onPointerUp={(event) => {
          if (drag.current?.pointerId !== event.pointerId) return;
          event.stopPropagation();
          const nextX = clientToFlowX(event.clientX);
          drag.current = undefined;
          setPreview((current) => { const next = { ...current }; delete next[edge.id]; return next; });
          onChange?.({ ...edge, x: nextX });
        }}
        style={{ left: x * viewport.zoom + viewport.x }}
        type="button"
      >
        <span className="cd-cycle-edge__line" />
        <span className="cd-cycle-edge__label">{edge.label ?? `Cycle edge ${index + 1}`}</span>
        <span className="cd-cycle-edge__stage">{edge.next_stage_label ?? `Stage ${index + 1}`}</span>
      </button>;
    })}
    {timingNetLabels(analysis?.paths ?? []).map(({ netId, text: label, status, detail: title }) => {
      const points = layout.net_routes?.[netId]?.vertices.map((vertex) => vertex.point) ?? [];
      if (!points.length) return null;
      const x = points.reduce((sum, point) => sum + point.x, 0) / points.length;
      const y = Math.min(...points.map((point) => point.y));
      const className = `cd-latency-label cd-latency-label--${status}`;
      const style = { left: x * viewport.zoom + viewport.x, top: y * viewport.zoom + viewport.y };
      return onInspectNet
        ? <button className={className} key={netId} title={title} style={style} type="button"
            onClick={() => onInspectNet(netId)}>{label}</button>
        : <span className={className} key={netId} title={title} style={style}>{label}</span>;
    })}
  </div>;
}

function CanvasMeasurementStatus({ onReady }: { onReady: (ready: boolean) => void }) {
  const ready = useNodesInitialized();
  useEffect(() => onReady(ready), [ready, onReady]);
  return null;
}

function CircuitDesignerCanvasInner({ graph, layout, boundaryGeometry: suppliedBoundaryGeometry, containerGeometry: suppliedContainerGeometry, container, onAddBoundaryPort, canAddBoundaryPort = false, addBoundaryPortDisabledReason, onOpenAssistant, assistantDisabled = false, assistantTooltip, componentLabels = {}, selection = [], onSelectionChange, onOpenInstance, editable = false, onNodeGeometryChanges, onTogglePinInstance, onReorderTerminal, movingPort, onFinishPortMove, onToggleStructPort, collapsedStructPorts, onConnectTerminals, onConnectionRejected, canEditPort, onEditPort, gridSize = 20, allowViewportNavigation = true, fitViewOnInit = true, onNetRouteChange, rendererRegistry, elementStatus, viewport, onViewportChange, showInlineViewportControls = true, viewportPanMouseButtons = [0], viewportPanActivationKeyCode = "Space", wheelBindings, useDefaultEscapeBinding = true, onContextMenuRequest, timing, showTimingOverlay = true, onCycleEdgeChange, onCanvasPointClick, timingAnalysis, onInspectTimingNet }: CircuitDesignerCanvasProps, forwardedRef: ForwardedRef<CircuitDesignerCanvasHandle>) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const connectionDragged = useRef(false);
  const instanceRef = useRef<ReactFlowInstance<CircuitFlowNode, CircuitFlowEdge>>();
  const [fitRequest, setFitRequest] = useState(fitViewOnInit ? 1 : 0);
  useCanvasWheel(canvasRef, wheelBindings, () => instanceRef.current?.getViewport(), next => {
    void instanceRef.current?.setViewport(next);
    onViewportChange?.(next);
  }, 0.08, 2.5, allowViewportNavigation);
  const completedFit = useRef(0);
  const [canvasReady, setCanvasReady] = useState(false);
  const [nodesInitialized, setNodesInitialized] = useState(false);
  const secondaryDragRef = useRef<{ x: number; y: number; moved: boolean }>();
  const [pendingTerminalId, setPendingTerminalId] = useState<string>();
  const [portMovePreview, setPortMovePreview] = useState<{ x: number; y: number }>();
  useEffect(() => { setPortMovePreview(undefined); }, [movingPort]);
  const [resizePreview, setResizePreview] = useState<Record<string, NodeGeometry>>({});
  const emitContextMenu = (target: CircuitCanvasContextTarget, anchor: CircuitContextAnchor) => {
    if (!anchor.keyboard && secondaryDragRef.current?.moved) {
      secondaryDragRef.current = undefined;
      return;
    }
    secondaryDragRef.current = undefined;
    const flowPoint = instanceRef.current?.screenToFlowPosition(anchor.clientPoint, {
      snapToGrid: target.kind !== "canvas",
    }) ?? anchor.clientPoint;
    onContextMenuRequest?.({ target, flowPoint, ...anchor });
  };
  const nodeGeometry = layout.node_geometry ?? {};
  const terminalPlacements = layout.terminal_placements ?? {};
  const netRoutes = layout.net_routes ?? {};
  const derivedFrame = circuitFrameGeometry(graph, nodeGeometry, terminalPlacements, netRoutes, gridSize);
  const boundaryGeometry = suppliedBoundaryGeometry ?? derivedFrame.boundary_geometry;
  const containerGeometry = suppliedContainerGeometry ?? derivedFrame.container_geometry;
  const containerPresentation = container === false ? undefined : container ?? {
    label: graph.design.label,
    description: `Design${graph.terminals.some(terminal => !terminal.node_id) ? "" : " · No ports defined"}`,
  };
  const selectedKeys = useMemo(
    () => new Set(selection.map((item) => `${item.kind}:${item.id}`)),
    [selection],
  );
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const applyControlledSelectionChanges = (
    kind: "node" | "net",
    changes: Array<NodeChange<CircuitFlowNode> | EdgeChange<CircuitFlowEdge>>,
  ) => {
    let next = [...selectionRef.current];
    for (const change of changes) {
      if (change.type !== "select") continue;
      const item: CircuitCanvasSelectionItem = kind === "net"
        ? { kind: "net", id: change.id }
        : change.id.startsWith("boundary:")
          ? { kind: "boundary", id: change.id.slice("boundary:".length) }
          : { kind: "node", id: change.id };
      next = next.filter((selected) => selected.kind !== item.kind || selected.id !== item.id);
      if (change.selected) next.push(item);
    }
    if (circuitSelectionsEqual(selectionRef.current, next)) return;
    selectionRef.current = next;
    onSelectionChange?.(next);
  };
  const selectedNetId = selection.length === 1 && selection[0].kind === "net" ? selection[0].id : undefined;
  const occupiedTerminalIds = useMemo(
    () => new Set(graph.nets.flatMap((net) => net.endpoints.map((endpoint) => endpoint.terminal_id))),
    [graph.nets],
  );
  const rejectConnection = (reason: CircuitConnectionRejectionReason) => onConnectionRejected?.(reason);
  const editPort = (terminalId: string, anchor: HTMLElement) => {
    if (!connectionDragged.current || !anchor.classList.contains("react-flow__handle")) onEditPort?.(terminalId, anchor);
  };
  const completeConnection = (sourceTerminalId: string, targetTerminalId: string) => {
    const rejection = connectionRejectionReason(graph, sourceTerminalId, targetTerminalId);
    if (rejection) rejectConnection(rejection);
    else onConnectTerminals?.(sourceTerminalId, targetTerminalId);
  };
  const activateTerminal = (terminalId: string) => {
    if (!pendingTerminalId) {
      setPendingTerminalId(terminalId);
      return;
    }
    completeConnection(pendingTerminalId, terminalId);
    setPendingTerminalId(undefined);
  };
  const terminalsByNode = useMemo(() => {
    const result = new Map<string, CircuitTerminal[]>();
    for (const terminal of graph.terminals) {
      if (!terminal.node_id) continue;
      const values = result.get(terminal.node_id) ?? [];
      values.push(terminal);
      result.set(terminal.node_id, values);
    }
    return result;
  }, [graph]);
  const nodes: CircuitFlowNode[] = graph.nodes.flatMap((node) => {
    const geometry = resizePreview[node.id] ?? nodeGeometry[node.id];
    if (!geometry) return [];
    return [{
      id: node.id,
      type: "circuit",
      ariaLabel: `${componentLabels[node.component_id] || node.component_id} · Instance ${node.label}`,
      position: { x: geometry.x, y: geometry.y },
      width: geometry.width,
      height: geometry.height,
      // Preserve handle measurements when controlled nodes are projected again.
      measured: { width: geometry.width, height: geometry.height },
      style: { width: geometry.width, height: geometry.height },
      data: {
        circuitNode: node,
        componentLabel: componentLabels[node.component_id],
        geometry,
        terminals: terminalsByNode.get(node.id) ?? [],
        placements: terminalPlacements,
        rendererRegistry,
        editable: editable && Boolean(onConnectTerminals),
        occupiedTerminalIds,
        pendingTerminalId,
        onTerminalActivate: activateTerminal,
        canEditPort, onEditPort: editPort,
        onOpenInstance: onOpenInstance ? () => onOpenInstance(node.id) : undefined,
        onTogglePin: onTogglePinInstance ? () => onTogglePinInstance(node.id) : undefined,
        canTogglePin: editable && Boolean(onTogglePinInstance),
        onReorderTerminal,
        onToggleStructPort,
        collapsedStructPorts,
        canResize: editable && Boolean(onNodeGeometryChanges),
        gridSize,
        containerGeometry,
        onNodeResize: onNodeGeometryChanges ? (nextGeo) => {
          setResizePreview((prev) => ({ ...prev, [node.id]: nextGeo }));
        } : undefined,
        onNodeResizeEnd: onNodeGeometryChanges ? (nextGeo) => {
          setResizePreview((prev) => {
            if (!(node.id in prev)) return prev;
            const next = { ...prev };
            delete next[node.id];
            return next;
          });
          onNodeGeometryChanges({ [node.id]: nextGeo });
        } : undefined,
        contextTarget: { kind: "node", nodeId: node.id },
        onTerminalContextMenu: emitContextMenu,
      },
      draggable: editable && Boolean(onNodeGeometryChanges) && geometry.pinned !== true,
      className: [elementStatus?.nodes?.[node.id] ? `cd-element--${elementStatus.nodes[node.id]}` : undefined, geometry.pinned === true ? "nodrag nopan" : undefined].filter(Boolean).join(" ") || undefined,
      selected: selectedKeys.has(`node:${node.id}`),
    }];
  });
  for (const terminal of graph.terminals.filter((item) => !item.node_id)) {
    const boundaryId = terminal.id.startsWith("boundary:") ? terminal.id.slice("boundary:".length) : terminal.id;
    const geometry = boundaryGeometry[terminal.id] ?? boundaryGeometry[boundaryId];
    if (!geometry) continue;
    nodes.push({
      id: `boundary:${boundaryId}`,
      type: "circuit",
      position: { x: geometry.x, y: geometry.y },
      width: geometry.width,
      height: geometry.height,
      measured: { width: geometry.width, height: geometry.height },
      style: { width: geometry.width, height: geometry.height },
      data: {
        circuitNode: { id: terminal.id, label: terminal.label, component_id: "boundary", terminal_ids: [terminal.id], configuration_values: {} },
        geometry,
        terminals: [terminal],
        placements: terminalPlacements,
        rendererRegistry,
        editable: editable && Boolean(onConnectTerminals),
        occupiedTerminalIds,
        pendingTerminalId,
        onTerminalActivate: activateTerminal,
        canEditPort, onEditPort: editPort,
        onReorderTerminal,
        onToggleStructPort,
        collapsedStructPorts,
        containerGeometry,
        contextTarget: { kind: "boundary", terminalId: boundaryId },
        onTerminalContextMenu: emitContextMenu,
      },
      draggable: false,
      className: elementStatus?.nodes?.[terminal.id] ? `cd-element--${elementStatus.nodes[terminal.id]}` : undefined,
      selected: selectedKeys.has(`boundary:${boundaryId}`),
    });
  }
  const edges = buildCircuitFlowEdges(graph, netRoutes, {
    routeEditableNetId: editable && onNetRouteChange ? selectedNetId : undefined,
    gridSize,
    onNetRouteChange,
  });
  for (const edge of edges) {
    const status = elementStatus?.nets?.[edge.id];
    if (status) edge.className = `cd-element--${status}`;
    edge.selected = selectedKeys.has(`net:${edge.id}`);
    if (edge.data) edge.data.onContextMenu = emitContextMenu;
  }

  function fitCanvas(): void {
    const canvas = canvasRef.current;
    const instance = instanceRef.current;
    if (!canvas || !instance || !canvas.clientWidth || !canvas.clientHeight) return;
    const geometry = [...Object.values(nodeGeometry), ...Object.values(boundaryGeometry), ...(containerPresentation ? [containerGeometry] : [])];
    const points = [
      ...geometry.flatMap(box => [{ x: box.x, y: box.y }, { x: box.x + box.width, y: box.y + box.height }]),
      ...Object.values(netRoutes).flatMap(route => route.vertices.map(vertex => vertex.point)),
    ];
    if (!points.length) return;
    // Boundary labels sit outside their small port boxes. Include them and
    // route bends, and use the current canvas size after a window resize.
    const x = Math.min(...points.map(point => point.x)) - 160;
    const y = Math.min(...points.map(point => point.y)) - 40;
    const next = getViewportForBounds({ x, y,
      width: Math.max(...points.map(point => point.x)) - x + 160,
      height: Math.max(...points.map(point => point.y)) - y + 40,
    }, canvas.clientWidth, canvas.clientHeight, 0.08, 2.5, 0.1);
    void instance.setViewport(next);
    onViewportChange?.(next);
  }

  // Fit after React Flow has committed and measured the accepted layout.
  // Consume each explicit request once; ordinary edits retain the manual view.
  useEffect(() => {
    if (!canvasReady || (!nodesInitialized && nodes.length > 0) || fitRequest === completedFit.current) return;
    const frame = requestAnimationFrame(() => {
      fitCanvas();
      completedFit.current = fitRequest;
    });
    return () => cancelAnimationFrame(frame);
  }, [canvasReady, nodesInitialized, fitRequest, nodeGeometry, boundaryGeometry, netRoutes]);

  useImperativeHandle(forwardedRef, () => ({
    zoomIn: () => { void instanceRef.current?.zoomIn({ duration: 140 }); },
    zoomOut: () => { void instanceRef.current?.zoomOut({ duration: 140 }); },
    fitView: () => setFitRequest(request => request + 1),
    cancelPendingConnection: () => setPendingTerminalId(undefined),
    centerSelection: () => {
      const instance = instanceRef.current;
      if (!instance) return;
      const selectedNodeIds = new Set(selection.flatMap((item) => {
        if (item.kind === "node") return [item.id];
        if (item.kind === "boundary") return [`boundary:${item.id}`];
        return [];
      }));
      const selectedNodes = instance.getNodes().filter((node) => selectedNodeIds.has(node.id));
      if (selectedNodes.length) {
        void instance.fitView({ nodes: selectedNodes, padding: 0.3, duration: 180 });
        return;
      }
      const routePoints = selection
        .filter((item) => item.kind === "net")
        .flatMap((item) => netRoutes[item.id]?.vertices.map((vertex) => vertex.point) ?? []);
      if (!routePoints.length) return;
      const xs = routePoints.map((point) => point.x);
      const ys = routePoints.map((point) => point.y);
      void instance.fitBounds({
        x: Math.min(...xs), y: Math.min(...ys),
        width: Math.max(1, Math.max(...xs) - Math.min(...xs)),
        height: Math.max(1, Math.max(...ys) - Math.min(...ys)),
      }, { padding: 0.3, duration: 180 });
    },
    pan: (direction) => {
      const instance = instanceRef.current;
      const canvas = canvasRef.current;
      if (!instance || !canvas) return;
      const horizontal = canvas.clientWidth * 0.2;
      const vertical = canvas.clientHeight * 0.2;
      const delta = direction === "left" ? { x: horizontal, y: 0 }
        : direction === "right" ? { x: -horizontal, y: 0 }
          : direction === "up" ? { x: 0, y: vertical }
            : { x: 0, y: -vertical };
      const current = instance.getViewport();
      void instance.setViewport({ ...current, x: current.x + delta.x, y: current.y + delta.y }, { duration: 140 });
    },
  }), [netRoutes, selection, nodeGeometry, boundaryGeometry, onViewportChange]);

  const onCanvasKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = event.target;
    const typing = target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement;
    if (typing) return;
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      const element = target instanceof Element ? target : event.currentTarget;
      const nodeElement = element.closest<HTMLElement>(".react-flow__node");
      const edgeElement = element.closest<HTMLElement>(".react-flow__edge");
      let selectedElement: HTMLElement | SVGElement | null = null;
      let contextTarget: CircuitCanvasContextTarget = { kind: "canvas" };
      if (nodeElement?.dataset.id?.startsWith("boundary:")) {
        contextTarget = { kind: "boundary", terminalId: nodeElement.dataset.id.slice("boundary:".length) };
      } else if (nodeElement?.dataset.id) {
        contextTarget = { kind: "node", nodeId: nodeElement.dataset.id };
      } else if (edgeElement?.dataset.id) {
        contextTarget = { kind: "net", netId: edgeElement.dataset.id };
      } else if (selection.length === 1) {
        const item = selection[0];
        contextTarget = item.kind === "node" ? { kind: "node", nodeId: item.id }
          : item.kind === "boundary" ? { kind: "boundary", terminalId: item.id }
            : item.kind === "cycle-edge" ? { kind: "cycle-edge", edgeId: item.id }
              : { kind: "net", netId: item.id };
        const flowId = item.kind === "boundary" ? `boundary:${item.id}` : item.id;
        selectedElement = canvasRef.current?.querySelector<HTMLElement | SVGElement>(
          item.kind === "cycle-edge" ? `[data-cycle-edge-id="${CSS.escape(item.id)}"]`
            : item.kind === "net" ? `.react-flow__edge[data-id="${CSS.escape(flowId)}"]`
              : `.react-flow__node[data-id="${CSS.escape(flowId)}"]`,
        ) ?? null;
      }
      const bounds = (nodeElement ?? edgeElement ?? selectedElement ?? canvasRef.current)?.getBoundingClientRect();
      emitContextMenu(contextTarget, {
        clientPoint: bounds
          ? { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 }
          : { x: window.innerWidth / 2, y: window.innerHeight / 2 },
        focusTarget: element instanceof HTMLElement || element instanceof SVGElement ? element : undefined,
        keyboard: true,
      });
      return;
    }
    if (event.key === "Escape" && useDefaultEscapeBinding) {
      if (pendingTerminalId) setPendingTerminalId(undefined);
      else onSelectionChange?.([]);
      return;
    }
    const selectedCycleEdge = selection.length === 1 && selection[0].kind === "cycle-edge"
      ? timing?.cycle_edges.find((edge) => edge.id === selection[0].id)
      : undefined;
    if (event.key.startsWith("Arrow") && selectedCycleEdge && editable && onCycleEdgeChange && !selectedCycleEdge.locked) {
      const delta = gridSize * (event.shiftKey ? 5 : 1);
      const x = selectedCycleEdge.x + (event.key === "ArrowLeft" ? -delta : event.key === "ArrowRight" ? delta : 0);
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault(); onCycleEdgeChange({ ...selectedCycleEdge, x });
      }
      return;
    }
    const offset = canvasArrowOffset(event.key, gridSize, event.shiftKey);
    if (!offset || !editable || !onNodeGeometryChanges) return;
    const changes = Object.fromEntries(selection.flatMap((item) => {
      if (item.kind !== "node") return [];
      const geometry = nodeGeometry[item.id];
      if (!geometry || geometry.pinned === true) return [];
      return [[item.id, { ...geometry, x: geometry.x + offset.x, y: geometry.y + offset.y, pinned: false }]];
    }));
    if (!Object.keys(changes).length) return;
    event.preventDefault();
    onNodeGeometryChanges(changes);
  };

  function portMoveTarget(event: { clientX: number; clientY: number }) {
    const flow = instanceRef.current;
    const terminal = graph.terminals.find(item => item.id === movingPort);
    if (!flow || !terminal) return;
    const frame = containerGeometry;
    const box = terminal.node_id ? nodeGeometry[terminal.node_id] : frame && {
      ...frame, y: frame.y + CIRCUIT_FRAME_HEADER_HEIGHT, height: frame.height - CIRCUIT_FRAME_HEADER_HEIGHT,
    };
    if (!box) return;
    const group = terminal.member_of ?? terminal.id;
    const terminals = graph.terminals.filter(item => item.node_id === terminal.node_id);
    const target = computePortDropTarget(box, flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }), terminals,
      terminalPlacements, !terminal.node_id,
      new Set(terminals.filter(item => item.id === group || item.member_of === group).map(item => item.id)), true);
    return { ...target, screenPoint: flow.flowToScreenPosition(target.previewPoint) };
  }

  return (
    <div
      className="cd-canvas"
      data-testid="circuit-canvas"
      ref={canvasRef}
      onKeyDown={(event) => {
        if (movingPort && event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onFinishPortMove?.();
          return;
        }
        onCanvasKeyDown(event);
      }}
      onPointerDownCapture={(event) => {
        if (movingPort && event.button === 0) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (event.button === 0) connectionDragged.current = false;
        if (event.button === 2) secondaryDragRef.current = { x: event.clientX, y: event.clientY, moved: false };
      }}
      onClickCapture={(event) => {
        if (!movingPort) return;
        event.preventDefault();
        event.stopPropagation();
        const target = portMoveTarget(event);
        if (target) {
          onReorderTerminal?.(movingPort, target.placementSide, target.slotIndex, target.offset);
          onFinishPortMove?.();
        }
      }}
      onPointerMoveCapture={(event) => {
        if (movingPort) {
          setPortMovePreview(portMoveTarget(event)?.screenPoint);
          return;
        }
        const drag = secondaryDragRef.current;
        if (drag && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 5) drag.moved = true;
      }}
      onPointerUpCapture={() => window.setTimeout(() => { secondaryDragRef.current = undefined; }, 100)}
      onPointerLeave={() => setPortMovePreview(undefined)}
      tabIndex={0}
    >
      {movingPort && portMovePreview && <span aria-hidden className="cd-port-move-preview"
        style={{ left: portMovePreview.x, top: portMovePreview.y }} />}
      <ReactFlow<CircuitFlowNode, CircuitFlowEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={{ circuit: CircuitNodeView }}
        edgeTypes={{ circuit: CircuitEdgeView }}
        fitView={false}
        onInit={(instance) => { instanceRef.current = instance; setCanvasReady(true); }}
        defaultViewport={{ x: gridSize, y: gridSize, zoom: 1 }}
        {...(viewport ? { viewport } : {})}
        minZoom={0.08}
        maxZoom={2.5}
        nodesDraggable={editable && Boolean(onNodeGeometryChanges)}
        nodesConnectable={editable && Boolean(onConnectTerminals)}
        elementsSelectable
        connectionMode={ConnectionMode.Loose}
        connectOnClick={false}
        isValidConnection={(connection) => {
          const source = terminalIdFromHandle(connection.sourceHandle);
          const target = terminalIdFromHandle(connection.targetHandle);
          return Boolean(source && target && !connectionRejectionReason(graph, source, target));
        }}
        snapToGrid
        snapGrid={[gridSize, gridSize]}
        panOnDrag={allowViewportNavigation && viewportPanMouseButtons.length ? viewportPanMouseButtons : false}
        panActivationKeyCode={allowViewportNavigation ? viewportPanActivationKeyCode : null}
        zoomOnScroll={false}
        zoomOnPinch={false}
        preventScrolling={false}
        zoomOnDoubleClick={false}
        selectionKeyCode="Shift"
        selectionOnDrag={false}
        selectionMode={SelectionMode.Partial}
        multiSelectionKeyCode={["Shift", "Meta", "Control"]}
        deleteKeyCode={null}
        autoPanOnNodeDrag={allowViewportNavigation}
        autoPanOnConnect={allowViewportNavigation}
        onMove={(_, nextViewport) => onViewportChange?.(nextViewport)}
        onPaneClick={(event) => onCanvasPointClick?.(instanceRef.current?.screenToFlowPosition({ x: event.clientX, y: event.clientY }) ?? { x: event.clientX, y: event.clientY })}
        onNodesChange={(changes) => applyControlledSelectionChanges("node", changes)}
        onEdgesChange={(changes) => applyControlledSelectionChanges("net", changes)}
        onPaneContextMenu={(event) => {
          event.preventDefault();
          emitContextMenu({ kind: "canvas" }, {
            clientPoint: { x: event.clientX, y: event.clientY },
            focusTarget: event.currentTarget instanceof HTMLElement || event.currentTarget instanceof SVGElement ? event.currentTarget : undefined,
            keyboard: false,
          });
        }}
        onNodeDoubleClick={(event, node) => {
          if (node.data.contextTarget.kind !== "node" || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          if (event.target instanceof Element && event.target.closest(".react-flow__handle, .cd-node__port-label, button, input, select, textarea")) return;
          onOpenInstance?.(node.id);
        }}
        onNodeContextMenu={(event, node) => {
          event.preventDefault();
          const contextTarget: CircuitCanvasContextTarget = node.id.startsWith("boundary:")
            ? { kind: "boundary", terminalId: node.id.slice("boundary:".length) }
            : { kind: "node", nodeId: node.id };
          emitContextMenu(contextTarget, {
            clientPoint: { x: event.clientX, y: event.clientY },
            focusTarget: event.currentTarget instanceof HTMLElement || event.currentTarget instanceof SVGElement ? event.currentTarget : undefined,
            keyboard: false,
          });
        }}
        onEdgeContextMenu={(event, edge) => {
          event.preventDefault();
          emitContextMenu({ kind: "net", netId: edge.id }, {
            clientPoint: { x: event.clientX, y: event.clientY },
            focusTarget: event.currentTarget instanceof HTMLElement || event.currentTarget instanceof SVGElement ? event.currentTarget : undefined,
            keyboard: false,
          });
        }}
        onConnect={(connection) => {
          const sourceTerminalId = terminalIdFromHandle(connection.sourceHandle);
          const targetTerminalId = terminalIdFromHandle(connection.targetHandle);
          if (sourceTerminalId && targetTerminalId) completeConnection(sourceTerminalId, targetTerminalId);
          setPendingTerminalId(undefined);
        }}
        onConnectStart={() => { connectionDragged.current = true; }}
        onConnectEnd={(_, state) => {
          if (!state.fromHandle || !state.toHandle || state.isValid) return;
          const source = terminalIdFromHandle(state.fromHandle.id);
          const target = terminalIdFromHandle(state.toHandle.id);
          rejectConnection(source && target ? connectionRejectionReason(graph, source, target) ?? "invalid_target" : "invalid_target");
        }}
        onNodeDragStop={(_, node, draggedNodes) => {
          const values = draggedNodes.length ? draggedNodes : [node];
          const changes = Object.fromEntries(values.flatMap((value) => {
            const original = nodeGeometry[value.id];
            if (!original || original.pinned === true) return [];
            return [[value.id, {
              x: Math.round(value.position.x / gridSize) * gridSize,
              y: Math.round(value.position.y / gridSize) * gridSize,
              width: original.width,
              height: original.height,
              pinned: false,
            }]];
          }));
          if (Object.keys(changes).length) onNodeGeometryChanges?.(changes);
        }}
      >
        <CanvasMeasurementStatus onReady={setNodesInitialized} />
        {containerPresentation && <CircuitFrame geometry={containerGeometry} presentation={containerPresentation}
          onAddPort={onAddBoundaryPort} canAddPort={canAddBoundaryPort} disabledReason={addBoundaryPortDisabledReason}
          onOpenAssistant={onOpenAssistant} assistantDisabled={assistantDisabled} assistantTooltip={assistantTooltip}
          onContextMenu={event => {
            event.preventDefault(); event.stopPropagation();
            emitContextMenu({ kind: "canvas" }, { clientPoint: { x: event.clientX, y: event.clientY }, focusTarget: event.currentTarget, keyboard: false });
          }} />}
        <Background variant={BackgroundVariant.Dots} gap={20} size={1} />
        {showInlineViewportControls && <Controls showInteractive={false} />}
      </ReactFlow>
      {timing && showTimingOverlay && <CycleEdgeOverlay
        timing={timing}
        viewport={viewport ?? { x: gridSize, y: gridSize, zoom: 1 }}
        editable={editable}
        selectedId={selection.length === 1 && selection[0].kind === "cycle-edge" ? selection[0].id : undefined}
        gridSize={gridSize}
        canvasRef={canvasRef}
        onSelect={(edgeId) => onSelectionChange?.([{ kind: "cycle-edge", id: edgeId }])}
        onChange={onCycleEdgeChange}
        onContextMenu={emitContextMenu}
        analysis={timingAnalysis}
        onInspectNet={onInspectTimingNet}
        layout={layout}
      />}
    </div>
  );
}

export const CircuitDesignerCanvas = forwardRef<CircuitDesignerCanvasHandle, CircuitDesignerCanvasProps>(CircuitDesignerCanvasInner);

export interface CircuitProposalDiffViewerProps {
  before: CircuitDocument;
  after: CircuitDocument;
  diff: CircuitDiff;
  diagnostics?: Diagnostic[];
  height?: number;
}

interface DiffCanvasState {
  graph: CircuitGraphSnapshot;
  layout: DiagramLayout;
  boundaryGeometry: Record<string, NodeGeometry>;
}

export function CircuitProposalDiffViewer({
  before,
  after,
  diff,
  diagnostics = [],
  height = 430,
}: CircuitProposalDiffViewerProps) {
  const [beforeState, setBeforeState] = useState<DiffCanvasState>();
  const [afterState, setAfterState] = useState<DiffCanvasState>();
  const [selection, setSelection] = useState<CircuitCanvasSelection>([]);
  const [viewport, setViewport] = useState<Viewport>();

  useEffect(() => {
    let active = true;
    void Promise.all([
      layoutCircuitDocument(before, { preserveNodeGeometry: "all" }),
      layoutCircuitDocument(after, { preserveNodeGeometry: "all" }),
    ]).then(([left, right]) => {
      if (!active) return;
      setBeforeState({
        graph: projectDocument(left.document, "proposal-before"),
        layout: left.layout,
        boundaryGeometry: left.boundary_geometry,
      });
      setAfterState({
        graph: projectDocument(right.document, "proposal-after"),
        layout: right.layout,
        boundaryGeometry: right.boundary_geometry,
      });
    });
    return () => { active = false; };
  }, [before, after]);

  const beforeStatus = useMemo(() => diffElementStatus(diff, "before"), [diff]);
  const afterStatus = useMemo(() => diffElementStatus(diff, "after"), [diff]);
  const errorCount = diagnostics.filter((item) => item.severity === "error").length;
  const warningCount = diagnostics.filter((item) => item.severity === "warning").length;

  return (
    <section className="cd-proposal-diff" aria-label="Circuit proposal before and after">
      <header className="cd-proposal-diff__header">
        <span>{diff.added.length} added</span>
        <span>{diff.changed.length} changed</span>
        <span>{diff.removed.length} removed</span>
        <span>{diff.connections_changed.length} connections changed</span>
        {(errorCount > 0 || warningCount > 0) && (
          <span>{errorCount} errors · {warningCount} warnings</span>
        )}
      </header>
      <div className="cd-proposal-diff__grid" style={{ height }}>
        <div className="cd-proposal-diff__pane">
          <strong>Before</strong>
          {beforeState ? (
            <CircuitDesignerCanvas
              graph={beforeState.graph}
              componentLabels={Object.fromEntries(before.components.map(component => [component.id, component.label]))}
              layout={beforeState.layout}
              boundaryGeometry={beforeState.boundaryGeometry}
              elementStatus={beforeStatus}
              selection={selection}
              onSelectionChange={setSelection}
              viewport={viewport}
              onViewportChange={setViewport}
              editable={false}
            />
          ) : <div className="cd-proposal-diff__loading">Preparing layout…</div>}
        </div>
        <div className="cd-proposal-diff__pane">
          <strong>After</strong>
          {afterState ? (
            <CircuitDesignerCanvas
              graph={afterState.graph}
              componentLabels={Object.fromEntries(after.components.map(component => [component.id, component.label]))}
              layout={afterState.layout}
              boundaryGeometry={afterState.boundaryGeometry}
              elementStatus={afterStatus}
              selection={selection}
              onSelectionChange={setSelection}
              viewport={viewport}
              onViewportChange={setViewport}
              editable={false}
            />
          ) : <div className="cd-proposal-diff__loading">Preparing layout…</div>}
        </div>
      </div>
      {diagnostics.length > 0 && (
        <details className="cd-proposal-diff__diagnostics">
          <summary>Diagnostics</summary>
          <ul>{diagnostics.map((item, index) => (
            <li key={`${item.code}:${item.element_key ?? index}`} data-severity={item.severity}>
              <code>{item.code}</code> {item.message}
            </li>
          ))}</ul>
        </details>
      )}
    </section>
  );
}

function diffElementStatus(
  diff: CircuitDiff,
  side: "before" | "after",
): NonNullable<CircuitDesignerCanvasProps["elementStatus"]> {
  const nodes: Record<string, "added" | "removed" | "changed"> = {};
  const nets: Record<string, "added" | "removed" | "changed"> = {};
  const assign = (
    kind: "instance" | "boundary_terminal" | "net",
    id: string,
    status: "added" | "removed" | "changed",
  ) => {
    if (kind === "net") nets[id] = status;
    else nodes[id] = status;
  };
  if (side === "before") {
    for (const item of diff.removed) {
      if (item.kind === "instance" || item.kind === "boundary_terminal" || item.kind === "net") assign(item.kind, item.id, "removed");
    }
  } else {
    for (const item of diff.added) {
      if (item.kind === "instance" || item.kind === "boundary_terminal" || item.kind === "net") assign(item.kind, item.id, "added");
    }
  }
  for (const item of diff.changed) {
    if (item.kind === "instance" || item.kind === "boundary_terminal" || item.kind === "net") assign(item.kind, item.id, "changed");
  }
  for (const netId of diff.connections_changed) nets[netId] = "changed";
  return { nodes, nets };
}

export { FsmEditor, FsmInspector, FsmSettings, type FsmSelection } from "./FsmEditor";
