# register_dff

W-bit enabled D flip-flop register with asynchronous active-low reset

- **Functional Component**: `Register` (`register`, contract `1.0.0`)
- **uArch Implementation**: `Enabled D flip-flop register` (`register_dff`)
- **VLNV**: `spec2gds.local:sequential:register_dff:1.0.0`
- **Category**: `sequential`
- **Implementation**: `body_sv`
- **Licence**: `NOASSERTION`

## Functional Component Narrative

## Purpose
Capture a W-bit input on a rising clock edge when enable is high, hold the output when enable is low, and clear to zero on reset.

## Port Directions and Widths
- `clk_i` (in, 1-bit scalar): Rising-edge clock.
- `rst_ni` (in, 1-bit scalar): Active-low asynchronous reset.
- `en_i` (in, 1-bit scalar): Capture enable.
- `d_i` (in, `W-1:0`): Input data word.
- `q_o` (out, `W-1:0`): Registered output word.

## Parameter Defaults and Legal Values
- `W` (`int unsigned`, default `32`, legal `[1..64]`): Register width in bits.

## Numeric and State Behavior
Holds one W-bit register `q_o`. On rising `clk_i` when `rst_ni=1`: if `en_i=1`, captures `d_i`; if `en_i=0`, preserves the existing `q_o` regardless of changes on `d_i`.

## Clock and Reset
Updates on `posedge clk_i` with asynchronous active-low `rst_ni`. Reset clears `q_o` to zero and takes precedence over `en_i`.

## Latency and Throughput
1 clock cycle latency from accepted input (`en_i=1`) to `q_o`; throughput 1 update per clock edge.

## Error Cases
Invalid `W` outside `[1..64]` is rejected before RTL execution.

## Worked Example
Drive `d_i=0x5A, en_i=1` before a rising edge -> `q_o` becomes `0x5A`. Next, set `en_i=0` and change `d_i=0xA5` across rising edges -> `q_o` holds `0x5A`.

## Boundary Case
Asserting `rst_ni=0` while `en_i=1` and `d_i != 0` clears `q_o` to zero.

## Implementation Notes

Standard D flip-flop register with synchronous capture enable and asynchronous active-low reset.

## Interface Ports

| Port | Direction | Width / Range | Description |
| --- | --- | --- | --- |
| `clk_i` | `in` | `1 (scalar)` | Rising-edge clock |
| `rst_ni` | `in` | `1 (scalar)` | Asynchronous active-low reset |
| `en_i` | `in` | `1 (scalar)` | Capture enable |
| `d_i` | `in` | `[W-1:0]` | Input data word |
| `q_o` | `out` | `[W-1:0]` | Registered output word |

## Parameters

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `W` | `int unsigned` | `32` | Register width in bits |

## Timing Characteristics

- **Latency**: 1
- **Throughput**: 1
- **Reset**: async active-low

## Parameter Presets

- **`default`**: `W=32`
- **`p1`**: `W=1`
- **`p2`**: `W=7`
- **`p3`**: `W=64`

## Implementation Limits & Notes

- Reset clears q_o asynchronously to zero and takes precedence over en_i.
