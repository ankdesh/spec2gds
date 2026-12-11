"""Top-level Functional Component specification sharing Narrative and contract."""

from __future__ import annotations

from dataclasses import dataclass

from spec_catalog_service.catalog.functional.uarch_spec import UArchImplementationSpec
from spec_catalog_service.catalog.hierarchy_manifest import (
    ContractParameter,
    ContractPort,
    ContractSpec,
)
from spec_catalog_service.catalog.schemas import TimingInfo


@dataclass(frozen=True)
class FunctionalComponentSpec:
    """Defines a Functional Component, its shared Narrative, contract, and implementations."""

    id: str
    name: str
    category: str
    summary: str
    contract_version: str
    protocol: str
    timing: TimingInfo
    narrative: str
    implementations: tuple[UArchImplementationSpec, ...]

    @property
    def default_implementation(self) -> UArchImplementationSpec:
        """Return the single pinned default uArch Implementation."""
        defaults = [impl for impl in self.implementations if impl.is_default]
        if len(defaults) != 1:
            raise ValueError(
                f"Functional Component {self.id} must have exactly 1 default implementation, found {len(defaults)}"
            )
        return defaults[0]

    def build_contract(self) -> ContractSpec:
        """Derive the normative structured ContractSpec from the default implementation."""
        default_def = self.default_implementation.component_def
        params = [
            ContractParameter(
                name=p.name,
                rtl_type=p.rtl_type,
                default_value=p.default_value,
                min_value=p.min_value,
                max_value=p.max_value,
                constraint=f"[{p.min_value}..{p.max_value}]"
                if p.min_value is not None and p.max_value is not None
                else None,
                description=p.description,
            )
            for p in default_def.parameters
        ]
        ports = [
            ContractPort(
                name=p.name,
                direction=p.direction,  # type: ignore[arg-type]
                width_expr=p.range_expr,
                description=p.description or "",
            )
            for p in default_def.ports
        ]
        return ContractSpec(
            protocol=self.protocol,
            timing=self.timing,
            parameters=params,
            ports=ports,
        )
