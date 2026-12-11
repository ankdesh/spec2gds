"""Stage 1 Functional Component: Multiply (SystemVerilog operator + Shift-and-add)."""

from __future__ import annotations

from spec_catalog_service.catalog.components.models import ComponentDef, ParamDef, PortDef
from spec_catalog_service.catalog.functional.functional_spec import FunctionalComponentSpec
from spec_catalog_service.catalog.functional.uarch_spec import UArchImplementationSpec
from spec_catalog_service.catalog.schemas import TimingInfo

CONTRACT_DOC = "docs/spec-catalog/contracts/functional-components.md#multiply"
SHARED_NARRATIVE = """## Purpose
Multiply two W-bit operands and return their exact 2W-bit product in either unsigned or two's-complement signed mode.

## Port Directions and Widths
- `a_i` (in, `W-1:0`): First W-bit multiplicand.
- `b_i` (in, `W-1:0`): Second W-bit multiplier.
- `product_o` (out, `(2*W)-1:0`): Exact full-precision 2W-bit product.

## Parameter Defaults and Legal Values
- `W` (`int unsigned`, default `16`, legal `[1..32]`): Operand width in bits.
- `SIGNED` (`int unsigned`, default `0`, legal `[0..1]`): `0` for unsigned operands, `1` for signed two's-complement operands.

## Numeric and State Behavior
Purely combinational multiplication without truncation. When `SIGNED=0`, treats `a_i` and `b_i` as unsigned integers in `[0..2**W-1]`. When `SIGNED=1`, treats `a_i` and `b_i` as two's-complement integers in `[-2**(W-1)..2**(W-1)-1]` and produces the exact signed 2W-bit product.

## Clock and Reset
None. Combinational operation with no internal state or reset.

## Latency and Throughput
0 clock cycles latency; combinational evaluation every cycle (throughput 1).

## Error Cases
Invalid `W` outside `[1..32]` or `SIGNED` outside `{0, 1}` is rejected before RTL generation and simulation.

## Worked Example
In 4-bit signed mode (`W=4, SIGNED=1`), `-8 * -8` (`a_i=4'b1000`, `b_i=4'b1000`) returns `product_o=64` (`8'b0100_0000`).

## Boundary Case
Zero (`0 * x = 0`), multiplicative identity (`1 * x`), maximum unsigned product (`(2**W - 1)**2`), and signed minimum times minimum (`(-2**(W-1))**2`, including `W=1, SIGNED=1` where `-1 * -1 = +1`)."""


def _validate_multiply(params: dict[str, int]) -> list[str]:
    errors: list[str] = []
    w = params.get("W", 0)
    signed_val = params.get("SIGNED", 0)
    if isinstance(w, bool) or not isinstance(w, int) or not (1 <= w <= 32):
        errors.append(f"W={w!r} out of range [1..32]")
    if not isinstance(signed_val, int) or signed_val not in (0, 1):
        errors.append(f"SIGNED={signed_val!r} must be 0 or 1")
    return errors


def _directed_multiply(params: dict[str, int]) -> list[dict[str, int]]:
    w = params.get("W", 16)
    mask = (1 << w) - 1
    half = 1 << (w - 1)
    max_pos = half - 1
    vectors = [
        {"a_i": 0, "b_i": 0},
        {"a_i": 0, "b_i": mask},
        {"a_i": 1, "b_i": 1},
        {"a_i": 1, "b_i": mask},
        {"a_i": mask, "b_i": 1},
        {"a_i": mask, "b_i": mask},
        {"a_i": half, "b_i": half},
        {"a_i": half, "b_i": max_pos},
        {"a_i": max_pos, "b_i": max_pos},
    ]
    if w <= 4:
        limit = 1 << w
        for a in range(limit):
            for b in range(limit):
                vectors.append({"a_i": a, "b_i": b})
    return vectors


class MultiplyRef:
    """Independent reference model for Multiply."""

    def __init__(self, params: dict[str, int]) -> None:
        self.w = params.get("W", 16)
        self.signed = params.get("SIGNED", 0)
        self.mask = (1 << self.w) - 1
        self.out_mask = (1 << (2 * self.w)) - 1
        self.sign_bit = 1 << (self.w - 1)

    def _to_signed(self, value: int) -> int:
        value &= self.mask
        if value & self.sign_bit:
            return value - (1 << self.w)
        return value

    def eval(self, inputs: dict[str, int]) -> dict[str, int]:
        a = inputs.get("a_i", 0) & self.mask
        b = inputs.get("b_i", 0) & self.mask
        if self.signed:
            prod = (self._to_signed(a) * self._to_signed(b)) & self.out_mask
        else:
            prod = (a * b) & self.out_mask
        return {"product_o": prod}


_PARAMS = [
    ParamDef("W", "int unsigned", "16", "Operand data width in bits", min_value=1, max_value=32),
    ParamDef("SIGNED", "int unsigned", "0", "0 for unsigned, 1 for signed two's complement", min_value=0, max_value=1),
]
_PORTS = [
    PortDef("a_i", "in", "W-1:0", "First multiplicand operand"),
    PortDef("b_i", "in", "W-1:0", "Second multiplicand operand"),
    PortDef("product_o", "out", "(2*W)-1:0", "Exact 2W-bit product"),
]
_PRESETS = {
    "default": {"W": "16", "SIGNED": "0"},
    "p1": {"W": "1", "SIGNED": "1"},
    "p2": {"W": "4", "SIGNED": "1"},
    "p3": {"W": "32", "SIGNED": "1"},
}
_TIMING = TimingInfo(latency="0", throughput="1", reset="none")
_LIMITATIONS = [
    "Purely combinational full-precision product (2W bits) with no truncation.",
]

MULTIPLY_OPERATOR_NOTES = (
    "Baseline combinational multiplier using SystemVerilog '*' on explicitly 2W-bit "
    "extended signed or unsigned operands."
)
MULTIPLY_SHIFT_ADD_NOTES = (
    "Combinational shift-and-add partial-product multiplier avoiding '*' by accumulating "
    "shifted 2W-bit terms and subtracting the MSB partial product when SIGNED=1."
)

MULTIPLY_OPERATOR_DEF = ComponentDef(
    id="multiply_operator",
    category="arithmetic",
    version="1.0.0",
    summary="Combinational full-precision W-bit multiplier using SystemVerilog '*'",
    tags=["arithmetic", "combinational", "multiply", "operator"],
    contract_anchor="multiply",
    contract_doc=CONTRACT_DOC,
    phase=1,
    parameters=_PARAMS,
    ports=_PORTS,
    presets=_PRESETS,
    timing=_TIMING,
    limitations=_LIMITATIONS,
    is_stateful=False,
    protocol="combinational",
    functional_component_id="multiply",
    functional_component_name="Multiply",
    contract_version="1.0.0",
    implementation_id="multiply_operator",
    implementation_name="SystemVerilog operator",
    implementation_notes=MULTIPLY_OPERATOR_NOTES,
    shared_narrative=SHARED_NARRATIVE,
    validate_params=_validate_multiply,
    create_reference=lambda params: MultiplyRef(params),
    directed_vectors=_directed_multiply,
    systemverilog="""logic signed [(2*W)-1:0] sa_ext;
logic signed [(2*W)-1:0] sb_ext;
logic signed [(2*W)-1:0] s_prod;
logic [(2*W)-1:0] u_prod;

always_comb begin
    if (SIGNED != 0) begin
        sa_ext    = $signed({{W{a_i[W-1]}}, a_i});
        sb_ext    = $signed({{W{b_i[W-1]}}, b_i});
        s_prod    = sa_ext * sb_ext;
        product_o = $unsigned(s_prod);
    end else begin
        u_prod    = {{W{1'b0}}, a_i} * {{W{1'b0}}, b_i};
        product_o = u_prod;
    end
end
""",
)

MULTIPLY_SHIFT_ADD_DEF = ComponentDef(
    id="multiply_shift_add",
    category="arithmetic",
    version="1.0.0",
    summary="Combinational full-precision W-bit multiplier using shift-and-add accumulation",
    tags=["arithmetic", "combinational", "multiply", "shift_and_add"],
    contract_anchor="multiply",
    contract_doc=CONTRACT_DOC,
    phase=1,
    parameters=_PARAMS,
    ports=_PORTS,
    presets=_PRESETS,
    timing=_TIMING,
    limitations=_LIMITATIONS,
    is_stateful=False,
    protocol="combinational",
    functional_component_id="multiply",
    functional_component_name="Multiply",
    contract_version="1.0.0",
    implementation_id="multiply_shift_add",
    implementation_name="Shift-and-add",
    implementation_notes=MULTIPLY_SHIFT_ADD_NOTES,
    shared_narrative=SHARED_NARRATIVE,
    validate_params=_validate_multiply,
    create_reference=lambda params: MultiplyRef(params),
    directed_vectors=_directed_multiply,
    systemverilog="""logic [(2*W)-1:0] a_ext;
logic [(2*W)-1:0] acc;
logic [(2*W)-1:0] term;

always_comb begin
    a_ext = (SIGNED != 0) ? {{W{a_i[W-1]}}, a_i} : {{W{1'b0}}, a_i};
    acc   = '0;
    term  = '0;
    for (int unsigned i = 0; i < W; i++) begin
        if (b_i[i]) begin
            term = a_ext << i;
            if ((SIGNED != 0) && (i == (W - 1))) begin
                acc = acc - term;
            end else begin
                acc = acc + term;
            end
        end
    end
    product_o = acc;
end
""",
)

MULTIPLY_FC = FunctionalComponentSpec(
    id="multiply",
    name="Multiply",
    category="arithmetic",
    summary="Multiply two W-bit operands to return their exact 2W-bit product",
    contract_version="1.0.0",
    protocol="combinational",
    timing=_TIMING,
    narrative=SHARED_NARRATIVE,
    implementations=(
        UArchImplementationSpec(
            id="multiply_operator",
            name="SystemVerilog operator",
            notes=MULTIPLY_OPERATOR_NOTES,
            component_def=MULTIPLY_OPERATOR_DEF,
            is_default=True,
        ),
        UArchImplementationSpec(
            id="multiply_shift_add",
            name="Shift-and-add",
            notes=MULTIPLY_SHIFT_ADD_NOTES,
            component_def=MULTIPLY_SHIFT_ADD_DEF,
            is_default=False,
        ),
    ),
)
