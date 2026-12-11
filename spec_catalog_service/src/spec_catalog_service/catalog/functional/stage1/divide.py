"""Stage 1 Functional Component: Divide (Combinational restoring divider)."""

from __future__ import annotations

from spec_catalog_service.catalog.components.models import ComponentDef, ParamDef, PortDef
from spec_catalog_service.catalog.functional.functional_spec import FunctionalComponentSpec
from spec_catalog_service.catalog.functional.uarch_spec import UArchImplementationSpec
from spec_catalog_service.catalog.schemas import TimingInfo

CONTRACT_DOC = "docs/spec-catalog/contracts/functional-components.md#divide"
SHARED_NARRATIVE = """## Purpose
Divide a W-bit dividend by a W-bit divisor combinationally, returning a W-bit quotient, a W-bit remainder, and separate flags for divide-by-zero and signed overflow.

## Port Directions and Widths
- `dividend_i` (in, `W-1:0`): W-bit dividend.
- `divisor_i` (in, `W-1:0`): W-bit divisor.
- `quotient_o` (out, `W-1:0`): W-bit integer quotient truncated toward zero.
- `remainder_o` (out, `W-1:0`): W-bit integer remainder with the dividend's sign.
- `div_zero_o` (out, 1-bit scalar): Asserted when `divisor_i == 0`.
- `overflow_o` (out, 1-bit scalar): Asserted when `SIGNED=1`, `dividend_i == -2**(W-1)`, and `divisor_i == -1`.

## Parameter Defaults and Legal Values
- `W` (`int unsigned`, default `16`, legal `[2..32]`): Operand and result bit width.
- `SIGNED` (`int unsigned`, default `0`, legal `[0..1]`): `0` for unsigned division, `1` for signed two's-complement division.

## Numeric and State Behavior
Purely combinational restoring integer division. Signed division truncates the quotient toward zero and assigns the remainder the same sign as `dividend_i`, preserving `quotient_o * divisor_i + remainder_o == dividend_i` for all non-exceptional inputs.

## Clock and Reset
None. Combinational operation with no internal state or reset.

## Latency and Throughput
0 clock cycles latency; combinational evaluation every cycle (throughput 1).

## Error Cases
Divide-by-zero sets `div_zero_o=1`, `overflow_o=0`, `quotient_o=0`, `remainder_o=dividend_i`. Signed minimum divided by `-1` sets `overflow_o=1`, `div_zero_o=0`, `quotient_o=-2**(W-1)`, `remainder_o=0`. Invalid `W` outside `[2..32]` or `SIGNED` outside `{0, 1}` is rejected before RTL execution.

## Worked Example
In signed mode (`SIGNED=1`), `-7 / 3` returns `quotient_o=-2`, `remainder_o=-1`, `div_zero_o=0`, `overflow_o=0` (at `W=4`, `quotient_o=4'b1110`, `remainder_o=4'b1111`).

## Boundary Case
Divide-by-zero (`x / 0 -> q=0, r=x, div_zero_o=1`) and signed minimum divided by `-1` (`-8 / -1 -> q=-8, r=0, overflow_o=1` at `W=4`)."""


def _validate_divide(params: dict[str, int]) -> list[str]:
    errors: list[str] = []
    w = params.get("W", 0)
    signed_val = params.get("SIGNED", 0)
    if isinstance(w, bool) or not isinstance(w, int) or not (2 <= w <= 32):
        errors.append(f"W={w!r} out of range [2..32]")
    if not isinstance(signed_val, int) or signed_val not in (0, 1):
        errors.append(f"SIGNED={signed_val!r} must be 0 or 1")
    return errors


def _directed_divide(params: dict[str, int]) -> list[dict[str, int]]:
    w = params.get("W", 16)
    mask = (1 << w) - 1
    half = 1 << (w - 1)
    max_pos = half - 1
    vectors = [
        {"dividend_i": 0, "divisor_i": 0},
        {"dividend_i": max_pos, "divisor_i": 0},
        {"dividend_i": half, "divisor_i": 0},
        {"dividend_i": half, "divisor_i": mask},
        {"dividend_i": half, "divisor_i": half},
        {"dividend_i": half, "divisor_i": 1},
        {"dividend_i": mask, "divisor_i": mask},
        {"dividend_i": (-7) & mask, "divisor_i": 3},
        {"dividend_i": 7 & mask, "divisor_i": (-3) & mask},
        {"dividend_i": (-7) & mask, "divisor_i": (-3) & mask},
    ]
    if w <= 4:
        limit = 1 << w
        for num in range(limit):
            for den in range(limit):
                vectors.append({"dividend_i": num, "divisor_i": den})
    return vectors


class DivideRef:
    """Independent reference model for combinational Divide."""

    def __init__(self, params: dict[str, int]) -> None:
        self.w = params.get("W", 16)
        self.signed = params.get("SIGNED", 0)
        self.mask = (1 << self.w) - 1
        self.sign_bit = 1 << (self.w - 1)

    def _to_signed(self, value: int) -> int:
        value &= self.mask
        if value & self.sign_bit:
            return value - (1 << self.w)
        return value

    def eval(self, inputs: dict[str, int]) -> dict[str, int]:
        num_raw = inputs.get("dividend_i", 0) & self.mask
        den_raw = inputs.get("divisor_i", 0) & self.mask

        if den_raw == 0:
            return {
                "quotient_o": 0,
                "remainder_o": num_raw,
                "div_zero_o": 1,
                "overflow_o": 0,
            }

        if self.signed:
            num = self._to_signed(num_raw)
            den = self._to_signed(den_raw)
            min_signed = -(1 << (self.w - 1))
            if num == min_signed and den == -1:
                return {
                    "quotient_o": min_signed & self.mask,
                    "remainder_o": 0,
                    "div_zero_o": 0,
                    "overflow_o": 1,
                }
            # Truncate quotient toward zero, remainder has dividend's sign
            q_abs = abs(num) // abs(den)
            q = -q_abs if (num < 0) ^ (den < 0) else q_abs
            r = num - q * den
            return {
                "quotient_o": q & self.mask,
                "remainder_o": r & self.mask,
                "div_zero_o": 0,
                "overflow_o": 0,
            }

        return {
            "quotient_o": (num_raw // den_raw) & self.mask,
            "remainder_o": (num_raw % den_raw) & self.mask,
            "div_zero_o": 0,
            "overflow_o": 0,
        }


DIVIDE_NOTES = (
    "Combinational restoring divider computing unsigned magnitude division with explicit "
    "sign restoration and dedicated divide-by-zero and signed-overflow exception guards."
)

DIVIDE_COMB_DEF = ComponentDef(
    id="divide_comb",
    category="arithmetic",
    version="1.0.0",
    summary="Combinational W-bit restoring integer divider with zero and overflow flags",
    tags=["arithmetic", "combinational", "divide", "restoring"],
    contract_anchor="divide",
    contract_doc=CONTRACT_DOC,
    phase=1,
    parameters=[
        ParamDef("W", "int unsigned", "16", "Dividend and divisor width in bits", min_value=2, max_value=32),
        ParamDef("SIGNED", "int unsigned", "0", "0 for unsigned, 1 for signed two's complement", min_value=0, max_value=1),
    ],
    ports=[
        PortDef("dividend_i", "in", "W-1:0", "Dividend input"),
        PortDef("divisor_i", "in", "W-1:0", "Divisor input"),
        PortDef("quotient_o", "out", "W-1:0", "Quotient output (truncated toward zero)"),
        PortDef("remainder_o", "out", "W-1:0", "Remainder output (dividend sign)"),
        PortDef("div_zero_o", "out", None, "Divide-by-zero flag"),
        PortDef("overflow_o", "out", None, "Signed min / -1 overflow flag"),
    ],
    presets={
        "default": {"W": "16", "SIGNED": "0"},
        "p1": {"W": "2", "SIGNED": "1"},
        "p2": {"W": "4", "SIGNED": "1"},
        "p3": {"W": "32", "SIGNED": "1"},
    },
    timing=TimingInfo(latency="0", throughput="1", reset="none"),
    limitations=[
        "Combinational restoring loop scales in combinational logic depth with W.",
        "Divide-by-zero yields quotient=0, remainder=dividend_i, div_zero_o=1.",
        "Signed minimum / -1 yields quotient=signed minimum, remainder=0, overflow_o=1.",
    ],
    is_stateful=False,
    protocol="combinational",
    functional_component_id="divide",
    functional_component_name="Divide",
    contract_version="1.0.0",
    implementation_id="divide_comb",
    implementation_name="Combinational restoring divider",
    implementation_notes=DIVIDE_NOTES,
    shared_narrative=SHARED_NARRATIVE,
    validate_params=_validate_divide,
    create_reference=lambda params: DivideRef(params),
    directed_vectors=_directed_divide,
    systemverilog="""logic [W-1:0] min_signed;
logic [W-1:0] all_ones;
logic num_neg;
logic den_neg;
logic quot_neg;
logic [W-1:0] abs_num;
logic [W-1:0] abs_den;
logic [W-1:0] rem_work;
logic [W-1:0] quot_work;
logic [W:0] shifted;

assign min_signed = {1'b1, {(W-1){1'b0}}};
assign all_ones   = {W{1'b1}};

always_comb begin
    quotient_o  = '0;
    remainder_o = '0;
    div_zero_o  = 1'b0;
    overflow_o  = 1'b0;

    num_neg   = (SIGNED != 0) && dividend_i[W-1];
    den_neg   = (SIGNED != 0) && divisor_i[W-1];
    quot_neg  = num_neg ^ den_neg;
    abs_num   = num_neg ? (~dividend_i + {{(W-1){1'b0}}, 1'b1}) : dividend_i;
    abs_den   = den_neg ? (~divisor_i + {{(W-1){1'b0}}, 1'b1}) : divisor_i;
    rem_work  = '0;
    quot_work = '0;
    shifted   = '0;

    if (divisor_i == '0) begin
        div_zero_o  = 1'b1;
        quotient_o  = '0;
        remainder_o = dividend_i;
    end else if ((SIGNED != 0) && (dividend_i == min_signed) && (divisor_i == all_ones)) begin
        overflow_o  = 1'b1;
        quotient_o  = min_signed;
        remainder_o = '0;
    end else begin
        for (int i = W - 1; i >= 0; i--) begin
            shifted = {rem_work, abs_num[i]};
            if (shifted >= {1'b0, abs_den}) begin
                shifted      = shifted - {1'b0, abs_den};
                quot_work[i] = 1'b1;
            end else begin
                quot_work[i] = 1'b0;
            end
            rem_work = shifted[W-1:0];
        end
        quotient_o  = quot_neg ? (~quot_work + {{(W-1){1'b0}}, 1'b1}) : quot_work;
        remainder_o = num_neg ? (~rem_work + {{(W-1){1'b0}}, 1'b1}) : rem_work;
    end
end
""",
)

DIVIDE_FC = FunctionalComponentSpec(
    id="divide",
    name="Divide",
    category="arithmetic",
    summary="Divide a W-bit dividend by a W-bit divisor with zero and overflow flags",
    contract_version="1.0.0",
    protocol="combinational",
    timing=TimingInfo(latency="0", throughput="1", reset="none"),
    narrative=SHARED_NARRATIVE,
    implementations=(
        UArchImplementationSpec(
            id="divide_comb",
            name="Combinational restoring divider",
            notes=DIVIDE_NOTES,
            component_def=DIVIDE_COMB_DEF,
            is_default=True,
        ),
    ),
)
