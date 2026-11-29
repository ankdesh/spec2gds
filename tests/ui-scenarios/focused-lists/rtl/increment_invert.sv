module evaluation_tb;
  localparam int W = @@WIDTH@@;
  logic [W-1:0] in_data, out_data;
  logic [W-1:0] expected;
  @@TOP@@ dut (.in_data(in_data), .out_data(out_data));

  initial begin
    for (int value = 0; value < (1 << W); value++) begin
      in_data = W'(value);
      expected = ~W'(value + 1);
      #1;
      if (out_data !== expected)
        $fatal(1, "increment/invert failed: in=%h out=%h expected=%h", in_data, out_data, expected);
    end
    $display("EVALUATION_PASS");
    $finish;
  end
endmodule
