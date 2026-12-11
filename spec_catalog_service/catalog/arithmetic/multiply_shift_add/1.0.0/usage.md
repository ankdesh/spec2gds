# multiply_shift_add

Combinational full-precision W-bit multiplier using shift-and-add accumulation

- **Functional Component**: `Multiply` (`multiply`, contract `1.0.0`)
- **uArch Implementation**: `Shift-and-add` (`multiply_shift_add`)
- **VLNV**: `spec2gds.local:arithmetic:multiply_shift_add:1.0.0`
- **Category**: `arithmetic`
- **Implementation**: `body_sv`
- **Licence**: `NOASSERTION`

## Functional Component Narrative

## Purpose
Multiply two W-bit operands and return their exact 2W-bit product in either unsigned or two's-complement signed mode.

## Port Directions and Widths
- `a_i` (in, `W-1:0`): First W-bit multiplicand.
- `b_i` (in, `W-1:0`): Second W-bit multiplier.
- `product_o` (out, `(2*W)-1:0`): Exact full-precision 2W-bit product.

## Parameter Defaults and Legal Values
- `W` (`int unsigned`, default `16`, legal `[1..32]`): Operand width in bits.
- `SIGNED` (`int unsigned`, default `0`, legal `[0..1]`): `0` for unsigned operands, `1` for signed two's-complement operands.

## Numeric and State Behavior
Purely combinational multiplication without truncation. When `SIGNED=0`, treats `a_i` and `b_i` as unsigned integers in `[0..2**W-1]`. When `SIGNED=1`, treats `a_i` and `b_i` as two's-complement integers in `[-2**(W-1)..2**(W-1)-1]` and produces the exact signed 2W-bit product.

## Clock and Reset
None. Combinational operation with no internal state or reset.

## Latency and Throughput
0 clock cycles latency; combinational evaluation every cycle (throughput 1).

## Error Cases
Invalid `W` outside `[1..32]` or `SIGNED` outside `{0, 1}` is rejected before RTL generation and simulation.

## Worked Example
In 4-bit signed mode (`W=4, SIGNED=1`), `-8 * -8` (`a_i=4'b1000`, `b_i=4'b1000`) returns `product_o=64` (`8'b0100_0000`).

## Boundary Case
Zero (`0 * x = 0`), multiplicative identity (`1 * x`), maximum unsigned product (`(2**W - 1)**2`), and signed minimum times minimum (`(-2**(W-1))**2`, including `W=1, SIGNED=1` where `-1 * -1 = +1`).

## Implementation Notes

Combinational shift-and-add partial-product multiplier avoiding '*' by accumulating shifted 2W-bit terms and subtracting the MSB partial product when SIGNED=1.

## Interface Ports

| Port | Direction | Width / Range | Description |
| --- | --- | --- | --- |
| `a_i` | `in` | `[W-1:0]` | First multiplicand operand |
| `b_i` | `in` | `[W-1:0]` | Second multiplicand operand |
| `product_o` | `out` | `[(2*W)-1:0]` | Exact 2W-bit product |

## Parameters

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `W` | `int unsigned` | `16` | Operand data width in bits |
| `SIGNED` | `int unsigned` | `0` | 0 for unsigned, 1 for signed two's complement |

## Timing Characteristics

- **Latency**: 0
- **Throughput**: 1
- **Reset**: none

## Parameter Presets

- **`default`**: `SIGNED=0`, `W=16`
- **`p1`**: `SIGNED=1`, `W=1`
- **`p2`**: `SIGNED=1`, `W=4`
- **`p3`**: `SIGNED=1`, `W=32`

## Implementation Limits & Notes

- Purely combinational full-precision product (2W bits) with no truncation.
