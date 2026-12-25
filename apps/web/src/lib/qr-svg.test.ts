import { describe, expect, test } from "bun:test";
import { generateQrMatrix, renderQrSvg } from "./qr-svg";

describe("qr-svg", () => {
  test("generates square matrix with valid finder patterns and crisp SVG markup", () => {
    const url = "http://100.76.186.78:4710/?pair=ABCD2345";
    const matrix = generateQrMatrix(url);
    expect(matrix.length).toBeGreaterThanOrEqual(25);
    expect(matrix[0]?.length).toBe(matrix.length);
    // Top-left finder corners are dark
    expect(matrix[0]?.[0]).toBe(true);
    expect(matrix[0]?.[6]).toBe(true);
    expect(matrix[6]?.[0]).toBe(true);
    expect(matrix[3]?.[3]).toBe(true);

    const svg = renderQrSvg(url, { size: 160 });
    expect(svg.startsWith("<svg ")).toBe(true);
    expect(svg).toContain('width="160"');
    expect(svg).toContain("<path ");
  });
});
