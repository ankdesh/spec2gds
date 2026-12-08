"""Versioned Component FSM source, separate from its canvas geometry."""

from __future__ import annotations

import json
import re
from typing import Annotated, Literal

from pydantic import Field, FiniteFloat, ValidationError, model_validator

from .models import AnnotationSchemaEntry, ID_PATTERN, StrictModel
from .sections import load_entity_sections, set_section_usage

ROOT = "annotations/fsm"
FEATURE = "fsm-v1"
REGISTRATION = AnnotationSchemaEntry(namespace="spec2gds.fsm", version=1, path_prefix=ROOT)
Id = Annotated[str, Field(pattern=r"^[A-Za-z_][A-Za-z0-9_.-]{0,127}$")]
Value = Annotated[str, Field(pattern=r"^(0|[1-9][0-9]*)$", max_length=1200)]


class Compare(StrictModel):
    kind: Literal["compare"]
    port: str
    op: Literal["==", "!=", "<", "<=", ">", ">="]
    value: Value


class Group(StrictModel):
    kind: Literal["and", "or", "not"]
    terms: list[Guard] = Field(min_length=1)

    @model_validator(mode="after")
    def check_arity(self):
        if self.kind == "not" and len(self.terms) != 1:
            raise ValueError("A NOT guard needs exactly one term.")
        return self


Guard = Annotated[Compare | Group, Field(discriminator="kind")]
Group.model_rebuild()


class Transition(StrictModel):
    id: Id
    target: Id
    guard: Guard | None
    outputs: dict[str, Value]


class State(StrictModel):
    name: Annotated[str, Field(min_length=1, max_length=200)]
    transitions: list[Transition]


class Point(StrictModel):
    x: FiniteFloat
    y: FiniteFloat


class DraftPort(StrictModel):
    """A wire port proposed with a new FSM, before it is added to IP-XACT."""

    id: Annotated[str, Field(pattern=ID_PATTERN)]
    direction: Literal["in", "out"]
    width: Annotated[int, Field(strict=True, ge=1, le=2**53 - 1)]


class _FsmFields(StrictModel):
    version: Literal[1]
    reset_state: Id
    clock: str
    reset: str
    reset_active: Literal[0, 1]
    reset_mode: Literal["sync", "async"]
    defaults: dict[str, Value]
    states: dict[Id, State]


def _graph_issues(graph: _FsmFields):
    if graph.reset_state not in graph.states:
        yield ("reset_state",), "Select a reset state."
    if graph.clock and graph.clock == graph.reset:
        yield ("reset",), "Select distinct clock and reset ports."
    seen = set()
    for state_id, state in graph.states.items():
        if not state.name.strip():
            yield ("states", state_id, "name"), "Enter a state name."
        for index, edge in enumerate(state.transitions):
            field = ("states", state_id, "transitions", index)
            if edge.id in seen:
                yield (*field, "target"), "This transition has a duplicate ID. Delete it and add it again."
            if edge.target not in graph.states:
                yield (*field, "target"), "Select an existing target state."
            if edge.guard is None and index != len(state.transitions) - 1:
                yield (*field, "guard"), "Move the Else transition to the last position."
            seen.add(edge.id)


class Fsm(_FsmFields):
    @model_validator(mode="after")
    def check_graph(self):
        issue = next(_graph_issues(self), None)
        if issue:
            raise ValueError(issue[1])
        if not self.clock and not self.reset:
            raise ValueError("Select distinct clock and reset ports.")
        return self


def path(component_id):
    return f"{ROOT}/{component_id}.json"


def layout_path(component_id):
    return f"{ROOT}/layout/{component_id}.json"


def read(files, component_id):
    raw = files.get(path(component_id))
    return Fsm.model_validate_json(raw) if raw is not None else None


def layout(files, component_id):
    return json.loads(files.get(layout_path(component_id), b"{}"))


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


def validate_annotations(manifest, files):
    from pydantic import TypeAdapter

    components = {entry.entity_id for entry in manifest.documents if entry.kind == "component"}
    composite = {entry.component.entity_id for entry in manifest.component_compositions}
    active_sv = {section.parent.entity_id for section in load_entity_sections(manifest, files)
                 if section.section_type == "sv" and section.usage == "implementation"}
    graphs = {identity for identity in components if path(identity) in files}
    registration = [entry for entry in manifest.annotation_schemas if entry.namespace == REGISTRATION.namespace]
    if bool(graphs) != (FEATURE in manifest.required_features) or registration != ([REGISTRATION] if graphs else []):
        raise ValueError("FSM source, registration, and required feature must agree.")
    if graphs & (composite | active_sv):
        raise ValueError("A Component with an FSM cannot have another active implementation.")
    known = {member for identity in graphs for member in (path(identity), layout_path(identity))}
    if any(name.startswith(ROOT + "/") and name not in known for name in files):
        raise ValueError("FSM annotation references an unknown Component or graph.")
    for identity in graphs:
        graph = read(files, identity)
        points = TypeAdapter(dict[Id, Point]).validate_python(layout(files, identity))
        if points.keys() - graph.states.keys():
            raise ValueError("FSM layout references a missing state.")


def write(package, component, graph, points):
    identity = component.entity_id
    if graph is None:
        package.files.pop(path(identity), None)
        package.files.pop(layout_path(identity), None)
    else:
        package.files[path(identity)] = canonical(graph.model_dump(mode="json"))
        package.files[layout_path(identity)] = canonical(points)
    exists = any(path(item.entity_id) in package.files for item in package.manifest.documents if item.kind == "component")
    schemas = [item for item in package.manifest.annotation_schemas if item.namespace != REGISTRATION.namespace]
    features = [item for item in package.manifest.required_features if item != FEATURE]
    package.manifest = package.manifest.model_copy(update={
        "annotation_schemas": schemas + ([REGISTRATION] if exists else []),
        "required_features": features + ([FEATURE] if exists else []),
    })


def rename_port(package, component, old, new):
    graph = read(package.files, component.entity_id)
    if graph is None:
        return

    def rename_guard(guard):
        if isinstance(guard, Compare) and guard.port == old:
            object.__setattr__(guard, "port", new)
        elif isinstance(guard, Group):
            for term in guard.terms:
                rename_guard(term)

    for role in ("clock", "reset"):
        if getattr(graph, role) == old:
            object.__setattr__(graph, role, new)
    if old in graph.defaults:
        graph.defaults[new] = graph.defaults.pop(old)
    for state in graph.states.values():
        for edge in state.transitions:
            rename_guard(edge.guard)
            if old in edge.outputs:
                edge.outputs[new] = edge.outputs.pop(old)
    write(package, component, graph, layout(package.files, component.entity_id))


def fixed_ports(component):
    """Return literal unsigned wire widths, with diagnostics for unsupported ports."""
    ports = {}
    errors = []
    if component.interfaces:
        errors.append("FSM Components require a direct wire interface.")
    for port in component.ports:
        match = re.fullmatch(r"\[?\s*(-?\d+)\s*:\s*(-?\d+)\s*\]?", port.width) if isinstance(port.width, str) else None
        width = abs(int(match[1]) - int(match[2])) + 1 if match else port.width
        if port.style != "wire" or port.direction not in {"in", "out"} or not isinstance(width, int) or width < 1:
            errors.append(f"FSM port {port.name} requires a fixed-width input or output wire.")
        else:
            ports[port.name] = (port.direction, width)
    return ports, errors


def _binding_issues(component, graph):
    ports, interface_errors = fixed_ports(component)
    issues = [(("interface",), message) for message in interface_errors]
    for role, port in (("clock", graph.clock), ("reset", graph.reset)):
        if not port:
            issues.append(((role,), f"Select a {role} port."))
        elif ports.get(port) != ("in", 1):
            issues.append(((role,), f"Select a one-bit input for {role}. The port {port!r} is unavailable or incompatible."))
    for port, (direction, _) in ports.items():
        if direction == "out" and port not in graph.defaults:
            issues.append((("defaults", port), f"Set a default for FSM output {port}."))

    def check(port, value, direction, port_field, value_field):
        shape = ports.get(port)
        if not port:
            issues.append((port_field, "Select an input for the guard."))
        elif not shape or shape[0] != direction:
            issues.append((port_field, f"Port {port!r} is unavailable as an FSM {'input' if direction == 'in' else 'output'}."))
        elif int(value).bit_length() > shape[1]:
            issues.append((value_field, f"Enter a value that fits port {port} ({shape[1]} bits)."))

    def check_guard(guard, field):
        if isinstance(guard, Compare):
            check(guard.port, guard.value, "in", (*field, "port"), (*field, "value"))
        elif isinstance(guard, Group):
            for index, term in enumerate(guard.terms):
                check_guard(term, (*field, "terms", index))

    for port, value in graph.defaults.items():
        field = ("defaults", port)
        check(port, value, "out", field, field)
    for state_id, state in graph.states.items():
        for index, edge in enumerate(state.transitions):
            field = ("states", state_id, "transitions", index)
            check_guard(edge.guard, (*field, "guard"))
            for port, value in edge.outputs.items():
                output = (*field, "outputs", port)
                check(port, value, "out", output, output)
    return issues


def save_diagnostics(component, raw):
    """Return Circuit diagnostics with safe messages and JSON Pointer paths."""
    def diagnostic(field, message):
        pointer = "".join("/" + str(part).replace("~", "~0").replace("/", "~1") for part in field)
        return {"severity": "error", "code": "fsm_field_invalid", "message": message, "path": pointer}

    if not isinstance(raw, dict):
        return [diagnostic((), "Supply a valid FSM graph.")]
    try:
        graph = _FsmFields.model_validate(raw)
    except ValidationError as error:
        issues = []
        for detail in error.errors(include_url=False, include_context=False, include_input=False):
            field = detail["loc"]
            if "guard" in field:
                start = field.index("guard")
                # Union branches are validation metadata, not document fields.
                field = (*field[:start + 1], *(part for part in field[start + 1:] if part not in {"compare", "and", "or", "not"}))
            if field == ("reset_state",):
                message = "Select a reset state."
            elif field and (field[0] == "defaults" or "outputs" in field or field[-1] == "value"):
                message = "Enter an unsigned decimal value."
            elif field and field[-1] == "name":
                message = "Enter a state name of up to 200 characters."
            elif "guard" in field:
                message = "Correct the transition guard."
            else:
                message = "Correct this FSM field."
            issues.append(diagnostic(field, message))
        for role in ("clock", "reset"):
            if raw.get(role) == "":
                issues.append(diagnostic((role,), f"Select a {role} port."))
        return issues
    return [diagnostic(field, message) for field, message in (*_graph_issues(graph), *_binding_issues(component, graph))]


def diagnostics(component, graph):
    errors = [message for _, message in _binding_issues(component, graph)]
    reached = set()
    pending = [graph.reset_state]
    while pending:
        identity = pending.pop()
        if identity in reached:
            continue
        reached.add(identity)
        pending.extend(edge.target for edge in graph.states[identity].transitions)
    warnings = [f"FSM state {graph.states[key].name} ({key}) has no path from reset."
                for key in sorted(graph.states.keys() - reached)]
    return sorted(set(errors)), warnings


def retain_sv(package, component):
    for section in load_entity_sections(package.manifest, package.files):
        if section.parent == component and section.section_type == "sv" and section.usage == "implementation":
            set_section_usage(package, component, section.section_id, "reference")
