# shift_comb

Combinational W-bit barrel shifter with logical/arithmetic modes and reserved guard

- **Functional Component**: `Shift` (`shift`, contract `1.0.0`)
- **uArch Implementation**: `Combinational barrel shifter` (`shift_comb`)
- **VLNV**: `spec2gds.local:logic:shift_comb:1.0.0`
- **Category**: `logic`
- **Implementation**: `body_sv`
- **Licence**: `NOASSERTION`

## Functional Component Narrative

## Purpose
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
Shift amount `amount_i >= W` produces the full fill word (`0` in logical modes or `4'b1111`/`4'b0000` in arithmetic right), and `mode_i=2'b11` returns `0` even for non-zero `data_i`.

## Implementation Notes

Combinational barrel shifter supporting logical left, logical right, arithmetic right, saturating shift-amount fill for amount_i >= W, and zero output on reserved mode 2'b11.

## Interface Ports

| Port | Direction | Width / Range | Description |
| --- | --- | --- | --- |
| `data_i` | `in` | `[W-1:0]` | Input data word |
| `amount_i` | `in` | `[((((W+1))<=1 ? 1 : $clog2(W+1)) - 1):0]` | Shift amount (0..W+) |
| `mode_i` | `in` | `[1:0]` | 00=LSL, 01=LSR, 10=ASR, 11=reserved (0) |
| `data_o` | `out` | `[W-1:0]` | Shifted output word |

## Parameters

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `W` | `int unsigned` | `32` | Data width in bits |

## Timing Characteristics

- **Latency**: 0
- **Throughput**: 1
- **Reset**: none

## Parameter Presets

- **`default`**: `W=32`
- **`p1`**: `W=1`
- **`p2`**: `W=4`
- **`p3`**: `W=64`

## Implementation Limits & Notes

- Combinational only; no clock or reset.
- Mode 2'b11 is reserved and always outputs zero.
