import { describe, expect, it } from "vitest";
import { csvCell, toCsv } from "../src/lib/csv";

describe("csv", () => {
  it("quotes RFC 4180 style", () => {
    expect(csvCell('Dupont "Jo"')).toBe('"Dupont ""Jo"""');
    expect(csvCell(null)).toBe('""');
  });
  it("neutralises spreadsheet formulas but keeps negative numbers", () => {
    expect(csvCell("=HYPERLINK(\"x\")")).toBe('"\'=HYPERLINK(""x"")"');
    expect(csvCell("@cmd")).toBe('"\'@cmd"');
    expect(csvCell("-12,5")).toBe('"-12,5"');
    expect(csvCell(-3)).toBe('"-3"');
  });
  it("builds a CRLF file with BOM and ; separator", () => {
    expect(toCsv(["a", "b"], [[1, "x;y"]])).toBe('\ufeff"a";"b"\r\n"1";"x;y"');
  });
});
