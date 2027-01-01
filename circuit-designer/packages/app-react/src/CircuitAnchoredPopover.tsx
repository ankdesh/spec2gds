import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

export type PopoverAnchor = HTMLElement | { x: number; y: number };

export function CircuitAnchoredPopover({ title, anchor, host, onClose, children }: {
  title: string;
  anchor: PopoverAnchor;
  host?: HTMLElement;
  onClose: (restoreFocus: boolean) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    const popup = ref.current;
    const parent = popup?.parentElement;
    if (!popup || !parent) return;
    const anchorElement = anchor instanceof HTMLElement ? anchor : undefined;
    function place() {
      if (!popup || !parent) return;
      if (anchorElement && !anchorElement.isConnected) {
        closeRef.current(false);
        return;
      }
      const bounds = parent.getBoundingClientRect();
      const port = anchor instanceof HTMLElement ? anchor.getBoundingClientRect()
        : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y };
      const gap = 9;
      const left = Math.max(bounds.left, 0) + gap;
      const right = Math.min(bounds.right, window.innerWidth) - gap;
      const top = Math.max(bounds.top, 0) + gap;
      const bottom = Math.min(bounds.bottom, window.innerHeight) - gap;
      popup.style.maxWidth = `${Math.max(0, right - left)}px`;
      popup.style.maxHeight = `${Math.max(0, bottom - top)}px`;
      const { offsetWidth: width, offsetHeight: height } = popup;
      const centerX = (port.left + port.right) / 2;
      const centerY = (port.top + port.bottom) / 2;
      const fitsRight = port.right + gap + width <= right;
      const fitsLeft = port.left - gap - width >= left;
      const fitsBelow = port.bottom + gap + height <= bottom;
      const side = port.bottom <= top && fitsBelow ? "top"
        : fitsRight ? "left" : fitsLeft ? "right" : fitsBelow ? "top" : "bottom";
      const x = side === "left" ? port.right + gap : side === "right" ? port.left - gap - width : centerX - width / 2;
      const y = side === "top" ? port.bottom + gap : side === "bottom" ? port.top - gap - height : centerY - 22;
      const placedX = Math.max(left, Math.min(right - width, x));
      const placedY = Math.max(top, Math.min(bottom - height, y));
      const vertical = side === "left" || side === "right";
      const pointer = vertical ? centerY - placedY : centerX - placedX;
      popup.style.left = `${placedX - bounds.left}px`;
      popup.style.top = `${placedY - bounds.top}px`;
      popup.style.setProperty("--popover-pointer", `${Math.max(9, Math.min((vertical ? height : width) - 9, pointer))}px`);
      popup.dataset.pointer = side;
    }

    place();
    const resize = new ResizeObserver(place);
    resize.observe(popup);
    resize.observe(parent);
    const movement = new MutationObserver(place);
    const canvas = anchorElement?.closest(".react-flow");
    if (canvas) movement.observe(canvas, { subtree: true, attributes: true, attributeFilter: ["style"], childList: true });
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !popup.contains(event.target) && !anchorElement?.contains(event.target)) closeRef.current(false);
    };
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    window.addEventListener("pointerdown", outside, true);
    return () => {
      resize.disconnect();
      movement.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("pointerdown", outside, true);
    };
  }, [anchor, host]);

  const content = <section className="circuit-port-popup" role="dialog" aria-label={title} ref={ref}
    onKeyDown={event => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
    }}>
    <div className="circuit-port-popup__body"><h2>{title}</h2>{children}</div>
  </section>;
  return host ? createPortal(content, host) : content;
}
