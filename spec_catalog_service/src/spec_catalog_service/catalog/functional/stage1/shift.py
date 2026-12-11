"""Stage 1 Functional Component: Shift (Combinational barrel shifter)."""

from __future__ import annotations

from spec_catalog_service.catalog.components.models import ComponentDef, ParamDef, PortDef
from spec_catalog_service.catalog.functional.functional_spec import FunctionalComponentSpec
from spec_catalog_service.catalog.functional.uarch_spec import UArchImplementationSpec
from spec_catalog_service.catalog.schemas import TimingInfo

CONTRACT_DOC = "docs/spec-catalog/contracts/functional-components.md#shift"
SHARED_NARRATIVE = """## Purpose
Shift a W-bit word by a variable amount in logical left, logical right, or arithmetic right mode.

## Port Directions and Widths
- `data_i` (in, `W-1:0`): Input W-bit word.
- `amount_i` (in, `L(W+1)-1:0`): Shift amount capable of representing `W`.
- `mode_i` (in, `1:0`): Shift mode (`2'b00` logical left, `2'b01` logical right, `2'b10` arithmetic right, `2'b11` reserved returning zero).
- `data_o` (out, `W-1:0`): Shifted output word.

## Parameter Defaults and Legal Values
- `W` (`int unsigned`, default `32`, legal `[1..64]`): Input and output word width.

## Numeric and State Behavior
Purely combinational barrel shift. Logical shifts (`2'b00`, `2'b01`) fill vacated positions with zero. Arithmetic right shift (`2'b10`) fills vacated upper bits with `data_i[W-1]`. Whenever `amount_i >= W`, outputs the fill word (`0` for logical modes, `{W{data_i[W-1]}}` for arithmetic right). The reserved mode `2'b11` always returns `0`.

## Clock and Reset
None. Combinational operation with no internal state or reset.

## Latency and Throughput
0 clock cycles latency; combinational evaluation every cycle (throughput 1).

## Error Cases
Reserved `mode_i == 2'b11` outputs `0`. Invalid `W` outside `[1..64]` is rejected before RTL execution.

## Worked Example
For 4-bit `data_i=4'b1000` shifted right by `amount_i=1`: logical right (`mode_i=2'b01`) returns `4'b0100`; arithmetic right (`mode_i=2'b10`) returns `4'b1100`.

## Boundary Case
Shift amount `amount_i >= W` produces the full fill word (`0` in logical modes or `4'b1111`/`4'b0000` in arithmetic right), and `mode_i=2'b11` returns `0` even for non-zero `data_i`."""


def _validate_shift(params: dict[str, int]) -> list[str]:
    errors: list[str] = []
    w = params.get("W", 0)
    if isinstance(w, bool) or not isinstance(w, int) or not (1 <= w <= 64):
        errors.append(f"W={w!r} out of range [1..64]")
    return errors


def _directed_shift(params: dict[str, int]) -> list[dict[str, int]]:
    w = params.get("W", 32)
    mask = (1 << w) - 1
    msb = 1 << (w - 1)
    amt_bits = (w + 1).bit_length() - 1
    if (1 << amt_bits) < (w + 1):
        amt_bits += 1
    amt_bits = max(1, amt_bits)
    max_amt = (1 << amt_bits) - 1
    vectors: list[dict[str, int]] = []
    for mode in (0, 1, 2, 3):
        for data in (0, 1, msb, mask, (0x5555555555555555 & mask), (0xAAAAAAAAAAAAAAAA & mask)):
            for amt in sorted({0, 1, max(0, w - 1), w, max_amt}):
                vectors.append({"data_i": data, "amount_i": amt, "mode_i": mode})
    if w == 4:
        vectors.append({"data_i": 0b1000, "amount_i": 1, "mode_i": 1})
        vectors.append({"data_i": 0b1000, "amount_i": 1, "mode_i": 2})
    return vectors


class ShiftRef:
    """Independent reference model for Shift."""

    def __init__(self, params: dict[str, int]) -> None:
        self.w = params.get("W", 32)
        self.mask = (1 << self.w) - 1
        self.sign_bit = 1 << (self.w - 1)

    def eval(self, inputs: dict[str, int]) -> dict[str, int]:
        data = inputs.get("data_i", 0) & self.mask
        amt = inputs.get("amount_i", 0)
        mode = inputs.get("mode_i", 0) & 0x3

        if mode == 0:
            out = 0 if amt >= self.w else ((data << amt) & self.mask)
        elif mode == 1:
            out = 0 if amt >= self.w else (data >> amt)
        elif mode == 2:
            if data & self.sign_bit:
                signed_val = data - (1 << self.w)
                out = self.mask if amt >= self.w else ((signed_val >> amt) & self.mask)
            else:
                out = 0 if amt >= self.w else (data >> amt)
        else:
            out = 0
        return {"data_o": out}


SHIFT_NOTES = (
    "Combinational barrel shifter supporting logical left, logical right, arithmetic right, "
    "saturating shift-amount fill for amount_i >= W, and zero output on reserved mode 2'b11."
)

SHIFT_COMB_DEF = ComponentDef(
    id="shift_comb",
    category="logic",
    version="1.0.0",
    summary="Combinational W-bit barrel shifter with logical/arithmetic modes and reserved guard",
    tags=["barrel", "combinational", "logic", "shift"],
    contract_anchor="shift",
    contract_doc=CONTRACT_DOC,
    phase=1,
    parameters=[
        ParamDef("W", "int unsigned", "32", "Data width in bits", min_value=1, max_value=64),
    ],
    ports=[
        PortDef("data_i", "in", "W-1:0", "Input data word"),
        PortDef("amount_i", "in", "((((W+1))<=1 ? 1 : $clog2(W+1)) - 1):0", "Shift amount (0..W+)"),
        PortDef("mode_i", "in", "1:0", "00=LSL, 01=LSR, 10=ASR, 11=reserved (0)"),
        PortDef("data_o", "out", "W-1:0", "Shifted output word"),
    ],
    presets={
        "default": {"W": "32"},
        "p1": {"W": "1"},
        "p2": {"W": "4"},
        "p3": {"W": "64"},
    },
    timing=TimingInfo(latency="0", throughput="1", reset="none"),
    limitations=[
        "Combinational only; no clock or reset.",
        "Mode 2'b11 is reserved and always outputs zero.",
    ],
    is_stateful=False,
    protocol="combinational",
    functional_component_id="shift",
    functional_component_name="Shift",
    contract_version="1.0.0",
    implementation_id="shift_comb",
    implementation_name="Combinational barrel shifter",
    implementation_notes=SHIFT_NOTES,
    shared_narrative=SHARED_NARRATIVE,
    validate_params=_validate_shift,
    create_reference=lambda params: ShiftRef(params),
    directed_vectors=_directed_shift,
    systemverilog="""always_comb begin
    case (mode_i)
        2'b00:   data_o = (32'(amount_i) >= W) ? '0 : (data_i << amount_i);
        2'b01:   data_o = (32'(amount_i) >= W) ? '0 : (data_i >> amount_i);
        2'b10:   data_o = (32'(amount_i) >= W) ? {W{data_i[W-1]}} : $unsigned($signed(data_i) >>> amount_i);
        default: data_o = '0;
    endcase
end
""",
)

SHIFT_FC = FunctionalComponentSpec(
    id="shift",
    name="Shift",
    category="logic",
    summary="Shift a W-bit word in logical left, logical right, or arithmetic right mode",
    contract_version="1.0.0",
    protocol="combinational",
    timing=TimingInfo(latency="0", throughput="1", reset="none"),
    narrative=SHARED_NARRATIVE,
    implementations=(
        UArchImplementationSpec(
            id="shift_comb",
            name="Combinational barrel shifter",
            notes=SHIFT_NOTES,
            component_def=SHIFT_COMB_DEF,
            is_default=True,
        ),
    ),
)
