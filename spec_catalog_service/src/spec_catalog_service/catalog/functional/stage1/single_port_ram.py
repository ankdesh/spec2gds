"""Stage 1 Functional Component: Single-port RAM (Synchronous single-port RAM)."""

from __future__ import annotations

from spec_catalog_service.catalog.components.models import ComponentDef, ParamDef, PortDef
from spec_catalog_service.catalog.functional.functional_spec import FunctionalComponentSpec
from spec_catalog_service.catalog.functional.uarch_spec import UArchImplementationSpec
from spec_catalog_service.catalog.schemas import TimingInfo

CONTRACT_DOC = "docs/spec-catalog/contracts/functional-components.md#single_port_ram"
SHARED_NARRATIVE = """## Purpose
Provide synchronous single-port word read/write storage indexed by one address with out-of-range address error flagging.

## Port Directions and Widths
- `clk_i` (in, 1-bit scalar): Rising-edge clock.
- `rst_ni` (in, 1-bit scalar): Active-low asynchronous reset for response flags and output register.
- `en_i` (in, 1-bit scalar): Port access enable.
- `we_i` (in, 1-bit scalar): Write enable (`1` = write, `0` = read) when `en_i=1`.
- `addr_i` (in, `L(DEPTH)-1:0`): Word address.
- `wdata_i` (in, `W-1:0`): Write data word.
- `rvalid_o` (out, 1-bit scalar): Registered read valid pulse (`1` on legal read edge).
- `rdata_o` (out, `W-1:0`): Registered read data word.
- `addr_error_o` (out, 1-bit scalar): Out-of-range address error pulse (`en_i && addr_i >= DEPTH`).

## Parameter Defaults and Legal Values
- `W` (`int unsigned`, default `32`, legal `[1..64]`): Word bit width.
- `DEPTH` (`int unsigned`, default `16`, legal `[2..1024]`): Number of addressable words.

## Numeric and State Behavior
On rising `clk_i` when `rst_ni=1`: if `en_i=1` and `addr_i >= DEPTH`, pulses `addr_error_o=1`, clears `rvalid_o=0`, and leaves memory and `rdata_o` unchanged. If `en_i=1` and `addr_i < DEPTH`: `we_i=1` writes `wdata_i` into `mem[addr_i]` (`rvalid_o=0`, `addr_error_o=0`); `we_i=0` registers `mem[addr_i]` into `rdata_o` with `rvalid_o=1, addr_error_o=0`. When `en_i=0`, `rvalid_o` and `addr_error_o` clear to `0` and `rdata_o` holds. A location has a defined value after its first write.

## Clock and Reset
Updates on `posedge clk_i` with asynchronous active-low `rst_ni`. Reset clears `rvalid_o`, `addr_error_o`, and `rdata_o` to zero without clearing stored memory words.

## Latency and Throughput
1 clock cycle read latency; 1 read or write request per clock edge (throughput 1).

## Error Cases
An enabled access with `addr_i >= DEPTH` pulses `addr_error_o=1` and performs no memory modification or valid read. Invalid `W` outside `[1..64]` or `DEPTH` outside `[2..1024]` is rejected before RTL execution.

## Worked Example
Write `wdata_i=0xCAFE` to `addr_i=1` (`en_i=1, we_i=1`), then read `addr_i=1` (`en_i=1, we_i=0`): the read edge produces `rvalid_o=1`, `rdata_o=0xCAFE`, `addr_error_o=0`.

## Boundary Case
With non-power-of-two `DEPTH=3`, `addr_i=3` (`en_i=1`) pulses `addr_error_o=1, rvalid_o=0` and leaves memory unchanged; asserting `rst_ni=0` clears `rvalid_o` and `addr_error_o` while retaining written locations."""


def _validate_single_port_ram(params: dict[str, int]) -> list[str]:
    errors: list[str] = []
    w = params.get("W", 0)
    depth = params.get("DEPTH", 0)
    if isinstance(w, bool) or not isinstance(w, int) or not (1 <= w <= 64):
        errors.append(f"W={w!r} out of range [1..64]")
    if isinstance(depth, bool) or not isinstance(depth, int) or not (2 <= depth <= 1024):
        errors.append(f"DEPTH={depth!r} out of range [2..1024]")
    return errors


def _directed_single_port_ram(params: dict[str, int]) -> list[dict[str, int]]:
    w = params.get("W", 32)
    depth = params.get("DEPTH", 16)
    mask = (1 << w) - 1
    addr_bits = max(1, (depth - 1).bit_length())
    max_enc_addr = (1 << addr_bits) - 1
    val0 = 0xCAFE & mask or (1 & mask)
    val_last = (~val0) & mask

    vectors: list[dict[str, int]] = [
        {"rst_ni": 1, "en_i": 1, "we_i": 1, "addr_i": 0, "wdata_i": val0},
        {"rst_ni": 1, "en_i": 1, "we_i": 0, "addr_i": 0, "wdata_i": 0},
        {"rst_ni": 1, "en_i": 1, "we_i": 1, "addr_i": depth - 1, "wdata_i": val_last},
        {"rst_ni": 1, "en_i": 1, "we_i": 0, "addr_i": depth - 1, "wdata_i": 0},
        {"rst_ni": 1, "en_i": 0, "we_i": 1, "addr_i": 0, "wdata_i": mask},
        {"rst_ni": 1, "en_i": 1, "we_i": 0, "addr_i": 0, "wdata_i": 0},
    ]
    if max_enc_addr >= depth:
        vectors.extend([
            {"rst_ni": 1, "en_i": 1, "we_i": 1, "addr_i": depth, "wdata_i": mask},
            {"rst_ni": 1, "en_i": 1, "we_i": 0, "addr_i": max_enc_addr, "wdata_i": 0},
            {"rst_ni": 1, "en_i": 1, "we_i": 0, "addr_i": 0, "wdata_i": 0},
        ])
    # Reset clears response flags while preserving stored contents
    vectors.extend([
        {"rst_ni": 0, "en_i": 1, "we_i": 0, "addr_i": 0, "wdata_i": 0},
        {"rst_ni": 1, "en_i": 1, "we_i": 0, "addr_i": 0, "wdata_i": 0},
    ])
    # Pre-initialize all addresses for clean random read/write coverage
    for a in range(depth):
        vectors.append({"rst_ni": 1, "en_i": 1, "we_i": 1, "addr_i": a, "wdata_i": (a * 0x5 + 1) & mask})
    return vectors


class SinglePortRamRef:
    """Independent reference model for Single-port RAM tracking initialized addresses."""

    def __init__(self, params: dict[str, int]) -> None:
        self.w = params.get("W", 32)
        self.depth = params.get("DEPTH", 16)
        self.mask = (1 << self.w) - 1
        self.mem: dict[int, int] = {}
        self.last_rdata = 0
        self.last_rdata_defined = True

    def reset(self) -> None:
        self.last_rdata = 0
        self.last_rdata_defined = True

    def step(self, inputs: dict[str, int]) -> dict[str, int]:
        rst_ni = inputs.get("rst_ni", 1) & 1
        if not rst_ni:
            self.last_rdata = 0
            self.last_rdata_defined = True
            return {"rvalid_o": 0, "rdata_o": 0, "addr_error_o": 0}

        en = inputs.get("en_i", 0) & 1
        we = inputs.get("we_i", 0) & 1
        addr = inputs.get("addr_i", 0)
        wdata = inputs.get("wdata_i", 0) & self.mask

        rvalid = 0
        addr_error = 0

        if en:
            if addr >= self.depth:
                addr_error = 1
            elif we:
                self.mem[addr] = wdata
            else:
                rvalid = 1
                if addr in self.mem:
                    self.last_rdata = self.mem[addr]
                    self.last_rdata_defined = True
                else:
                    self.last_rdata_defined = False

        return {"rvalid_o": rvalid, "rdata_o": self.last_rdata, "addr_error_o": addr_error}


SINGLE_PORT_RAM_NOTES = (
    "Synchronous full-word single-port RAM with registered read response, out-of-range address error flagging, "
    "and response-only asynchronous active-low reset."
)

SINGLE_PORT_RAM_SYNC_DEF = ComponentDef(
    id="single_port_ram_sync",
    category="memory",
    version="1.0.0",
    summary="Synchronous single-port RAM with registered read data and address error flag",
    tags=["memory", "ram", "single_port", "sram"],
    contract_anchor="single_port_ram",
    contract_doc=CONTRACT_DOC,
    phase=1,
    parameters=[
        ParamDef("W", "int unsigned", "32", "Word bit width", min_value=1, max_value=64),
        ParamDef("DEPTH", "int unsigned", "16", "Memory depth in words", min_value=2, max_value=1024),
    ],
    ports=[
        PortDef("clk_i", "in", None, "Rising-edge clock"),
        PortDef("rst_ni", "in", None, "Asynchronous active-low reset (clears response flags)"),
        PortDef("en_i", "in", None, "Port access enable"),
        PortDef("we_i", "in", None, "Write enable (1=write, 0=read)"),
        PortDef("addr_i", "in", "(((DEPTH)<=1 ? 1 : $clog2(DEPTH)) - 1):0", "Word address"),
        PortDef("wdata_i", "in", "W-1:0", "Write data word"),
        PortDef("rvalid_o", "out", None, "Registered read valid flag"),
        PortDef("rdata_o", "out", "W-1:0", "Registered read data output"),
        PortDef("addr_error_o", "out", None, "Illegal out-of-range address pulse"),
    ],
    presets={
        "default": {"W": "32", "DEPTH": "16"},
        "p1": {"W": "1", "DEPTH": "2"},
        "p2": {"W": "7", "DEPTH": "3"},
        "p3": {"W": "64", "DEPTH": "1024"},
    },
    timing=TimingInfo(latency="1", throughput="1", reset="async active-low flags only"),
    limitations=[
        "RAM contents are uninitialized before first write and are preserved across reset.",
        "Read latency is 1 clock cycle; rdata_o holds when disabled or on write/error.",
    ],
    is_stateful=True,
    check_initialized_ram=True,
    protocol="synchronous_memory",
    functional_component_id="single_port_ram",
    functional_component_name="Single-port RAM",
    contract_version="1.0.0",
    implementation_id="single_port_ram_sync",
    implementation_name="Synchronous single-port RAM",
    implementation_notes=SINGLE_PORT_RAM_NOTES,
    shared_narrative=SHARED_NARRATIVE,
    validate_params=_validate_single_port_ram,
    create_reference=lambda params: SinglePortRamRef(params),
    directed_vectors=_directed_single_port_ram,
    systemverilog="""logic [W-1:0] mem [0:DEPTH-1];

always_ff @(posedge clk_i or negedge rst_ni) begin
    if (!rst_ni) begin
        rvalid_o     <= 1'b0;
        addr_error_o <= 1'b0;
        rdata_o      <= '0;
    end else if (en_i) begin
        if (32'(addr_i) >= DEPTH) begin
            addr_error_o <= 1'b1;
            rvalid_o     <= 1'b0;
        end else if (we_i) begin
            addr_error_o <= 1'b0;
            rvalid_o     <= 1'b0;
            mem[addr_i]  <= wdata_i;
        end else begin
            addr_error_o <= 1'b0;
            rvalid_o     <= 1'b1;
            rdata_o      <= mem[addr_i];
        end
    end else begin
        addr_error_o <= 1'b0;
        rvalid_o     <= 1'b0;
    end
end
""",
)

SINGLE_PORT_RAM_FC = FunctionalComponentSpec(
    id="single_port_ram",
    name="Single-port RAM",
    category="memory",
    summary="Synchronous single-port RAM with registered reads and out-of-range address protection",
    contract_version="1.0.0",
    protocol="synchronous_memory",
    timing=TimingInfo(latency="1", throughput="1", reset="async active-low flags only"),
    narrative=SHARED_NARRATIVE,
    implementations=(
        UArchImplementationSpec(
            id="single_port_ram_sync",
            name="Synchronous single-port RAM",
            notes=SINGLE_PORT_RAM_NOTES,
            component_def=SINGLE_PORT_RAM_SYNC_DEF,
            is_default=True,
        ),
    ),
)
