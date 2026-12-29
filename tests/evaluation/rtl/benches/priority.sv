module evaluation_tb;
  logic [7:0] request;
  logic [2:0] index;
  logic valid;
  @@TOP@@ dut (.request(request), .index(index), .valid(valid));
  initial begin
    for(int value=0;value<256;value++) begin
      int expected;
      expected=0; request=8'(value);
      for(int bitno=0;bitno<8;bitno++) if(request[bitno]) expected=bitno;
      #1;
      if(valid !== (value!=0) || index !== 3'(expected)) $fatal(1,"priority encoder failed: request=%h expected index=%0d valid=%b got index=%0d valid=%b", request, expected, value!=0, index, valid);
    end
    $display("EVALUATION_PASS"); $finish;
  end
endmodule
