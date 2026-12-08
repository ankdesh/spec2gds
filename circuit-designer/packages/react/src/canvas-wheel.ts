import { useEffect, useRef, type RefObject } from "react";
import type { Viewport } from "@xyflow/react";
import { circuitWheelBindings, createDefaultCircuitActionBindings, type CircuitWheelBindings } from "@spec2gds/circuit-core";

const defaults = circuitWheelBindings(createDefaultCircuitActionBindings());

export function useCanvasWheel(
  canvasRef: RefObject<HTMLElement>,
  bindings: CircuitWheelBindings | undefined,
  getViewport: () => Viewport | undefined,
  setViewport: (view: Viewport) => void,
  minZoom: number,
  maxZoom: number,
  enabled = true,
): void {
  const viewport = useRef({ getViewport, setViewport });
  viewport.current = { getViewport, setViewport };
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !enabled) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.deltaY || event.altKey || event.metaKey || event.shiftKey
        || (event.target instanceof Element && event.target.closest(".nowheel, input, select, textarea, [contenteditable]"))) return;
      const gesture = event.ctrlKey
        ? event.deltaY < 0 ? "ctrl-wheel-up" : "ctrl-wheel-down"
        : event.deltaY < 0 ? "wheel-up" : "wheel-down";
      const action = (bindings ?? defaults)[gesture];
      const current = viewport.current.getViewport();
      if (!action || !current) return;
      event.preventDefault();
      const units = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 20
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? canvas.clientHeight : 1;
      const distance = Math.abs(event.deltaY * units);
      if (action === "pan-up" || action === "pan-down") {
        viewport.current.setViewport({ ...current, y: current.y + (action === "pan-up" ? distance : -distance) * 0.5 });
        return;
      }
      const bounds = canvas.getBoundingClientRect();
      const x = event.clientX - bounds.left;
      const y = event.clientY - bounds.top;
      const factor = Math.pow(2, distance * (action === "zoom-in" ? 0.002 : -0.002));
      const zoom = Math.min(maxZoom, Math.max(minZoom, current.zoom * factor));
      const ratio = zoom / current.zoom;
      viewport.current.setViewport({ x: x - (x - current.x) * ratio, y: y - (y - current.y) * ratio, zoom });
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [canvasRef, bindings, enabled, minZoom, maxZoom]);
}
