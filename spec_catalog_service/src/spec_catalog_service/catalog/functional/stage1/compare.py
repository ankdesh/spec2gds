"""Stage 1 Functional Component: Compare (Combinational comparator)."""

from __future__ import annotations

from spec_catalog_service.catalog.components.models import ComponentDef, ParamDef, PortDef
from spec_catalog_service.catalog.functional.functional_spec import FunctionalComponentSpec
from spec_catalog_service.catalog.functional.uarch_spec import UArchImplementationSpec
from spec_catalog_service.catalog.schemas import TimingInfo

CONTRACT_DOC = "docs/spec-catalog/contracts/functional-components.md#compare"
SHARED_NARRATIVE = """## Purpose
Compare two W-bit operands according to `SIGNED` and assert exactly one of less-than, equal, or greater-than.

## Port Directions and Widths
- `a_i` (in, `W-1:0`): First operand.
- `b_i` (in, `W-1:0`): Second operand.
- `lt_o` (out, 1-bit scalar): High iff `a_i < b_i`.
- `eq_o` (out, 1-bit scalar): High iff `a_i == b_i`.
- `gt_o` (out, 1-bit scalar): High iff `a_i > b_i`.

## Parameter Defaults and Legal Values
- `W` (`int unsigned`, default `32`, legal `[1..64]`): Operand width in bits.
- `SIGNED` (`int unsigned`, default `0`, legal `[0..1]`): `0` for unsigned comparison, `1` for signed two's-complement comparison.

## Numeric and State Behavior
Purely combinational comparison. Exactly one of `{lt_o, eq_o, gt_o}` is high for every input pair.

## Clock and Reset
None. Combinational operation with no internal state or reset.

## Latency and Throughput
0 clock cycles latency; combinational evaluation every cycle (throughput 1).

## Error Cases
Invalid `W` outside `[1..64]` or `SIGNED` outside `{0, 1}` is rejected before RTL execution.

## Worked Example
At `W=4` comparing `4'b1111` against `4'b0001`: `SIGNED=1` (`-1 < +1`) asserts `lt_o=1`; `SIGNED=0` (`15 > 1`) asserts `gt_o=1`.

## Boundary Case
Equality (`a_i == b_i`) and signed extremes (`-2**(W-1)` vs `2**(W-1)-1`, and `W=1, SIGNED=1` comparing `-1` (`1'b1`) vs `0` (`1'b0`))."""


def _validate_compare(params: dict[str, int]) -> list[str]:
    errors: list[str] = []
    w = params.get("W", 0)
    signed_val = params.get("SIGNED", 0)
    if isinstance(w, bool) or not isinstance(w, int) or not (1 <= w <= 64):
        errors.append(f"W={w!r} out of range [1..64]")
    if not isinstance(signed_val, int) or signed_val not in (0, 1):
        errors.append(f"SIGNED={signed_val!r} must be 0 or 1")
    return errors


def _directed_compare(params: dict[str, int]) -> list[dict[str, int]]:
    w = params.get("W", 32)
    mask = (1 << w) - 1
    half = 1 << (w - 1)
    max_pos = half - 1
    vectors = [
        {"a_i": 0, "b_i": 0},
        {"a_i": mask, "b_i": mask},
        {"a_i": half, "b_i": max_pos},
        {"a_i": max_pos, "b_i": half},
        {"a_i": mask, "b_i": 1},
        {"a_i": 1, "b_i": mask},
    ]
    if w == 4:
        for a in range(16):
            for b in range(16):
                vectors.append({"a_i": a, "b_i": b})
    return vectors


class CompareRef:
    """Independent reference model for Compare."""

    def __init__(self, params: dict[str, int]) -> None:
        self.w = params.get("W", 32)
        self.signed = params.get("SIGNED", 0)
        self.mask = (1 << self.w) - 1
        self.sign_bit = 1 << (self.w - 1)

    def _to_signed(self, value: int) -> int:
        value &= self.mask
        if value & self.sign_bit:
            return value - (1 << self.w)
        return value

    def eval(self, inputs: dict[str, int]) -> dict[str, int]:
        a = inputs.get("a_i", 0) & self.mask
        b = inputs.get("b_i", 0) & self.mask
        va = self._to_signed(a) if self.signed else a
        vb = self._to_signed(b) if self.signed else b
        return {
            "lt_o": int(va < vb),
            "eq_o": int(va == vb),
            "gt_o": int(va > vb),
        }


COMPARE_NOTES = (
    "Combinational magnitude and signed two's-complement comparator asserting one-hot lt_o, eq_o, or gt_o."
)

COMPARE_COMB_DEF = ComponentDef(
    id="compare_comb",
    category="arithmetic",
    version="1.0.0",
    summary="Combinational W-bit signed/unsigned comparator with mutually exclusive lt/eq/gt",
    tags=["arithmetic", "combinational", "compare"],
    contract_anchor="compare",
    contract_doc=CONTRACT_DOC,
    phase=1,
    parameters=[
        ParamDef("W", "int unsigned", "32", "Operand width in bits", min_value=1, max_value=64),
        ParamDef("SIGNED", "int unsigned", "0", "0 for unsigned, 1 for signed two's complement", min_value=0, max_value=1),
    ],
    ports=[
        PortDef("a_i", "in", "W-1:0", "First operand"),
        PortDef("b_i", "in", "W-1:0", "Second operand"),
        PortDef("lt_o", "out", None, "Less-than indicator (a_i < b_i)"),
        PortDef("eq_o", "out", None, "Equality indicator (a_i == b_i)"),
        PortDef("gt_o", "out", None, "Greater-than indicator (a_i > b_i)"),
    ],
    presets={
        "default": {"W": "32", "SIGNED": "0"},
        "p1": {"W": "1", "SIGNED": "1"},
        "p2": {"W": "4", "SIGNED": "0"},
        "p3": {"W": "4", "SIGNED": "1"},
        "p4": {"W": "64", "SIGNED": "1"},
    },
    timing=TimingInfo(latency="0", throughput="1", reset="none"),
    limitations=[
        "Combinational only; outputs are mutually exclusive and exhaustive (one-hot).",
    ],
    is_stateful=False,
    protocol="combinational",
    functional_component_id="compare",
    functional_component_name="Compare",
    contract_version="1.0.0",
    implementation_id="compare_comb",
    implementation_name="Combinational comparator",
    implementation_notes=COMPARE_NOTES,
    shared_narrative=SHARED_NARRATIVE,
    validate_params=_validate_compare,
    create_reference=lambda params: CompareRef(params),
    directed_vectors=_directed_compare,
    systemverilog="""always_comb begin
    if (SIGNED != 0) begin
        lt_o = ($signed(a_i) < $signed(b_i));
        eq_o = (a_i == b_i);
        gt_o = ($signed(a_i) > $signed(b_i));
    end else begin
        lt_o = (a_i < b_i);
        eq_o = (a_i == b_i);
        gt_o = (a_i > b_i);
    end
end
""",
)

COMPARE_FC = FunctionalComponentSpec(
    id="compare",
    name="Compare",
    category="arithmetic",
    summary="Compare two W-bit operands and assert exactly one of less, equal, and greater",
    contract_version="1.0.0",
    protocol="combinational",
    timing=TimingInfo(latency="0", throughput="1", reset="none"),
    narrative=SHARED_NARRATIVE,
    implementations=(
        UArchImplementationSpec(
            id="compare_comb",
            name="Combinational comparator",
            notes=COMPARE_NOTES,
            component_def=COMPARE_COMB_DEF,
            is_default=True,
        ),
    ),
)
