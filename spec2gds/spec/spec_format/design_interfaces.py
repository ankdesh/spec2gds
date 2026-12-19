"""Spec-owned interfaces for standalone Designs. Internal Designs use Components."""
from __future__ import annotations

import json
from dataclasses import asdict

import pydantic

from .models import ID_PATTERN, AnnotationSchemaEntry, EntityRef, StrictModel
from .packed_structs import PortBinding, require_id, substitute
from .rtl_interface import parameter_declarations, split_range

NAMESPACE = "spec2gds.design-interface"
ROOT = "annotations/design-interfaces"
FEATURE = "design-interface-v1"


class DesignWirePort(StrictModel):
    name: str
    direction: str
    range: str = ""
    description: str = ""

    @pydantic.model_validator(mode="after")
    def validate_port(self):
        if not ID_PATTERN.fullmatch(self.name) or self.direction not in {"in", "out", "inout"}:
            raise ValueError("Design ports need a valid ID and input, output, or bidirectional direction.")
        if self.range:
            split_range(self.range, require_pair=True)
        return self


    def as_port(self, catalogue):
        from .ir import PortIR
        return PortIR(self.name, self.direction, "wire", f"[{self.range}]" if self.range else 1,
                      description=self.description, range=self.range)


class DesignStructPort(PortBinding):
    family: str = "structured"
    name: str
    direction: str
    description: str = ""

    @pydantic.model_validator(mode="after")
    def validate_port(self):
        require_id(self.name)
        if self.family != "structured" or self.direction not in {"in", "out"}:
            raise ValueError("Packed struct ports require input or output direction.")
        return self

    def as_port(self, catalogue):
        from .ir import PortIR
        return PortIR(self.name, self.direction, "structured", description=self.description, packed=True,
                      type_id=self.type_id, bindings=dict(self.bindings), members=catalogue.resolve_members(self))


class DesignParameter(StrictModel):
    name: str
    value: str
    rtl_type: str = ""
    description: str = ""


class DesignInterfaceV1(StrictModel):
    schema_version: int = 1
    design: EntityRef
    ports: tuple[DesignWirePort | DesignStructPort, ...] = ()
    parameters: tuple[DesignParameter, ...] = ()

    @pydantic.model_validator(mode="after")
    def validate_interface(self):
        if self.schema_version != 1 or self.design.entity_kind != "design":
            raise ValueError("Unsupported Design interface record.")
        if len({p.name for p in self.ports}) != len(self.ports):
            raise ValueError("Design port IDs must be unique.")
        parameter_declarations([p.model_dump() for p in self.parameters])
        if {p.name for p in self.ports} & {p.name for p in self.parameters}:
            raise ValueError("Ports and parameters must have distinct IDs.")
        return self


def interface_path(design_id):
    return f"{ROOT}/{design_id}.json"


def read_interface(files, design):
    data = files.get(interface_path(design.entity_id))
    return DesignInterfaceV1.model_validate_json(data) if data else DesignInterfaceV1(design=design)


def write_interface(package, value):
    value = DesignInterfaceV1.model_validate(value.model_dump())
    package.files[interface_path(value.design.entity_id)] = (json.dumps(value.model_dump(mode="json"), indent=2, sort_keys=True) + "\n").encode()
    schemas = [s for s in package.manifest.annotation_schemas if s.namespace != NAMESPACE]
    schemas.append(AnnotationSchemaEntry(namespace=NAMESPACE, version=1, path_prefix=ROOT))
    features = sorted(set(package.manifest.required_features) | {FEATURE})
    package.manifest = package.manifest.model_copy(update={"annotation_schemas": schemas, "required_features": features})


def delete_design_interface(package, design_id):
    """Remove the Design interface and clear its registration if unused."""
    package.files.pop(interface_path(design_id), None)
    if not any(path.startswith(f"{ROOT}/") for path in package.files):
        package.manifest = package.manifest.model_copy(update={
            "annotation_schemas": [s for s in package.manifest.annotation_schemas if s.namespace != NAMESPACE],
            "required_features": [feature for feature in package.manifest.required_features if feature != FEATURE],
        })


def validate_interfaces(manifest, files):
    paths = [p for p in files if p.startswith(ROOT + "/")]
    if paths and (FEATURE not in manifest.required_features or not any(s.namespace == NAMESPACE and s.version == 1 for s in manifest.annotation_schemas)):
        raise ValueError("Design interfaces require a registered schema and required feature.")
    designs = {d.entity_id for d in manifest.documents if d.kind == "design"}
    internal = {c.internal_design.entity_id for c in manifest.component_compositions}
    for path in paths:
        value = DesignInterfaceV1.model_validate_json(files[path])
        if value.design.document_id != manifest.document_id or value.design.entity_id not in designs or path != interface_path(value.design.entity_id):
            raise ValueError("Design interface references an unknown or mismatched Design.")
        if value.design.entity_id in internal:
            raise ValueError("An internal Design uses its Component interface, not a separate Design interface.")


def boundary_interface(revision, design):
    """Return the sole semantic interface; no hidden Component is stored."""
    design = revision.resolve(design) if isinstance(design, EntityRef) else design
    return next((c for c in revision.components if revision.internal_design(c) == design), design)


def resolve_ports(interface, overrides=None, *, globals=(), systemverilog=""):
    from .rtl_interface import resolve_interface

    wire_ports = [
        {"name": port.name, "direction": port.direction,
         "range": port.width[1:-1] if isinstance(port.width, str) else port.range or None}
        for port in interface.ports if port.style == "wire"
    ]
    probes = {}
    used = {p.name for p in interface.ports} | {p.name for p in interface.parameters}
    for port in interface.ports:
        for member in port.members:
            name = f"__spec_member_{len(probes)}"
            while name in used:
                name += "_"
            used.add(name)
            probes[name] = (port.name, member)
            wire_ports.append({"name": name, "direction": port.direction, "range": member.range or None})
    result = resolve_interface(
        wire_ports, [asdict(p) for p in interface.parameters], systemverilog, overrides, globals=globals,
        struct_ports=[{"name": port.name, "direction": port.direction,
                       "members": [member.model_dump() for member in port.members]}
                      for port in interface.ports if port.members and systemverilog],
    )
    if result["status"] != "resolved":
        diagnostic = " · ".join(d["message"] for d in result["diagnostics"])
        for name, (port, member) in probes.items():
            diagnostic = diagnostic.replace(name, f"{port}.{member.name}")
        raise ValueError(diagnostic)
    shapes = {}
    groups = {}
    for shape in result["ports"]:
        if shape["name"] in probes:
            port, member = probes[shape["name"]]
            groups.setdefault(port, []).append({**shape, "name": member.name, "description": member.description})
        else:
            shapes[shape["name"]] = shape
    for port, members in groups.items():
        shapes[port] = {"name": port, "width": sum(member["width"] for member in members),
                        "left": None, "right": None, "members": members}
    return shapes


def instance_interface(revision, design, instance):
    """Expand child defaults in child scope and explicit overrides in parent scope."""
    from dataclasses import replace
    component = next(c for c in revision.components if c.vlnv == instance.component_vlnv)
    # A child default must be valid in its own scope, before applying parent overrides.
    resolve_ports(component, globals=revision.struct_catalogue.ordered_parameters())
    parent = boundary_interface(revision, design)
    defaults = {p.name: p.value for p in component.parameters}
    overrides = dict(instance.parameter_values)
    if set(overrides) - set(defaults):
        raise ValueError(f"Instance {instance.name} has an unknown parameter override.")
    from .packed_structs import PARAMETER_PACKAGE
    names = revision.struct_catalogue.parameters
    parent_ids = {p.name for p in parent.parameters}
    child_globals = {name: f"{PARAMETER_PACKAGE}::{name}" for name in names if name not in defaults}
    parent_globals = {name: f"{PARAMETER_PACKAGE}::{name}" for name in names if name not in parent_ids}
    expanded = {name: substitute(value, parent_globals) for name, value in overrides.items()}
    visiting = set()
    def expand(name):
        if name in expanded:
            return expanded[name]
        if name in visiting:
            raise ValueError(f"Cyclic parameter default: {name}")
        visiting.add(name)
        from .packed_structs import _TOKENS
        dependencies = set(_TOKENS.findall(defaults[name])) & defaults.keys()
        value = substitute(defaults[name], {**child_globals, **{key: expand(key) for key in sorted(dependencies)}})
        visiting.remove(name)
        expanded[name] = value
        return value
    for name in defaults:
        expand(name)
    ports = []
    for port in component.ports:
        declared_range = port.width[1:-1] if isinstance(port.width, str) else port.range
        names = {**child_globals, **expanded}
        effective_range = substitute(declared_range, names)
        members = tuple(member.model_copy(update={"range": substitute(member.range, names)}) for member in port.members)
        ports.append(replace(port, range=effective_range, members=members,
                             width=(f"[{effective_range}]" if effective_range else 1) if port.style == "wire" else None))
    ports = tuple(ports)
    used_names = {p.name for p in parent.parameters} | {p.name for p in ports}
    probes = []
    for index, parameter in enumerate(component.parameters):
        name = f"__spec_parameter_{index}"
        while name in used_names:
            name += "_"
        used_names.add(name)
        probes.append(replace(parameter, name=name, value=expanded[parameter.name],
                              rtl_type=substitute(parameter.rtl_type or "", {**child_globals, **expanded})))
    return replace(component, ports=ports, parameters=(*parent.parameters, *probes))


def validate_design_connections(revision, design, *, structured_only=False):
    """Check concrete wire endpoints after interface or instance edits."""
    boundary = boundary_interface(revision, design)
    globals = revision.struct_catalogue.ordered_parameters()
    boundary_shapes = resolve_ports(boundary, globals=globals)
    effective = {i.name: instance_interface(revision, design, i) for i in design.instances}
    shapes = {name: resolve_ports(value, globals=globals) for name, value in effective.items()}
    occupied = {}
    for connection in design.connections:
        if connection.kind != "ad_hoc":
            continue
        if structured_only and not any(
            "members" in (shapes[endpoint.instance_name] if hasattr(endpoint, "instance_name") else boundary_shapes).get(endpoint.port_name, {})
            for endpoint in (*connection.port_endpoints, *connection.external_ports)
        ):
            continue
        widths, directions, structured = [], [], []
        for endpoint in (*connection.port_endpoints, *connection.external_ports):
            internal = hasattr(endpoint, "instance_name")
            interface = effective[endpoint.instance_name] if internal else boundary
            shape = shapes[endpoint.instance_name].get(endpoint.port_name) if internal else boundary_shapes.get(endpoint.port_name)
            if shape is None:  # Other port families keep their existing validation.
                continue
            if endpoint.symbolic_slice:
                continue
            location = endpoint.instance_name if internal else "boundary"
            if "members" in shape:
                if endpoint.slice:
                    raise ValueError(f"Connection {connection.name} cannot slice packed struct {location}.{endpoint.port_name}.")
                member_id = endpoint.member_id
                if member_id:
                    shape = next(member for member in shape["members"] if member["name"] == member_id)
                    signature = None
                else:
                    signature = tuple((member["name"], member["left"], member["right"]) for member in shape["members"])
                key = (internal, location, endpoint.port_name)
                for old_member, old_connection in occupied.get(key, ()):
                    if not member_id or not old_member or member_id == old_member:
                        raise ValueError(f"Connection {connection.name} overlaps {old_connection} at {location}.{endpoint.port_name}.")
                occupied.setdefault(key, []).append((member_id, connection.name))
                structured.append(signature)
            else:
                if endpoint.member_id:
                    raise ValueError(f"Connection {connection.name} references a member of a wire port.")
                structured.append(None)
            if endpoint.slice:
                low = min(shape["left"] or 0, shape["right"] or 0)
                high = max(shape["left"] or 0, shape["right"] or 0)
                if endpoint.slice.lsb < low or endpoint.slice.lsb + endpoint.slice.width - 1 > high:
                    raise ValueError(f"Connection {connection.name} has an out-of-range slice.")
            widths.append(endpoint.slice.width if endpoint.slice else shape["width"])
            direction = next(p.direction for p in interface.ports if p.name == endpoint.port_name)
            directions.append(direction if internal else {"in": "out", "out": "in", "inout": "inout"}[direction])
        if len(structured) and len(widths) != len(connection.port_endpoints) + len(connection.external_ports) and (
            any(signature for signature in structured) or any(endpoint.member_id for endpoint in (*connection.port_endpoints, *connection.external_ports))
        ):
            raise ValueError(f"Connection {connection.name} has an unsupported struct peer or slice.")
        if any(signature is not None for signature in structured) and len(set(structured)) != 1:
            raise ValueError(f"Connection {connection.name} has incompatible ordered struct members or connects a whole struct to a wire.")
        if len(set(widths)) > 1:
            raise ValueError(f"Connection {connection.name} has incompatible port widths.")
        if (any(signature is not None for signature in structured) or
                any(endpoint.member_id for endpoint in (*connection.port_endpoints, *connection.external_ports))):
            if directions.count("out") != 1 or "inout" in directions:
                raise ValueError(f"Connection {connection.name} requires one driver and input sinks.")
        if directions.count("out") > 1 and "inout" not in directions:
            raise ValueError(f"Connection {connection.name} has multiple ordinary drivers.")
