"""Stage 1 Functional Component: Multiplexer (Packed-lane combinational mux)."""

from __future__ import annotations

from spec_catalog_service.catalog.components.models import ComponentDef, ParamDef, PortDef
from spec_catalog_service.catalog.functional.functional_spec import FunctionalComponentSpec
from spec_catalog_service.catalog.functional.uarch_spec import UArchImplementationSpec
from spec_catalog_service.catalog.schemas import TimingInfo

CONTRACT_DOC = "docs/spec-catalog/contracts/functional-components.md#multiplexer"
SHARED_NARRATIVE = """## Purpose
Select one of `N` packed W-bit lanes according to `sel_i`, returning zero when `sel_i` is outside `[0..N-1]`.

## Port Directions and Widths
- `data_i` (in, `(N*W)-1:0`): Packed input lanes with lane 0 occupying the least-significant bits `[W-1:0]` and lane `j` at `[j*W +: W]`.
- `sel_i` (in, `L(N)-1:0`): Lane selection index.
- `data_o` (out, `W-1:0`): Selected W-bit lane, or zero when `sel_i >= N`.

## Parameter Defaults and Legal Values
- `W` (`int unsigned`, default `32`, legal `[1..64]`): Bit width of each data lane.
- `N` (`int unsigned`, default `4`, legal `[2..16]`): Number of packed input lanes.

## Numeric and State Behavior
Purely combinational packed-lane multiplexer. For `sel_i < N`, extracts `data_i[sel_i*W +: W]`. For `sel_i >= N` (possible when `N` is not a power of two), drives `data_o` to zero.

## Clock and Reset
None. Combinational operation with no internal state or reset.

## Latency and Throughput
0 clock cycles latency; combinational evaluation every cycle (throughput 1).

## Error Cases
An out-of-range `sel_i >= N` produces zero rather than aliasing or raising an exception. Invalid `W` outside `[1..64]` or `N` outside `[2..16]` is rejected before RTL execution.

## Worked Example
For `N=3`, `W=8`, and packed lanes `[4, 9, 2]` (lane 0 = `4`, lane 1 = `9`, lane 2 = `2`, packed as `(2 << 16) | (9 << 8) | 4`), `sel_i=1` outputs `9`.

## Boundary Case
With `N=3` (`sel_i` is 2 bits wide), the invalid selection `sel_i=3` outputs `0`."""


def _validate_multiplexer(params: dict[str, int]) -> list[str]:
    errors: list[str] = []
    w = params.get("W", 0)
    n = params.get("N", 0)
    if isinstance(w, bool) or not isinstance(w, int) or not (1 <= w <= 64):
        errors.append(f"W={w!r} out of range [1..64]")
    if isinstance(n, bool) or not isinstance(n, int) or not (2 <= n <= 16):
        errors.append(f"N={n!r} out of range [2..16]")
    return errors


def _directed_multiplexer(params: dict[str, int]) -> list[dict[str, int]]:
    w = params.get("W", 32)
    n = params.get("N", 4)
    w_mask = (1 << w) - 1
    sel_bits = max(1, (n - 1).bit_length())
    max_sel = (1 << sel_bits) - 1
    packed = 0
    for idx in range(n):
        lane_val = ((idx + 1) * 0x13 & w_mask) or (1 & w_mask)
        packed |= lane_val << (idx * w)
    vectors = [{"data_i": packed, "sel_i": s} for s in range(max_sel + 1)]
    if n == 3 and w >= 4:
        lanes = (2 << (2 * w)) | (9 << w) | 4
        vectors.extend([
            {"data_i": lanes, "sel_i": 0},
            {"data_i": lanes, "sel_i": 1},
            {"data_i": lanes, "sel_i": 2},
            {"data_i": lanes, "sel_i": 3},
        ])
    return vectors


class MultiplexerRef:
    """Independent reference model for Multiplexer."""

    def __init__(self, params: dict[str, int]) -> None:
        self.w = params.get("W", 32)
        self.n = params.get("N", 4)
        self.w_mask = (1 << self.w) - 1

    def eval(self, inputs: dict[str, int]) -> dict[str, int]:
        data_i = inputs.get("data_i", 0)
        sel_i = inputs.get("sel_i", 0)
        if 0 <= sel_i < self.n:
            return {"data_o": (data_i >> (sel_i * self.w)) & self.w_mask}
        return {"data_o": 0}


MULTIPLEXER_NOTES = (
    "Combinational LSB-first packed-vector multiplexer returning zero on out-of-range selections."
)

MULTIPLEXER_COMB_DEF = ComponentDef(
    id="multiplexer_comb",
    category="logic",
    version="1.0.0",
    summary="Combinational N-to-1 packed-lane multiplexer with out-of-range zero guard",
    tags=["combinational", "logic", "multiplexer", "mux"],
    contract_anchor="multiplexer",
    contract_doc=CONTRACT_DOC,
    phase=1,
    parameters=[
        ParamDef("W", "int unsigned", "32", "Lane bit width", min_value=1, max_value=64),
        ParamDef("N", "int unsigned", "4", "Number of packed lanes", min_value=2, max_value=16),
    ],
    ports=[
        PortDef("data_i", "in", "(N*W)-1:0", "Packed input lanes (lane 0 at LSBs)"),
        PortDef("sel_i", "in", "(((N)<=1 ? 1 : $clog2(N)) - 1):0", "Lane select index"),
        PortDef("data_o", "out", "W-1:0", "Selected lane output or zero if out-of-range"),
    ],
    presets={
        "default": {"W": "32", "N": "4"},
        "p1": {"W": "1", "N": "2"},
        "p2": {"W": "8", "N": "3"},
        "p3": {"W": "64", "N": "16"},
    },
    timing=TimingInfo(latency="0", throughput="1", reset="none"),
    limitations=[
        "Purely combinational; out-of-range sel_i >= N produces zero.",
    ],
    is_stateful=False,
    protocol="combinational",
    functional_component_id="multiplexer",
    functional_component_name="Multiplexer",
    contract_version="1.0.0",
    implementation_id="multiplexer_comb",
    implementation_name="Packed-lane combinational multiplexer",
    implementation_notes=MULTIPLEXER_NOTES,
    shared_narrative=SHARED_NARRATIVE,
    validate_params=_validate_multiplexer,
    create_reference=lambda params: MultiplexerRef(params),
    directed_vectors=_directed_multiplexer,
    systemverilog="""assign data_o = (32'(sel_i) < N) ? data_i[sel_i*W +: W] : '0;
""",
)

MULTIPLEXER_FC = FunctionalComponentSpec(
    id="multiplexer",
    name="Multiplexer",
    category="logic",
    summary="Select one of N packed W-bit lanes, returning zero on out-of-range select",
    contract_version="1.0.0",
    protocol="combinational",
    timing=TimingInfo(latency="0", throughput="1", reset="none"),
    narrative=SHARED_NARRATIVE,
    implementations=(
        UArchImplementationSpec(
            id="multiplexer_comb",
            name="Packed-lane combinational multiplexer",
            notes=MULTIPLEXER_NOTES,
            component_def=MULTIPLEXER_COMB_DEF,
            is_default=True,
        ),
    ),
)
