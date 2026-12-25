import React, { useEffect, useRef, useState } from "react";
import type { SectionEditState } from "./index";

export function HardwareCreationForm({
  kind,
  state,
}: {
  kind: "component" | "design";
  state: Pick<SectionEditState, "editorId" | "controller" | "cancel">;
}) {
  const [name, setName] = useState("");
  const [entryDesign, setEntryDesign] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus(), []);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !state.controller) {
      setError("Name is required.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await state.controller.createEntity(kind, name.trim(), kind === "design" ? entryDesign : undefined);
      state.cancel();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="spec-inline-editor spec-create-editor" onSubmit={submit}>
      <div>
        <label htmlFor={`${state.editorId}-name`}>{kind === "component" ? "Component" : "Design"} name</label>
        <input
          autoComplete="off"
          id={`${state.editorId}-name`}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={200}
          ref={inputRef}
          title="Enter a readable name. The hardware identifier is generated automatically."
          value={name}
        />
        <small>You can rename the section later without changing its hardware identifier.</small>
      </div>
      {kind === "design" && <label><input type="checkbox" checked={entryDesign} onChange={event => setEntryDesign(event.target.checked)} /> Use as entry Design</label>}
      {error && <p className="spec-edit-error" role="alert">{error}</p>}
      <div className="spec-edit-actions">
        <button disabled={busy} type="submit">{busy ? "Creating…" : `Create ${kind}`}</button>
        <button disabled={busy} onClick={state.cancel} type="button">Cancel</button>
      </div>
    </form>
  );
}
