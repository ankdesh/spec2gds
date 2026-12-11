# divide_comb

Combinational W-bit restoring integer divider with zero and overflow flags

- **Functional Component**: `Divide` (`divide`, contract `1.0.0`)
- **uArch Implementation**: `Combinational restoring divider` (`divide_comb`)
- **VLNV**: `spec2gds.local:arithmetic:divide_comb:1.0.0`
- **Category**: `arithmetic`
- **Implementation**: `body_sv`
- **Licence**: `NOASSERTION`

## Functional Component Narrative

## Purpose
Divide a W-bit dividend by a W-bit divisor combinationally, returning a W-bit quotient, a W-bit remainder, and separate flags for divide-by-zero and signed overflow.

## Port Directions and Widths
- `dividend_i` (in, `W-1:0`): W-bit dividend.
- `divisor_i` (in, `W-1:0`): W-bit divisor.
- `quotient_o` (out, `W-1:0`): W-bit integer quotient truncated toward zero.
- `remainder_o` (out, `W-1:0`): W-bit integer remainder with the dividend's sign.
- `div_zero_o` (out, 1-bit scalar): Asserted when `divisor_i == 0`.
- `overflow_o` (out, 1-bit scalar): Asserted when `SIGNED=1`, `dividend_i == -2**(W-1)`, and `divisor_i == -1`.

## Parameter Defaults and Legal Values
- `W` (`int unsigned`, default `16`, legal `[2..32]`): Operand and result bit width.
- `SIGNED` (`int unsigned`, default `0`, legal `[0..1]`): `0` for unsigned division, `1` for signed two's-complement division.

## Numeric and State Behavior
Purely combinational restoring integer division. Signed division truncates the quotient toward zero and assigns the remainder the same sign as `dividend_i`, preserving `quotient_o * divisor_i + remainder_o == dividend_i` for all non-exceptional inputs.

## Clock and Reset
None. Combinational operation with no internal state or reset.

## Latency and Throughput
0 clock cycles latency; combinational evaluation every cycle (throughput 1).

## Error Cases
Divide-by-zero sets `div_zero_o=1`, `overflow_o=0`, `quotient_o=0`, `remainder_o=dividend_i`. Signed minimum divided by `-1` sets `overflow_o=1`, `div_zero_o=0`, `quotient_o=-2**(W-1)`, `remainder_o=0`. Invalid `W` outside `[2..32]` or `SIGNED` outside `{0, 1}` is rejected before RTL execution.

## Worked Example
In signed mode (`SIGNED=1`), `-7 / 3` returns `quotient_o=-2`, `remainder_o=-1`, `div_zero_o=0`, `overflow_o=0` (at `W=4`, `quotient_o=4'b1110`, `remainder_o=4'b1111`).

## Boundary Case
Divide-by-zero (`x / 0 -> q=0, r=x, div_zero_o=1`) and signed minimum divided by `-1` (`-8 / -1 -> q=-8, r=0, overflow_o=1` at `W=4`).

## Implementation Notes

Combinational restoring divider computing unsigned magnitude division with explicit sign restoration and dedicated divide-by-zero and signed-overflow exception guards.

## Interface Ports

| Port | Direction | Width / Range | Description |
| --- | --- | --- | --- |
| `dividend_i` | `in` | `[W-1:0]` | Dividend input |
| `divisor_i` | `in` | `[W-1:0]` | Divisor input |
| `quotient_o` | `out` | `[W-1:0]` | Quotient output (truncated toward zero) |
| `remainder_o` | `out` | `[W-1:0]` | Remainder output (dividend sign) |
| `div_zero_o` | `out` | `1 (scalar)` | Divide-by-zero flag |
| `overflow_o` | `out` | `1 (scalar)` | Signed min / -1 overflow flag |

## Parameters

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `W` | `int unsigned` | `16` | Dividend and divisor width in bits |
| `SIGNED` | `int unsigned` | `0` | 0 for unsigned, 1 for signed two's complement |

## Timing Characteristics

- **Latency**: 0
- **Throughput**: 1
- **Reset**: none

## Parameter Presets

- **`default`**: `SIGNED=0`, `W=16`
- **`p1`**: `SIGNED=1`, `W=2`
- **`p2`**: `SIGNED=1`, `W=4`
- **`p3`**: `SIGNED=1`, `W=32`

## Implementation Limits & Notes

- Combinational restoring loop scales in combinational logic depth with W.
- Divide-by-zero yields quotient=0, remainder=dividend_i, div_zero_o=1.
- Signed minimum / -1 yields quotient=signed minimum, remainder=0, overflow_o=1.
