/* Reusable Circuit Designer application shell. */
import { useEffect, useMemo, useRef, useState } from "react";
import { circuitActionDefinitions, formatKeyboardShortcut, type ActionBindings, type CircuitActionId } from "./action-bindings";
import { CircuitActionMenuPanel, type CircuitMenuEntry } from "./CircuitActionMenu";
import type { CircuitToolContribution } from "./adapters";

type MenuCommandId = CircuitActionId | `tool:${string}`;
type MenuDefinition = { id: string; label: string; entries: CircuitMenuEntry<MenuCommandId>[] };
const definitions = new Map(circuitActionDefinitions.map((item) => [item.id, item]));
const action = (commandId: CircuitActionId): CircuitMenuEntry<CircuitActionId> => ({
  kind: "action", commandId, label: definitions.get(commandId)?.label ?? commandId,
});
const menus: MenuDefinition[] = [
  { id: "file", label: "File", entries: [action("new-document"), action("open-document"), { kind: "separator" }, action("save-document"), action("cancel-changes"), { kind: "separator" }, { kind: "submenu", id: "download", label: "Download", entries: [action("download-json"), action("export-svg"), action("export-png")] }] },
  { id: "edit", label: "Edit", entries: [action("create-internal-design"), action("add-boundary-port"), { kind: "separator" }, action("undo"), action("redo"), { kind: "separator" }, action("delete-selection"), { kind: "separator" }, { kind: "submenu", id: "preferences", label: "Preferences", entries: [action("open-preferences")] }] },
  { id: "components", label: "Components", entries: [action("open-component-catalog"), action("create-local-component"), action("review-proposals")] },
  { id: "instances", label: "Instances", entries: [action("place-instance"), action("open-child-design"), action("toggle-pin-instance")] },
  { id: "selection", label: "Selection", entries: [action("select-all"), action("clear-selection"), action("center-selection")] },
  { id: "connect", label: "Connect", entries: [action("open-connect"), action("concatenate-bus"), action("replicate-bus"), action("split-bus")] },
  { id: "route", label: "Route", entries: [action("reroute-selected"), action("lock-selected-route"), action("unlock-selected-route"), { kind: "separator" }, action("arrange-all")] },
  { id: "timing", label: "Timing", entries: [action("add-cycle-edge"), action("open-clock-settings"), action("open-timing-analysis"), { kind: "separator" }, action("edit-cycle-edge"), action("lock-cycle-edge"), action("unlock-cycle-edge"), action("delete-cycle-edge")] },
  { id: "view", label: "View", entries: [action("toggle-inspector"), action("toggle-timing-overlay"), { kind: "separator" }, { kind: "submenu", id: "pan", label: "Pan", entries: [action("pan-up"), action("pan-left"), action("pan-down"), action("pan-right")] }, action("zoom-in"), action("zoom-out"), { kind: "separator" }, action("center-selection"), action("fit-circuit")] },
  { id: "tools", label: "Tools", entries: [] },
  { id: "help", label: "Help", entries: [action("getting-started"), { kind: "separator" }, action("about")] },
];

export const toolMenuEntries = (tools: CircuitToolContribution[]): CircuitMenuEntry<MenuCommandId>[] =>
  tools.map(tool => ({ kind: "action", commandId: `tool:${tool.id}`, label: tool.label }));

export interface CircuitMenuBarProps {
  bindings: ActionBindings;
  inspectorOpen: boolean;
  timingOverlayVisible: boolean;
  proposalCount: number;
  isActionEnabled: (actionId: CircuitActionId) => boolean;
  onAction: (actionId: CircuitActionId) => void;
  dismissVersion?: number;
  onOpenChange?: (open: boolean) => void;
  sourceBound?: boolean;
  fsmMode?: boolean;
  createFsmAvailable?: boolean;
  systemVerilogAvailable?: boolean;
  systemVerilogLabel?: string;
  sourceSaveLabel?: string;
  createInternalDesignHint?: string;
  tools: CircuitToolContribution[];
  canRunTool: (toolId: string) => boolean;
  onRunTool: (toolId: string) => void;
}

export function CircuitMenuBar({ bindings, inspectorOpen, timingOverlayVisible, proposalCount, isActionEnabled, onAction, dismissVersion, onOpenChange, sourceBound, sourceSaveLabel, createInternalDesignHint, fsmMode, createFsmAvailable, systemVerilogAvailable, systemVerilogLabel, tools, canRunTool, onRunTool }: CircuitMenuBarProps) {
  const [openMenu, setOpenMenu] = useState<string>();
  const rootRef = useRef<HTMLElement>(null);
  const fsmEntries: Record<string, MenuDefinition["entries"]> = {
    edit: [...(systemVerilogAvailable ? [action("open-systemverilog")] : []), action("add-boundary-port"), action("add-fsm-state"), action("set-fsm-reset"), { kind: "separator" },
      action("undo"), action("redo"), action("delete-selection"), action("remove-fsm"), { kind: "separator" }, action("open-preferences")],
    connect: [action("add-fsm-transition"), action("raise-fsm-priority"), action("lower-fsm-priority")],
    route: [action("arrange-all")],
    selection: [action("clear-selection"), action("center-selection")],
    view: menus.find(menu => menu.id === "view")!.entries.filter(entry => entry.kind !== "action" || entry.commandId !== "toggle-timing-overlay"),
  };
  const effectiveMenus = useMemo(() => menus.filter((menu) => (menu.id !== "tools" || tools.length) && (!fsmMode || !["components", "instances", "timing", "tools"].includes(menu.id))).map((menu) => ({
    ...menu,
    entries: menu.id === "tools" ? toolMenuEntries(tools) : (fsmMode && fsmEntries[menu.id] ? fsmEntries[menu.id]
      : menu.id === "edit" && (createFsmAvailable || systemVerilogAvailable)
        ? [...menu.entries.slice(0, 2), ...(createFsmAvailable ? [action("create-fsm")] : []), ...(systemVerilogAvailable ? [action("open-systemverilog")] : []), ...menu.entries.slice(2)]
        : menu.entries).map((entry) => entry.kind === "action" && entry.commandId === "create-internal-design"
      ? { ...entry, description: createInternalDesignHint ?? definitions.get("create-internal-design")?.description }
      : entry.kind === "action" && entry.commandId === "open-systemverilog" && systemVerilogLabel
      ? { ...entry, label: systemVerilogLabel }
      : entry.kind === "action" && entry.commandId === "save-document" && sourceBound
      ? { ...entry, label: sourceSaveLabel ?? "Save to Spec" }
      : entry.kind === "action" && entry.commandId === "toggle-inspector"
      ? { ...entry, checked: inspectorOpen, checkType: "checkbox" as const }
      : entry.kind === "action" && entry.commandId === "arrange-all" && fsmMode
      ? { ...entry, label: "Arrange all" }
      : entry.kind === "action" && entry.commandId === "fit-circuit" && fsmMode
      ? { ...entry, label: "Fit FSM" }
      : entry.kind === "action" && entry.commandId === "toggle-timing-overlay"
      ? { ...entry, checked: timingOverlayVisible, checkType: "checkbox" as const }
      : entry.kind === "action" && entry.commandId === "review-proposals"
        ? { ...entry, status: proposalCount ? String(proposalCount) : undefined }
        : entry),
  })), [inspectorOpen, timingOverlayVisible, proposalCount, sourceBound, sourceSaveLabel, createInternalDesignHint, tools, fsmMode, createFsmAvailable, systemVerilogAvailable, systemVerilogLabel]);
  const close = () => { setOpenMenu(undefined); onOpenChange?.(false); };
  const setOpen = (id: string | undefined) => { setOpenMenu(id); onOpenChange?.(Boolean(id)); };

  useEffect(() => close(), [dismissVersion]);
  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close();
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, []);

  const moveTop = (from: string, delta: number, keepOpen: boolean) => {
    const index = effectiveMenus.findIndex((menu) => menu.id === from);
    const next = effectiveMenus[(index + delta + effectiveMenus.length) % effectiveMenus.length];
    if (!next) return;
    setOpen(keepOpen ? next.id : undefined);
    requestAnimationFrame(() => document.getElementById(`circuit-${next.id}-menu-trigger`)?.focus());
  };

  return <nav aria-label="Circuit Designer menu" className="circuit-menubar" ref={rootRef} role="menubar">
    <div className="circuit-command-list" id="circuit-command-list" role="none">
    {effectiveMenus.map((menu) => {
      const open = openMenu === menu.id;
      return <div className="circuit-menu" key={menu.id} role="none">
        <button
          aria-expanded={open}
          aria-haspopup="menu"
          id={`circuit-${menu.id}-menu-trigger`}
          onClick={() => setOpen(open ? undefined : menu.id)}
          onKeyDown={(event) => {
            if (["Enter", " ", "ArrowDown"].includes(event.key)) {
              event.preventDefault(); setOpen(menu.id);
            } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
              event.preventDefault(); moveTop(menu.id, event.key === "ArrowRight" ? 1 : -1, false);
            } else if (event.key === "Home" || event.key === "End") {
              event.preventDefault();
              const target = event.key === "Home" ? effectiveMenus[0] : effectiveMenus.at(-1);
              if (target) document.getElementById(`circuit-${target.id}-menu-trigger`)?.focus();
            } else if (event.key === "Escape" && open) {
              event.preventDefault();
              close();
            }
          }}
          onPointerEnter={() => { if (openMenu) setOpen(menu.id); }}
          role="menuitem"
          type="button"
        >{menu.label}</button>
        {open && <CircuitActionMenuPanel
          entries={menu.entries}
          isCommandEnabled={(commandId) => commandId.startsWith("tool:") ? canRunTool(commandId.slice("tool:".length)) : isActionEnabled(commandId as CircuitActionId)}
          label={menu.label}
          onCommand={(commandId) => {
            // Keep a stable opener before the action removes its menu item.
            document.getElementById(`circuit-${menu.id}-menu-trigger`)?.focus();
            if (commandId.startsWith("tool:")) onRunTool(commandId.slice(5));
            else onAction(commandId as CircuitActionId);
          }}
          onDismiss={() => {
            const dismissedFrom = document.activeElement;
            close();
            requestAnimationFrame(() => {
              if (document.activeElement !== dismissedFrom && document.activeElement !== document.body) return;
              if (rootRef.current?.closest(".cd-app")?.querySelector("[role=dialog]")) return;
              const trigger = document.getElementById(`circuit-${menu.id}-menu-trigger`);
              if (trigger?.checkVisibility()) trigger.focus();
            });
          }}
          onMoveTop={(delta) => moveTop(menu.id, delta, true)}
          shortcutFor={(commandId) => commandId.startsWith("tool:") ? undefined : bindings[commandId as CircuitActionId].keyboard ? formatKeyboardShortcut(bindings[commandId as CircuitActionId].keyboard) : undefined}
        />}
      </div>;
    })}
    </div>
  </nav>;
}
