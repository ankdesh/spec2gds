import { useId, type ButtonHTMLAttributes } from "react";

export function CircuitActionButton({ unavailable, onClick, children, ...props }:
  ButtonHTMLAttributes<HTMLButtonElement> & { unavailable?: string }) {
  const tooltip = useId();
  const description = [props["aria-describedby"], unavailable && tooltip].filter(Boolean).join(" ");
  return <span className="circuit-action-button">
    <button {...props} type="button" aria-disabled={unavailable ? true : undefined}
      aria-describedby={description || undefined} onClick={event => {
        if (unavailable) event.preventDefault();
        else onClick?.(event);
      }}>{children}</button>
    {unavailable && <span id={tooltip} className="circuit-action-reason" role="tooltip">{unavailable}</span>}
  </span>;
}
