"""Immutable semantic source graph for the V1 IP-XACT package profile.

Reviewer path: source XML is parsed once into immutable semantic values.
Queries resolve stable entity/VLNV references; writes must construct a new
package/revision through transactions rather than modify these read projections.
"""

from __future__ import annotations

import json
import typing
from dataclasses import dataclass, field
from types import MappingProxyType

import lxml.etree as etree

from spec2gds.spec.spec_format import ipxact
from spec2gds.spec.spec_format.archive import SpecPackage, SpecValidationError
from spec2gds.spec.spec_format.packed_structs import StructMember
from spec2gds.spec.spec_format.models import (
    AssetEntry,
    DocumentKind,
    EntityRef,
    NarrativeBlock,
    NarrativeDocument,
    SpecManifest,
)
from spec2gds.spec.spec_format.sections import SectionIR, load_entity_sections

_INTERFACE_ROLES = ("initiator", "target", "system", "monitor")


def _text(node: etree._Element, child_name: str) -> str:
    """Return direct child text without exposing XML nodes to callers."""
    values = node.xpath(f"./*[local-name()='{child_name}']/text()")
    return str(values[0]).strip() if values else ""


def _vlnv(node: etree._Element | None) -> str:
    """Convert an IP-XACT library reference node to the project VLNV form."""
    if node is None:
        return ""
    values = [node.get(name, "") for name in ("vendor", "library", "name", "version")]
    return ":".join(values) if all(values) else ""


def _first(nodes: list[typing.Any]) -> etree._Element | None:
    """Return the first XPath element result, if present."""
    return typing.cast(etree._Element, nodes[0]) if nodes else None


def _canonical_json(model: typing.Any) -> str:
    """Snapshot a persisted model so callers cannot mutate a revision in place."""
    return json.dumps(model.model_dump(mode="json"), ensure_ascii=False, sort_keys=True, separators=(",", ":"))


@dataclass(frozen=True)
class PortIR:
    """One explicitly classified component port in the editor profile."""

    name: str
    direction: str
    style: typing.Literal["wire", "transactional", "structured"]
    width: int | str | None = None
    initiative: str = ""
    bus_width: str = ""
    description: str = ""
    range: str = ""
    kind: str = ""
    custom_kind: str = ""
    packed: bool = False
    type_id: str | None = None
    bindings: dict[str, str] = field(default_factory=dict)
    members: tuple[StructMember, ...] = ()

    @property
    def connectable(self) -> bool:
        return self.style == "wire" and self.width is not None or bool(self.members)


@dataclass(frozen=True)
class InterfaceIR:
    """A component bus interface and its canonical compatibility identity."""

    name: str
    bus_vlnv: str
    abstraction_vlnv: str
    role: str
    port_maps: tuple[tuple[str, str], ...] = ()


@dataclass(frozen=True)
class ParameterIR:
    """Explicit Component parameter declaration used by RTL generation."""

    name: str
    value: str
    rtl_type: str = ""
    description: str = ""


@dataclass(frozen=True)
class ComponentIR:
    """Semantic component definition derived from one embedded IP-XACT document."""

    ref: EntityRef
    vlnv: str
    ports: tuple[PortIR, ...]
    interfaces: tuple[InterfaceIR, ...]
    display_name: str = ""
    parameters: tuple[ParameterIR, ...] = ()


@dataclass(frozen=True)
class InstanceIR:
    """A component instance within an IP-XACT design."""

    name: str
    component_vlnv: str
    parameter_values: tuple[tuple[str, str], ...] = ()

    def __post_init__(self):
        values = self.parameter_values
        is_mapping = isinstance(values, dict)
        if is_mapping:
            values = tuple(values.items())
        if not isinstance(values, (tuple, list)) or any(
            not isinstance(pair, (tuple, list)) or len(pair) != 2
            or not isinstance(pair[0], str) or not isinstance(pair[1], str) or not pair[1].strip()
            for pair in values
        ):
            raise ValueError("Instance parameter values must be named expressions.")
        object.__setattr__(self, "parameter_values", tuple(sorted(values)) if is_mapping else tuple(values))


@dataclass(frozen=True)
class InterfaceEndpointIR:
    """One component bus-interface endpoint in an interconnection."""

    instance_name: str
    interface_name: str


@dataclass(frozen=True)
class EndpointSliceIR:
    """One numeric IP-XACT part-select represented as Circuit LSB and width."""

    lsb: int
    width: int


@dataclass(frozen=True)
class PortEndpointIR:
    """One instance-port endpoint in an ad-hoc connection."""

    instance_name: str
    port_name: str
    slice: EndpointSliceIR | None = None
    symbolic_slice: str | None = None
    member_id: str | None = None


@dataclass(frozen=True)
class ExternalPortEndpointIR:
    """One component-boundary endpoint in an ad-hoc connection."""

    port_name: str
    slice: EndpointSliceIR | None = None
    symbolic_slice: str | None = None
    member_id: str | None = None


@dataclass(frozen=True)
class ConnectionIR:
    """An interface or ad-hoc port connection in a design."""

    name: str
    kind: typing.Literal["interface", "ad_hoc"]
    interface_endpoints: tuple[InterfaceEndpointIR, ...] = ()
    port_endpoints: tuple[PortEndpointIR, ...] = ()
    external_ports: tuple[ExternalPortEndpointIR, ...] = ()
    hierarchy_interfaces: tuple[str, ...] = ()


@dataclass(frozen=True)
class DesignIR:
    """Semantic design definition with its local instances and connections."""

    ref: EntityRef
    vlnv: str
    instances: tuple[InstanceIR, ...]
    connections: tuple[ConnectionIR, ...]
    display_name: str = ""
    ports: tuple[PortIR, ...] = ()
    parameters: tuple[ParameterIR, ...] = ()
    interfaces: tuple[InterfaceIR, ...] = ()


@dataclass(frozen=True)
class BusDefinitionIR:
    """A bus-definition identity available to component interfaces."""

    ref: EntityRef
    vlnv: str
    display_name: str = ""


@dataclass(frozen=True)
class AbstractionDefinitionIR:
    """An abstraction-definition identity available to component interfaces."""

    ref: EntityRef
    vlnv: str
    bus_vlnv: str
    logical_ports: tuple[str, ...] = ()
    display_name: str = ""


@dataclass(frozen=True)
class AnnotationIR:
    """An accepted annotation payload owned by a manifest schema prefix."""

    path: str
    data: bytes


SemanticEntity = typing.Union[
    ComponentIR,
    DesignIR,
    BusDefinitionIR,
    AbstractionDefinitionIR,
    NarrativeBlock,
    AssetEntry,
]


@dataclass(frozen=True)
class SpecRevision:
    """Immutable, validated semantic snapshot of one V1 source package."""

    document_id: str
    source_revision_hash: str
    components: tuple[ComponentIR, ...]
    designs: tuple[DesignIR, ...]
    bus_definitions: tuple[BusDefinitionIR, ...]
    abstraction_definitions: tuple[AbstractionDefinitionIR, ...]
    assets: tuple[AssetEntry, ...]
    annotations: tuple[AnnotationIR, ...]
    entity_sections: tuple[SectionIR, ...]
    diagnostics: tuple[str, ...]
    _manifest_json: str
    _narrative_json: str
    _files: typing.Mapping[str, bytes]

    @classmethod
    def from_package(cls, package: SpecPackage) -> "SpecRevision":
        """Load and validate a package into a source-only immutable semantic graph."""
        package.require_valid()
        manifest = SpecManifest.model_validate_json(_canonical_json(package.manifest))
        narrative = NarrativeDocument.model_validate_json(_canonical_json(package.narrative))
        from .packed_structs import FEATURE, NAMESPACE, PATH, read_catalogue

        catalogue = read_catalogue(package.files)
        if (PATH in package.files) != (FEATURE in manifest.required_features) or (
            PATH in package.files and not any(item.namespace == NAMESPACE and item.version == 1 for item in manifest.annotation_schemas)
        ):
            raise ValueError("Packed structs require a registered catalogue and required feature.")
        components: list[ComponentIR] = []
        designs: list[DesignIR] = []
        buses: list[BusDefinitionIR] = []
        abstractions: list[AbstractionDefinitionIR] = []
        for entry in manifest.documents:
            data = package.files[entry.path]
            root = ipxact.parse_xml(data)
            ref = EntityRef(document_id=manifest.document_id, entity_id=entry.entity_id, entity_kind=entry.kind)
            if entry.kind == "component":
                components.append(_component_ir(ref, entry.vlnv, root, catalogue))
            elif entry.kind == "design":
                from dataclasses import replace

                from .design_interfaces import read_interface
                interface = read_interface(package.files, ref)
                designs.append(replace(_design_ir(ref, entry.vlnv, root),
                    ports=tuple(p.as_port(catalogue) for p in interface.ports),
                    parameters=tuple(ParameterIR(**p.model_dump()) for p in interface.parameters)))
            elif entry.kind == "bus_definition":
                buses.append(BusDefinitionIR(ref=ref, vlnv=entry.vlnv, display_name=_text(root, "displayName")))
            else:
                bus_type = _first(root.xpath("./*[local-name()='busType']"))
                logical_ports = tuple(
                    _text(port, "logicalName")
                    for port in root.xpath("./*[local-name()='ports']/*[local-name()='port']")
                )
                abstractions.append(
                    AbstractionDefinitionIR(ref=ref, vlnv=entry.vlnv, bus_vlnv=_vlnv(bus_type), logical_ports=logical_ports, display_name=_text(root, "displayName"))
                )

        sections = load_entity_sections(manifest, package.files)
        composites = {c.component.entity_id for c in manifest.component_compositions}
        if any(s.parent.entity_id in composites and s.section_type == "sv" and s.usage != "reference" for s in sections):
            raise SpecValidationError(["SV on a Component with an internal Design must be reference text."])

        from dataclasses import replace
        parameter_names = {}
        for entry in manifest.documents:
            if entry.kind == "component":
                root = ipxact.parse_xml(package.files[entry.path])
                parameter_names[entry.vlnv] = {p.get("parameterId"): _text(p, "name") for p in root.xpath("./*[local-name()='parameters']/*[local-name()='parameter']") if p.get("parameterId")}
        normalized_designs = []
        for design in designs:
            instances = []
            for instance in design.instances:
                names = parameter_names.get(instance.component_vlnv, {})
                if set(dict(instance.parameter_values)) - set(names):
                    raise SpecValidationError([f"Instance {instance.name} references an unknown parameter ID."])
                instances.append(replace(instance, parameter_values=tuple((names[k], v) for k, v in instance.parameter_values)))
            normalized_designs.append(replace(design, instances=tuple(instances)))
        designs = normalized_designs

        if set(catalogue.component_ports) - {item.ref.entity_id for item in components}:
            raise ValueError("Packed struct bindings reference a missing Component.")
        diagnostics = _semantic_diagnostics(
            manifest,
            narrative,
            tuple(components),
            tuple(designs),
            tuple(buses),
            tuple(abstractions),
        )
        if diagnostics:
            raise SpecValidationError(diagnostics)
        return cls(
            document_id=manifest.document_id,
            source_revision_hash=package.source_hash(),
            components=tuple(components),
            designs=tuple(designs),
            bus_definitions=tuple(buses),
            abstraction_definitions=tuple(abstractions),
            assets=tuple(AssetEntry.model_validate(asset.model_dump(mode="json")) for asset in manifest.assets),
            annotations=tuple(
                AnnotationIR(path=path, data=bytes(data))
                for path, data in sorted(package.files.items())
                if path.startswith("annotations/")
            ),
            entity_sections=load_entity_sections(manifest, package.files),
            diagnostics=(),
            _manifest_json=_canonical_json(manifest),
            _narrative_json=_canonical_json(narrative),
            _files=MappingProxyType({path: bytes(data) for path, data in package.files.items()}),
        )

    @property
    def struct_catalogue(self):
        from .packed_structs import read_catalogue
        return read_catalogue(self._files)

    @classmethod
    def load(cls, path: str) -> "SpecRevision":
        """Load a V1 package file into an immutable validated revision."""
        return cls.from_package(SpecPackage.load(path))

    @property
    def manifest(self) -> SpecManifest:
        """Return a defensive typed manifest copy for display or serialization."""
        return SpecManifest.model_validate_json(self._manifest_json)

    @property
    def narrative(self) -> NarrativeDocument:
        """Return a defensive typed narrative copy for display or serialization."""
        return NarrativeDocument.model_validate_json(self._narrative_json)

    def fsm(self, component_id: str):
        """Return the Component FSM from this immutable source revision."""
        from .fsm import read
        return read(self._files, component_id)

    def fsm_layout(self, component_id: str):
        from .fsm import layout
        return layout(self._files, component_id)

    def to_package(self) -> SpecPackage:
        """Materialize a mutable package only for transaction working copies or saving."""
        return SpecPackage(
            manifest=self.manifest,
            narrative=self.narrative,
            files={path: bytes(data) for path, data in self._files.items()},
        )

    def save(self, path: str) -> None:
        """Serialize this exact source revision through the deterministic package writer."""
        self.to_package().save(path)

    def resolve(self, ref: EntityRef) -> SemanticEntity:
        """Resolve a stable entity reference or raise a precise lookup error."""
        if ref.document_id != self.document_id:
            raise KeyError(f"Entity reference belongs to another document: {ref.document_id}")
        collections: dict[str, tuple[typing.Any, ...]] = {
            "component": self.components,
            "design": self.designs,
            "bus_definition": self.bus_definitions,
            "abstraction_definition": self.abstraction_definitions,
        }
        if ref.entity_kind in collections:
            for entity in collections[ref.entity_kind]:
                if entity.ref.entity_id == ref.entity_id:
                    return entity
        elif ref.entity_kind == "asset":
            for asset in self.assets:
                if asset.asset_id == ref.entity_id:
                    return AssetEntry.model_validate(asset.model_dump(mode="json"))
        elif ref.entity_kind == "narrative_block":
            for block in _walk_blocks(self.narrative.blocks):
                if block.block_id == ref.entity_id:
                    return block
        raise KeyError(f"Unknown {ref.entity_kind} entity id: {ref.entity_id}")

    def by_vlnv(self, kind: DocumentKind, vlnv: str) -> ComponentIR | DesignIR | BusDefinitionIR | AbstractionDefinitionIR:
        """Resolve one IP-XACT source document by its kind and VLNV."""
        collections: dict[str, tuple[typing.Any, ...]] = {
            "component": self.components,
            "design": self.designs,
            "bus_definition": self.bus_definitions,
            "abstraction_definition": self.abstraction_definitions,
        }
        for entity in collections[kind]:
            if entity.vlnv == vlnv:
                return entity
        raise KeyError(f"Unknown {kind} VLNV: {vlnv}")

    def document_by_vlnv(self, kind: DocumentKind, vlnv: str) -> ComponentIR | DesignIR | BusDefinitionIR | AbstractionDefinitionIR:
        """Publicly named alias for VLNV document lookup."""
        return self.by_vlnv(kind, vlnv)

    def instances(self, design: DesignIR | EntityRef) -> tuple[InstanceIR, ...]:
        """Return the instances declared by a resolved design."""
        entity = self.resolve(design) if isinstance(design, EntityRef) else design
        if not isinstance(entity, DesignIR):
            raise TypeError("Instance queries require a design reference.")
        return entity.instances

    def interfaces(self, component: ComponentIR | EntityRef) -> tuple[InterfaceIR, ...]:
        """Return the interfaces declared by a resolved component."""
        entity = self.resolve(component) if isinstance(component, EntityRef) else component
        if not isinstance(entity, ComponentIR):
            raise TypeError("Interface queries require a component reference.")
        return entity.interfaces

    def connections(self, design: DesignIR | EntityRef) -> tuple[ConnectionIR, ...]:
        """Return the interface and ad-hoc connections declared by a design."""
        entity = self.resolve(design) if isinstance(design, EntityRef) else design
        if not isinstance(entity, DesignIR):
            raise TypeError("Connection queries require a design reference.")
        return entity.connections

    def entry_designs(self) -> tuple[DesignIR, ...]:
        """Return the explicit top-level designs in manifest order."""
        return tuple(typing.cast(DesignIR, self.resolve(reference)) for reference in self.manifest.entry_designs)

    def internal_design(self, component: ComponentIR | EntityRef) -> DesignIR | None:
        """Resolve a component's optional internal design."""
        component_ref = component.ref if isinstance(component, ComponentIR) else component
        for composition in self.manifest.component_compositions:
            if composition.component.entity_id == component_ref.entity_id:
                return typing.cast(DesignIR, self.resolve(composition.internal_design))
        return None

    def narrative_blocks_for(self, entity: EntityRef) -> tuple[NarrativeBlock, ...]:
        """Return all narrative blocks that directly link to an entity."""
        matches: list[NarrativeBlock] = []
        for block in _walk_blocks(self.narrative.blocks):
            refs = [*block.entity_refs, *(inline.entity_ref for inline in block.inlines if inline.entity_ref)]
            if any(reference == entity for reference in refs):
                matches.append(block)
        return tuple(matches)

    def entity_sections_for(
        self, entity: EntityRef, section_type: str | None = None
    ) -> tuple[SectionIR, ...]:
        """Return persisted sections owned by one component or design."""
        self.resolve(entity)
        return tuple(
            item for item in self.entity_sections
            if item.parent == entity
            and (section_type is None or item.section_type == section_type)
        )

    def dependency_closure(self, target: ComponentIR | DesignIR | EntityRef) -> tuple[EntityRef, ...]:
        """Return stable source references reachable from a component or design."""
        entity = self.resolve(target) if isinstance(target, EntityRef) else target
        if not isinstance(entity, (ComponentIR, DesignIR)):
            raise TypeError("Dependency closure is defined only for components and designs.")
        seen: dict[tuple[str, str, str], EntityRef] = {}

        def key(reference: EntityRef) -> tuple[str, str, str]:
            """Build a stable, kind-sensitive traversal key."""
            return (reference.document_id, reference.entity_kind, reference.entity_id)

        def visit_component(component: ComponentIR) -> None:
            """Collect a component, its protocols, and owned internal design."""
            if key(component.ref) in seen:
                return
            seen[key(component.ref)] = component.ref
            for interface in component.interfaces:
                for kind, vlnv in (("bus_definition", interface.bus_vlnv), ("abstraction_definition", interface.abstraction_vlnv)):
                    if vlnv:
                        try:
                            candidate = self.by_vlnv(typing.cast(DocumentKind, kind), vlnv)
                            seen[key(candidate.ref)] = candidate.ref
                        except KeyError:
                            pass
            internal = self.internal_design(component)
            if internal is not None:
                visit_design(internal)

        def visit_design(design: DesignIR) -> None:
            """Collect a design and recursively resolve instantiated components."""
            if key(design.ref) in seen:
                return
            seen[key(design.ref)] = design.ref
            for instance in design.instances:
                try:
                    visit_component(typing.cast(ComponentIR, self.by_vlnv("component", instance.component_vlnv)))
                except KeyError:
                    pass

        if isinstance(entity, ComponentIR):
            visit_component(entity)
        else:
            visit_design(entity)
        return tuple(sorted(seen.values(), key=lambda ref: (ref.entity_kind, ref.entity_id)))


def _component_ir(ref: EntityRef, vlnv: str, root: etree._Element, catalogue=None) -> ComponentIR:
    """Project one validated component XML document into immutable SpecIR."""
    from copy import deepcopy
    from .packed_structs import StructCatalogue, component_parameter_names, replace_struct

    catalogue = catalogue or StructCatalogue()
    bindings = dict(catalogue.component_ports.get(ref.entity_id, {}))
    local_parameters = component_parameter_names(root)
    ports: list[PortIR] = []
    for port in root.xpath("./*[local-name()='model']/*[local-name()='ports']/*[local-name()='port']"):
        wire = _first(port.xpath("./*[local-name()='wire']"))
        transactional = _first(port.xpath("./*[local-name()='transactional']"))
        structured = _first(port.xpath("./*[local-name()='structured']"))
        style: typing.Literal["wire", "transactional", "structured"]
        style = "wire" if wire is not None else "transactional" if transactional is not None else "structured"
        width: int | str | None = 1 if wire is not None else None
        direction = ""
        initiative = ""
        bus_width = ""
        range_value = ""
        kind_value = ""
        custom_kind = ""
        packed = False
        if wire is not None:
            direction = _text(wire, "direction")
            style_node = wire
            vectors = style_node.xpath("./*[local-name()='vectors']/*[local-name()='vector']")
            if len(vectors) == 1:
                left = _text(vectors[0], "left")
                right = _text(vectors[0], "right")
                width = f"[{left}:{right}]" if left and right else None
                range_value = left if left == right else f"{left}:{right}"
            elif len(vectors) > 1:
                width = None
        elif transactional is not None:
            initiative = _text(transactional, "initiative")
            bus_width = _text(transactional, "busWidth")
            kind_node = _first(transactional.xpath("./*[local-name()='kind']"))
            kind_value = (kind_node.text or "").strip() if kind_node is not None else ""
            custom_kind = (kind_node.get("custom") or "").strip() if kind_node is not None else ""
        elif structured is not None:
            struct = _first(structured.xpath("./*[local-name()='struct']"))
            direction = (struct.get("direction") or "").strip() if struct is not None else ""
            packed = (structured.get("packed") or "true").strip().lower() == "true"
        binding = bindings.pop(_text(port, "name"), None)
        members = ()
        if binding is not None:
            native = deepcopy(port)
            replace_struct(native, binding, catalogue, local_parameters)
            if etree.tostring(native, method="c14n") != etree.tostring(port, method="c14n"):
                raise ValueError(f"Component {vlnv} port {_text(port, 'name')} does not match its packed struct binding.")
            members = catalogue.resolve_members(binding)
        elif structured is not None and structured.xpath("./*[local-name()='subPorts']"):
            raise ValueError(f"Component {vlnv} port {_text(port, 'name')} needs a packed struct binding.")
        ports.append(
            PortIR(
                name=_text(port, "name"),
                direction=direction,
                style=style,
                width=width,
                initiative=initiative,
                bus_width=bus_width,
                description=_text(port, "description"),
                range=range_value,
                kind=kind_value,
                custom_kind=custom_kind,
                packed=packed,
                members=members,
                type_id=binding.type_id if binding else None,
                bindings=dict(binding.bindings) if binding else {},
            )
        )
    if bindings:
        raise ValueError(f"Component {vlnv} has bindings for missing ports: {', '.join(sorted(bindings))}.")
    interfaces: list[InterfaceIR] = []
    for interface in root.xpath("./*[local-name()='busInterfaces']/*[local-name()='busInterface']"):
        bus = _first(interface.xpath("./*[local-name()='busType']"))
        abstraction = _first(interface.xpath("./*[local-name()='abstractionTypes']/*[local-name()='abstractionType']/*[local-name()='abstractionRef']"))
        role = next((name for name in _INTERFACE_ROLES if interface.xpath(f"./*[local-name()='{name}']")), "")
        port_maps: list[tuple[str, str]] = []
        for port_map in interface.xpath("./*[local-name()='abstractionTypes']/*[local-name()='abstractionType']/*[local-name()='portMaps']/*[local-name()='portMap']"):
            logical = _first(port_map.xpath("./*[local-name()='logicalPort']/*[local-name()='name']"))
            physical = _first(port_map.xpath("./*[local-name()='physicalPort']/*[local-name()='name']"))
            port_maps.append(((logical.text or "").strip() if logical is not None else "", (physical.text or "").strip() if physical is not None else ""))
        interfaces.append(InterfaceIR(_text(interface, "name"), _vlnv(bus), _vlnv(abstraction), role, tuple(port_maps)))
    from spec2gds.spec.spec_format.rtl_interface import RTL_NAMESPACE
    parameters = tuple(ParameterIR(
        name=_text(parameter, "name"), value=_text(parameter, "value"),
        rtl_type=parameter.get(f"{{{RTL_NAMESPACE}}}type", parameter.get("type", ""))
            + (" " + parameter.get("sign") if parameter.get("sign") else ""),
        description=_text(parameter, "description"),
    ) for parameter in root.xpath("./*[local-name()='parameters']/*[local-name()='parameter']"))
    return ComponentIR(ref=ref, vlnv=vlnv, ports=tuple(ports), interfaces=tuple(interfaces), parameters=parameters, display_name=_text(root, "displayName"))


def _design_ir(ref: EntityRef, vlnv: str, root: etree._Element) -> DesignIR:
    """Project instances and both connection kinds into immutable SpecIR."""
    instances: list[InstanceIR] = []
    for instance in root.xpath("./*[local-name()='componentInstances']/*[local-name()='componentInstance']"):
        component_ref = _first(instance.xpath("./*[local-name()='componentRef']"))
        values = tuple((str(node.get("referenceId", "")), str(node.text or "")) for node in instance.xpath("./*[local-name()='componentRef']/*[local-name()='configurableElementValues']/*[local-name()='configurableElementValue']"))
        instances.append(InstanceIR(name=_text(instance, "instanceName"), component_vlnv=_vlnv(component_ref), parameter_values=values))
    return DesignIR(ref=ref, vlnv=vlnv, instances=tuple(instances), connections=read_design_connections(root), display_name=_text(root, "displayName"))


def read_design_connections(root: etree._Element) -> tuple[ConnectionIR, ...]:
    """Read the connections from an IP-XACT Design."""
    connections: list[ConnectionIR] = []
    for connection in root.xpath("./*[local-name()='interconnections']/*[local-name()='interconnection']"):
        endpoints = tuple(
            InterfaceEndpointIR(instance_name=node.get("componentInstanceRef", ""), interface_name=node.get("busRef", ""))
            for node in connection.xpath("./*[local-name()='activeInterface']")
        )
        hierarchy = tuple(node.get("busRef", "") for node in connection.xpath("./*[local-name()='hierInterface']"))
        connections.append(ConnectionIR(name=_text(connection, "name"), kind="interface", interface_endpoints=endpoints, hierarchy_interfaces=hierarchy))
    for connection in root.xpath("./*[local-name()='adHocConnections']/*[local-name()='adHocConnection']"):
        def endpoint_slice(node: etree._Element) -> tuple[EndpointSliceIR | None, str | None]:
            ranges = node.xpath("./*[local-name()='partSelect']/*[local-name()='range']")
            if not ranges:
                return None, None
            left = _text(ranges[0], "left")
            right = _text(ranges[0], "right")
            try:
                high, low = int(left), int(right)
            except ValueError:
                return None, f"{left}:{right}"
            if high < low:
                return None, f"{left}:{right}"
            return EndpointSliceIR(lsb=low, width=high - low + 1), None

        endpoints: list[PortEndpointIR] = []
        for node in connection.xpath("./*[local-name()='portReferences']/*[local-name()='internalPortReference']"):
            numeric, symbolic = endpoint_slice(node)
            endpoints.append(PortEndpointIR(
                instance_name=node.get("componentInstanceRef", ""),
                port_name=node.get("portRef", ""),
                slice=numeric,
                symbolic_slice=symbolic,
                member_id=next(iter(node.xpath("./*[local-name()='subPortReference']/@subPortRef")), None),
            ))
        external: list[ExternalPortEndpointIR] = []
        for node in connection.xpath("./*[local-name()='portReferences']/*[local-name()='externalPortReference']"):
            numeric, symbolic = endpoint_slice(node)
            external.append(ExternalPortEndpointIR(
                port_name=node.get("portRef", ""),
                slice=numeric,
                symbolic_slice=symbolic,
                member_id=next(iter(node.xpath("./*[local-name()='subPortReference']/@subPortRef")), None),
            ))
        connections.append(ConnectionIR(name=_text(connection, "name"), kind="ad_hoc", port_endpoints=tuple(endpoints), external_ports=tuple(external)))
    return tuple(connections)


def _semantic_diagnostics(
    manifest: SpecManifest,
    narrative: NarrativeDocument,
    components: tuple[ComponentIR, ...],
    designs: tuple[DesignIR, ...],
    buses: tuple[BusDefinitionIR, ...],
    abstractions: tuple[AbstractionDefinitionIR, ...],
) -> list[str]:
    """Validate graph-only rules that XSD/package validation cannot express."""
    diagnostics: list[str] = []
    del narrative  # Package validation owns narrative reference checking.
    component_by_vlnv = {component.vlnv: component for component in components}
    design_by_id = {design.ref.entity_id: design for design in designs}
    bus_vlnvs = {bus.vlnv for bus in buses}
    abstraction_by_vlnv = {abstraction.vlnv: abstraction for abstraction in abstractions}
    owner_by_design = {mapping.internal_design.entity_id: mapping.component.entity_id for mapping in manifest.component_compositions}

    for component in components:
        port_names = [port.name for port in component.ports]
        interface_names = [interface.name for interface in component.interfaces]
        if len(port_names) != len(set(port_names)):
            diagnostics.append(f"Component {component.vlnv} contains duplicate port names.")
        if len(interface_names) != len(set(interface_names)):
            diagnostics.append(f"Component {component.vlnv} contains duplicate interface names.")
        for interface in component.interfaces:
            if interface.bus_vlnv not in bus_vlnvs:
                diagnostics.append(f"Component {component.vlnv} interface {interface.name} references an unknown bus definition.")
            abstraction = abstraction_by_vlnv.get(interface.abstraction_vlnv)
            if abstraction is None:
                diagnostics.append(f"Component {component.vlnv} interface {interface.name} references an unknown abstraction definition.")
            elif abstraction.bus_vlnv != interface.bus_vlnv:
                diagnostics.append(f"Component {component.vlnv} interface {interface.name} uses an abstraction for another bus definition.")
            else:
                component_ports = {port.name for port in component.ports}
                logical_ports = set(abstraction.logical_ports)
                physical_names = [physical for _, physical in interface.port_maps]
                logical_names = [logical for logical, _ in interface.port_maps]
                if len(physical_names) != len(set(physical_names)) or len(logical_names) != len(set(logical_names)):
                    diagnostics.append(f"Component {component.vlnv} interface {interface.name} has duplicate port mappings.")
                if any(physical not in component_ports for physical in physical_names):
                    diagnostics.append(f"Component {component.vlnv} interface {interface.name} maps an unknown physical port.")
                if any(logical not in logical_ports for logical in logical_names):
                    diagnostics.append(f"Component {component.vlnv} interface {interface.name} maps an unknown logical port.")

    for design in designs:
        instance_by_name = {instance.name: instance for instance in design.instances}
        if len(instance_by_name) != len(design.instances):
            diagnostics.append(f"Design {design.vlnv} contains duplicate instance names.")
        connection_names = [connection.name for connection in design.connections]
        if len(connection_names) != len(set(connection_names)):
            diagnostics.append(f"Design {design.vlnv} contains duplicate connection names.")
        for instance in design.instances:
            if instance.component_vlnv not in component_by_vlnv:
                diagnostics.append(f"Design {design.vlnv} instance {instance.name} references missing component {instance.component_vlnv}.")
            else:
                known = {p.name for p in component_by_vlnv[instance.component_vlnv].parameters}
                if set(dict(instance.parameter_values)) - known or len(dict(instance.parameter_values)) != len(instance.parameter_values):
                    diagnostics.append(f"Design {design.vlnv} instance {instance.name} has unknown or duplicate parameter overrides.")
        owner_component = next((component for component in components if owner_by_design.get(design.ref.entity_id) == component.ref.entity_id), design)
        exported_interfaces = {name for connection in design.connections for name in connection.hierarchy_interfaces}
        external_ports = {endpoint.port_name for connection in design.connections for endpoint in connection.external_ports}
        if owner_component is not None:
            if exported_interfaces != {interface.name for interface in owner_component.interfaces}:
                diagnostics.append(f"Design {design.vlnv} does not match its declared interface boundary.")
            unknown_external_ports = external_ports - {port.name for port in owner_component.ports}
            if unknown_external_ports:
                diagnostics.append(
                    f"Design {design.vlnv} references unknown boundary ports: "
                    + ", ".join(sorted(unknown_external_ports))
                )
        for connection in design.connections:
            if connection.kind == "interface":
                if len(connection.interface_endpoints) < 2:
                    diagnostics.append(f"Design {design.vlnv} connection {connection.name} needs at least two interface endpoints.")
                peers: list[InterfaceIR] = []
                for endpoint in connection.interface_endpoints:
                    instance = instance_by_name.get(endpoint.instance_name)
                    if instance is None:
                        diagnostics.append(f"Design {design.vlnv} connection {connection.name} references missing instance {endpoint.instance_name}.")
                        continue
                    component = component_by_vlnv.get(instance.component_vlnv)
                    interface = next((item for item in component.interfaces if item.name == endpoint.interface_name), None) if component else None
                    if interface is None:
                        diagnostics.append(f"Design {design.vlnv} connection {connection.name} references missing interface {endpoint.interface_name}.")
                    else:
                        peers.append(interface)
                if peers and len({(peer.bus_vlnv, peer.abstraction_vlnv) for peer in peers}) != 1:
                    diagnostics.append(f"Design {design.vlnv} connection {connection.name} has incompatible bus or abstraction definitions.")
                roles = {peer.role for peer in peers}
                if "monitor" in roles or (("initiator" in roles or "target" in roles) and not {"initiator", "target"}.issubset(roles)):
                    diagnostics.append(f"Design {design.vlnv} connection {connection.name} has incompatible interface roles.")
                if peers and len({endpoint.instance_name for endpoint in connection.interface_endpoints}) != len(connection.interface_endpoints):
                    diagnostics.append(f"Design {design.vlnv} connection {connection.name} connects an instance to itself.")
            else:
                if len(connection.port_endpoints) + len(connection.external_ports) < 2:
                    diagnostics.append(f"Design {design.vlnv} connection {connection.name} needs at least two port endpoints.")
                directions: list[str] = []
                def check_member(endpoint, port):
                    if endpoint.member_id and endpoint.member_id not in {member.name for member in port.members}:
                        location = getattr(endpoint, "instance_name", "boundary")
                        diagnostics.append(f"Design {design.vlnv} connection {connection.name} references unknown struct member {location}.{port.name}.{endpoint.member_id}.")

                for endpoint in connection.port_endpoints:
                    instance = instance_by_name.get(endpoint.instance_name)
                    component = component_by_vlnv.get(instance.component_vlnv) if instance else None
                    port = next((item for item in component.ports if item.name == endpoint.port_name), None) if component else None
                    if instance is None or component is None or port is None:
                        diagnostics.append(f"Design {design.vlnv} connection {connection.name} references missing port endpoint {endpoint.instance_name}.{endpoint.port_name}.")
                    else:
                        check_member(endpoint, port)
                        directions.append(port.direction)
                if owner_component is not None:
                    for endpoint in connection.external_ports:
                        boundary = next((item for item in owner_component.ports if item.name == endpoint.port_name), None)
                        if boundary is not None:
                            check_member(endpoint, boundary)
                            # A module input drives its children; a module output
                            # receives a child driver. Include the boundary when
                            # checking fanout of clocks, resets and data inputs.
                            directions.append({"in": "out", "out": "in", "inout": "inout"}[boundary.direction])
                if len(directions) >= 2 and (not any(direction in {"out", "inout"} for direction in directions) or not any(direction in {"in", "inout"} for direction in directions)):
                    diagnostics.append(f"Design {design.vlnv} connection {connection.name} has incompatible port directions.")

    composition_by_component = {mapping.component.entity_id: mapping.internal_design.entity_id for mapping in manifest.component_compositions}

    def visit(component_id: str, ancestry: set[str]) -> None:
        """Detect recursive component ownership through internal designs."""
        if component_id in ancestry:
            diagnostics.append(f"Component composition cycle includes {component_id}.")
            return
        internal_design_id = composition_by_component.get(component_id)
        if internal_design_id is None:
            return
        design = design_by_id.get(internal_design_id)
        if design is None:
            return
        next_ancestry = {*ancestry, component_id}
        for instance in design.instances:
            child = component_by_vlnv.get(instance.component_vlnv)
            if child is not None:
                visit(child.ref.entity_id, next_ancestry)

    for component in components:
        visit(component.ref.entity_id, set())
    return sorted(set(diagnostics))


def _walk_blocks(blocks: list[NarrativeBlock]) -> typing.Iterator[NarrativeBlock]:
    """Yield narrative blocks without sharing their mutable list containers."""
    for block in blocks:
        yield block
        yield from _walk_blocks(block.children)
