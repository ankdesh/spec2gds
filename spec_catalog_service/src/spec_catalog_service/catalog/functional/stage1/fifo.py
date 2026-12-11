"""Stage 1 Functional Component: FIFO (Single-clock synchronous ring-buffer FIFO)."""

from __future__ import annotations

from spec_catalog_service.catalog.components.models import ComponentDef, ParamDef, PortDef
from spec_catalog_service.catalog.functional.functional_spec import FunctionalComponentSpec
from spec_catalog_service.catalog.functional.uarch_spec import UArchImplementationSpec
from spec_catalog_service.catalog.schemas import TimingInfo

CONTRACT_DOC = "docs/spec-catalog/contracts/functional-components.md#fifo"
SHARED_NARRATIVE = """## Purpose
Queue W-bit words in FIFO order on a single clock using ready/valid handshake interfaces and report current occupancy.

## Port Directions and Widths
- `clk_i` (in, 1-bit scalar): Rising-edge clock.
- `rst_ni` (in, 1-bit scalar): Active-low asynchronous reset.
- `s_valid_i` (in, 1-bit scalar): Input stream valid.
- `s_data_i` (in, `W-1:0`): Input word.
- `s_ready_o` (out, 1-bit scalar): Input ready (`rst_ni && level_o < DEPTH`).
- `m_valid_o` (out, 1-bit scalar): Output valid (`level_o > 0`).
- `m_data_o` (out, `W-1:0`): Oldest queued word (`0` when empty).
- `m_ready_i` (in, 1-bit scalar): Downstream ready.
- `level_o` (out, `C(DEPTH)-1:0`): Number of stored words (`0..DEPTH`).

## Parameter Defaults and Legal Values
- `W` (`int unsigned`, default `32`, legal `[1..64]`): Word width in bits.
- `DEPTH` (`int unsigned`, default `4`, legal `[1..256]`): Queue capacity in words.

## Numeric and State Behavior
No combinational fall-through. A word accepted into an empty FIFO (`s_valid_i && s_ready_o`) becomes visible at `m_data_o` and `m_valid_o` after the rising edge. While `m_ready_i=0`, `m_valid_o` and `m_data_o` hold steady without losing or reordering data. Because `s_ready_o` reflects `level_o < DEPTH`, a full FIFO does not accept a new push on the same edge it pops; space becomes visible after that edge.

## Clock and Reset
Updates pointers and occupancy on `posedge clk_i` with asynchronous active-low `rst_ni`. Reset empties the FIFO (`level_o=0`, `m_valid_o=0`).

## Latency and Throughput
1 clock cycle minimum latency from input transfer to earliest output visibility; sustained throughput 1 word per edge (except full-to-empty-slot boundary).

## Error Cases
Invalid `W` outside `[1..64]` or `DEPTH` outside `[1..256]` is rejected before RTL execution.

## Worked Example
For `DEPTH=4`, pushing `0x11` then `0x22` without popping results in `m_valid_o=1`, `m_data_o=0x11`, and `level_o=2`; popping once advances `m_data_o` to `0x22` and `level_o=1`.

## Boundary Case
`DEPTH=1` (alternating push/pop cadence), pointer wrap across non-power-of-two `DEPTH=3`, stall output stability (`m_ready_i=0`), and reset while occupied."""


def _validate_fifo(params: dict[str, int]) -> list[str]:
    errors: list[str] = []
    w = params.get("W", 0)
    depth = params.get("DEPTH", 0)
    if isinstance(w, bool) or not isinstance(w, int) or not (1 <= w <= 64):
        errors.append(f"W={w!r} out of range [1..64]")
    if isinstance(depth, bool) or not isinstance(depth, int) or not (1 <= depth <= 256):
        errors.append(f"DEPTH={depth!r} out of range [1..256]")
    return errors


def _directed_fifo(params: dict[str, int]) -> list[dict[str, int]]:
    w = params.get("W", 32)
    depth = params.get("DEPTH", 4)
    mask = (1 << w) - 1
    vectors: list[dict[str, int]] = []
    # Fill to capacity while stalled
    for i in range(depth + 1):
        val = ((i + 1) * 0x11) & mask or (i & 1)
        vectors.append({"rst_ni": 1, "s_valid_i": 1, "s_data_i": val, "m_ready_i": 0})
    # Hold stalled output for 3 cycles
    for _ in range(3):
        vectors.append({"rst_ni": 1, "s_valid_i": 1, "s_data_i": mask, "m_ready_i": 0})
    # Pop one while attempting push (full FIFO pop does not admit push)
    vectors.append({"rst_ni": 1, "s_valid_i": 1, "s_data_i": mask, "m_ready_i": 1})
    # Push after space becomes visible
    vectors.append({"rst_ni": 1, "s_valid_i": 1, "s_data_i": 1 & mask, "m_ready_i": 0})
    # Drain completely
    for _ in range(depth + 1):
        vectors.append({"rst_ni": 1, "s_valid_i": 0, "s_data_i": 0, "m_ready_i": 1})
    # Wrap multiple times around non-power-of-two depth
    for i in range(depth * 3 + 2):
        val = (i + 1) & mask
        vectors.append({"rst_ni": 1, "s_valid_i": 1, "s_data_i": val, "m_ready_i": 1})
    # Mid-traffic reset while occupied
    vectors.append({"rst_ni": 1, "s_valid_i": 1, "s_data_i": mask, "m_ready_i": 0})
    vectors.append({"rst_ni": 0, "s_valid_i": 1, "s_data_i": mask, "m_ready_i": 0})
    vectors.append({"rst_ni": 1, "s_valid_i": 0, "s_data_i": 0, "m_ready_i": 1})
    return vectors


class FifoRef:
    """Independent reference model for synchronous FIFO."""

    def __init__(self, params: dict[str, int]) -> None:
        self.w = params.get("W", 32)
        self.depth = params.get("DEPTH", 4)
        self.mask = (1 << self.w) - 1
        self.queue: list[int] = []

    def reset(self) -> None:
        self.queue.clear()

    def step(self, inputs: dict[str, int]) -> dict[str, int]:
        rst_ni = inputs.get("rst_ni", 1) & 1
        if not rst_ni:
            self.queue.clear()
            return {"s_ready_o": 0, "m_valid_o": 0, "m_data_o": 0, "level_o": 0}

        s_valid = inputs.get("s_valid_i", 0) & 1
        s_data = inputs.get("s_data_i", 0) & self.mask
        m_ready = inputs.get("m_ready_i", 0) & 1

        curr_level = len(self.queue)
        s_ready = int(curr_level < self.depth)
        m_valid = int(curr_level > 0)

        push = bool(s_valid and s_ready)
        pop = bool(m_valid and m_ready)

        if pop:
            self.queue.pop(0)
        if push:
            self.queue.append(s_data)

        next_level = len(self.queue)
        return {
            "s_ready_o": int(next_level < self.depth),
            "m_valid_o": int(next_level > 0),
            "m_data_o": self.queue[0] if self.queue else 0,
            "level_o": next_level,
        }


FIFO_NOTES = (
    "Single-clock ring-buffer FIFO with non-fall-through registered storage and explicit occupancy level_o."
)

FIFO_SYNC_RING_DEF = ComponentDef(
    id="fifo_sync_ring",
    category="memory",
    version="1.0.0",
    summary="Synchronous single-clock FIFO with ready/valid handshakes and occupancy reporting",
    tags=["fifo", "memory", "queue", "ready_valid"],
    contract_anchor="fifo",
    contract_doc=CONTRACT_DOC,
    phase=1,
    parameters=[
        ParamDef("W", "int unsigned", "32", "Data width in bits", min_value=1, max_value=64),
        ParamDef("DEPTH", "int unsigned", "4", "FIFO capacity in words", min_value=1, max_value=256),
    ],
    ports=[
        PortDef("clk_i", "in", None, "Rising-edge clock"),
        PortDef("rst_ni", "in", None, "Asynchronous active-low reset"),
        PortDef("s_valid_i", "in", None, "Input stream valid"),
        PortDef("s_data_i", "in", "W-1:0", "Input stream data"),
        PortDef("s_ready_o", "out", None, "Input stream ready"),
        PortDef("m_valid_o", "out", None, "Output stream valid"),
        PortDef("m_data_o", "out", "W-1:0", "Output stream data"),
        PortDef("m_ready_i", "in", None, "Output stream ready"),
        PortDef("level_o", "out", "(((DEPTH+1)<=1 ? 1 : $clog2(DEPTH+1)) - 1):0", "Current occupancy count"),
    ],
    presets={
        "default": {"W": "32", "DEPTH": "4"},
        "p1": {"W": "1", "DEPTH": "1"},
        "p2": {"W": "7", "DEPTH": "3"},
        "p3": {"W": "64", "DEPTH": "256"},
    },
    timing=TimingInfo(latency="1", throughput="1", reset="async active-low"),
    limitations=[
        "No combinational fall-through: accepted words appear on the next clock edge.",
        "Full pop frees a slot for the following cycle (s_ready_o depends only on registered occupancy and rst_ni).",
    ],
    is_stateful=True,
    protocol="ready_valid",
    functional_component_id="fifo",
    functional_component_name="FIFO",
    contract_version="1.0.0",
    implementation_id="fifo_sync_ring",
    implementation_name="Single-clock ring-buffer FIFO",
    implementation_notes=FIFO_NOTES,
    shared_narrative=SHARED_NARRATIVE,
    validate_params=_validate_fifo,
    create_reference=lambda params: FifoRef(params),
    directed_vectors=_directed_fifo,
    systemverilog="""localparam int unsigned PTR_W = ((DEPTH)<=1 ? 1 : $clog2(DEPTH));
localparam int unsigned LEVEL_W = ((DEPTH+1)<=1 ? 1 : $clog2(DEPTH+1));

logic [W-1:0] mem [0:DEPTH-1];
logic [PTR_W-1:0] wr_ptr;
logic [PTR_W-1:0] rd_ptr;
logic [LEVEL_W-1:0] level_q;

assign level_o   = level_q;
assign s_ready_o = rst_ni && (32'(level_q) < DEPTH);
assign m_valid_o = (level_q != '0);
assign m_data_o  = (level_q != '0) ? mem[rd_ptr] : '0;

wire push = s_valid_i && s_ready_o;
wire pop  = m_valid_o && m_ready_i;

always_ff @(posedge clk_i or negedge rst_ni) begin
    if (!rst_ni) begin
        wr_ptr  <= '0;
        rd_ptr  <= '0;
        level_q <= '0;
    end else begin
        if (push) begin
            mem[wr_ptr] <= s_data_i;
            wr_ptr      <= (32'(wr_ptr) == DEPTH - 1) ? '0 : wr_ptr + 1'b1;
        end
        if (pop) begin
            rd_ptr <= (32'(rd_ptr) == DEPTH - 1) ? '0 : rd_ptr + 1'b1;
        end
        case ({push, pop})
            2'b10:   level_q <= level_q + 1'b1;
            2'b01:   level_q <= level_q - 1'b1;
            default: level_q <= level_q;
        endcase
    end
end
""",
)

FIFO_FC = FunctionalComponentSpec(
    id="fifo",
    name="FIFO",
    category="memory",
    summary="Queue W-bit words in input order on one clock with ready/valid interfaces",
    contract_version="1.0.0",
    protocol="ready_valid",
    timing=TimingInfo(latency="1", throughput="1", reset="async active-low"),
    narrative=SHARED_NARRATIVE,
    implementations=(
        UArchImplementationSpec(
            id="fifo_sync_ring",
            name="Single-clock ring-buffer FIFO",
            notes=FIFO_NOTES,
            component_def=FIFO_SYNC_RING_DEF,
            is_default=True,
        ),
    ),
)
