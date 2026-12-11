"""Second-level uArch Implementation specification linking a Functional Component to a Release."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from spec_catalog_service.catalog.components.models import ComponentDef


@dataclass(frozen=True)
class UArchImplementationSpec:
    """Describes one uArch Implementation belonging to a Functional Component."""

    id: str
    name: str
    notes: str
    component_def: ComponentDef
    is_default: bool = False
