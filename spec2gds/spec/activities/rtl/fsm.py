"""Lower a validated FSM into a SystemVerilog module body."""

from spec2gds.spec.spec_format.fsm import Compare


def render(graph, ports, allocate):
    names = {port.source_name: port.name for port in ports}
    widths = {port.source_name: port.width for port in ports}
    codes = {key: allocate(f"fsm_state_{index}") for index, key in enumerate(sorted(graph.states))}
    current, next_state = allocate("fsm_current"), allocate("fsm_next")
    width = max(1, (len(codes) - 1).bit_length())
    lines = [f"localparam logic [{width - 1}:0] {code} = {width}'d{index};"
             for index, code in enumerate(codes.values())]
    lines.append(f"logic [{width - 1}:0] {current}, {next_state};")
    reset = names[graph.reset]
    condition = f"{reset} == 1'b{graph.reset_active}"
    sensitivity = f"posedge {names[graph.clock]}"
    if graph.reset_mode == "async":
        sensitivity += f" or {'posedge' if graph.reset_active else 'negedge'} {reset}"
    lines += [
        f"always_ff @({sensitivity}) begin",
        f"    if ({condition}) {current} <= {codes[graph.reset_state]};",
        f"    else {current} <= {next_state};",
        "end",
        "always_comb begin",
        f"    {next_state} = {current};",
    ]
    used_inputs = {graph.clock, graph.reset}

    def literal(port, value):
        return f"{widths[port]}'d{value}"

    def guard_text(guard):
        if isinstance(guard, Compare):
            used_inputs.add(guard.port)
            return f"($unsigned({names[guard.port]}) {guard.op} {literal(guard.port, guard.value)})"
        parts = [guard_text(term) for term in guard.terms]
        if guard.kind == "not":
            return f"(!{parts[0]})"
        operator = " && " if guard.kind == "and" else " || "
        return "(" + operator.join(parts) + ")"

    for port, value in sorted(graph.defaults.items()):
        lines.append(f"    {names[port]} = {literal(port, value)};")
    lines += [f"    if ({condition}) begin", f"        {next_state} = {codes[graph.reset_state]};",
              "    end else begin", f"        case ({current})"]
    for identity, state in sorted(graph.states.items()):
        lines.append(f"            {codes[identity]}: begin")
        for index, edge in enumerate(state.transitions):
            prefix = "else " if index else ""
            match = f"if ({guard_text(edge.guard)}) " if edge.guard else ""
            lines.append(f"                {prefix}{match}begin")
            lines.append(f"                    {next_state} = {codes[edge.target]};")
            for port, value in sorted(edge.outputs.items()):
                lines.append(f"                    {names[port]} = {literal(port, value)};")
            lines.append("                end")
        lines.append("            end")
    lines += [f"            default: {next_state} = {codes[graph.reset_state]};",
              "        endcase", "    end", "end"]
    unused = [port.name for port in ports if port.direction == "in" and port.source_name not in used_inputs]
    if unused:
        lines.append(f"wire {allocate('_unused_fsm')} = &{{1'b0, {', '.join(unused)}}};")
    return "\n".join("    " + line for line in lines), codes
