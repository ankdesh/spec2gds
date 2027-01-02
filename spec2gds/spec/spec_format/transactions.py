"""Atomic optimistic edits for immutable V1 ``SpecRevision`` snapshots."""

from __future__ import annotations

import copy
import dataclasses
import typing
from dataclasses import dataclass

import lxml.etree as etree

from spec2gds.spec.spec_format import ipxact
from spec2gds.spec.spec_format.archive import SpecPackage, SpecValidationError, _walk_blocks
from spec2gds.spec.spec_format.circuit_layouts import (
    DesignCircuitLayoutV1,
    delete_design_layout,
    prune_design_layout,
    upsert_design_layout,
)
from spec2gds.spec.spec_format.circuit_timings import (
    DesignCircuitTimingV1,
    DesignClockSignalV1,
    delete_design_timing,
    upsert_design_timing,
)
from spec2gds.spec.spec_format.ir import (
    ConnectionIR,
    ExternalPortEndpointIR,
    InstanceIR,
    SpecRevision,
    _design_ir,
)
from spec2gds.spec.spec_format.models import (
    ID_PATTERN,
    ComponentComposition,
    DocumentKind,
    EntityRef,
    NarrativeBlock,
    new_entity_id,
    validate_vlnv,
)
from spec2gds.spec.spec_format.naming import (
    clean_name,
    entity_name,
    hardware_name,
    require_unique_name,
    validate_package_names,
)
from spec2gds.spec.spec_format.sections import (
    SECTION_TYPES,
    archive_sv_section_to_narrative,
    delete_entity_section,
    delete_sections_for_parent,
    upsert_systemverilog_section,
)
from spec2gds.spec.spec_format.source_edits import (
    add_component_port,
    set_entity_metadata,
    update_component_port,
    upsert_component_port,
)
from spec2gds.spec.spec_format.sv_validation import (
    SectionValidation,
    validate_revision_sections,
)


@dataclass(frozen=True)
class ImportCatalogPackage:
    """Import a validated catalog package through the atomic transaction boundary."""

    source: SpecRevision
    details: dict[str, typing.Any]
    request: typing.Any


@dataclass(frozen=True)
class UpsertDocumentXml:
    """Add or replace a profiled IP-XACT source document by its root ``xml:id``."""

    kind: DocumentKind
    xml: bytes


@dataclass(frozen=True)
class DeleteDocument:
    """Remove a component, design, bus, or abstraction document by stable ID."""

    ref: EntityRef


@dataclass(frozen=True)
class SetDocumentTitle:
    """Replace the human-facing specification title without changing stable IDs."""

    title: str


@dataclass(frozen=True)
class SetHardwareMetadata:
    """Replace optional descriptive metadata without changing VLNV identity."""

    entity: EntityRef
    display_name: str | None
    short_description: str | None
    description: str | None


@dataclass(frozen=True)
class WirePortInput:
    """Editable fields for the narrow physical wire-port profile."""

    direction: typing.Literal["in", "out", "inout"]
    range: str | None = None
    description: str | None = None
    family: typing.Literal["wire"] = "wire"


@dataclass(frozen=True)
class TransactionalPortInput:
    """Editable fields for the common transactional-port profile."""

    initiative: typing.Literal["requires", "provides", "both"]
    kind: typing.Literal["tlm_port", "tlm_socket", "simple_socket", "multi_socket", "custom"] | None = None
    custom_kind: str | None = None
    bus_width: str | None = None
    description: str | None = None
    family: typing.Literal["transactional"] = "transactional"


@dataclass(frozen=True)
class StructuredPortInput:
    """Editable fields for one opaque packed structured port."""

    direction: typing.Literal["in", "out", "inout"]
    description: str | None = None
    family: typing.Literal["structured"] = "structured"
    type_id: str | None = None
    bindings: dict[str, str] = dataclasses.field(default_factory=dict)



ComponentPortInput = typing.Union[WirePortInput, TransactionalPortInput, StructuredPortInput]


@dataclass(frozen=True)
class InitialComponentPort:
    """One named port created atomically with a new component."""

    name: str
    port: ComponentPortInput


@dataclass(frozen=True)
class CreateHardware:
    """Create a top-level component or entry design with optional initial content."""

    kind: typing.Literal["component", "design"]
    name: str
    entity_id: str | None = None
    instances: tuple[InstanceIR, ...] = ()
    ports: tuple[InitialComponentPort, ...] = ()
    systemverilog: str | None = None
    entry_design: bool = True
    vlnv: str | None = None


@dataclass(frozen=True)
class AddComponentPort:
    """Add one profiled physical port to a Component."""

    component: EntityRef
    name: str
    port: ComponentPortInput
    allow_composite: bool = False


@dataclass(frozen=True)
class UpdateComponentPort:
    """Update one existing physical port while preserving its name and family."""

    component: EntityRef
    name: str
    port: ComponentPortInput
    allow_composite: bool = False
    convert_wire_to_structured: bool = False


@dataclass(frozen=True)
class RenameComponentPort:
    """Rename a physical component port and every package-local reference."""

    component: EntityRef
    old_name: str
    new_name: str


@dataclass(frozen=True)
class DeleteComponentPort:
    """Delete a component port after dependency checks performed by the caller."""

    component: EntityRef
    name: str


@dataclass(frozen=True)
class UpdateParameter:
    """Create or update a declared parameter through a manual transaction."""

    component: EntityRef
    parameter: dict[str, typing.Any]


@dataclass(frozen=True)
class DeleteParameter:
    """Remove one declared parameter without rewriting its consumers."""

    component: EntityRef
    name: str


@dataclass(frozen=True)
class UpsertInstance:
    """Add or replace a component instance in one design."""

    design: EntityRef
    instance: InstanceIR


@dataclass(frozen=True)
class DeleteInstance:
    """Delete one named component instance from a design."""

    design: EntityRef
    instance_name: str


@dataclass(frozen=True)
class RenameInstance:
    """Rename one instance and all connection references in its design."""

    design: EntityRef
    old_name: str
    new_name: str


@dataclass(frozen=True)
class ReplaceInstanceComponent:
    """Replace one component instance's referenced Component VLNV in place."""

    design: EntityRef
    instance_name: str
    component_vlnv: str


@dataclass(frozen=True)
class ReorderInstances:
    """Replace one design's component-instance order without changing identities."""

    design: EntityRef
    instance_names: tuple[str, ...]


@dataclass(frozen=True)
class UpsertConnection:
    """Add or replace an interface or ad-hoc connection in one design."""

    design: EntityRef
    connection: ConnectionIR


@dataclass(frozen=True)
class DeleteConnection:
    """Delete one named connection from a design."""

    design: EntityRef
    connection_name: str


@dataclass(frozen=True)
class ReorderConnections:
    """Replace the order of interface or ad-hoc connections of one kind."""

    design: EntityRef
    kind: typing.Literal["interface", "ad_hoc"]
    connection_names: tuple[str, ...]


@dataclass(frozen=True)
class SetInternalDesign:
    """Set the sole internal design composition for a component."""

    component: EntityRef
    internal_design: EntityRef


@dataclass(frozen=True)
class ClearInternalDesign:
    """Clear a component's optional internal-design composition."""

    component: EntityRef


@dataclass(frozen=True)
class AddEntryDesign:
    """Add a design to the explicit entry-design list."""

    design: EntityRef


@dataclass(frozen=True)
class RemoveEntryDesign:
    """Remove a design from the explicit entry-design list."""

    design: EntityRef


@dataclass(frozen=True)
class UpsertNarrativeBlock:
    """Insert or replace one typed narrative block at an optional parent/index."""

    block: NarrativeBlock
    parent_block_id: str | None = None
    index: int | None = None


@dataclass(frozen=True)
class DeleteNarrativeBlock:
    """Delete one narrative block and its descendants."""

    block_id: str


@dataclass(frozen=True)
class ReorderNarrativeBlocks:
    """Reorder all children of a parent block, or all top-level blocks."""

    block_ids: tuple[str, ...]
    parent_block_id: str | None = None


@dataclass(frozen=True)
class SetNarrativeLinks:
    """Replace the direct entity links on one narrative block."""

    block_id: str
    entity_refs: tuple[EntityRef, ...]


@dataclass(frozen=True)
class AddAsset:
    """Add or replace a source asset using its stable asset ID."""

    asset_id: str
    data: bytes
    media_type: str
    extension: str


@dataclass(frozen=True)
class RemoveAsset:
    """Remove a source asset by stable asset ID."""

    asset_id: str


@dataclass(frozen=True)
class UpsertSection:
    """Create or replace one registered entity section."""

    parent: EntityRef
    section_type: str
    payload: typing.Mapping[str, typing.Any]
    section_id: str | None = None
    type_version: int = 1


@dataclass(frozen=True)
class DeleteSection:
    """Delete one registered entity section from an owner."""

    parent: EntityRef
    section_type: str
    section_id: str | None = None


@dataclass(frozen=True)
class SetFsm:
    component: EntityRef
    graph: dict | None
    points: dict
    sv_disposition: typing.Literal["retain_narrative", "remove"] | None = None


@dataclass(frozen=True)
class ArchiveSvToNarrative:
    """Move an SV section into a dedicated narrative subsection and delete the SV section."""

    parent: EntityRef
    section_id: str


@dataclass(frozen=True)
class SetCircuitComponentLock:
    """Set the explicit Circuit definition lock for one Spec Component."""

    component: EntityRef
    locked: bool


@dataclass(frozen=True)
class UpsertCircuitLayout:
    """Persist one source-semantic circuit layout annotation."""

    layout: DesignCircuitLayoutV1


@dataclass(frozen=True)
class UpsertCircuitTiming:
    """Persist one source-semantic circuit timing annotation."""

    timing: DesignCircuitTimingV1


@dataclass(frozen=True)
class SetDesignInterface:
    design: EntityRef
    ports: tuple[dict, ...]
    parameters: tuple[dict, ...]
    port_renames: tuple[tuple[str, str], ...] = ()


@dataclass(frozen=True)
class SetStructCatalogue:
    """Replace the Spec-wide type and parameter declarations."""

    types: dict
    parameters: dict


EditOperation = typing.Union[
    SetStructCatalogue,
    SetDesignInterface,
    ImportCatalogPackage,
    UpsertDocumentXml,
    DeleteDocument,
    CreateHardware,
    SetDocumentTitle,
    SetHardwareMetadata,
    AddComponentPort,
    UpdateComponentPort,
    RenameComponentPort,
    DeleteComponentPort,
    UpdateParameter,
    DeleteParameter,
    UpsertInstance,
    DeleteInstance,
    RenameInstance,
    ReplaceInstanceComponent,
    ReorderInstances,
    UpsertConnection,
    DeleteConnection,
    ReorderConnections,
    SetInternalDesign,
    ClearInternalDesign,
    AddEntryDesign,
    RemoveEntryDesign,
    UpsertNarrativeBlock,
    DeleteNarrativeBlock,
    ReorderNarrativeBlocks,
    SetNarrativeLinks,
    AddAsset,
    RemoveAsset,
    UpsertSection,
    DeleteSection,
    SetFsm,
    ArchiveSvToNarrative,
    SetCircuitComponentLock,
    UpsertCircuitLayout,
    UpsertCircuitTiming,
]


@dataclass(frozen=True)
class SpecEditTransaction:
    """A complete optimistic edit request against exactly one source revision."""

    base_source_revision_hash: str
    operations: tuple[EditOperation, ...]
    validation_mode: typing.Literal["strict", "authoring"] = "strict"

    def apply(self, revision: SpecRevision) -> "EditResult":
        """Apply all edits atomically or return diagnostics with no new revision."""
        if self.base_source_revision_hash != revision.source_revision_hash:
            return EditResult(
                revision=None,
                diagnostics=(
                    f"Stale base revision: expected {revision.source_revision_hash}, got {self.base_source_revision_hash}.",
                ),
            )
        # Mutate a detached package. Validation failure returns no candidate revision,
        # leaving the immutable input usable by readers and other guarded transactions.
        package = revision.to_package()
        previous_design_hashes = {entry.entity_id: entry.sha256 for entry in package.manifest.documents if entry.kind == "design"}
        created_sv_owners: set[EntityRef] = set()
        deleted_components: dict[EntityRef, str] = {}
        cascade_deleted_designs: set[EntityRef] = set()
        pending_cascade_deletes: set[EntityRef] = set()
        try:
            for operation in self.operations:
                if isinstance(operation, DeleteDocument):
                    if operation.ref.entity_kind == "component":
                        _assert_local(package, operation.ref)
                        deleted_components[operation.ref] = _component_vlnv(package, operation.ref)
                        owned_designs = tuple(
                            assignment.internal_design
                            for assignment in package.manifest.component_compositions
                            if assignment.component == operation.ref
                        )
                        cascade_deleted_designs.update(owned_designs)
                        pending_cascade_deletes.update(owned_designs)
                    elif operation.ref in pending_cascade_deletes and not any(
                        item.entity_id == operation.ref.entity_id and item.kind == operation.ref.entity_kind
                        for item in package.manifest.documents
                    ):
                        # Already cascade-deleted when deleting its owning Component earlier in this batch.
                        pending_cascade_deletes.remove(operation.ref)
                        continue
                created = _apply_operation(package, operation)
                if isinstance(operation, CreateHardware) and operation.systemverilog is not None and created is not None:
                    created_sv_owners.add(created)
            from .packed_structs import materialize_component_ports
            materialize_component_ports(package)
            if deleted_components:
                _check_component_deletions(package, deleted_components, cascade_deleted_designs)
            from .circuit_layouts import layout_path
            from .ir import read_design_connections
            for entry in package.manifest.documents:
                if entry.kind != "design" or entry.sha256 == previous_design_hashes.get(entry.entity_id):
                    continue
                layout_data = package.files.get(layout_path(entry.entity_id))
                if layout_data is None:
                    continue
                layout = DesignCircuitLayoutV1.model_validate_json(layout_data)
                connections = read_design_connections(ipxact.parse_xml(package.files[entry.path]))
                reconciled = layout.reconcile_routes(connections)
                if reconciled is not layout:
                    upsert_design_layout(package, reconciled)
            validate_package_names(package)
            next_revision = SpecRevision.from_package(package)
        except (KeyError, ValueError, SpecValidationError, etree.LxmlError) as exc:
            diagnostics = exc.diagnostics if isinstance(exc, SpecValidationError) else (str(exc),)
            return EditResult(revision=None, diagnostics=tuple(diagnostics))
        from .fsm import diagnostics as fsm_diagnostics
        for operation in self.operations:
            if isinstance(operation, SetFsm) and operation.graph is not None:
                component = next_revision.resolve(operation.component)
                errors, _ = fsm_diagnostics(component, next_revision.fsm(operation.component.entity_id))
                if errors:
                    return EditResult(revision=None, diagnostics=tuple(errors))
        interface_edits = (AddComponentPort, UpdateComponentPort, RenameComponentPort,
                           DeleteComponentPort, UpdateParameter, DeleteParameter)
        changed_components = {op.component.entity_id for op in self.operations if isinstance(op, interface_edits)}
        changed_designs = {op.design.entity_id for op in self.operations
                           if isinstance(op, (SetDesignInterface, UpsertInstance, ReplaceInstanceComponent, UpsertConnection))}
        catalogue_changed = any(isinstance(op, SetStructCatalogue) for op in self.operations)
        if catalogue_changed:
            changed_components.update(c.ref.entity_id for c in next_revision.components)
            changed_designs.update(d.ref.entity_id for d in next_revision.designs)
        if changed_components or changed_designs:
            from .design_interfaces import (
                boundary_interface,
                resolve_ports,
                validate_design_connections,
            )
            try:
                globals = next_revision.struct_catalogue.ordered_parameters()
                if catalogue_changed and globals:
                    from .rtl_interface import resolve_interface
                    resolved = resolve_interface([], globals=globals)
                    if resolved["status"] != "resolved":
                        raise ValueError(" · ".join(d["message"] for d in resolved["diagnostics"]))
                for component in next_revision.components:
                    if component.ref.entity_id in changed_components:
                        resolve_ports(component, globals=globals)
                for design in next_revision.designs:
                    boundary = boundary_interface(next_revision, design)
                    children = {component.ref.entity_id for component in next_revision.components
                                if any(instance.component_vlnv == component.vlnv for instance in design.instances)}
                    if design.ref.entity_id in changed_designs or changed_components & (children | {boundary.ref.entity_id}):
                        validate_design_connections(next_revision, design)
            except (ValueError, OSError) as exc:
                return EditResult(revision=None, diagnostics=(str(exc),))
        if self.validation_mode == "authoring":
            return EditResult(revision=next_revision, diagnostics=())
        updated_owners = {
            operation.parent
            for operation in self.operations
            if isinstance(operation, UpsertSection) and operation.section_type == "sv"
        }
        updated_owners.update(created_sv_owners)
        old_components = {component.ref: component for component in revision.components}
        for component in next_revision.components:
            previous = old_components.get(component.ref)
            if previous is None or component.ports != previous.ports or component.parameters != previous.parameters:
                updated_owners.add(component.ref)
        if catalogue_changed:
            updated_owners.update(section.parent for section in next_revision.entity_sections if section.section_type == "sv")
        from dataclasses import asdict

        from spec2gds.spec.spec_format.rtl_interface import resolve_interface
        for component in next_revision.components:
            if component.ref not in updated_owners:
                continue
            body = "\n".join(section.content for section in next_revision.entity_sections_for(component.ref, "sv"))
            if not body and (not component.parameters or next_revision.internal_design(component.ref) is not None):
                continue
            try:
                if any(port.members for port in component.ports):
                    from .design_interfaces import resolve_ports
                    resolve_ports(component, systemverilog=body, globals=next_revision.struct_catalogue.ordered_parameters())
                    continue
                resolved = resolve_interface(
                    [{"name": port.name, "direction": port.direction,
                      "range": port.width[1:-1] if isinstance(port.width, str) else None}
                     for port in component.ports if port.style == "wire"],
                    [asdict(parameter) for parameter in component.parameters], body,
                    globals=next_revision.struct_catalogue.ordered_parameters(),
                )
            except (ValueError, OSError) as exc:
                return EditResult(revision=None, diagnostics=(str(exc),))
            if resolved["status"] != "resolved":
                return EditResult(revision=None, diagnostics=tuple(item["message"] for item in resolved["diagnostics"]))
        updated_ids = {
            item.section_id for owner in updated_owners
            for item in next_revision.entity_sections_for(owner, "sv")
        }
        # Validate changed bodies against the fully updated ports/hierarchy, so a batch
        # can author an entity and its body atomically without validating an intermediate.
        section_validation = validate_revision_sections(next_revision, updated_ids)
        if any(item.blocking for item in section_validation):
            messages = tuple(
                diagnostic.message
                for result in section_validation
                for diagnostic in result.diagnostics
                if diagnostic.blocking
            )
            return EditResult(
                revision=None,
                diagnostics=messages or ("SystemVerilog validation failed.",),
                section_validation=section_validation,
            )
        return EditResult(revision=next_revision, diagnostics=(), section_validation=section_validation)


@dataclass(frozen=True)
class EditResult:
    """The all-or-nothing outcome of one edit transaction."""

    revision: SpecRevision | None
    diagnostics: tuple[str, ...]
    section_validation: tuple[SectionValidation, ...] = ()

    @property
    def succeeded(self) -> bool:
        """Whether every requested operation validated and produced a revision."""
        return self.revision is not None


def _apply_operation(package: SpecPackage, operation: EditOperation) -> EntityRef | None:
    """Apply a typed operation and return the stable reference for a creation."""
    if isinstance(operation, ImportCatalogPackage):
        from spec2gds.spec.spec_format.catalog_import import prepare_import
        preview, imported = prepare_import(SpecRevision.from_package(package), operation.source, operation.details, operation.request)
        if imported is None:
            raise ValueError("Resolve catalog import conflicts before saving.")
        candidate = imported.to_package()
        package.manifest, package.narrative, package.files = candidate.manifest, candidate.narrative, candidate.files
        return EntityRef.model_validate(preview["root"])
    if isinstance(operation, UpsertDocumentXml):
        package.add_document(operation.kind, operation.xml)
    elif isinstance(operation, DeleteDocument):
        if operation.ref.entity_kind == "component":
            _edit_port_binding(package, operation.ref.entity_id)
        _delete_document(package, operation.ref)
    elif isinstance(operation, CreateHardware):
        return _create_entity(package, operation)
    elif isinstance(operation, SetStructCatalogue):
        from .packed_structs import StructCatalogue, read_catalogue, write_catalogue
        value = read_catalogue(package.files).model_dump()
        value.update(types=operation.types, parameters=operation.parameters)
        write_catalogue(package, StructCatalogue.model_validate(value))
    elif isinstance(operation, SetDesignInterface):
        from .design_interfaces import DesignInterfaceV1, read_interface, write_interface
        _assert_local(package, operation.design)
        previous_ports = {p.name for p in read_interface(package.files, operation.design).ports}
        _rename_design_boundaries(package, operation)
        write_interface(package, DesignInterfaceV1(design=operation.design, ports=operation.ports, parameters=operation.parameters))
        removed = previous_ports - {p["name"] for p in operation.ports} - set(dict(operation.port_renames))
        _prune_design_boundaries(package, operation.design, removed)
    elif isinstance(operation, SetDocumentTitle):
        if not operation.title.strip():
            raise ValueError("Spec name is required.")
        title = clean_name(operation.title)
        package.narrative = package.narrative.model_copy(update={"title": title})
    elif isinstance(operation, SetHardwareMetadata):
        root = _editable_entity_root(package, operation.entity)
        set_entity_metadata(
            root,
            display_name=clean_name(operation.display_name) if operation.display_name is not None else None,
            short_description=operation.short_description,
            description=operation.description,
        )
        package.add_document(typing.cast(DocumentKind, operation.entity.entity_kind), _serialize(root))
    elif isinstance(operation, AddComponentPort):
        root = _editable_component_root(package, operation.component, allow_composite=operation.allow_composite)
        add_component_port(root, {"name": operation.name, **_port_input_mapping(operation.port)})
        _edit_port_binding(package, operation.component.entity_id, operation.name, operation.port)
        package.add_document("component", _serialize(root))
    elif isinstance(operation, UpdateComponentPort):
        root = _editable_component_root(package, operation.component, allow_composite=operation.allow_composite)
        update_component_port(root, name=operation.name, value=_port_input_mapping(operation.port),
                              convert_wire_to_structured=operation.convert_wire_to_structured)
        _edit_port_binding(package, operation.component.entity_id, operation.name, operation.port)
        package.add_document("component", _serialize(root))
    elif isinstance(operation, RenameComponentPort):
        _rename_component_port(package, operation)
    elif isinstance(operation, DeleteComponentPort):
        _delete_component_port(package, operation)
        _edit_port_binding(package, operation.component.entity_id, operation.name)
    elif isinstance(operation, (UpdateParameter, DeleteParameter)):
        from spec2gds.spec.spec_format.source_edits import edit_parameter
        root = _editable_component_root(package, operation.component, allow_composite=True)
        edit_parameter(root, operation.parameter if isinstance(operation, UpdateParameter) else None,
                       operation.name if isinstance(operation, DeleteParameter) else "")
        package.add_document("component", _serialize(root))
    elif isinstance(operation, UpsertInstance):
        root, entry = _design_root(package, operation.design)
        _upsert_instance(root, operation.instance, _instance_parameter_ids(package, operation.instance))
        package.add_document("design", _serialize(root))
    elif isinstance(operation, ReplaceInstanceComponent):
        _replace_instance_component(package, operation)
    elif isinstance(operation, DeleteInstance):
        root, _ = _design_root(package, operation.design)
        container = _child(root, "componentInstances")
        if container is None:
            raise KeyError(f"Design has no instance named {operation.instance_name}.")
        target = _named_child(container, "componentInstance", operation.instance_name, "instanceName")
        if target is None:
            raise KeyError(f"Design has no instance named {operation.instance_name}.")
        container.remove(target)
        if not len(container):
            root.remove(container)
        package.add_document("design", _serialize(root))
        prune_design_layout(package, operation.design, instance_name=operation.instance_name)
        timing_data = package.files.get(f"annotations/circuit-timing/{operation.design.entity_id}.json")
        if timing_data is not None:
            timing = DesignCircuitTimingV1.model_validate_json(timing_data)
            upsert_design_timing(package, timing.model_copy(update={
                "subject_domain_overrides": {
                    key: value for key, value in timing.subject_domain_overrides.items()
                    if key != f"instance:{operation.instance_name}"
                }
            }))
    elif isinstance(operation, RenameInstance):
        _rename_instance(package, operation)
    elif isinstance(operation, ReorderInstances):
        root, _ = _design_root(package, operation.design)
        container = _required_child(root, "componentInstances")
        _reorder_named_children(container, "componentInstance", operation.instance_names, "instanceName")
        package.add_document("design", _serialize(root))
    elif isinstance(operation, UpsertConnection):
        root, _ = _design_root(package, operation.design)
        _upsert_connection(root, operation.connection)
        package.add_document("design", _serialize(root))
    elif isinstance(operation, DeleteConnection):
        root, _ = _design_root(package, operation.design)
        if not _delete_connection(root, operation.connection_name):
            raise KeyError(f"Design has no connection named {operation.connection_name}.")
        package.add_document("design", _serialize(root))
        # Reconcile routes after the complete transaction. The same connection
        # may be recreated later in the batch with its label still applicable.
        timing_data = package.files.get(f"annotations/circuit-timing/{operation.design.entity_id}.json")
        if timing_data is not None:
            timing = DesignCircuitTimingV1.model_validate_json(timing_data)
            domains = tuple(
                domain.model_copy(update={"signal": None})
                if domain.signal is not None and domain.signal.kind == "net" and domain.signal.id == operation.connection_name
                else domain
                for domain in timing.clock_domains
            )
            upsert_design_timing(package, timing.model_copy(update={"clock_domains": domains}))
    elif isinstance(operation, ReorderConnections):
        root, _ = _design_root(package, operation.design)
        container = _required_child(root, "interconnections" if operation.kind == "interface" else "adHocConnections")
        tag = "interconnection" if operation.kind == "interface" else "adHocConnection"
        _reorder_named_children(container, tag, operation.connection_names, "name")
        package.add_document("design", _serialize(root))
    elif isinstance(operation, SetInternalDesign):
        _set_composition(package, operation.component, operation.internal_design)
    elif isinstance(operation, ClearInternalDesign):
        mappings = [mapping for mapping in package.manifest.component_compositions if mapping.component.entity_id != operation.component.entity_id]
        package.manifest = package.manifest.model_copy(update={"component_compositions": mappings})
    elif isinstance(operation, AddEntryDesign):
        package.manifest = package.manifest.model_copy(update={"entry_designs": [*package.manifest.entry_designs, operation.design]})
    elif isinstance(operation, RemoveEntryDesign):
        package.manifest = package.manifest.model_copy(
            update={"entry_designs": [entry for entry in package.manifest.entry_designs if entry.entity_id != operation.design.entity_id]}
        )
    elif isinstance(operation, UpsertNarrativeBlock):
        _upsert_narrative_block(package, operation)
    elif isinstance(operation, DeleteNarrativeBlock):
        _delete_narrative_block(package, operation.block_id)
    elif isinstance(operation, ReorderNarrativeBlocks):
        _reorder_narrative_blocks(package, operation)
    elif isinstance(operation, SetNarrativeLinks):
        _set_narrative_links(package, operation)
    elif isinstance(operation, AddAsset):
        package.add_asset(operation.asset_id, operation.data, operation.media_type, operation.extension)
    elif isinstance(operation, RemoveAsset):
        _remove_asset(package, operation.asset_id)
    elif isinstance(operation, UpsertSection):
        _upsert_section(package, operation)
    elif isinstance(operation, SetFsm):
        from .fsm import Fsm, retain_sv, write
        from .sections import load_entity_sections
        _assert_local(package, operation.component)
        if operation.component.entity_kind != "component":
            raise ValueError("Select a Component for the FSM.")
        graph = Fsm.model_validate(operation.graph) if operation.graph is not None else None
        if graph is not None:
            existing_sv = [
                s for s in load_entity_sections(package.manifest, package.files)
                if s.parent == operation.component and s.section_type == "sv"
            ]
            if existing_sv:
                if operation.sv_disposition == "retain_narrative":
                    retain_sv(package, operation.component)
                elif operation.sv_disposition == "remove":
                    for section in existing_sv:
                        delete_entity_section(package, operation.component, "sv", section.section_id)
                else:
                    raise ValueError("Choose Save to narrative or Remove SV before saving the FSM.")
        write(package, operation.component, graph, operation.points)
    elif isinstance(operation, ArchiveSvToNarrative):
        archive_sv_section_to_narrative(package, operation.parent, operation.section_id)
    elif isinstance(operation, DeleteSection):
        definition = SECTION_TYPES.get(operation.section_type)
        if definition is None or not definition.deletable:
            raise ValueError(f"Section type {operation.section_type} is not deletable.")
        delete_entity_section(package, operation.parent, operation.section_type, operation.section_id)
    elif isinstance(operation, SetCircuitComponentLock):
        from .circuit_component_locks import set_component_lock

        _editable_component_root(package, operation.component)
        set_component_lock(package, operation.component, operation.locked)
    elif isinstance(operation, UpsertCircuitLayout):
        upsert_design_layout(package, operation.layout)
    elif isinstance(operation, UpsertCircuitTiming):
        upsert_design_timing(package, operation.timing)
    else:  # pragma: no cover - protects this dispatcher when the union grows.
        raise TypeError(f"Unsupported edit operation: {type(operation).__name__}")
    return None


def _upsert_section(package: SpecPackage, operation: UpsertSection) -> None:
    definition = SECTION_TYPES.get(operation.section_type)
    if definition is None or operation.type_version != definition.version:
        raise ValueError(
            f"Unsupported entity section type/version: {operation.section_type}@{operation.type_version}"
        )
    if operation.parent.entity_kind not in definition.entity_kinds:
        raise ValueError(f"Section type {operation.section_type} cannot attach to {operation.parent.entity_kind}.")
    payload = definition.payload_validator(operation.payload)
    if operation.section_type == "sv":
        upsert_systemverilog_section(package, operation.parent, typing.cast(str, payload), operation.section_id)
    elif operation.section_type == "text":
        root = _editable_entity_root(package, operation.parent)
        set_entity_metadata(
            root,
            display_name=_text(root, "displayName") or None,
            short_description=_text(root, "shortDescription") or None,
            description=typing.cast(str, payload),
        )
        package.add_document(typing.cast(DocumentKind, operation.parent.entity_kind), _serialize(root))
    elif operation.section_type == "ports":
        root = _editable_component_root(package, operation.parent)
        model = _child(root, "model")
        ports = _child(model, "ports") if model is not None else None
        if ports is not None and model is not None:
            model.remove(ports)
        for value in typing.cast(list[typing.Any], payload):
            if not isinstance(value, dict):
                raise ValueError("Every ports payload item must be an object.")
            upsert_component_port(root, value)
        package.add_document("component", _serialize(root))


def _port_input_mapping(value: ComponentPortInput) -> dict[str, typing.Any]:
    """Convert one typed transaction value to the shared source-helper shape."""
    result = {field.name: getattr(value, field.name) for field in dataclasses.fields(value) if field.name not in {"type_id", "bindings"}}
    return typing.cast(dict[str, typing.Any], result)


def _edit_port_binding(package, component_id, name=None, port=None, *, renamed=None):
    from .packed_structs import PortBinding, read_catalogue, write_catalogue

    catalogue = read_catalogue(package.files)
    components = {key: dict(value) for key, value in catalogue.component_ports.items()}
    ports = components.get(component_id, {})
    if renamed is not None and name in ports:
        ports[renamed] = ports.pop(name)
    elif isinstance(port, StructuredPortInput) and port.type_id:
        ports[name] = PortBinding(type_id=port.type_id, bindings=port.bindings)
    elif port is None and renamed is None:
        if name is None:
            ports.clear()
        else:
            ports.pop(name, None)
    else:
        return
    if ports:
        components[component_id] = ports
    else:
        components.pop(component_id, None)
    if components != catalogue.component_ports:
        write_catalogue(package, catalogue.model_copy(update={"component_ports": components}))


def _delete_document(package: SpecPackage, ref: EntityRef) -> None:
    """Remove source bytes and manifest row; final validation checks dependent links."""
    _assert_local(package, ref)
    entry = next((item for item in package.manifest.documents if item.entity_id == ref.entity_id and item.kind == ref.entity_kind), None)
    if entry is None:
        raise KeyError(f"Unknown document entity: {ref.entity_id}")
    delete_sections_for_parent(package, ref)
    updates: dict[str, typing.Any] = {"documents": [item for item in package.manifest.documents if item.entity_id != ref.entity_id]}
    internal_designs: tuple[EntityRef, ...] = ()
    if ref.entity_kind == "component":
        from .channels import delete_component_channels
        from .circuit_component_locks import set_component_lock
        from .fsm import write

        write(package, ref, None, {})
        delete_component_channels(package, ref)
        set_component_lock(package, ref, False)
        # Deleting a Component removes its owned internal Design; external usages are checked afterward.
        internal_designs = tuple(
            assignment.internal_design
            for assignment in package.manifest.component_compositions
            if assignment.component == ref
        )
    elif ref.entity_kind == "design":
        from .design_interfaces import delete_design_interface

        delete_design_layout(package, ref.entity_id)
        delete_design_timing(package, ref.entity_id)
        delete_design_interface(package, ref.entity_id)
        updates["entry_designs"] = [design for design in package.manifest.entry_designs if design != ref]
        updates["component_compositions"] = [
            assignment for assignment in package.manifest.component_compositions if assignment.internal_design != ref
        ]
    package.files.pop(entry.path, None)
    package.manifest = package.manifest.model_copy(update=updates)
    for internal_design in internal_designs:
        if any(item.entity_id == internal_design.entity_id and item.kind == "design" for item in package.manifest.documents):
            _delete_document(package, internal_design)


def _check_component_deletions(
    package: SpecPackage,
    deleted: dict[EntityRef, str],
    deleted_designs: typing.AbstractSet[EntityRef] = frozenset(),
) -> None:
    """Identify external dependencies that still exist after all edits in the transaction."""
    entries = package.manifest.documents
    component_ids = {entry.entity_id for entry in entries if entry.kind == "component"}
    component_vlnvs = {entry.vlnv for entry in entries if entry.kind == "component"}
    design_ids = {entry.entity_id for entry in entries if entry.kind == "design"}
    removed = {ref for ref in deleted if ref.entity_id not in component_ids}
    removed_designs = {ref for ref in deleted_designs if ref.entity_id not in design_ids}
    removed_vlnvs = set(deleted.values()) - component_vlnvs
    diagnostics = []
    for entry in entries:
        if entry.kind != "design":
            continue
        ref = EntityRef(document_id=package.manifest.document_id, entity_kind="design", entity_id=entry.entity_id)
        design = _design_ir(ref, entry.vlnv, ipxact.parse_xml(package.files[entry.path]))
        name = entity_name(design)
        for instance in design.instances:
            if instance.component_vlnv in removed_vlnvs:
                diagnostics.append(f'Cannot delete Component. Instance "{instance.name}" in Design "{name}" uses it.')
    removed_refs = removed | removed_designs
    for block in _walk_blocks(package.narrative.blocks):
        if removed_refs.intersection(block.entity_refs) or any(inline.entity_ref in removed_refs for inline in block.inlines):
            label = next(iter(block.text.strip().splitlines()), "")[:80]
            name = f'"{label}" ({block.block_id})' if label else f'"{block.block_id}"'
            diagnostics.append(f'Cannot delete Component. Spec narrative block {name} refers to it.')
    if diagnostics:
        raise SpecValidationError(diagnostics)


def _create_entity(package: SpecPackage, operation: CreateHardware) -> EntityRef:
    """Create an IP-XACT document and return its reference for content validation."""
    from .packed_structs import materialize_component_ports
    materialize_component_ports(package)
    display_name = clean_name(operation.name)
    existing_revision = SpecRevision.from_package(package)
    require_unique_name(display_name, (entity_name(item) for item in (*existing_revision.components, *existing_revision.designs, *existing_revision.bus_definitions, *existing_revision.abstraction_definitions)))
    name = hardware_name(display_name, (item.vlnv.split(":")[2] for item in (*existing_revision.components, *existing_revision.designs) if item.ref.entity_kind == operation.kind))
    if operation.vlnv is not None:
        vlnv = validate_vlnv(operation.vlnv)
        vendor, library, vlnv_name, version = vlnv.split(":")
        if vlnv_name != name:
            raise ValueError(f"VLNV name {vlnv_name!r} does not match hardware name {name!r}.")
        if any(item.vlnv == vlnv for item in package.manifest.documents):
            raise ValueError(f"A document with VLNV {vlnv} already exists.")
    else:
        vendor = "spec2gds.local"
        library = "work"
        version = "1.0"
        vlnv = f"spec2gds.local:work:{name}:1.0"
        if any(item.kind == operation.kind and item.vlnv == vlnv for item in package.manifest.documents):
            raise ValueError(f"A {operation.kind.replace('_', ' ')} named {name} already exists.")
        if any(item.vlnv == vlnv for item in package.manifest.documents):
            raise ValueError(f"A document with VLNV {vlnv} already exists.")
    entity_id = operation.entity_id or new_entity_id(f"{operation.kind}_{name}")
    if not ID_PATTERN.fullmatch(entity_id):
        raise ValueError("Entity ID must be an XML-compatible identifier.")
    if any(item.entity_id == entity_id for item in package.manifest.documents):
        raise ValueError(f"Entity ID already exists: {entity_id}")
    if operation.kind == "component" and operation.instances:
        raise ValueError("Only designs may define component instances.")
    if operation.kind == "design" and operation.ports:
        raise ValueError("Only components may define initial ports.")
    if operation.kind == "design" and operation.systemverilog is not None:
        raise ValueError("Initial SystemVerilog behavior is supported only for components.")
    instance_names = [item.name for item in operation.instances]
    if len(instance_names) != len(set(instance_names)):
        raise ValueError("Design component instance names must be unique.")
    root_name = ipxact.ROOT_NAMES[operation.kind]
    root = etree.Element(_q(root_name), nsmap={"ipxact": ipxact.IPXACT_NAMESPACE})
    root.set(f"{{{ipxact.XML_NAMESPACE}}}id", entity_id)
    for field, value in (
        ("vendor", vendor),
        ("library", library),
        ("name", name),
        ("version", version),
        ("displayName", display_name),
    ):
        etree.SubElement(root, _q(field)).text = value
    for instance in operation.instances:
        _upsert_instance(root, instance, _instance_parameter_ids(package, instance))
    initial_port_names = [item.name for item in operation.ports]
    if len(initial_port_names) != len(set(initial_port_names)):
        raise ValueError("Initial component port names must be unique.")
    for initial_port in operation.ports:
        add_component_port(root, {"name": initial_port.name, **_port_input_mapping(initial_port.port)})
    package.add_document(operation.kind, _serialize(root))
    for initial_port in operation.ports:
        _edit_port_binding(package, entity_id, initial_port.name, initial_port.port)
    materialize_component_ports(package)
    reference = EntityRef(
        document_id=package.manifest.document_id,
        entity_id=entity_id,
        entity_kind=operation.kind,
    )
    if operation.systemverilog is not None:
        upsert_systemverilog_section(package, reference, operation.systemverilog)
    if operation.kind == "design" and operation.entry_design:
        package.manifest = package.manifest.model_copy(
            update={"entry_designs": [*package.manifest.entry_designs, reference]}
        )
    return reference


def _editable_entity_root(package: SpecPackage, ref: EntityRef) -> etree._Element:
    """Load a component or design root for descriptive editor changes."""
    _assert_local(package, ref)
    if ref.entity_kind not in {"component", "design"}:
        raise ValueError("Direct metadata editing supports only components and designs.")
    entry = next(
        (item for item in package.manifest.documents if item.entity_id == ref.entity_id and item.kind == ref.entity_kind),
        None,
    )
    if entry is None:
        raise KeyError(f"Unknown {ref.entity_kind}: {ref.entity_id}")
    return ipxact.parse_xml(package.files[entry.path])


def _editable_component_root(package: SpecPackage, ref: EntityRef, *, allow_composite: bool = False) -> etree._Element:
    """Load one component root for validated physical-port mutations."""
    _assert_local(package, ref)
    if ref.entity_kind != "component":
        raise ValueError("Port operations require a component reference.")
    if not allow_composite and any(item.component.entity_id == ref.entity_id for item in package.manifest.component_compositions):
        raise ValueError("Ports on components with internal designs require the circuit boundary editor.")
    entry = next(
        (item for item in package.manifest.documents if item.entity_id == ref.entity_id and item.kind == "component"),
        None,
    )
    if entry is None:
        raise KeyError(f"Unknown component: {ref.entity_id}")
    return ipxact.parse_xml(package.files[entry.path])


def _rename_instance(package: SpecPackage, operation: RenameInstance) -> None:
    """Rename an instance while retaining both visible and omitted connections."""
    if not ID_PATTERN.fullmatch(operation.new_name):
        raise ValueError("Instance name must be an XML-compatible identifier.")
    root, _ = _design_root(package, operation.design)
    container = _required_child(root, "componentInstances")
    target = _named_child(container, "componentInstance", operation.old_name, "instanceName")
    if target is None:
        raise KeyError(f"Design has no instance named {operation.old_name}.")
    if _named_child(container, "componentInstance", operation.new_name, "instanceName") is not None:
        raise ValueError(f"Design already has an instance named {operation.new_name}.")
    name = _child(target, "instanceName")
    assert name is not None
    name.text = operation.new_name
    for node in root.xpath(".//*[@componentInstanceRef]"):
        if node.get("componentInstanceRef") == operation.old_name:
            node.set("componentInstanceRef", operation.new_name)
    package.add_document("design", _serialize(root))
    layout_annotation = package.files.get(f"annotations/circuit-layout/{operation.design.entity_id}.json")
    if layout_annotation is not None:
        layout = DesignCircuitLayoutV1.model_validate_json(layout_annotation)
        old_prefix = f"instance:{operation.old_name}/"
        new_prefix = f"instance:{operation.new_name}/"

        def rename_key(key: str) -> str:
            if key == f"instance:{operation.old_name}":
                return f"instance:{operation.new_name}"
            return new_prefix + key[len(old_prefix):] if key.startswith(old_prefix) else key

        routes = copy.deepcopy(layout.net_routes)
        for route in routes.values():
            for vertex in route.get("vertices", []):
                if isinstance(vertex.get("terminal_id"), str):
                    vertex["terminal_id"] = rename_key(vertex["terminal_id"])
        geometry = dict(layout.instance_geometry)
        if operation.old_name in geometry:
            geometry[operation.new_name] = geometry.pop(operation.old_name)
        upsert_design_layout(package, layout.model_copy(update={
            "instance_geometry": geometry,
            "terminal_placements": {rename_key(key): value for key, value in layout.terminal_placements.items()},
            "named_wire_ranges": {rename_key(key): value for key, value in layout.named_wire_ranges.items()},
            "label_geometry": {rename_key(key): value for key, value in layout.label_geometry.items()},
            "net_routes": routes,
        }))
    timing_annotation = package.files.get(f"annotations/circuit-timing/{operation.design.entity_id}.json")
    if timing_annotation is not None:
        timing = DesignCircuitTimingV1.model_validate_json(timing_annotation)
        old_key = f"instance:{operation.old_name}"
        new_key = f"instance:{operation.new_name}"
        overrides = dict(timing.subject_domain_overrides)
        if old_key in overrides:
            overrides[new_key] = overrides.pop(old_key)
        upsert_design_timing(package, timing.model_copy(update={"subject_domain_overrides": overrides}))


def _component_vlnv(package: SpecPackage, component: EntityRef) -> str:
    entry = next(
        (item for item in package.manifest.documents if item.entity_id == component.entity_id and item.kind == "component"),
        None,
    )
    if entry is None:
        raise KeyError(f"Unknown component: {component.entity_id}")
    return entry.vlnv


def _rename_component_port(package: SpecPackage, operation: RenameComponentPort) -> None:
    """Rename a port and all physical references throughout the package."""
    if not ID_PATTERN.fullmatch(operation.new_name):
        raise ValueError("Port name must be an XML-compatible identifier.")
    component_root = _editable_component_root(package, operation.component, allow_composite=True)
    ports = component_root.xpath("./*[local-name()='model']/*[local-name()='ports']")[0]
    target = _named_child(ports, "port", operation.old_name, "name")
    if target is None:
        raise KeyError(f"Unknown component port: {operation.old_name}")
    if _named_child(ports, "port", operation.new_name, "name") is not None:
        raise ValueError(f"Component already has a port named {operation.new_name}.")
    port_name = _child(target, "name")
    assert port_name is not None
    port_name.text = operation.new_name
    _edit_port_binding(package, operation.component.entity_id, operation.old_name, renamed=operation.new_name)
    structured = _child(target, "structured")
    if structured is not None and _child(structured, "subPorts") is None:
        definition = _required_child(_required_child(structured, "structPortTypeDefs"), "structPortTypeDef")
        _required_child(definition, "typeName").text = f"{operation.new_name}_struct_t"
    from .fsm import rename_port
    rename_port(package, operation.component, operation.old_name, operation.new_name)
    for node in component_root.xpath(".//*[local-name()='physicalPort']/*[local-name()='name']"):
        if (node.text or "").strip() == operation.old_name:
            node.text = operation.new_name
    package.add_document("component", _serialize(component_root))

    component_vlnv = _component_vlnv(package, operation.component)
    internal_design_ids = {
        item.internal_design.entity_id
        for item in package.manifest.component_compositions
        if item.component.entity_id == operation.component.entity_id
    }
    for entry in [item for item in package.manifest.documents if item.kind == "design"]:
        root = ipxact.parse_xml(package.files[entry.path])
        matching_instances: set[str] = set()
        for instance in root.xpath("./*[local-name()='componentInstances']/*[local-name()='componentInstance']"):
            component_ref = _child(instance, "componentRef")
            if component_ref is None:
                continue
            vlnv = ":".join(component_ref.get(field, "") for field in ("vendor", "library", "name", "version"))
            if vlnv == component_vlnv:
                matching_instances.add(_text(instance, "instanceName"))
        changed = False
        for node in root.xpath(".//*[local-name()='internalPortReference']"):
            if node.get("componentInstanceRef") in matching_instances and node.get("portRef") == operation.old_name:
                node.set("portRef", operation.new_name)
                changed = True
        if entry.entity_id in internal_design_ids:
            for node in root.xpath(".//*[local-name()='externalPortReference']"):
                if node.get("portRef") == operation.old_name:
                    node.set("portRef", operation.new_name)
                    changed = True
        if changed:
            package.add_document("design", _serialize(root))
        layout_annotation = package.files.get(f"annotations/circuit-layout/{entry.entity_id}.json")
        if layout_annotation is not None:
            layout = DesignCircuitLayoutV1.model_validate_json(layout_annotation)
            replacements = {
                **{
                    f"instance:{instance_name}/port:{operation.old_name}":
                    f"instance:{instance_name}/port:{operation.new_name}"
                    for instance_name in matching_instances
                },
                **({
                    f"boundary:{operation.old_name}": f"boundary:{operation.new_name}"
                } if entry.entity_id in internal_design_ids else {}),
            }

            def rename_keys(values: dict[str, typing.Any]) -> dict[str, typing.Any]:
                return {replacements.get(key, key): value for key, value in values.items()}

            routes = copy.deepcopy(layout.net_routes)
            for route in routes.values():
                for vertex in route.get("vertices", []):
                    terminal_id = vertex.get("terminal_id")
                    if terminal_id in replacements:
                        vertex["terminal_id"] = replacements[terminal_id]
            upsert_design_layout(package, layout.model_copy(update={
                "terminal_placements": rename_keys(layout.terminal_placements),
                "named_wire_ranges": rename_keys(layout.named_wire_ranges),
                "label_geometry": rename_keys(layout.label_geometry),
                "net_routes": routes,
            }))
        timing_annotation = package.files.get(f"annotations/circuit-timing/{entry.entity_id}.json")
        if timing_annotation is not None and entry.entity_id in internal_design_ids:
            timing = DesignCircuitTimingV1.model_validate_json(timing_annotation)
            old_key = f"boundary:{operation.old_name}"
            new_key = f"boundary:{operation.new_name}"
            overrides = dict(timing.subject_domain_overrides)
            if old_key in overrides:
                overrides[new_key] = overrides.pop(old_key)
            domains = tuple(
                domain.model_copy(update={"signal": DesignClockSignalV1(kind="boundary", id=operation.new_name)})
                if domain.signal is not None and domain.signal.kind == "boundary" and domain.signal.id == operation.old_name
                else domain
                for domain in timing.clock_domains
            )
            upsert_design_timing(package, timing.model_copy(update={"subject_domain_overrides": overrides, "clock_domains": domains}))


def _delete_component_port(package: SpecPackage, operation: DeleteComponentPort) -> None:
    """Delete an unreferenced component port; callers provide dependency policy."""
    component_vlnv = _component_vlnv(package, operation.component)
    revision = SpecRevision.from_package(package)
    internal_ids = {item.internal_design.entity_id for item in revision.manifest.component_compositions
                    if item.component.entity_id == operation.component.entity_id}
    for design in revision.designs:
        instances = {item.name for item in design.instances if item.component_vlnv == component_vlnv}
        for connection in design.connections:
            if any(item.instance_name in instances and item.port_name == operation.name for item in connection.port_endpoints) or (
                design.ref.entity_id in internal_ids and any(item.port_name == operation.name for item in connection.external_ports)
            ):
                raise ValueError(f"Port {operation.name} is used by connection {connection.name}. Remove that connection first.")
    component_root = _editable_component_root(package, operation.component, allow_composite=True)
    if component_root.xpath(
        ".//*[local-name()='physicalPort']/*[local-name()='name' and normalize-space(text())=$name]",
        name=operation.name,
    ):
        raise ValueError(f"Port {operation.name} is mapped by a bus interface and cannot be deleted.")
    model = _child(component_root, "model")
    ports = _child(model, "ports") if model is not None else None
    target = _named_child(ports, "port", operation.name, "name") if ports is not None else None
    if target is None or ports is None:
        raise KeyError(f"Unknown component port: {operation.name}")
    ports.remove(target)
    if not len(ports) and model is not None:
        model.remove(ports)
    package.add_document("component", _serialize(component_root))
    internal_design_ids = {
        item.internal_design.entity_id
        for item in package.manifest.component_compositions
        if item.component.entity_id == operation.component.entity_id
    }
    for entry in [item for item in package.manifest.documents if item.kind == "design"]:
        data = package.files.get(f"annotations/circuit-layout/{entry.entity_id}.json")
        timing_data = package.files.get(f"annotations/circuit-timing/{entry.entity_id}.json")
        if data is None and timing_data is None:
            continue
        root = ipxact.parse_xml(package.files[entry.path])
        instance_names = set()
        for instance in root.xpath("./*[local-name()='componentInstances']/*[local-name()='componentInstance']"):
            component_ref = _child(instance, "componentRef")
            if component_ref is None:
                continue
            vlnv = ":".join(component_ref.get(field, "") for field in ("vendor", "library", "name", "version"))
            if vlnv == component_vlnv:
                instance_names.add(_text(instance, "instanceName"))
        removed_keys = {f"instance:{name}/port:{operation.name}" for name in instance_names}
        if entry.entity_id in internal_design_ids:
            removed_keys.add(f"boundary:{operation.name}")
        if data is not None:
            layout = DesignCircuitLayoutV1.model_validate_json(data)
            upsert_design_layout(package, layout.model_copy(update={
                "terminal_placements": {key: value for key, value in layout.terminal_placements.items() if key not in removed_keys},
                "named_wire_ranges": {key: value for key, value in layout.named_wire_ranges.items() if key not in removed_keys},
                "label_geometry": {key: value for key, value in layout.label_geometry.items() if key not in removed_keys},
            }))
        if timing_data is not None and entry.entity_id in internal_design_ids:
            timing = DesignCircuitTimingV1.model_validate_json(timing_data)
            boundary_key = f"boundary:{operation.name}"
            domains = tuple(
                domain.model_copy(update={"signal": None})
                if domain.signal is not None and domain.signal.kind == "boundary" and domain.signal.id == operation.name
                else domain
                for domain in timing.clock_domains
            )
            upsert_design_timing(package, timing.model_copy(update={
                "subject_domain_overrides": {key: value for key, value in timing.subject_domain_overrides.items() if key != boundary_key},
                "clock_domains": domains,
            }))


def _set_composition(package: SpecPackage, component: EntityRef, internal_design: EntityRef) -> None:
    """Replace a component composition mapping while preserving its stable refs."""
    _assert_local(package, component)
    _assert_local(package, internal_design)
    mappings = [mapping for mapping in package.manifest.component_compositions if mapping.component.entity_id != component.entity_id]
    mappings.append(ComponentComposition(component=component, internal_design=internal_design))
    package.manifest = package.manifest.model_copy(update={"component_compositions": mappings})


def _design_root(package: SpecPackage, ref: EntityRef) -> tuple[etree._Element, typing.Any]:
    """Load one design XML root from the private transaction working package."""
    _assert_local(package, ref)
    if ref.entity_kind != "design":
        raise ValueError("Instance and connection operations require a design reference.")
    entry = next((item for item in package.manifest.documents if item.entity_id == ref.entity_id and item.kind == "design"), None)
    if entry is None:
        raise KeyError(f"Unknown design entity: {ref.entity_id}")
    return ipxact.parse_xml(package.files[entry.path]), entry


def _assert_local(package: SpecPackage, ref: EntityRef) -> None:
    """Reject cross-document references before editing a package working copy."""
    if ref.document_id != package.manifest.document_id:
        raise ValueError("V1 edit references must belong to the revision document.")


def _q(name: str) -> str:
    """Qualify an IP-XACT local name for element construction."""
    return f"{{{ipxact.IPXACT_NAMESPACE}}}{name}"


def _child(root: etree._Element, name: str) -> etree._Element | None:
    """Return the first direct child with the requested local name."""
    return next((child for child in root if etree.QName(child).localname == name), None)


def _required_child(root: etree._Element, name: str) -> etree._Element:
    """Resolve a required XML container with an actionable error."""
    child = _child(root, name)
    if child is None:
        raise KeyError(f"Missing {name} container.")
    return child


def _named_child(parent: etree._Element, tag: str, name: str, name_child: str) -> etree._Element | None:
    """Find a typed child by the text of its stable name element."""
    for child in parent:
        if etree.QName(child).localname == tag and _text(child, name_child) == name:
            return child
    return None


def _text(node: etree._Element, name: str) -> str:
    """Read normalized direct-child text, defaulting to empty."""
    child = _child(node, name)
    return (child.text or "").strip() if child is not None else ""


def _insert_ordered(root: etree._Element, element: etree._Element, name: str) -> None:
    """Insert a design child in the IEEE sequence required by the XSD."""
    order = ["componentInstances", "interconnections", "adHocConnections", "choices", "parameters", "assertions", "vendorExtensions"]
    position = order.index(name)
    for index, child in enumerate(root):
        child_name = etree.QName(child).localname
        if child_name in order and order.index(child_name) > position:
            root.insert(index, element)
            return
    root.append(element)


def _ensure_container(root: etree._Element, name: str) -> etree._Element:
    """Return or create an XML container at its schema-defined position."""
    container = _child(root, name)
    if container is None:
        container = etree.Element(_q(name))
        _insert_ordered(root, container, name)
    return container


def _upsert_instance(root: etree._Element, instance: InstanceIR, parameter_ids=None) -> None:
    """Replace an instance by name while preserving canonical document order."""
    container = _ensure_container(root, "componentInstances")
    existing = _named_child(container, "componentInstance", instance.name, "instanceName")
    if existing is not None:
        container.remove(existing)
    component = etree.Element(_q("componentInstance"))
    etree.SubElement(component, _q("instanceName")).text = instance.name
    vendor, library, name, version = instance.component_vlnv.split(":", 3)
    etree.SubElement(component, _q("componentRef"), vendor=vendor, library=library, name=name, version=version)
    if instance.parameter_values:
        values = etree.SubElement(_required_child(component, "componentRef"), _q("configurableElementValues"))
        for name, value in instance.parameter_values:
            etree.SubElement(values, _q("configurableElementValue"), referenceId=(parameter_ids or {}).get(name, name)).text = value
    container.append(component)


def _replace_instance_component(package: SpecPackage, operation: ReplaceInstanceComponent) -> None:
    """Update an instance's componentRef in place while remapping parameter IDs."""
    parts = operation.component_vlnv.split(":", 3)
    if len(parts) != 4 or any(not p for p in parts):
        raise ValueError(f"Invalid target component VLNV: {operation.component_vlnv!r}")
    target_entry = next(
        (e for e in package.manifest.documents if e.kind == "component" and e.vlnv == operation.component_vlnv),
        None,
    )
    if target_entry is None:
        raise ValueError(f"Target Component {operation.component_vlnv} is not present in the Spec.")
    root, _ = _design_root(package, operation.design)
    container = _child(root, "componentInstances")
    target = _named_child(container, "componentInstance", operation.instance_name, "instanceName") if container is not None else None
    if target is None:
        raise KeyError(f"Design has no instance named {operation.instance_name}.")

    comp_ref = _required_child(target, "componentRef")
    old_vlnv = ":".join(comp_ref.get(attr, "") for attr in ("vendor", "library", "name", "version"))
    old_id_to_name: dict[str, str] = {}
    old_entry = next(
        (e for e in package.manifest.documents if e.kind == "component" and e.vlnv == old_vlnv),
        None,
    )
    if old_entry is not None:
        old_root = ipxact.parse_xml(package.files[old_entry.path])
        for param in old_root.xpath("./*[local-name()='parameters']/*[local-name()='parameter']"):
            p_name = _text(param, "name")
            old_id_to_name[param.get("parameterId") or p_name] = p_name
            old_id_to_name.setdefault(p_name, p_name)

    remapped_pairs = tuple(
        (
            old_id_to_name.get(str(node.get("referenceId", "")), str(node.get("referenceId", ""))),
            str(node.text or ""),
        )
        for node in comp_ref.xpath("./*[local-name()='configurableElementValues']/*[local-name()='configurableElementValue']")
    )
    new_param_ids = _instance_parameter_ids(
        package,
        InstanceIR(
            name=operation.instance_name,
            component_vlnv=operation.component_vlnv,
            parameter_values=remapped_pairs,
        ),
    )

    vendor, library, name, version = parts
    comp_ref.set("vendor", vendor)
    comp_ref.set("library", library)
    comp_ref.set("name", name)
    comp_ref.set("version", version)
    existing_values = _child(comp_ref, "configurableElementValues")
    if existing_values is not None:
        comp_ref.remove(existing_values)
    if remapped_pairs:
        values_el = etree.SubElement(comp_ref, _q("configurableElementValues"))
        for p_name, p_val in remapped_pairs:
            etree.SubElement(
                values_el,
                _q("configurableElementValue"),
                referenceId=new_param_ids.get(p_name, p_name),
            ).text = p_val
    package.add_document("design", _serialize(root))


def _upsert_connection(root: etree._Element, connection: ConnectionIR) -> None:
    """Serialize an interface or ad-hoc connection from its typed IR."""
    _delete_connection(root, connection.name)
    if connection.kind == "interface":
        container = _ensure_container(root, "interconnections")
        node = etree.Element(_q("interconnection"))
        etree.SubElement(node, _q("name")).text = connection.name
        for endpoint in connection.interface_endpoints:
            etree.SubElement(node, _q("activeInterface"), componentInstanceRef=endpoint.instance_name, busRef=endpoint.interface_name)
        for interface_name in connection.hierarchy_interfaces:
            etree.SubElement(node, _q("hierInterface"), busRef=interface_name)
    else:
        container = _ensure_container(root, "adHocConnections")
        node = etree.Element(_q("adHocConnection"))
        etree.SubElement(node, _q("name")).text = connection.name
        references = etree.SubElement(node, _q("portReferences"))
        def add_slice(node: etree._Element, endpoint_slice: typing.Any, symbolic_slice: str | None = None) -> None:
            if endpoint_slice is None and symbolic_slice is None:
                return
            part = etree.SubElement(node, _q("partSelect"))
            range_node = etree.SubElement(part, _q("range"))
            if endpoint_slice is not None:
                left = str(endpoint_slice.lsb + endpoint_slice.width - 1)
                right = str(endpoint_slice.lsb)
            else:
                left, _, right = symbolic_slice.partition(":")
            etree.SubElement(range_node, _q("left")).text = left
            etree.SubElement(range_node, _q("right")).text = right

        for endpoint in connection.port_endpoints:
            endpoint_node = etree.SubElement(references, _q("internalPortReference"), componentInstanceRef=endpoint.instance_name, portRef=endpoint.port_name)
            if endpoint.member_id:
                etree.SubElement(endpoint_node, _q("subPortReference"), subPortRef=endpoint.member_id)
            add_slice(endpoint_node, endpoint.slice, endpoint.symbolic_slice)
        for endpoint in connection.external_ports:
            if isinstance(endpoint, str):  # Backward-compatible internal callers.
                endpoint = ExternalPortEndpointIR(endpoint)
            endpoint_node = etree.SubElement(references, _q("externalPortReference"), portRef=endpoint.port_name)
            if endpoint.member_id:
                etree.SubElement(endpoint_node, _q("subPortReference"), subPortRef=endpoint.member_id)
            add_slice(endpoint_node, endpoint.slice, endpoint.symbolic_slice)
    container.append(node)


def _delete_connection(root: etree._Element, connection_name: str) -> bool:
    """Delete a connection from either legal container and prune empties."""
    deleted = False
    for container_name, connection_name_tag in (("interconnections", "interconnection"), ("adHocConnections", "adHocConnection")):
        container = _child(root, container_name)
        if container is None:
            continue
        target = _named_child(container, connection_name_tag, connection_name, "name")
        if target is not None:
            container.remove(target)
            deleted = True
        if not len(container):
            root.remove(container)
    return deleted


def _reorder_named_children(parent: etree._Element, tag: str, names: tuple[str, ...], name_child: str) -> None:
    """Apply an exact permutation after validating its membership."""
    children = [child for child in parent if etree.QName(child).localname == tag]
    by_name = {_text(child, name_child): child for child in children}
    if len(by_name) != len(children) or set(names) != set(by_name) or len(names) != len(by_name):
        raise ValueError(f"Reorder set must contain every {tag} name exactly once.")
    for child in children:
        parent.remove(child)
    for name in names:
        parent.append(by_name[name])


def _serialize(root: etree._Element) -> bytes:
    """Serialize edited XML in the package's canonical readable form."""
    return etree.tostring(root, encoding="UTF-8", xml_declaration=True, pretty_print=True)


def _blocks_copy(package: SpecPackage) -> list[NarrativeBlock]:
    """Copy the narrative tree so a failed edit cannot mutate source state."""
    return copy.deepcopy(package.narrative.blocks)


def _find_block_list(blocks: list[NarrativeBlock], block_id: str) -> tuple[list[NarrativeBlock], int] | None:
    """Locate a block together with its owning list and index."""
    for index, block in enumerate(blocks):
        if block.block_id == block_id:
            return blocks, index
        nested = _find_block_list(block.children, block_id)
        if nested is not None:
            return nested
    return None


def _upsert_narrative_block(package: SpecPackage, operation: UpsertNarrativeBlock) -> None:
    """Replace a block by id or insert it at a validated tree location."""
    if operation.block.type == "section":
        operation = dataclasses.replace(operation, block=operation.block.model_copy(update={"text": clean_name(operation.block.text)}))
    blocks = _blocks_copy(package)
    existing = _find_block_list(blocks, operation.block.block_id)
    if existing is not None:
        parent, index = existing
        parent[index] = copy.deepcopy(operation.block)
    else:
        target = blocks
        if operation.parent_block_id is not None:
            parent_location = _find_block_list(blocks, operation.parent_block_id)
            if parent_location is None:
                raise KeyError(f"Unknown narrative parent block: {operation.parent_block_id}")
            target = parent_location[0][parent_location[1]].children
        index = operation.index if operation.index is not None else len(target)
        if index < 0 or index > len(target):
            raise ValueError("Narrative insertion index is outside the target block list.")
        target.insert(index, copy.deepcopy(operation.block))
    package.narrative = package.narrative.model_copy(update={"blocks": blocks})


def _delete_narrative_block(package: SpecPackage, block_id: str) -> None:
    """Remove one narrative subtree by stable block id."""
    blocks = _blocks_copy(package)
    location = _find_block_list(blocks, block_id)
    if location is None:
        raise KeyError(f"Unknown narrative block: {block_id}")
    location[0].pop(location[1])
    package.narrative = package.narrative.model_copy(update={"blocks": blocks})


def _reorder_narrative_blocks(package: SpecPackage, operation: ReorderNarrativeBlocks) -> None:
    """Apply an exact sibling permutation at the root or below a parent."""
    blocks = _blocks_copy(package)
    target = blocks
    if operation.parent_block_id is not None:
        location = _find_block_list(blocks, operation.parent_block_id)
        if location is None:
            raise KeyError(f"Unknown narrative parent block: {operation.parent_block_id}")
        target = location[0][location[1]].children
    by_id = {block.block_id: block for block in target}
    if len(by_id) != len(target) or set(operation.block_ids) != set(by_id) or len(operation.block_ids) != len(by_id):
        raise ValueError("Narrative reorder set must contain every target block id exactly once.")
    target[:] = [by_id[block_id] for block_id in operation.block_ids]
    package.narrative = package.narrative.model_copy(update={"blocks": blocks})


def _set_narrative_links(package: SpecPackage, operation: SetNarrativeLinks) -> None:
    """Replace entity links on one narrative block without changing its id."""
    blocks = _blocks_copy(package)
    location = _find_block_list(blocks, operation.block_id)
    if location is None:
        raise KeyError(f"Unknown narrative block: {operation.block_id}")
    parent, index = location
    parent[index] = parent[index].model_copy(update={"entity_refs": list(operation.entity_refs)})
    package.narrative = package.narrative.model_copy(update={"blocks": blocks})


def _remove_asset(package: SpecPackage, asset_id: str) -> None:
    """Remove both source bytes and manifest metadata for one asset."""
    asset = next((item for item in package.manifest.assets if item.asset_id == asset_id), None)
    if asset is None:
        raise KeyError(f"Unknown asset: {asset_id}")
    package.files.pop(asset.path, None)
    package.manifest = package.manifest.model_copy(
        update={"assets": [item for item in package.manifest.assets if item.asset_id != asset_id]}
    )


def _rename_design_boundaries(package, operation):
    from .design_interfaces import read_interface
    replacements = dict(operation.port_renames)
    if not replacements:
        return
    old = {p.name for p in read_interface(package.files, operation.design).ports}
    new = {p["name"] for p in operation.ports}
    if set(replacements) - old or set(replacements.values()) - new or len(set(replacements.values())) != len(replacements):
        raise ValueError("Design port renames must identify existing and distinct replacement ports.")
    root, _ = _design_root(package, operation.design)
    for node in root.xpath(".//*[local-name()='externalPortReference']"):
        node.set("portRef", replacements.get(node.get("portRef"), node.get("portRef")))
    package.add_document("design", _serialize(root))
    keys = {f"boundary:{a}": f"boundary:{b}" for a, b in replacements.items()}
    layout_data = package.files.get(f"annotations/circuit-layout/{operation.design.entity_id}.json")
    if layout_data:
        layout = DesignCircuitLayoutV1.model_validate_json(layout_data)
        routes = copy.deepcopy(layout.net_routes)
        for route in routes.values():
            for vertex in route.get("vertices", []):
                if vertex.get("terminal_id") in keys:
                    vertex["terminal_id"] = keys[vertex["terminal_id"]]
        upsert_design_layout(package, layout.model_copy(update={
            "terminal_placements": {keys.get(k, k): v for k, v in layout.terminal_placements.items()},
            "named_wire_ranges": {keys.get(k, k): v for k, v in layout.named_wire_ranges.items()},
            "label_geometry": {keys.get(k, k): v for k, v in layout.label_geometry.items()}, "net_routes": routes}))
    timing_data = package.files.get(f"annotations/circuit-timing/{operation.design.entity_id}.json")
    if timing_data:
        timing = DesignCircuitTimingV1.model_validate_json(timing_data)
        domains = tuple(d.model_copy(update={"signal": d.signal.model_copy(update={"id": replacements.get(d.signal.id, d.signal.id)})})
                        if d.signal and d.signal.kind == "boundary" else d for d in timing.clock_domains)
        upsert_design_timing(package, timing.model_copy(update={"clock_domains": domains,
            "subject_domain_overrides": {keys.get(k, k): v for k, v in timing.subject_domain_overrides.items()}}))


def _prune_design_boundaries(package, design, removed):
    if not removed:
        return
    keys = {f"boundary:{name}" for name in removed}
    data = package.files.get(f"annotations/circuit-layout/{design.entity_id}.json")
    if data:
        layout = DesignCircuitLayoutV1.model_validate_json(data)
        upsert_design_layout(package, layout.model_copy(update={
            "terminal_placements": {k: v for k, v in layout.terminal_placements.items() if k not in keys},
            "named_wire_ranges": {k: v for k, v in layout.named_wire_ranges.items() if k not in keys},
            "label_geometry": {k: v for k, v in layout.label_geometry.items() if k not in keys}}))
    data = package.files.get(f"annotations/circuit-timing/{design.entity_id}.json")
    if data:
        timing = DesignCircuitTimingV1.model_validate_json(data)
        domains = tuple(d.model_copy(update={"signal": None}) if d.signal and d.signal.kind == "boundary" and d.signal.id in removed else d for d in timing.clock_domains)
        upsert_design_timing(package, timing.model_copy(update={"clock_domains": domains,
            "subject_domain_overrides": {k: v for k, v in timing.subject_domain_overrides.items() if k not in keys}}))


def _instance_parameter_ids(package, instance):
    if not instance.parameter_values:
        return {}
    entry = next((e for e in package.manifest.documents if e.kind == "component" and e.vlnv == instance.component_vlnv), None)
    if entry is None:
        raise ValueError("Instance parameter overrides require a known Component.")
    root = ipxact.parse_xml(package.files[entry.path])
    result = {}
    changed = False
    for parameter in root.xpath("./*[local-name()='parameters']/*[local-name()='parameter']"):
        name = _text(parameter, "name")
        identity = parameter.get("parameterId") or name
        if name in dict(instance.parameter_values) and not parameter.get("parameterId"):
            parameter.set("parameterId", identity)
            changed = True
        result[name] = identity
    if changed:
        package.add_document("component", _serialize(root))
    return result
