# arbiter_param

Parameterized N-way fixed-priority or round-robin arbiter with accepted-grant advance

- **Functional Component**: `Arbiter` (`arbiter`, contract `1.0.0`)
- **uArch Implementation**: `Parameterized fixed/round-robin arbiter` (`arbiter_param`)
- **VLNV**: `spec2gds.local:sequential:arbiter_param:1.0.0`
- **Category**: `sequential`
- **Implementation**: `body_sv`
- **Licence**: `NOASSERTION`

## Functional Component Narrative

## Purpose
Select one requester from `N` request lines using either round-robin (default) or fixed lowest-index priority, emitting a one-hot grant and grant-valid indicator.

## Port Directions and Widths
- `clk_i` (in, 1-bit scalar): Rising-edge clock.
- `rst_ni` (in, 1-bit scalar): Active-low reset.
- `req_i` (in, `N-1:0`): Bitmask of active requesters.
- `advance_i` (in, 1-bit scalar): Grant acceptance handshake; round-robin priority advances only when `valid_o && advance_i`.
- `grant_o` (out, `N-1:0`): One-hot grant output (all zero when idle or during reset).
- `valid_o` (out, 1-bit scalar): High when `rst_ni=1` and at least one bit of `req_i` is high.

## Parameter Defaults and Legal Values
- `N` (`int unsigned`, default `4`, legal `[1..16]`): Number of request lines.
- `ROUND_ROBIN` (`int unsigned`, default `1`, legal `[0..1]`): `1` for round-robin priority, `0` for fixed lowest-index priority.

## Numeric and State Behavior
Evaluates `grant_o` and `valid_o` combinationally from `req_i` and the registered round-robin pointer `ptr_q`. When `ROUND_ROBIN=0`, always selects the lowest asserted bit in `req_i`. When `ROUND_ROBIN=1`, searches cyclically starting from `ptr_q` (reset `0`) and advances `ptr_q` to `(granted_index + 1) mod N` on a rising edge only when `valid_o && advance_i` is true; stalled (`advance_i=0`) or idle (`req_i=0`) cycles hold `ptr_q`.

## Clock and Reset
Priority state updates on `posedge clk_i` with asynchronous active-low `rst_ni`. When `rst_ni=0`, `grant_o` and `valid_o` are cleared to zero and `ptr_q` resets to `0`.

## Latency and Throughput
0 clock cycles combinational grant latency from `req_i`; up to 1 accepted grant per clock edge (throughput 1).

## Error Cases
Invalid `N` outside `[1..16]` or `ROUND_ROBIN` outside `{0, 1}` is rejected before RTL execution.

## Worked Example
With `N=4, ROUND_ROBIN=1` and continuously asserted `req_i=4'b0011` and `advance_i=1`: the first accepted grant is `4'b0001` (index 0, advancing pointer to 1); the next accepted grant is `4'b0010` (index 1, advancing pointer to 2, which wraps across unused indices 2 and 3 back to 0 on subsequent cycles).

## Boundary Case
Idle (`req_i=0`), stalled grant (`advance_i=0` keeps priority pointer unchanged), `N=1`, and asserting `rst_ni=0` mid-request clears `grant_o`/`valid_o` and restores initial priority `0`.

## Implementation Notes

Combinational grant generation with registered round-robin priority pointer updated on accepted grants.

## Interface Ports

| Port | Direction | Width / Range | Description |
| --- | --- | --- | --- |
| `clk_i` | `in` | `1 (scalar)` | Rising-edge clock |
| `rst_ni` | `in` | `1 (scalar)` | Active-low reset |
| `req_i` | `in` | `[N-1:0]` | Requester mask |
| `advance_i` | `in` | `1 (scalar)` | Grant accepted handshake |
| `grant_o` | `out` | `[N-1:0]` | One-hot grant vector |
| `valid_o` | `out` | `1 (scalar)` | Grant valid flag |

## Parameters

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `N` | `int unsigned` | `4` | Number of request lines |
| `ROUND_ROBIN` | `int unsigned` | `1` | 1 for round-robin (default), 0 for fixed lowest-index |

## Timing Characteristics

- **Latency**: 0
- **Throughput**: 1
- **Reset**: async active-low

## Parameter Presets

- **`default`**: `N=4`, `ROUND_ROBIN=1`
- **`p1`**: `N=1`, `ROUND_ROBIN=1`
- **`p2`**: `N=3`, `ROUND_ROBIN=0`
- **`p3`**: `N=16`, `ROUND_ROBIN=1`

## Implementation Limits & Notes

- grant_o and valid_o are combinational functions of req_i, rst_ni, and the registered priority pointer.
- In ROUND_ROBIN=0 mode, priority is fixed to lowest index and advance_i has no effect.
