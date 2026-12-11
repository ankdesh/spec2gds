# single_port_ram_sync

Synchronous single-port RAM with registered read data and address error flag

- **Functional Component**: `Single-port RAM` (`single_port_ram`, contract `1.0.0`)
- **uArch Implementation**: `Synchronous single-port RAM` (`single_port_ram_sync`)
- **VLNV**: `spec2gds.local:memory:single_port_ram_sync:1.0.0`
- **Category**: `memory`
- **Implementation**: `body_sv`
- **Licence**: `NOASSERTION`

## Functional Component Narrative

## Purpose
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
With non-power-of-two `DEPTH=3`, `addr_i=3` (`en_i=1`) pulses `addr_error_o=1, rvalid_o=0` and leaves memory unchanged; asserting `rst_ni=0` clears `rvalid_o` and `addr_error_o` while retaining written locations.

## Implementation Notes

Synchronous full-word single-port RAM with registered read response, out-of-range address error flagging, and response-only asynchronous active-low reset.

## Interface Ports

| Port | Direction | Width / Range | Description |
| --- | --- | --- | --- |
| `clk_i` | `in` | `1 (scalar)` | Rising-edge clock |
| `rst_ni` | `in` | `1 (scalar)` | Asynchronous active-low reset (clears response flags) |
| `en_i` | `in` | `1 (scalar)` | Port access enable |
| `we_i` | `in` | `1 (scalar)` | Write enable (1=write, 0=read) |
| `addr_i` | `in` | `[(((DEPTH)<=1 ? 1 : $clog2(DEPTH)) - 1):0]` | Word address |
| `wdata_i` | `in` | `[W-1:0]` | Write data word |
| `rvalid_o` | `out` | `1 (scalar)` | Registered read valid flag |
| `rdata_o` | `out` | `[W-1:0]` | Registered read data output |
| `addr_error_o` | `out` | `1 (scalar)` | Illegal out-of-range address pulse |

## Parameters

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `W` | `int unsigned` | `32` | Word bit width |
| `DEPTH` | `int unsigned` | `16` | Memory depth in words |

## Timing Characteristics

- **Latency**: 1
- **Throughput**: 1
- **Reset**: async active-low flags only

## Parameter Presets

- **`default`**: `DEPTH=16`, `W=32`
- **`p1`**: `DEPTH=2`, `W=1`
- **`p2`**: `DEPTH=3`, `W=7`
- **`p3`**: `DEPTH=1024`, `W=64`

## Implementation Limits & Notes

- RAM contents are uninitialized before first write and are preserved across reset.
- Read latency is 1 clock cycle; rdata_o holds when disabled or on write/error.
