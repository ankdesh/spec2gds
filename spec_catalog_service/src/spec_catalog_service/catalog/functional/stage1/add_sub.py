"""Stage 1 Functional Component: Add/subtract (SystemVerilog operator + Carry-chain)."""

from __future__ import annotations

from spec_catalog_service.catalog.components.models import ComponentDef, ParamDef, PortDef
from spec_catalog_service.catalog.functional.functional_spec import FunctionalComponentSpec
from spec_catalog_service.catalog.functional.uarch_spec import UArchImplementationSpec
from spec_catalog_service.catalog.schemas import TimingInfo

CONTRACT_DOC = "docs/spec-catalog/contracts/functional-components.md#add_sub"
SHARED_NARRATIVE = """## Purpose
Add or subtract two W-bit operands under `sub_i` control, returning the low W bits of the result along with an unsigned carry/no-borrow flag and a signed two's-complement overflow flag.

## Port Directions and Widths
- `a_i` (in, `W-1:0`): First W-bit operand.
- `b_i` (in, `W-1:0`): Second W-bit operand.
- `sub_i` (in, 1-bit scalar): Operation select (`0` = addition `a_i + b_i`, `1` = subtraction `a_i - b_i`).
- `result_o` (out, `W-1:0`): Low W bits of sum or difference.
- `carry_o` (out, 1-bit scalar): Unsigned carry-out on addition, or no-borrow (`a_i >= b_i`) on subtraction.
- `overflow_o` (out, 1-bit scalar): Signed two's-complement overflow indicator.

## Parameter Defaults and Legal Values
- `W` (`int unsigned`, default `32`, legal `[1..64]`): Operand and result bit width.

## Numeric and State Behavior
Purely combinational arithmetic. For `sub_i=0`, computes unsigned `(a_i + b_i) mod 2**W`; `carry_o` is bit `W` of the `(W+1)`-bit unsigned sum, and `overflow_o` asserts when both operands share the same sign bit and `result_o` has the opposite sign bit. For `sub_i=1`, computes `(a_i - b_i) mod 2**W`; `carry_o` asserts when unsigned `a_i >= b_i` (no unsigned borrow), and `overflow_o` asserts when `a_i` and `b_i` have opposite sign bits and `result_o` differs in sign from `a_i`.

## Clock and Reset
None. Combinational operation with no internal state or reset.

## Latency and Throughput
0 clock cycles latency; combinational evaluation every cycle (throughput 1).

## Error Cases
Invalid `W` outside `[1..64]` is rejected before RTL generation and simulation.

## Worked Example
For `W=4`, `a_i=3 (4'b0011)`, `b_i=5 (4'b0101)`, `sub_i=1`: `3 - 5` wraps modulo 16 to `result_o=14 (4'b1110)`, `carry_o=0` (unsigned borrow occurred), `overflow_o=0` (`+3 - +5 = -2` fits in signed 4-bit `[-8..7]`).

## Boundary Case
Maximum unsigned addition at `W=4`: `15 + 15` (`4'b1111 + 4'b1111`) yields `result_o=14 (4'b1110)`, `carry_o=1`, `overflow_o=0` (`-1 + -1 = -2`). Signed overflow at `W=4`: `7 + 1` yields `result_o=8 (-8)`, `carry_o=0`, `overflow_o=1`; `-8 - 1` yields `result_o=7`, `carry_o=0`, `overflow_o=1`."""


def _validate_add_sub(params: dict[str, int]) -> list[str]:
    errors: list[str] = []
    w = params.get("W", 0)
    if isinstance(w, bool) or not isinstance(w, int) or not (1 <= w <= 64):
        errors.append(f"W={w!r} out of range [1..64]")
    return errors


def _directed_add_sub(params: dict[str, int]) -> list[dict[str, int]]:
    w = params.get("W", 32)
    mask = (1 << w) - 1
    half = 1 << (w - 1)
    max_pos = half - 1
    vectors = [
        {"a_i": 0, "b_i": 0, "sub_i": 0},
        {"a_i": 0, "b_i": 0, "sub_i": 1},
        {"a_i": mask, "b_i": mask, "sub_i": 0},
        {"a_i": mask, "b_i": 1, "sub_i": 0},
        {"a_i": max_pos, "b_i": 1, "sub_i": 0},
        {"a_i": half, "b_i": 1, "sub_i": 1},
        {"a_i": half, "b_i": half, "sub_i": 0},
        {"a_i": 0, "b_i": 1, "sub_i": 1},
    ]
    if w == 4:
        vectors.append({"a_i": 3, "b_i": 5, "sub_i": 1})
        for sub in (0, 1):
            for a in range(16):
                for b in range(16):
                    vectors.append({"a_i": a, "b_i": b, "sub_i": sub})
    return vectors


class AddSubRef:
    """Independent reference model for Add/subtract."""

    def __init__(self, params: dict[str, int]) -> None:
        self.w = params.get("W", 32)
        self.mask = (1 << self.w) - 1
        self.sign_bit = 1 << (self.w - 1)

    def eval(self, inputs: dict[str, int]) -> dict[str, int]:
        a = inputs.get("a_i", 0) & self.mask
        b = inputs.get("b_i", 0) & self.mask
        sub = inputs.get("sub_i", 0) & 1

        if sub:
            result = (a - b) & self.mask
            carry = int(a >= b)
            sa = bool(a & self.sign_bit)
            sb = bool(b & self.sign_bit)
            sr = bool(result & self.sign_bit)
            overflow = int((sa != sb) and (sr != sa))
        else:
            total = a + b
            result = total & self.mask
            carry = (total >> self.w) & 1
            sa = bool(a & self.sign_bit)
            sb = bool(b & self.sign_bit)
            sr = bool(result & self.sign_bit)
            overflow = int((sa == sb) and (sr != sa))

        return {"result_o": result, "carry_o": carry, "overflow_o": overflow}


_PARAMS = [ParamDef("W", "int unsigned", "32", "Operand and result bit width", min_value=1, max_value=64)]
_PORTS = [
    PortDef("a_i", "in", "W-1:0", "First operand"),
    PortDef("b_i", "in", "W-1:0", "Second operand"),
    PortDef("sub_i", "in", None, "Subtract select (0: add, 1: subtract)"),
    PortDef("result_o", "out", "W-1:0", "Low W bits of sum or difference"),
    PortDef("carry_o", "out", None, "Unsigned carry-out (add) or no-borrow (sub, a >= b)"),
    PortDef("overflow_o", "out", None, "Signed two's-complement overflow flag"),
]
_PRESETS = {
    "default": {"W": "32"},
    "p1": {"W": "1"},
    "p2": {"W": "4"},
    "p3": {"W": "64"},
}
_TIMING = TimingInfo(latency="0", throughput="1", reset="none")
_LIMITATIONS = [
    "Purely combinational arithmetic; no clock or reset.",
    "carry_o represents unsigned carry-out on addition and no-borrow (a_i >= b_i) on subtraction.",
]

ADD_SUB_OPERATOR_NOTES = (
    "Baseline implementation using native SystemVerilog addition/subtraction operators "
    "with explicit (W+1)-bit unsigned intermediate expansion."
)
ADD_SUB_CARRY_CHAIN_NOTES = (
    "Alternative bit-level full-adder carry-chain implementation computing each sum bit "
    "and ripple carry explicitly without '+' or '-' operators."
)

ADD_SUB_OPERATOR_DEF = ComponentDef(
    id="add_sub_operator",
    category="arithmetic",
    version="1.0.0",
    summary="Combinational W-bit adder/subtractor using SystemVerilog arithmetic operators",
    tags=["add", "arithmetic", "combinational", "operator", "subtract"],
    contract_anchor="add_sub",
    contract_doc=CONTRACT_DOC,
    phase=1,
    parameters=_PARAMS,
    ports=_PORTS,
    presets=_PRESETS,
    timing=_TIMING,
    limitations=_LIMITATIONS,
    is_stateful=False,
    protocol="combinational",
    functional_component_id="add_sub",
    functional_component_name="Add/subtract",
    contract_version="1.0.0",
    implementation_id="add_sub_operator",
    implementation_name="SystemVerilog operator",
    implementation_notes=ADD_SUB_OPERATOR_NOTES,
    shared_narrative=SHARED_NARRATIVE,
    validate_params=_validate_add_sub,
    create_reference=lambda params: AddSubRef(params),
    directed_vectors=_directed_add_sub,
    systemverilog="""logic [W:0] sum_full;
logic sa;
logic sb;
logic sr;

always_comb begin
    sa = a_i[W-1];
    sb = b_i[W-1];
    if (sub_i) begin
        sum_full   = {1'b0, a_i} - {1'b0, b_i};
        result_o   = sum_full[W-1:0];
        carry_o    = (a_i >= b_i);
        sr         = result_o[W-1];
        overflow_o = (sa != sb) && (sr != sa);
    end else begin
        sum_full   = {1'b0, a_i} + {1'b0, b_i};
        result_o   = sum_full[W-1:0];
        carry_o    = sum_full[W];
        sr         = result_o[W-1];
        overflow_o = (sa == sb) && (sr != sa);
    end
end
""",
)

ADD_SUB_CARRY_CHAIN_DEF = ComponentDef(
    id="add_sub_carry_chain",
    category="arithmetic",
    version="1.0.0",
    summary="Combinational W-bit adder/subtractor using an explicit ripple carry-chain",
    tags=["add", "arithmetic", "carry_chain", "combinational", "subtract"],
    contract_anchor="add_sub",
    contract_doc=CONTRACT_DOC,
    phase=1,
    parameters=_PARAMS,
    ports=_PORTS,
    presets=_PRESETS,
    timing=_TIMING,
    limitations=_LIMITATIONS,
    is_stateful=False,
    protocol="combinational",
    functional_component_id="add_sub",
    functional_component_name="Add/subtract",
    contract_version="1.0.0",
    implementation_id="add_sub_carry_chain",
    implementation_name="Carry-chain",
    implementation_notes=ADD_SUB_CARRY_CHAIN_NOTES,
    shared_narrative=SHARED_NARRATIVE,
    validate_params=_validate_add_sub,
    create_reference=lambda params: AddSubRef(params),
    directed_vectors=_directed_add_sub,
    systemverilog="""logic [W-1:0] sum_bits;
logic c;
logic c_prev;
logic b_eff;
logic ab_xor;

always_comb begin
    c      = sub_i;
    c_prev = sub_i;
    for (int unsigned i = 0; i < W; i++) begin
        c_prev      = c;
        b_eff       = b_i[i] ^ sub_i;
        ab_xor      = a_i[i] ^ b_eff;
        sum_bits[i] = ab_xor ^ c;
        c           = (a_i[i] & b_eff) | (c & ab_xor);
    end
    result_o   = sum_bits;
    carry_o    = c;
    overflow_o = c ^ c_prev;
end
""",
)

ADD_SUB_FC = FunctionalComponentSpec(
    id="add_sub",
    name="Add/subtract",
    category="arithmetic",
    summary="Add or subtract two W-bit operands with carry/no-borrow and signed overflow flags",
    contract_version="1.0.0",
    protocol="combinational",
    timing=_TIMING,
    narrative=SHARED_NARRATIVE,
    implementations=(
        UArchImplementationSpec(
            id="add_sub_operator",
            name="SystemVerilog operator",
            notes=ADD_SUB_OPERATOR_NOTES,
            component_def=ADD_SUB_OPERATOR_DEF,
            is_default=True,
        ),
        UArchImplementationSpec(
            id="add_sub_carry_chain",
            name="Carry-chain",
            notes=ADD_SUB_CARRY_CHAIN_NOTES,
            component_def=ADD_SUB_CARRY_CHAIN_DEF,
            is_default=False,
        ),
    ),
)
