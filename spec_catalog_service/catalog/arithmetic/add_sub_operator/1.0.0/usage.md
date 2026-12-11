# add_sub_operator

Combinational W-bit adder/subtractor using SystemVerilog arithmetic operators

- **Functional Component**: `Add/subtract` (`add_sub`, contract `1.0.0`)
- **uArch Implementation**: `SystemVerilog operator` (`add_sub_operator`)
- **VLNV**: `spec2gds.local:arithmetic:add_sub_operator:1.0.0`
- **Category**: `arithmetic`
- **Implementation**: `body_sv`
- **Licence**: `NOASSERTION`

## Functional Component Narrative

## Purpose
Add or subtract two W-bit operands under `sub_i` control, returning the low W bits of the result along with an unsigned carry/no-borrow flag and a signed two's-complement overflow flag.

## Port Directions and Widths
- `a_i` (in, `W-1:0`): First W-bit operand.
- `b_i` (in, `W-1:0`): Second W-bit operand.
- `sub_i` (in, 1-bit scalar): Operation select (`0` = addition `a_i + b_i`, `1` = subtraction `a_i - b_i`).
- `result_o` (out, `W-1:0`): Low W bits of sum or difference.
- `carry_o` (out, 1-bit scalar): Unsigned carry-out on addition, or no-borrow (`a_i >= b_i`) on subtraction.
- `overflow_o` (out, 1-bit scalar): Signed two's-complement overflow indicator.

## Parameter Defaults and Legal Values
- `W` (`int unsigned`, default `32`, legal `[1..64]`): Operand and result bit width.

## Numeric and State Behavior
Purely combinational arithmetic. For `sub_i=0`, computes unsigned `(a_i + b_i) mod 2**W`; `carry_o` is bit `W` of the `(W+1)`-bit unsigned sum, and `overflow_o` asserts when both operands share the same sign bit and `result_o` has the opposite sign bit. For `sub_i=1`, computes `(a_i - b_i) mod 2**W`; `carry_o` asserts when unsigned `a_i >= b_i` (no unsigned borrow), and `overflow_o` asserts when `a_i` and `b_i` have opposite sign bits and `result_o` differs in sign from `a_i`.

## Clock and Reset
None. Combinational operation with no internal state or reset.

## Latency and Throughput
0 clock cycles latency; combinational evaluation every cycle (throughput 1).

## Error Cases
Invalid `W` outside `[1..64]` is rejected before RTL generation and simulation.

## Worked Example
For `W=4`, `a_i=3 (4'b0011)`, `b_i=5 (4'b0101)`, `sub_i=1`: `3 - 5` wraps modulo 16 to `result_o=14 (4'b1110)`, `carry_o=0` (unsigned borrow occurred), `overflow_o=0` (`+3 - +5 = -2` fits in signed 4-bit `[-8..7]`).

## Boundary Case
Maximum unsigned addition at `W=4`: `15 + 15` (`4'b1111 + 4'b1111`) yields `result_o=14 (4'b1110)`, `carry_o=1`, `overflow_o=0` (`-1 + -1 = -2`). Signed overflow at `W=4`: `7 + 1` yields `result_o=8 (-8)`, `carry_o=0`, `overflow_o=1`; `-8 - 1` yields `result_o=7`, `carry_o=0`, `overflow_o=1`.

## Implementation Notes

Baseline implementation using native SystemVerilog addition/subtraction operators with explicit (W+1)-bit unsigned intermediate expansion.

## Interface Ports

| Port | Direction | Width / Range | Description |
| --- | --- | --- | --- |
| `a_i` | `in` | `[W-1:0]` | First operand |
| `b_i` | `in` | `[W-1:0]` | Second operand |
| `sub_i` | `in` | `1 (scalar)` | Subtract select (0: add, 1: subtract) |
| `result_o` | `out` | `[W-1:0]` | Low W bits of sum or difference |
| `carry_o` | `out` | `1 (scalar)` | Unsigned carry-out (add) or no-borrow (sub, a >= b) |
| `overflow_o` | `out` | `1 (scalar)` | Signed two's-complement overflow flag |

## Parameters

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `W` | `int unsigned` | `32` | Operand and result bit width |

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

- Purely combinational arithmetic; no clock or reset.
- carry_o represents unsigned carry-out on addition and no-borrow (a_i >= b_i) on subtraction.
