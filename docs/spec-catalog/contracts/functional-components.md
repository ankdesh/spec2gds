# Spec Catalog Functional Component Contracts

Normative contracts for the hierarchical Functional Component catalog.
Apply the [common hardware and verification rules](../common-rules.md).

## Stage 1 Functional Components

### add_sub

- **Name**: Add/subtract
- **Category**: `arithmetic`
- **Contract version**: `1.0.0`
- **Parameters**: `W=32 [1..64]`
- **Ports**: `I(a_i:W, b_i:W, sub_i:1); O(result_o:W, carry_o:1, overflow_o:1)`
- **Protocol & timing**: `combinational`; latency `0`, throughput `1`, reset `none`.
- **Behavior**: When `sub_i=0`, computes `a_i + b_i` returning the low `W` bits in `result_o` and unsigned carry-out in `carry_o`. When `sub_i=1`, computes `a_i - b_i` returning the low `W` bits in `result_o` and no-borrow (`a_i >= b_i`) in `carry_o`. `overflow_o` reports signed two's-complement overflow for the selected operation.
- **Worked example**: For `W=4`, `a_i=3`, `b_i=5`, `sub_i=1`: `result_o=14`, `carry_o=0`, `overflow_o=0`.
- **Boundary case**: Maximum unsigned addition (`15 + 15 = 14, carry_o=1` at `W=4`) and signed overflow (`7 + 1 = -8, overflow_o=1` and `-8 - 1 = +7, overflow_o=1`).

### multiply

- **Name**: Multiply
- **Category**: `arithmetic`
- **Contract version**: `1.0.0`
- **Parameters**: `W=16 [1..32]`, `SIGNED=0 [0..1]`
- **Ports**: `I(a_i:W, b_i:W); O(product_o:2*W)`
- **Protocol & timing**: `combinational`; latency `0`, throughput `1`, reset `none`.
- **Behavior**: Returns the exact `2*W`-bit product of `a_i` and `b_i` interpreted as unsigned when `SIGNED=0` or signed two's complement when `SIGNED=1`.
- **Worked example**: For `W=4`, `SIGNED=1`, `a_i=-8 (4'b1000)`, `b_i=-8 (4'b1000)`: `product_o=64 (8'b0100_0000)`.
- **Boundary case**: Zero, one (`1`), and minimum/maximum values in both signedness modes including `W=1, SIGNED=1` (`-1 * -1 = +1`).

### divide

- **Name**: Divide
- **Category**: `arithmetic`
- **Contract version**: `1.0.0`
- **Parameters**: `W=16 [2..32]`, `SIGNED=0 [0..1]`
- **Ports**: `I(dividend_i:W, divisor_i:W); O(quotient_o:W, remainder_o:W, div_zero_o:1, overflow_o:1)`
- **Protocol & timing**: `combinational`; latency `0`, throughput `1`, reset `none`.
- **Behavior**: Combinational integer division. Signed division (`SIGNED=1`) truncates quotient toward zero and gives `remainder_o` the dividend's sign. Divide-by-zero sets `div_zero_o=1`, `overflow_o=0`, `quotient_o=0`, `remainder_o=dividend_i`. Signed minimum (`-2**(W-1)`) divided by `-1` sets `overflow_o=1`, `div_zero_o=0`, `quotient_o=signed_min`, `remainder_o=0`.
- **Worked example**: For `W=4`, `SIGNED=1`, `-7 / 3`: `quotient_o=-2`, `remainder_o=-1`, `div_zero_o=0`, `overflow_o=0`.
- **Boundary case**: Divide-by-zero (`divisor_i=0`) and signed minimum divided by `-1` (`-8 / -1 = -8, rem 0, overflow_o=1` at `W=4`).

### shift

- **Name**: Shift
- **Category**: `logic`
- **Contract version**: `1.0.0`
- **Parameters**: `W=32 [1..64]`
- **Ports**: `I(data_i:W, amount_i:L(W+1), mode_i:2); O(data_o:W)`
- **Protocol & timing**: `combinational`; latency `0`, throughput `1`, reset `none`.
- **Behavior**: Shifts `data_i` by `amount_i`: `mode_i=2'b00` logical left (zero fill), `mode_i=2'b01` logical right (zero fill), `mode_i=2'b10` arithmetic right (sign fill `data_i[W-1]`), `mode_i=2'b11` reserved (returns `0`). Amounts `>= W` return the fill word (`0` for logical modes, `{W{data_i[W-1]}}` for arithmetic right).
- **Worked example**: For `W=4`, `data_i=4'b1000`, `amount_i=1`: logical right (`mode_i=2'b01`) returns `4'b0100`; arithmetic right (`mode_i=2'b10`) returns `4'b1100`.
- **Boundary case**: `amount_i = W` and larger encodings (`amount_i > W`), reserved `mode_i = 2'b11` returning `0`, and `W=1`.

### compare

- **Name**: Compare
- **Category**: `arithmetic`
- **Contract version**: `1.0.0`
- **Parameters**: `W=32 [1..64]`, `SIGNED=0 [0..1]`
- **Ports**: `I(a_i:W, b_i:W); O(lt_o:1, eq_o:1, gt_o:1)`
- **Protocol & timing**: `combinational`; latency `0`, throughput `1`, reset `none`.
- **Behavior**: Compares `a_i` and `b_i` as unsigned (`SIGNED=0`) or two's complement signed (`SIGNED=1`). Exactly one of `lt_o`, `eq_o`, `gt_o` is asserted.
- **Worked example**: For `W=4`, `a_i=4'b1111`, `b_i=4'b0001`: `SIGNED=1` asserts `lt_o=1` (`-1 < 1`); `SIGNED=0` asserts `gt_o=1` (`15 > 1`).
- **Boundary case**: Equality (`a_i == b_i`) and signed extremes (`-2**(W-1)` vs `2**(W-1)-1`).

### multiplexer

- **Name**: Multiplexer
- **Category**: `logic`
- **Contract version**: `1.0.0`
- **Parameters**: `W=32 [1..64]`, `N=4 [2..16]`
- **Ports**: `I(data_i:N*W, sel_i:L(N)); O(data_o:W)`
- **Protocol & timing**: `combinational`; latency `0`, throughput `1`, reset `none`.
- **Behavior**: Selects lane `sel_i` from `N` packed `W`-bit lanes (lane `0` at least-significant bits `[W-1:0]`). Any `sel_i >= N` outputs `0`.
- **Worked example**: For `N=3`, `W=8`, packed lanes `[4, 9, 2]` (`lane 0=4, lane 1=9, lane 2=2`): `sel_i=1` outputs `9`.
- **Boundary case**: Out-of-range `sel_i=3` with `N=3` outputs `0`.

### register

- **Name**: Register
- **Category**: `sequential`
- **Contract version**: `1.0.0`
- **Parameters**: `W=32 [1..64]`
- **Ports**: `CLK; I(en_i:1, d_i:W); O(q_o:W)`
- **Protocol & timing**: `clocked`; latency `1`, throughput `1`, reset `async active-low`.
- **Behavior**: Asynchronous active-low reset (`rst_ni=0`) clears `q_o` to `0` regardless of `en_i`. On rising `clk_i` when `rst_ni=1`, `en_i=1` captures `d_i` into `q_o`; `en_i=0` holds `q_o`.
- **Worked example**: Assert `en_i=1, d_i=0xA5` before a rising clock edge -> `q_o` updates to `0xA5`; drop `en_i=0` and change `d_i=0x5A` -> `q_o` holds `0xA5`.
- **Boundary case**: Asserting `rst_ni=0` while `en_i=1` and `d_i` is non-zero clears `q_o` to `0`.

### arbiter

- **Name**: Arbiter
- **Category**: `sequential`
- **Contract version**: `1.0.0`
- **Parameters**: `N=4 [1..16]`, `ROUND_ROBIN=1 [0..1]`
- **Ports**: `CLK; I(req_i:N, advance_i:1); O(grant_o:N, valid_o:1)`
- **Protocol & timing**: `clocked_arbiter`; latency `0` (combinational grant, registered pointer), throughput `1`, reset `async active-low`.
- **Behavior**: Chooses one requester from `req_i`. When `rst_ni=0`, clears `grant_o=0`, `valid_o=0`, and restores priority pointer to `0`. When `ROUND_ROBIN=0`, fixed priority selects lowest asserted bit in `req_i`. When `ROUND_ROBIN=1`, searches cyclically from the priority pointer and advances the pointer to `(granted_idx + 1) mod N` on a rising edge only when `valid_o && advance_i`.
- **Worked example**: With `N=4, ROUND_ROBIN=1` and continuous `req_i=4'b0011`, accepted grants (`advance_i=1`) alternate between `4'b0001` (index 0) and `4'b0010` (index 1).
- **Boundary case**: Idle (`req_i=0` -> `valid_o=0`), stalled (`advance_i=0` holds priority pointer), and `N=1`.

### fifo

- **Name**: FIFO
- **Category**: `memory`
- **Contract version**: `1.0.0`
- **Parameters**: `W=32 [1..64]`, `DEPTH=4 [1..256]`
- **Ports**: `CLK; S(W); M(W); O(level_o:C(DEPTH))`
- **Protocol & timing**: `ready_valid`; latency `1`, throughput `1`, reset `async active-low`.
- **Behavior**: Synchronous single-clock FIFO with no combinational fall-through. `s_ready_o = rst_ni && (level_o < DEPTH)`; `m_valid_o = (level_o > 0)`. A word accepted into an empty FIFO appears at `m_data_o` after the rising edge. Full pop does not admit a same-edge push until space becomes visible. `m_data_o` and `m_valid_o` remain stable while `m_ready_i=0`. Reset empties the FIFO (`level_o=0`, `m_valid_o=0`).
- **Worked example**: Push `0x11` then `0x22` on consecutive cycles; `m_valid_o=1, m_data_o=0x11, level_o=1` after the first edge, `level_o=2` after the second edge.
- **Boundary case**: `DEPTH=1` and pointer wrap at non-power-of-two `DEPTH=3`.

### single_port_ram

- **Name**: Single-port RAM
- **Category**: `memory`
- **Contract version**: `1.0.0`
- **Parameters**: `W=32 [1..64]`, `DEPTH=16 [2..1024]`
- **Ports**: `CLK; I(en_i:1, we_i:1, addr_i:L(DEPTH), wdata_i:W); O(rvalid_o:1, rdata_o:W, addr_error_o:1)`
- **Protocol & timing**: `synchronous_memory`; latency `1`, throughput `1`, reset `async active-low`.
- **Behavior**: Shared read/write port. When `en_i=1` and `addr_i < DEPTH`: `we_i=1` writes `wdata_i` to `mem[addr_i]` (`rvalid_o=0`, `addr_error_o=0`); `we_i=0` registers `mem[addr_i]` to `rdata_o` with `rvalid_o=1, addr_error_o=0`. When `en_i=1` and `addr_i >= DEPTH`: pulses `addr_error_o=1, rvalid_o=0` and performs no read or write. When `en_i=0`: clears `rvalid_o=0, addr_error_o=0` and holds `rdata_o`. Reset clears response flags (`rvalid_o`, `addr_error_o`, `rdata_o`) without clearing memory; a location has a defined value after its first write.
- **Worked example**: Write `0xCAFE` to address `2` (`en_i=1, we_i=1`), then read address `2` (`en_i=1, we_i=0`) -> next edge produces `rvalid_o=1, rdata_o=0xCAFE, addr_error_o=0`.
- **Boundary case**: Non-power-of-two `DEPTH=3` with invalid `addr_i=3` pulses `addr_error_o=1` and leaves memory unchanged.
