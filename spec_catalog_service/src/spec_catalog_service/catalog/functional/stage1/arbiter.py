"""Stage 1 Functional Component: Arbiter (Fixed priority / Round-robin arbiter)."""

from __future__ import annotations

from spec_catalog_service.catalog.components.models import ComponentDef, ParamDef, PortDef
from spec_catalog_service.catalog.functional.functional_spec import FunctionalComponentSpec
from spec_catalog_service.catalog.functional.uarch_spec import UArchImplementationSpec
from spec_catalog_service.catalog.schemas import TimingInfo

CONTRACT_DOC = "docs/spec-catalog/contracts/functional-components.md#arbiter"
SHARED_NARRATIVE = """## Purpose
Select one requester from `N` request lines using either round-robin (default) or fixed lowest-index priority, emitting a one-hot grant and grant-valid indicator.

## Port Directions and Widths
- `clk_i` (in, 1-bit scalar): Rising-edge clock.
- `rst_ni` (in, 1-bit scalar): Active-low reset.
- `req_i` (in, `N-1:0`): Bitmask of active requesters.
- `advance_i` (in, 1-bit scalar): Grant acceptance handshake; round-robin priority advances only when `valid_o && advance_i`.
- `grant_o` (out, `N-1:0`): One-hot grant output (all zero when idle or during reset).
- `valid_o` (out, 1-bit scalar): High when `rst_ni=1` and at least one bit of `req_i` is high.

## Parameter Defaults and Legal Values
- `N` (`int unsigned`, default `4`, legal `[1..16]`): Number of request lines.
- `ROUND_ROBIN` (`int unsigned`, default `1`, legal `[0..1]`): `1` for round-robin priority, `0` for fixed lowest-index priority.

## Numeric and State Behavior
Evaluates `grant_o` and `valid_o` combinationally from `req_i` and the registered round-robin pointer `ptr_q`. When `ROUND_ROBIN=0`, always selects the lowest asserted bit in `req_i`. When `ROUND_ROBIN=1`, searches cyclically starting from `ptr_q` (reset `0`) and advances `ptr_q` to `(granted_index + 1) mod N` on a rising edge only when `valid_o && advance_i` is true; stalled (`advance_i=0`) or idle (`req_i=0`) cycles hold `ptr_q`.

## Clock and Reset
Priority state updates on `posedge clk_i` with asynchronous active-low `rst_ni`. When `rst_ni=0`, `grant_o` and `valid_o` are cleared to zero and `ptr_q` resets to `0`.

## Latency and Throughput
0 clock cycles combinational grant latency from `req_i`; up to 1 accepted grant per clock edge (throughput 1).

## Error Cases
Invalid `N` outside `[1..16]` or `ROUND_ROBIN` outside `{0, 1}` is rejected before RTL execution.

## Worked Example
With `N=4, ROUND_ROBIN=1` and continuously asserted `req_i=4'b0011` and `advance_i=1`: the first accepted grant is `4'b0001` (index 0, advancing pointer to 1); the next accepted grant is `4'b0010` (index 1, advancing pointer to 2, which wraps across unused indices 2 and 3 back to 0 on subsequent cycles).

## Boundary Case
Idle (`req_i=0`), stalled grant (`advance_i=0` keeps priority pointer unchanged), `N=1`, and asserting `rst_ni=0` mid-request clears `grant_o`/`valid_o` and restores initial priority `0`."""


def _validate_arbiter(params: dict[str, int]) -> list[str]:
    errors: list[str] = []
    n = params.get("N", 0)
    rr = params.get("ROUND_ROBIN", 1)
    if isinstance(n, bool) or not isinstance(n, int) or not (1 <= n <= 16):
        errors.append(f"N={n!r} out of range [1..16]")
    if not isinstance(rr, int) or rr not in (0, 1):
        errors.append(f"ROUND_ROBIN={rr!r} must be 0 or 1")
    return errors


def _directed_arbiter(params: dict[str, int]) -> list[dict[str, int]]:
    n = params.get("N", 4)
    mask = (1 << n) - 1
    req_01 = 0b11 & mask
    vectors = [
        {"rst_ni": 1, "req_i": 0, "advance_i": 1},
        {"rst_ni": 1, "req_i": req_01, "advance_i": 1},
        {"rst_ni": 1, "req_i": req_01, "advance_i": 0},
        {"rst_ni": 1, "req_i": req_01, "advance_i": 0},
        {"rst_ni": 1, "req_i": req_01, "advance_i": 1},
        {"rst_ni": 1, "req_i": req_01, "advance_i": 1},
        {"rst_ni": 1, "req_i": mask, "advance_i": 1},
        {"rst_ni": 1, "req_i": mask, "advance_i": 1},
        {"rst_ni": 0, "req_i": mask, "advance_i": 1},
        {"rst_ni": 1, "req_i": mask, "advance_i": 1},
    ]
    return vectors


class ArbiterRef:
    """Independent reference model for Arbiter."""

    def __init__(self, params: dict[str, int]) -> None:
        self.n = params.get("N", 4)
        self.round_robin = params.get("ROUND_ROBIN", 1)
        self.mask = (1 << self.n) - 1
        self.ptr = 0

    def reset(self) -> None:
        self.ptr = 0

    def eval_comb(self, inputs: dict[str, int]) -> dict[str, int]:
        """Evaluate combinational grant_o/valid_o from current state and inputs."""
        rst_ni = inputs.get("rst_ni", 1) & 1
        if not rst_ni:
            return {"grant_o": 0, "valid_o": 0}
        req = inputs.get("req_i", 0) & self.mask
        if req == 0:
            return {"grant_o": 0, "valid_o": 0}

        start = self.ptr if self.round_robin else 0
        for offset in range(self.n):
            idx = (start + offset) % self.n
            if (req >> idx) & 1:
                return {"grant_o": 1 << idx, "valid_o": 1}
        return {"grant_o": 0, "valid_o": 0}

    def step(self, inputs: dict[str, int]) -> dict[str, int]:
        """Evaluate pre-edge outputs and advance registered priority pointer on clock edge."""
        out = self.eval_comb(inputs)
        rst_ni = inputs.get("rst_ni", 1) & 1
        if not rst_ni:
            self.ptr = 0
            return out
        advance = inputs.get("advance_i", 0) & 1
        if self.round_robin and out["valid_o"] and advance:
            grant = out["grant_o"]
            granted_idx = (grant & -grant).bit_length() - 1
            self.ptr = (granted_idx + 1) % self.n
        return out


ARBITER_NOTES = (
    "Combinational grant generation with registered round-robin priority pointer updated on accepted grants."
)

ARBITER_PARAM_DEF = ComponentDef(
    id="arbiter_param",
    category="sequential",
    version="1.0.0",
    summary="Parameterized N-way fixed-priority or round-robin arbiter with accepted-grant advance",
    tags=["arbiter", "fixed_priority", "round_robin", "sequential"],
    contract_anchor="arbiter",
    contract_doc=CONTRACT_DOC,
    phase=1,
    parameters=[
        ParamDef("N", "int unsigned", "4", "Number of request lines", min_value=1, max_value=16),
        ParamDef("ROUND_ROBIN", "int unsigned", "1", "1 for round-robin (default), 0 for fixed lowest-index", min_value=0, max_value=1),
    ],
    ports=[
        PortDef("clk_i", "in", None, "Rising-edge clock"),
        PortDef("rst_ni", "in", None, "Active-low reset"),
        PortDef("req_i", "in", "N-1:0", "Requester mask"),
        PortDef("advance_i", "in", None, "Grant accepted handshake"),
        PortDef("grant_o", "out", "N-1:0", "One-hot grant vector"),
        PortDef("valid_o", "out", None, "Grant valid flag"),
    ],
    presets={
        "default": {"N": "4", "ROUND_ROBIN": "1"},
        "p1": {"N": "1", "ROUND_ROBIN": "1"},
        "p2": {"N": "3", "ROUND_ROBIN": "0"},
        "p3": {"N": "16", "ROUND_ROBIN": "1"},
    },
    timing=TimingInfo(latency="0", throughput="1", reset="async active-low"),
    limitations=[
        "grant_o and valid_o are combinational functions of req_i, rst_ni, and the registered priority pointer.",
        "In ROUND_ROBIN=0 mode, priority is fixed to lowest index and advance_i has no effect.",
    ],
    is_stateful=True,
    comb_stateful_outputs=True,
    protocol="clocked_arbiter",
    functional_component_id="arbiter",
    functional_component_name="Arbiter",
    contract_version="1.0.0",
    implementation_id="arbiter_param",
    implementation_name="Parameterized fixed/round-robin arbiter",
    implementation_notes=ARBITER_NOTES,
    shared_narrative=SHARED_NARRATIVE,
    validate_params=_validate_arbiter,
    create_reference=lambda params: ArbiterRef(params),
    directed_vectors=_directed_arbiter,
    systemverilog="""localparam int unsigned PTR_W = ((N)<=1 ? 1 : $clog2(N));

logic [PTR_W-1:0] ptr_q;
logic [N-1:0] grant_next;
logic [PTR_W-1:0] grant_idx_next;
logic valid_next;
logic [PTR_W-1:0] scan_idx;
logic _unused_fixed_mode;

assign _unused_fixed_mode = &{1'b0, advance_i, ptr_q};

always_comb begin
    grant_next     = '0;
    grant_idx_next = '0;
    valid_next     = 1'b0;
    scan_idx       = '0;
    if (rst_ni) begin
        for (int unsigned k = 0; k < N; k++) begin
            scan_idx = PTR_W'((ROUND_ROBIN != 0) ? ((32'(ptr_q) + k) % N) : k);
            if (!valid_next && req_i[scan_idx]) begin
                valid_next           = 1'b1;
                grant_next[scan_idx] = 1'b1;
                grant_idx_next       = scan_idx;
            end
        end
    end
end

assign grant_o = grant_next;
assign valid_o = valid_next;

always_ff @(posedge clk_i or negedge rst_ni) begin
    if (!rst_ni) begin
        ptr_q <= '0;
    end else if ((ROUND_ROBIN != 0) && valid_next && advance_i) begin
        ptr_q <= (32'(grant_idx_next) + 1 >= N) ? '0 : PTR_W'(32'(grant_idx_next) + 1);
    end
end
""",
)

ARBITER_FC = FunctionalComponentSpec(
    id="arbiter",
    name="Arbiter",
    category="sequential",
    summary="Choose one requester from N using round-robin or fixed lowest-index priority",
    contract_version="1.0.0",
    protocol="clocked_arbiter",
    timing=TimingInfo(latency="0", throughput="1", reset="async active-low"),
    narrative=SHARED_NARRATIVE,
    implementations=(
        UArchImplementationSpec(
            id="arbiter_param",
            name="Parameterized fixed/round-robin arbiter",
            notes=ARBITER_NOTES,
            component_def=ARBITER_PARAM_DEF,
            is_default=True,
        ),
    ),
)
