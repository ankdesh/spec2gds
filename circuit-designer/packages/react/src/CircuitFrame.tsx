import type { MouseEvent, ReactNode } from "react";
import { ViewportPortal } from "@xyflow/react";
import { CIRCUIT_FRAME_HEADER_HEIGHT, type CircuitContainerPresentation, type NodeGeometry } from "@spec2gds/circuit-core";

export function CircuitFrame({ geometry, presentation, onContextMenu, onAddPort, canAddPort, disabledReason, onOpenAssistant, assistantDisabled = false, assistantTooltip, children }: {
  geometry: Pick<NodeGeometry, "x" | "y" | "width" | "height">;
  presentation: CircuitContainerPresentation;
  onContextMenu: (event: MouseEvent<HTMLDivElement>) => void;
  onAddPort?: () => void;
  canAddPort: boolean;
  disabledReason?: string;
  onOpenAssistant?: () => void;
  assistantDisabled?: boolean;
  assistantTooltip?: string;
  children?: ReactNode;
}) {
  return <ViewportPortal>
    <div className="cd-design-frame" data-testid="circuit-design-frame"
      style={{ left: geometry.x, top: geometry.y, width: geometry.width, height: geometry.height }}>
      <div className="cd-design-frame__header nopan nodrag" style={{ height: CIRCUIT_FRAME_HEADER_HEIGHT }} onContextMenu={onContextMenu}>
        <div className="cd-design-frame__heading"><strong title={presentation.label}>{presentation.label}</strong><span>{presentation.description}</span></div>
        {onOpenAssistant ? (
          <button type="button" className="nodrag nopan cd-frame-assistant-btn" disabled={assistantDisabled}
            title={assistantTooltip} onClick={onOpenAssistant}>
            AI Assistant <span aria-hidden="true">↗</span>
          </button>
        ) : onAddPort && (
          <button type="button" className="nodrag nopan" disabled={!canAddPort}
            title={!canAddPort ? disabledReason : undefined} onClick={onAddPort}>Add port</button>
        )}
      </div>
      {children}
    </div>
  </ViewportPortal>;
}
