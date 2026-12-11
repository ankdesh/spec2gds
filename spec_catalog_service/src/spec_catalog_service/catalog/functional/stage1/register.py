"""Stage 1 Functional Component: Register (Enabled D flip-flop register)."""

from __future__ import annotations

from spec_catalog_service.catalog.components.models import ComponentDef, ParamDef, PortDef
from spec_catalog_service.catalog.functional.functional_spec import FunctionalComponentSpec
from spec_catalog_service.catalog.functional.uarch_spec import UArchImplementationSpec
from spec_catalog_service.catalog.schemas import TimingInfo

CONTRACT_DOC = "docs/spec-catalog/contracts/functional-components.md#register"
SHARED_NARRATIVE = """## Purpose
Capture a W-bit input on a rising clock edge when enable is high, hold the output when enable is low, and clear to zero on reset.

## Port Directions and Widths
- `clk_i` (in, 1-bit scalar): Rising-edge clock.
- `rst_ni` (in, 1-bit scalar): Active-low asynchronous reset.
- `en_i` (in, 1-bit scalar): Capture enable.
- `d_i` (in, `W-1:0`): Input data word.
- `q_o` (out, `W-1:0`): Registered output word.

## Parameter Defaults and Legal Values
- `W` (`int unsigned`, default `32`, legal `[1..64]`): Register width in bits.

## Numeric and State Behavior
Holds one W-bit register `q_o`. On rising `clk_i` when `rst_ni=1`: if `en_i=1`, captures `d_i`; if `en_i=0`, preserves the existing `q_o` regardless of changes on `d_i`.

## Clock and Reset
Updates on `posedge clk_i` with asynchronous active-low `rst_ni`. Reset clears `q_o` to zero and takes precedence over `en_i`.

## Latency and Throughput
1 clock cycle latency from accepted input (`en_i=1`) to `q_o`; throughput 1 update per clock edge.

## Error Cases
Invalid `W` outside `[1..64]` is rejected before RTL execution.

## Worked Example
Drive `d_i=0x5A, en_i=1` before a rising edge -> `q_o` becomes `0x5A`. Next, set `en_i=0` and change `d_i=0xA5` across rising edges -> `q_o` holds `0x5A`.

## Boundary Case
Asserting `rst_ni=0` while `en_i=1` and `d_i != 0` clears `q_o` to zero."""


def _validate_register(params: dict[str, int]) -> list[str]:
    errors: list[str] = []
    w = params.get("W", 0)
    if isinstance(w, bool) or not isinstance(w, int) or not (1 <= w <= 64):
        errors.append(f"W={w!r} out of range [1..64]")
    return errors


def _directed_register(params: dict[str, int]) -> list[dict[str, int]]:
    w = params.get("W", 32)
    mask = (1 << w) - 1
    val_a = 0x5A5A5A5A5A5A5A5A & mask or (1 & mask)
    val_b = (~val_a) & mask
    return [
        {"rst_ni": 1, "en_i": 1, "d_i": val_a},
        {"rst_ni": 1, "en_i": 0, "d_i": val_b},
        {"rst_ni": 1, "en_i": 0, "d_i": mask},
        {"rst_ni": 1, "en_i": 1, "d_i": val_b},
        {"rst_ni": 0, "en_i": 1, "d_i": val_a},
        {"rst_ni": 1, "en_i": 0, "d_i": val_a},
        {"rst_ni": 1, "en_i": 1, "d_i": val_a},
    ]


class RegisterRef:
    """Independent reference model for Register."""

    def __init__(self, params: dict[str, int]) -> None:
        self.w = params.get("W", 32)
        self.mask = (1 << self.w) - 1
        self.q = 0

    def reset(self) -> None:
        self.q = 0

    def step(self, inputs: dict[str, int]) -> dict[str, int]:
        rst_ni = inputs.get("rst_ni", 1) & 1
        if not rst_ni:
            self.q = 0
            return {"q_o": 0}
        en = inputs.get("en_i", 0) & 1
        d = inputs.get("d_i", 0) & self.mask
        if en:
            self.q = d
        return {"q_o": self.q}


REGISTER_NOTES = (
    "Standard D flip-flop register with synchronous capture enable and asynchronous active-low reset."
)

REGISTER_DFF_DEF = ComponentDef(
    id="register_dff",
    category="sequential",
    version="1.0.0",
    summary="W-bit enabled D flip-flop register with asynchronous active-low reset",
    tags=["dff", "enable", "register", "sequential"],
    contract_anchor="register",
    contract_doc=CONTRACT_DOC,
    phase=1,
    parameters=[
        ParamDef("W", "int unsigned", "32", "Register width in bits", min_value=1, max_value=64),
    ],
    ports=[
        PortDef("clk_i", "in", None, "Rising-edge clock"),
        PortDef("rst_ni", "in", None, "Asynchronous active-low reset"),
        PortDef("en_i", "in", None, "Capture enable"),
        PortDef("d_i", "in", "W-1:0", "Input data word"),
        PortDef("q_o", "out", "W-1:0", "Registered output word"),
    ],
    presets={
        "default": {"W": "32"},
        "p1": {"W": "1"},
        "p2": {"W": "7"},
        "p3": {"W": "64"},
    },
    timing=TimingInfo(latency="1", throughput="1", reset="async active-low"),
    limitations=[
        "Reset clears q_o asynchronously to zero and takes precedence over en_i.",
    ],
    is_stateful=True,
    protocol="clocked",
    functional_component_id="register",
    functional_component_name="Register",
    contract_version="1.0.0",
    implementation_id="register_dff",
    implementation_name="Enabled D flip-flop register",
    implementation_notes=REGISTER_NOTES,
    shared_narrative=SHARED_NARRATIVE,
    validate_params=_validate_register,
    create_reference=lambda params: RegisterRef(params),
    directed_vectors=_directed_register,
    systemverilog="""always_ff @(posedge clk_i or negedge rst_ni) begin
    if (!rst_ni) begin
        q_o <= '0;
    end else if (en_i) begin
        q_o <= d_i;
    end
end
""",
)

REGISTER_FC = FunctionalComponentSpec(
    id="register",
    name="Register",
    category="sequential",
    summary="Capture a W-bit input when enabled, hold when disabled, and clear on reset",
    contract_version="1.0.0",
    protocol="clocked",
    timing=TimingInfo(latency="1", throughput="1", reset="async active-low"),
    narrative=SHARED_NARRATIVE,
    implementations=(
        UArchImplementationSpec(
            id="register_dff",
            name="Enabled D flip-flop register",
            notes=REGISTER_NOTES,
            component_def=REGISTER_DFF_DEF,
            is_default=True,
        ),
    ),
)
