# compare_comb

Combinational W-bit signed/unsigned comparator with mutually exclusive lt/eq/gt

- **Functional Component**: `Compare` (`compare`, contract `1.0.0`)
- **uArch Implementation**: `Combinational comparator` (`compare_comb`)
- **VLNV**: `spec2gds.local:arithmetic:compare_comb:1.0.0`
- **Category**: `arithmetic`
- **Implementation**: `body_sv`
- **Licence**: `NOASSERTION`

## Functional Component Narrative

## Purpose
Compare two W-bit operands according to `SIGNED` and assert exactly one of less-than, equal, or greater-than.

## Port Directions and Widths
- `a_i` (in, `W-1:0`): First operand.
- `b_i` (in, `W-1:0`): Second operand.
- `lt_o` (out, 1-bit scalar): High iff `a_i < b_i`.
- `eq_o` (out, 1-bit scalar): High iff `a_i == b_i`.
- `gt_o` (out, 1-bit scalar): High iff `a_i > b_i`.

## Parameter Defaults and Legal Values
- `W` (`int unsigned`, default `32`, legal `[1..64]`): Operand width in bits.
- `SIGNED` (`int unsigned`, default `0`, legal `[0..1]`): `0` for unsigned comparison, `1` for signed two's-complement comparison.

## Numeric and State Behavior
Purely combinational comparison. Exactly one of `{lt_o, eq_o, gt_o}` is high for every input pair.

## Clock and Reset
None. Combinational operation with no internal state or reset.

## Latency and Throughput
0 clock cycles latency; combinational evaluation every cycle (throughput 1).

## Error Cases
Invalid `W` outside `[1..64]` or `SIGNED` outside `{0, 1}` is rejected before RTL execution.

## Worked Example
At `W=4` comparing `4'b1111` against `4'b0001`: `SIGNED=1` (`-1 < +1`) asserts `lt_o=1`; `SIGNED=0` (`15 > 1`) asserts `gt_o=1`.

## Boundary Case
Equality (`a_i == b_i`) and signed extremes (`-2**(W-1)` vs `2**(W-1)-1`, and `W=1, SIGNED=1` comparing `-1` (`1'b1`) vs `0` (`1'b0`)).

## Implementation Notes

Combinational magnitude and signed two's-complement comparator asserting one-hot lt_o, eq_o, or gt_o.

## Interface Ports

| Port | Direction | Width / Range | Description |
| --- | --- | --- | --- |
| `a_i` | `in` | `[W-1:0]` | First operand |
| `b_i` | `in` | `[W-1:0]` | Second operand |
| `lt_o` | `out` | `1 (scalar)` | Less-than indicator (a_i < b_i) |
| `eq_o` | `out` | `1 (scalar)` | Equality indicator (a_i == b_i) |
| `gt_o` | `out` | `1 (scalar)` | Greater-than indicator (a_i > b_i) |

## Parameters

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `W` | `int unsigned` | `32` | Operand width in bits |
| `SIGNED` | `int unsigned` | `0` | 0 for unsigned, 1 for signed two's complement |

## Timing Characteristics

- **Latency**: 0
- **Throughput**: 1
- **Reset**: none

## Parameter Presets

- **`default`**: `SIGNED=0`, `W=32`
- **`p1`**: `SIGNED=1`, `W=1`
- **`p2`**: `SIGNED=0`, `W=4`
- **`p3`**: `SIGNED=1`, `W=4`
- **`p4`**: `SIGNED=1`, `W=64`

## Implementation Limits & Notes

- Combinational only; outputs are mutually exclusive and exhaustive (one-hot).
