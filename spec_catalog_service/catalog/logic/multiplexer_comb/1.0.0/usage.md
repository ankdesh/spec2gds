# multiplexer_comb

Combinational N-to-1 packed-lane multiplexer with out-of-range zero guard

- **Functional Component**: `Multiplexer` (`multiplexer`, contract `1.0.0`)
- **uArch Implementation**: `Packed-lane combinational multiplexer` (`multiplexer_comb`)
- **VLNV**: `spec2gds.local:logic:multiplexer_comb:1.0.0`
- **Category**: `logic`
- **Implementation**: `body_sv`
- **Licence**: `NOASSERTION`

## Functional Component Narrative

## Purpose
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
With `N=3` (`sel_i` is 2 bits wide), the invalid selection `sel_i=3` outputs `0`.

## Implementation Notes

Combinational LSB-first packed-vector multiplexer returning zero on out-of-range selections.

## Interface Ports

| Port | Direction | Width / Range | Description |
| --- | --- | --- | --- |
| `data_i` | `in` | `[(N*W)-1:0]` | Packed input lanes (lane 0 at LSBs) |
| `sel_i` | `in` | `[(((N)<=1 ? 1 : $clog2(N)) - 1):0]` | Lane select index |
| `data_o` | `out` | `[W-1:0]` | Selected lane output or zero if out-of-range |

## Parameters

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `W` | `int unsigned` | `32` | Lane bit width |
| `N` | `int unsigned` | `4` | Number of packed lanes |

## Timing Characteristics

- **Latency**: 0
- **Throughput**: 1
- **Reset**: none

## Parameter Presets

- **`default`**: `N=4`, `W=32`
- **`p1`**: `N=2`, `W=1`
- **`p2`**: `N=3`, `W=8`
- **`p3`**: `N=16`, `W=64`

## Implementation Limits & Notes

- Purely combinational; out-of-range sel_i >= N produces zero.
