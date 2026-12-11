"""Stage 1 Functional Components (10 Functional Components, 12 Releases)."""

from __future__ import annotations

from spec_catalog_service.catalog.components.models import ComponentDef
from spec_catalog_service.catalog.functional.functional_spec import FunctionalComponentSpec
from spec_catalog_service.catalog.functional.stage1.add_sub import ADD_SUB_FC
from spec_catalog_service.catalog.functional.stage1.arbiter import ARBITER_FC
from spec_catalog_service.catalog.functional.stage1.compare import COMPARE_FC
from spec_catalog_service.catalog.functional.stage1.divide import DIVIDE_FC
from spec_catalog_service.catalog.functional.stage1.fifo import FIFO_FC
from spec_catalog_service.catalog.functional.stage1.multiplexer import MULTIPLEXER_FC
from spec_catalog_service.catalog.functional.stage1.multiply import MULTIPLY_FC
from spec_catalog_service.catalog.functional.stage1.register import REGISTER_FC
from spec_catalog_service.catalog.functional.stage1.shift import SHIFT_FC
from spec_catalog_service.catalog.functional.stage1.single_port_ram import SINGLE_PORT_RAM_FC

STAGE1_FUNCTIONAL_COMPONENTS: tuple[FunctionalComponentSpec, ...] = (
    ADD_SUB_FC,
    MULTIPLY_FC,
    DIVIDE_FC,
    SHIFT_FC,
    COMPARE_FC,
    MULTIPLEXER_FC,
    REGISTER_FC,
    ARBITER_FC,
    FIFO_FC,
    SINGLE_PORT_RAM_FC,
)

STAGE1_RELEASES: tuple[ComponentDef, ...] = tuple(
    impl.component_def
    for fc in STAGE1_FUNCTIONAL_COMPONENTS
    for impl in fc.implementations
)

STAGE1_RELEASES_BY_ID: dict[str, ComponentDef] = {
    comp.id: comp for comp in STAGE1_RELEASES
}
