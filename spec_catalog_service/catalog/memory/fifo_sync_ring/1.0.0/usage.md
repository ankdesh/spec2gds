# fifo_sync_ring

Synchronous single-clock FIFO with ready/valid handshakes and occupancy reporting

- **Functional Component**: `FIFO` (`fifo`, contract `1.0.0`)
- **uArch Implementation**: `Single-clock ring-buffer FIFO` (`fifo_sync_ring`)
- **VLNV**: `spec2gds.local:memory:fifo_sync_ring:1.0.0`
- **Category**: `memory`
- **Implementation**: `body_sv`
- **Licence**: `NOASSERTION`

## Functional Component Narrative

## Purpose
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
`DEPTH=1` (alternating push/pop cadence), pointer wrap across non-power-of-two `DEPTH=3`, stall output stability (`m_ready_i=0`), and reset while occupied.

## Implementation Notes

Single-clock ring-buffer FIFO with non-fall-through registered storage and explicit occupancy level_o.

## Interface Ports

| Port | Direction | Width / Range | Description |
| --- | --- | --- | --- |
| `clk_i` | `in` | `1 (scalar)` | Rising-edge clock |
| `rst_ni` | `in` | `1 (scalar)` | Asynchronous active-low reset |
| `s_valid_i` | `in` | `1 (scalar)` | Input stream valid |
| `s_data_i` | `in` | `[W-1:0]` | Input stream data |
| `s_ready_o` | `out` | `1 (scalar)` | Input stream ready |
| `m_valid_o` | `out` | `1 (scalar)` | Output stream valid |
| `m_data_o` | `out` | `[W-1:0]` | Output stream data |
| `m_ready_i` | `in` | `1 (scalar)` | Output stream ready |
| `level_o` | `out` | `[(((DEPTH+1)<=1 ? 1 : $clog2(DEPTH+1)) - 1):0]` | Current occupancy count |

## Parameters

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `W` | `int unsigned` | `32` | Data width in bits |
| `DEPTH` | `int unsigned` | `4` | FIFO capacity in words |

## Timing Characteristics

- **Latency**: 1
- **Throughput**: 1
- **Reset**: async active-low

## Parameter Presets

- **`default`**: `DEPTH=4`, `W=32`
- **`p1`**: `DEPTH=1`, `W=1`
- **`p2`**: `DEPTH=3`, `W=7`
- **`p3`**: `DEPTH=256`, `W=64`

## Implementation Limits & Notes

- No combinational fall-through: accepted words appear on the next clock edge.
- Full pop frees a slot for the following cycle (s_ready_o depends only on registered occupancy and rst_ni).
