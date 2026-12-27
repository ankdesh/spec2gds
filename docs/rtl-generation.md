# Deterministic RTL Generation

The `rtl.generate` Activity (version `1.3.0`) generates a standard SystemVerilog 2017 project from a selected Component or Design.
The Activity preserves reachable Component hierarchy, emits reusable hardware modules, and translates direct wire connections.
It also generates a deterministic smoke testbench for the selected top module.
It does not invoke a model, inspect narrative text, infer clock or reset roles, or run simulation during generation.

```mermaid
flowchart LR
    Spec[".spec Package"] --> Snapshot["Activity Snapshot"]
    Snapshot --> RTLGen["rtl.generate Activity"]
    RTLGen --> SVFiles["Generated SystemVerilog Modules"]
    RTLGen --> Report["Generation Report & Sidecar"]
    RTLGen --> Smoke["Smoke Testbench & Makefile"]
    SVFiles --> Verilator["Verilator Lint & Simulation"]
    Smoke --> Verilator
```

## 1. Supported Source Profile

### Hardware Ports
- A physical wire port has a scalar or one packed range. Preserve the declared bounds, including `4:1`, `0:3`, negative bounds, and indexed one-bit ranges.
- Symbolic ranges such as `DATA_WIDTH-1:0` use stored Component parameters and the local constants and constant functions in the SystemVerilog Section. Verilator elaboration resolves the bounds for validation. Generated RTL retains the source expressions. Missing values or dependencies stop generation with a diagnostic.
- Literal bounds need no compiler elaboration. Calculate width as the absolute difference between evaluated bounds plus one; a scalar has width one.
- Input and output ports can use a named packed struct type with ordered scalar and packed-range members. The Activity emits SystemVerilog `struct packed` ports and supports whole-port connections and direct member wiring to other members or wires.
- Use stored port bindings to supply a type’s formal parameters. A binding can use Component or Design parameters and Spec-wide constants. A local parameter takes precedence over a Spec-wide constant with the same ID. The generated parameter package also exposes Spec-wide constants to SystemVerilog Sections.
- Transactional and empty legacy struct ports cause an unsupported-port diagnostic.

### Interface elaboration

The Spec service provides the read-only `POST /assistant/resolve-interface` operation.
Send `ports` with their IDs, directions, and source ranges, `parameters` with their
stored declaration types and default expressions, and `systemverilog` with the
required local constants and constant functions. The optional `overrides` object
maps declared parameter IDs to explicit values.

The result reports the parameter values used, evaluated bounds, calculated
widths, and compiler diagnostics. It retains each source range. Literal ranges
and scalars need no compiler elaboration. Symbolic bounds require Verilator;
a missing value, dependency, or compiler stops approval with a clear diagnostic.
Elaboration does not save a Spec or run simulation.

Assistant creation checks this interface before approval. Spec preview checks it
again when ports, parameters, or the SystemVerilog Section change. RTL creation
uses the same declarations and source ranges. Existing nonblocking compiler
warnings remain warnings.

### Connections and Wiring
- The Activity supports IP-XACT ad-hoc connections for wires, whole structs, and complete struct members.
- Each signal bit supports exactly one driver.
- Multiple drivers on the same wire bit cause a generation error.
- Bus interfaces and interface connections must be resolved into direct wire ports before generation.

---

## 2. Body-Only SystemVerilog Contract

Components and Designs store behavioral code in the inline **SystemVerilog** section.

### Section Rules
- The stored code block contains only declarations and sequential logic (such as `logic`, `always_ff`, and `assign`).
- Do **not** include `module`, `endmodule`, or port list headers in the section.
- The `rtl.generate` Activity reads ports and Component parameters from IP-XACT and constructs the module parameter declarations and ANSI port list. Parameter types, signedness, and default expressions are retained. Local constants and constant functions remain in the SystemVerilog Section.
- An internal Design supplies structural RTL. An FSM supplies state and transition logic. For an unimplemented leaf Component, the Activity emits output tie-offs (`'0`).
- The **Reference SystemVerilog** Narrative subsection is documentation. The Activity reads the active implementation.

### Example: Single-Cycle Registered Pipeline
```systemverilog
// Placed inside the Component SystemVerilog section:
always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
        data_out <= '0;
    end else if (valid_in) begin
        data_out <= data_in;
    end
end
```

### Example: Two-Cycle Registered Pipeline
```systemverilog
// Placed inside the Component SystemVerilog section:
logic [31:0] stage1_data;
logic        stage1_valid;

always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
        stage1_data  <= '0;
        stage1_valid <= 1'b0;
        data_out     <= '0;
    end else begin
        stage1_data  <= data_in;
        stage1_valid <= valid_in;
        if (stage1_valid) begin
            data_out <= stage1_data;
        end
    end
end
```

---

## 3. Generate and Verify RTL Projects

### Run RTL Generation via Script
To update or check the generated RTL samples from the repository root:

```bash
# Check existing generated examples
uv run python scripts/generate_rtl_examples.py --check

# Regenerate examples into the configured workspace (generated/)
uv run python scripts/generate_rtl_examples.py --update
```

### Run RTL Generation in Spec Editor
1. Open a specification in Spec Editor.
2. Select the top-level Design or Component.
3. Click **Options → Generate RTL**.
4. The Spec service verifies the saved target and its reachable implementations. If verification passes, the Activity starts and publishes the project. Failed lint or missing tools show diagnostics without starting a job. A separate **Options → Verify Component** or **Verify Design** action is also available.
5. Open **Activity** and select **Download RTL project** on the successful job. The ZIP contains the files from the saved Spec revision used by that job. To download a ZIP for an older job that has only a report, run **Generate RTL** again.

### Compile and Verify with Verilator
On the machine where you will run the checks, install Verilator 5.x, GNU Make,
and a C++ compiler. Extract the ZIP into a new directory. Open a terminal in
the directory that contains the extracted `Makefile` and run:

```bash
make lint
```

### Run the generated smoke check

From the directory that contains the `Makefile`, run an unclocked check:

```bash
make smoke
```

For a clocked check, supply the generated one-bit input IDs explicitly:

```bash
make smoke CLOCK=clk RESET=rst_n RESET_ACTIVE=0
```

Use the port IDs listed in the generated README. The check accepts one clock
and one optional reset. Omit RESET when it is not needed. RESET_ACTIVE defaults
to 0; use 1 for an active-high reset. Invalid names, non-input ports, ports wider
than one bit, and using the same port for clock and reset cause an error. No
clock or reset roles are inferred from IDs or SystemVerilog text. With no CLOCK,
the check applies unclocked patterns and reports sequential behavior as unverified.

The generated `sim/smoke_tb.sv` uses stored parameter defaults and resolved port
bounds. It holds the supplied reset active for two cycles, applies 16 fixed
patterns (zero, all-one, alternating-bit, then counters), and runs two final
cycles with inputs held. Inputs change while the clock is low. The clock rises
after 5 ns and falls after another 5 ns. Sampling occurs 1 ns later, after
sequential updates settle. Each sample prints its number, simulation time,
phase, and all port values in hexadecimal. No expected outputs, comparisons,
or protocol behavior are generated.

`Smoke run completed.` reports simulation completion. It is not a functional
pass. A module with unimplemented output tie-offs can also complete the check;
the run reports those scaffolds. Bidirectional ports are left undriven by the
testbench. Verilator's two-state simulation does not establish unknown-value
or high-impedance correctness. Multiple clock domains and parameter overrides
are outside this small check.

The check targets only the selected top module. If a Design has no external
ports, it compiles and runs that Design and reports that no external stimulus
or input/output observation is possible. It does not generate child Component
checks or force internal signals.
To exercise external signals, select a Component with ports and generate its RTL.

Build files, `build.log`, and `run.log` are stored in `TEMP_smoke/` inside the
generated project. Run `make clean-smoke` to remove them. The Makefile checks
the completion marker and returns a nonzero status for compiler failures,
simulation errors, or an early finish before the marker. Regeneration replaces
the complete generated project, including smoke output and local edits.

The generated testbench is part of the existing file inventory and hashes in
`generation-manifest.json` and the Activity report. The report schema is unchanged.

## Generate RTL from a Component FSM

In Spec Editor, select **Options → Generate RTL** on the FSM Component or a
Design that instantiates it. The Activity uses the saved FSM graph and IP-XACT
ports. The report records the FSM source digest and state mappings.

The first true guard in priority order selects a transition. A final **Else**
covers the remaining inputs. Without a match, the FSM holds its state. Outputs
use their defaults unless the selected transition overrides them. The state
updates on the rising clock edge. Mealy outputs can change before that edge.
While reset is asserted, outputs use their defaults and transitions are disabled.

The FSM supports input and output wires with scalar or literal packed ranges.
If a port edit makes a graph binding invalid, correct the binding in Circuit
Designer and save again before generation.
