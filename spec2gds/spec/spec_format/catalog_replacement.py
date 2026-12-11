"""Verified uArch Implementation replacement for catalog-imported instances."""

from __future__ import annotations

import re
import typing
from urllib.parse import quote

from spec2gds.spec.spec_format.catalog_import import (
    CatalogClient,
    CatalogImportRequest,
    origin_hardware_unchanged,
    origins,
    prepare_import,
)
from spec2gds.spec.spec_format.ir import SpecRevision
from spec2gds.spec.spec_format.models import EntityRef, StrictModel
from spec2gds.spec.spec_format.naming import entity_name
from spec2gds.spec.spec_format.transactions import (
    EditResult,
    ImportCatalogPackage,
    ReplaceInstanceComponent,
    SpecEditTransaction,
)

INT_LITERAL_RE = re.compile(r"^-?\d+$")


class CatalogReplacementRequest(StrictModel):
    """Request payload to preview or commit an instance uArch Implementation swap."""

    design: EntityRef
    instance_name: str
    functional_component_id: str
    contract_version: str
    target_implementation_id: str
    target_component_key: str
    target_version: str
    target_package_sha256: str
    expected_source_revision_hash: str


def fetch_replacement_target(
    catalog: CatalogClient, request: CatalogReplacementRequest
) -> tuple[dict[str, typing.Any], dict[str, typing.Any], CatalogImportRequest, SpecRevision, dict[str, typing.Any]]:
    """Fetch Functional Component contract and pinned release outside document locks."""
    fc = catalog.get(f"/functional-components/{quote(request.functional_component_id, safe='')}")
    if fc.get("id") != request.functional_component_id:
        raise ValueError("Functional Component metadata mismatch from catalog.")
    if fc.get("contract_version") != request.contract_version:
        raise ValueError(
            f"Contract version mismatch: catalog={fc.get('contract_version')!r}, requested={request.contract_version!r}."
        )

    impl = next(
        (item for item in fc.get("implementations", []) if item.get("id") == request.target_implementation_id),
        None,
    )
    if impl is None:
        raise ValueError(
            f"uArch Implementation {request.target_implementation_id!r} not found under {request.functional_component_id!r}."
        )
    pin = impl.get("release", {})
    if (
        pin.get("key") != request.target_component_key
        or pin.get("version") != request.target_version
        or pin.get("package_sha256") != request.target_package_sha256
    ):
        raise ValueError("Requested target release pin does not match catalog implementation record.")

    import_request = CatalogImportRequest(
        component_key=request.target_component_key,
        version=request.target_version,
        package_sha256=request.target_package_sha256,
        expected_source_revision_hash=request.expected_source_revision_hash,
        functional_component_id=request.functional_component_id,
        contract_version=request.contract_version,
        implementation_id=request.target_implementation_id,
        selected_via_default=bool(impl.get("is_default", False)),
    )
    source, details = catalog.release(import_request)
    return fc, impl, import_request, source, details


def _validate_instance_parameters(
    instance_params: tuple[tuple[str, str], ...],
    target_parameters: tuple[typing.Any, ...],
    contract_parameters: list[dict[str, typing.Any]],
) -> None:
    """Validate existing instance parameter overrides against target parameter constraints."""
    target_by_name = {param.name: param for param in target_parameters}
    contract_by_name = {param["name"]: param for param in contract_parameters}
    for param_name, param_value in instance_params:
        if param_name not in target_by_name:
            raise ValueError(f"Target Component does not declare instance parameter {param_name!r}.")
        c_param = contract_by_name.get(param_name)
        if c_param is None:
            continue
        rtl_type = str(c_param.get("rtl_type", ""))
        min_val = c_param.get("min_value")
        max_val = c_param.get("max_value")
        if "int" in rtl_type or min_val is not None or max_val is not None:
            if not INT_LITERAL_RE.fullmatch(param_value):
                raise ValueError(
                    f"Instance parameter {param_name}={param_value!r} is not a valid base-10 integer for target Component."
                )
            numeric = int(param_value)
            if min_val is not None and numeric < int(min_val):
                raise ValueError(
                    f"Instance parameter {param_name}={numeric} is below target minimum {min_val}."
                )
            if max_val is not None and numeric > int(max_val):
                raise ValueError(
                    f"Instance parameter {param_name}={numeric} exceeds target maximum {max_val}."
                )


def _validate_contract_compatibility(
    current_component: typing.Any,
    current_origin: dict[str, typing.Any],
    target_comp: typing.Any,
    target_meta: dict[str, typing.Any],
    fc: dict[str, typing.Any],
) -> None:
    """Check ports, parameters, timing, and protocol match across origin, target, and FC contract."""
    actual_ports = [(p.name, p.direction, p.width, p.style) for p in current_component.ports]
    target_ports = [(p.name, p.direction, p.width, p.style) for p in target_comp.ports]
    if actual_ports != target_ports:
        raise ValueError("Target uArch Implementation ports do not match current Component ports.")

    actual_params = [(p.name, p.rtl_type, p.value) for p in current_component.parameters]
    target_params = [(p.name, p.rtl_type, p.value) for p in target_comp.parameters]
    if actual_params != target_params:
        raise ValueError("Target uArch Implementation parameters do not match current Component parameters.")

    contract = fc.get("contract", {})
    if target_meta.get("timing") != contract.get("timing"):
        raise ValueError("Target uArch Implementation timing does not match Functional Component contract.")
    if (target_meta.get("protocol") or "") != (contract.get("protocol") or ""):
        raise ValueError("Target uArch Implementation protocol does not match Functional Component contract.")

    origin_meta = current_origin.get("metadata") or {}
    if origin_meta.get("timing") is not None and origin_meta.get("timing") != contract.get("timing"):
        raise ValueError("Current Component timing metadata does not match Functional Component contract.")
    if origin_meta.get("protocol") is not None and origin_meta.get("protocol") != contract.get("protocol"):
        raise ValueError("Current Component protocol metadata does not match Functional Component contract.")


def evaluate_replacement(
    revision: SpecRevision,
    target: tuple[dict[str, typing.Any], dict[str, typing.Any], CatalogImportRequest, SpecRevision, dict[str, typing.Any]],
    request: CatalogReplacementRequest,
) -> tuple[dict[str, typing.Any], EditResult]:
    """Validate all Stage 3 replacement rules and dry-run the atomic SpecEditTransaction."""
    if request.expected_source_revision_hash != revision.source_revision_hash:
        raise ValueError(
            f"Stale source revision: expected {revision.source_revision_hash}, got {request.expected_source_revision_hash}."
        )

    fc, impl, import_request, source, details = target
    design = revision.resolve(request.design)
    instance = next((inst for inst in design.instances if inst.name == request.instance_name), None)
    if instance is None:
        raise KeyError(f"Design {entity_name(design)} has no instance named {request.instance_name}.")

    current_component = next((c for c in revision.components if c.vlnv == instance.component_vlnv), None)
    if current_component is None:
        raise ValueError(f"Component {instance.component_vlnv} referenced by {instance.name} is not defined in Spec.")

    current_origin = next(
        (
            record
            for record in origins(revision)
            if record.get("root", {}).get("entity_id") == current_component.ref.entity_id
        ),
        None,
    )
    if current_origin is None:
        raise ValueError(f"Component {entity_name(current_component)} was not imported from the Spec Catalog.")
    if current_origin.get("functional_component_id") != request.functional_component_id:
        raise ValueError(
            f"Component {entity_name(current_component)} belongs to Functional Component "
            f"{current_origin.get('functional_component_id')!r}, not {request.functional_component_id!r}."
        )
    if current_origin.get("contract_version") != request.contract_version:
        raise ValueError(
            f"Contract version mismatch: local={current_origin.get('contract_version')!r}, "
            f"target={request.contract_version!r}."
        )
    if not origin_hardware_unchanged(revision, current_origin):
        raise ValueError(
            f"Local Component {entity_name(current_component)} hardware was edited after catalog import; "
            "automatic uArch replacement is blocked to preserve local edits."
        )

    source_meta = details.get("metadata") or {}
    source_root = EntityRef.model_validate(source_meta["root"])
    target_comp = source.resolve(source_root)
    if current_origin.get("implementation_id") == request.target_implementation_id and current_component.vlnv == target_comp.vlnv:
        raise ValueError(
            f"Instance {instance.name} already uses implementation {impl.get('name') or request.target_implementation_id}."
        )

    _validate_contract_compatibility(current_component, current_origin, target_comp, source_meta, fc)
    _validate_instance_parameters(
        instance.parameter_values,
        target_comp.parameters,
        fc.get("contract", {}).get("parameters", []),
    )

    import_preview, _ = prepare_import(revision, source, details, import_request)
    if import_preview["reused"]:
        reused_root = EntityRef.model_validate(import_preview["root"])
        target_vlnv = revision.resolve(reused_root).vlnv
        operations: tuple[typing.Any, ...] = (
            ReplaceInstanceComponent(request.design, request.instance_name, target_vlnv),
        )
    else:
        if import_preview["conflicts"]:
            conflict_ids = ", ".join(str(item.get("id", "unknown")) for item in import_preview["conflicts"])
            raise ValueError(
                f"Cannot import target uArch implementation cleanly due to naming conflicts: {conflict_ids}."
            )
        target_vlnv = target_comp.vlnv
        operations = (
            ImportCatalogPackage(source, details, import_request),
            ReplaceInstanceComponent(request.design, request.instance_name, target_vlnv),
        )

    edit_result = SpecEditTransaction(
        request.expected_source_revision_hash, operations, "authoring"
    ).apply(revision)
    if not edit_result.succeeded:
        raise ValueError("; ".join(edit_result.diagnostics))

    preview = {
        "design": request.design.model_dump(mode="json"),
        "instance_name": request.instance_name,
        "functional_component_id": request.functional_component_id,
        "functional_component_name": fc.get("name", request.functional_component_id),
        "contract_version": request.contract_version,
        "from_implementation_id": current_origin.get("implementation_id"),
        "from_component_vlnv": current_component.vlnv,
        "target_implementation_id": request.target_implementation_id,
        "target_implementation_name": impl.get("name", request.target_implementation_id),
        "target_component_vlnv": target_vlnv,
        "import_required": not bool(import_preview["reused"]),
        "reused": bool(import_preview["reused"]),
        "preserved_parameter_values": {key: val for key, val in instance.parameter_values},
        "preserved_connections_count": sum(
            1
            for conn in design.connections
            if any(
                endpoint.instance_name == instance.name
                for endpoint in (*conn.port_endpoints, *conn.interface_endpoints)
            )
        ),
        "checks": [
            "same_functional_component",
            "same_contract_version",
            "origin_hardware_unchanged",
            "interface_contract_compatible",
            "instance_parameters_valid",
            "design_connections_valid",
        ],
    }
    return preview, edit_result
