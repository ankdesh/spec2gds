"""Shared packed types, parameter scope, and Component port binding records."""
from __future__ import annotations

import re
from pathlib import PurePosixPath

from lxml import etree
from pydantic import Field, model_validator

from .models import AnnotationSchemaEntry, ID_PATTERN, StrictModel
from .rtl_interface import IDENTIFIER, is_plain_identifier, parameter_declarations, split_range

FEATURE = "packed-structs-v1"
ROOT = "annotations/packed-structs"
PATH = str(PurePosixPath(ROOT) / "catalogue.json")
NAMESPACE = "spec2gds.packed-structs"
PARAMETER_PACKAGE = "spec2gds_spec_parameters"
_TOKENS = re.compile(r'"(?:\\.|[^"\\])*"|\d*\x27[sS]?[bBoOdDhH][0-9a-fA-F_xXzZ?]+|\x27[01xXzZ]|[0-9][0-9_]*|[A-Za-z_$][A-Za-z0-9_$]*(?:::[A-Za-z_$][A-Za-z0-9_$]*)*')


def substitute(expression: str, values: dict[str, str]) -> str:
    """Substitute complete identifiers in one pass, keeping binding scope."""
    return _TOKENS.sub(lambda token: f"({values[token[0]]})" if token[0] in values else token[0], expression)


def require_id(name: str) -> None:
    if not ID_PATTERN.fullmatch(name) or not is_plain_identifier(name):
        raise ValueError(f"{name!r} must be a non-keyword SystemVerilog identifier.")


class StructMember(StrictModel):
    name: str
    range: str = ""
    description: str = ""

    @model_validator(mode="after")
    def validate_member(self):
        require_id(self.name)
        if self.range:
            split_range(self.range, require_pair=True)
        return self


class StructType(StrictModel):
    name: str
    parameters: tuple[str, ...] = ()
    members: tuple[StructMember, ...]

    @model_validator(mode="after")
    def validate_type(self):
        require_id(self.name)
        for name in self.parameters:
            require_id(name)
        if len(set(self.parameters)) != len(self.parameters):
            raise ValueError(f"Type {self.name} has duplicate parameter IDs.")
        if not self.members or len({member.name for member in self.members}) != len(self.members):
            raise ValueError(f"Type {self.name} needs at least one member and distinct member IDs.")
        return self


class SpecParameter(StrictModel):
    name: str
    value: str
    rtl_type: str = ""
    description: str = ""

    @model_validator(mode="after")
    def validate_parameter(self):
        require_id(self.name)
        parameter_declarations([self.model_dump()])
        return self


class PortBinding(StrictModel):
    type_id: str
    bindings: dict[str, str] = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_binding(self):
        require_id(self.type_id)
        for name, value in self.bindings.items():
            require_id(name)
            if not value.strip():
                raise ValueError(f"Type parameter {name} requires an expression.")
        return self


class StructCatalogue(StrictModel):
    schema_version: int = 1
    types: dict[str, StructType] = Field(default_factory=dict)
    parameters: dict[str, SpecParameter] = Field(default_factory=dict)
    component_ports: dict[str, dict[str, PortBinding]] = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_catalogue(self):
        if self.schema_version != 1:
            raise ValueError("Unsupported packed struct catalogue version.")
        if any(key != value.name for records in (self.types, self.parameters) for key, value in records.items()):
            raise ValueError("Catalogue keys must match the declared IDs.")
        self.ordered_parameters()
        builtin_types = {"int", "integer", "bit", "logic", "byte", "shortint", "longint", "signed", "unsigned"}
        for declaration in self.types.values():
            available = set(declaration.parameters) | self.parameters.keys() | builtin_types
            for member in declaration.members:
                identifiers = {token for token in _TOKENS.findall(member.range) if IDENTIFIER.fullmatch(token)}
                unknown = identifiers - available
                if unknown:
                    raise ValueError(f"Type {declaration.name} member {member.name} uses unknown parameters: {', '.join(sorted(unknown))}.")
        return self

    def ordered_parameters(self) -> tuple[SpecParameter, ...]:
        ordered: dict[str, SpecParameter] = {}
        visiting: set[str] = set()

        def visit(name: str) -> None:
            if name in ordered:
                return
            if name in visiting:
                raise ValueError(f"Cyclic Spec-wide parameter default at {name}.")
            visiting.add(name)
            parameter = self.parameters[name]
            dependencies = set(_TOKENS.findall(f"{parameter.rtl_type} {parameter.value}"))
            for dependency in sorted(dependencies & self.parameters.keys()):
                visit(dependency)
            visiting.remove(name)
            ordered[name] = parameter

        for name in sorted(self.parameters):
            visit(name)
        return tuple(ordered.values())

    def resolve_members(self, binding: PortBinding) -> tuple[StructMember, ...]:
        declaration = self.types.get(binding.type_id)
        if declaration is None:
            raise ValueError(f"Unknown packed struct type {binding.type_id}.")
        if set(declaration.parameters) != set(binding.bindings):
            raise ValueError(f"Type {binding.type_id} requires bindings for {', '.join(declaration.parameters) or 'no parameters'}.")
        values = {
            name: f"{PARAMETER_PACKAGE}::{name}"
            for name in self.parameters if name not in declaration.parameters
        }
        values.update(binding.bindings)
        return tuple(member.model_copy(update={"range": substitute(member.range, values)}) for member in declaration.members)


def read_catalogue(files) -> StructCatalogue:
    data = files.get(PATH)
    return StructCatalogue.model_validate_json(data) if data is not None else StructCatalogue()


def write_catalogue(package, catalogue: StructCatalogue) -> None:
    import json

    package.files[PATH] = (json.dumps(catalogue.model_dump(mode="json"), sort_keys=True, indent=2) + "\n").encode()
    schemas = [entry for entry in package.manifest.annotation_schemas if entry.namespace != NAMESPACE]
    schemas.append(AnnotationSchemaEntry(namespace=NAMESPACE, version=1, path_prefix=ROOT))
    package.manifest = package.manifest.model_copy(update={
        "annotation_schemas": schemas,
        "required_features": sorted(set(package.manifest.required_features) | {FEATURE}),
    })


def parameter_package(parameters) -> str:
    if not parameters:
        return ""
    declarations = [parameter_declarations([item.model_dump()]).removeprefix("parameter ") for item in parameters]
    return f"package {PARAMETER_PACKAGE};\n" + "".join(
        f"    localparam {declaration};\n" for declaration in declarations
    ) + "endpackage\n"


def module_import(parameters) -> str:
    return f" import {PARAMETER_PACKAGE}::*;" if parameters else ""


def member_type(members) -> str:
    fields = []
    for member in members:
        bounds = f" [{member.range}]" if member.range else ""
        fields.append(f"logic{bounds} {member.name};")
    return "struct packed { " + " ".join(fields) + " }"


def materialize_component_ports(package) -> None:
    """Refresh native XML declarations from the transaction's final catalogue."""
    from .ipxact import IPXACT_NAMESPACE, parse_xml
    catalogue = read_catalogue(package.files)
    for entry in package.manifest.documents:
        bindings = catalogue.component_ports.get(entry.entity_id)
        if entry.kind != "component" or not bindings:
            continue
        root = parse_xml(package.files[entry.path])
        before = etree.tostring(root)
        local_parameters = component_parameter_names(root)
        for port in root.xpath("./*[local-name()='model']/*[local-name()='ports']/*[local-name()='port']"):
            name = port.findtext(f"{{{IPXACT_NAMESPACE}}}name")
            if name in bindings:
                replace_struct(port, bindings[name], catalogue, local_parameters)
        updated = etree.tostring(root)
        if updated != before:
            package.add_document("component", updated)


def component_parameter_names(root) -> set[str]:
    return {str(node.text or "").strip() for node in root.xpath("./*[local-name()='parameters']/*[local-name()='parameter']/*[local-name()='name']")}


def replace_struct(port, binding: PortBinding, catalogue: StructCatalogue, local_parameters: set[str]) -> None:
    from .ipxact import IPXACT_NAMESPACE

    def q(name):
        return f"{{{IPXACT_NAMESPACE}}}{name}"

    require_id(port.findtext(q("name"), ""))
    structured = port.find(q("structured"))
    if structured is None:
        raise ValueError("A packed struct binding requires a structured port.")
    direction = structured.find(q("struct")).get("direction")
    if direction not in {"in", "out"}:
        raise ValueError("Packed struct ports require input or output direction.")
    for node in list(structured):
        structured.remove(node)
    etree.SubElement(structured, q("struct"), direction=direction)
    members = etree.SubElement(structured, q("subPorts"))
    visible_globals = {name: f"{PARAMETER_PACKAGE}::{name}" for name in catalogue.parameters.keys() - local_parameters}
    native_binding = binding.model_copy(update={
        "bindings": {name: substitute(value, visible_globals) for name, value in binding.bindings.items()},
    })
    for member in catalogue.resolve_members(native_binding):
        node = etree.SubElement(members, q("subPort"))
        etree.SubElement(node, q("name")).text = member.name
        if member.description:
            etree.SubElement(node, q("description")).text = member.description
        wire = etree.SubElement(node, q("wire"))
        etree.SubElement(wire, q("direction")).text = direction
        if member.range:
            left, right = split_range(member.range, require_pair=True)
            vector = etree.SubElement(etree.SubElement(wire, q("vectors")), q("vector"))
            etree.SubElement(vector, q("left")).text = left
            etree.SubElement(vector, q("right")).text = right
    definition = etree.SubElement(etree.SubElement(structured, q("structPortTypeDefs")), q("structPortTypeDef"))
    etree.SubElement(definition, q("typeName")).text = binding.type_id


def component_terminal_names(root) -> set[str]:
    """Return physical port and member names used in layout and timing keys."""
    names = set()
    for port in root.xpath("./*[local-name()='model']/*[local-name()='ports']/*[local-name()='port']"):
        name = str(port.xpath("string(./*[local-name()='name'])")).strip()
        names.add(name)
        for member in port.xpath("./*[local-name()='structured']/*[local-name()='subPorts']/*[local-name()='subPort']/*[local-name()='name']"):
            names.add(f"{name}.{(member.text or '').strip()}")
    return names


def design_terminal_names(files, design) -> set[str]:
    """Resolve boundary member IDs for a standalone Design."""
    from .design_interfaces import DesignStructPort, read_interface

    catalogue = read_catalogue(files)
    names = set()
    for port in read_interface(files, design).ports:
        names.add(port.name)
        if isinstance(port, DesignStructPort):
            names.update(f"{port.name}.{member.name}" for member in catalogue.resolve_members(port))
    return names
