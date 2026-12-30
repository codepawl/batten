import { describe, expect, test } from "bun:test";
import {
  applyNodeOffsets,
  computeContentBounds,
  fitGraphToViewport,
  focusNodeInViewport,
  MAX_CANVAS_SCALE,
  MIN_CANVAS_SCALE,
  zoomCameraAtPoint,
} from "./memory-canvas-camera";
import { buildSystemFlowGraph } from "./memory-graph";

function createSampleModel() {
  return buildSystemFlowGraph({
    memoryState: {
      memoryText: "- Run bun test",
      userText: "- Be concise",
      memoryCharLimit: 2200,
      userCharLimit: 1375,
      memoryPath: "MEMORY.md",
      userPath: "USER.md",
    },
    entries: [],
    ledger: [],
    skillLedger: [],
    extensions: null,
  });
}

describe("memory-canvas-camera", () => {
  test("fitGraphToViewport centers content and respects scale clamps", () => {
    const model = createSampleModel();
    const bounds = computeContentBounds(model.nodes, true);

    const wide = fitGraphToViewport(1200, 500, model.nodes, 28, true);
    expect(wide.scale).toBeGreaterThanOrEqual(MIN_CANVAS_SCALE);
    expect(wide.scale).toBeLessThanOrEqual(1.1);
    const wideCenterX = (bounds.minX + bounds.maxX) / 2;
    const screenCenterX = wideCenterX * wide.scale + wide.x;
    expect(Math.abs(screenCenterX - 600)).toBeLessThan(1.5);

    const narrow = fitGraphToViewport(520, 460, model.nodes, 28, true);
    expect(narrow.scale).toBeGreaterThanOrEqual(MIN_CANVAS_SCALE);
    expect(narrow.scale).toBeLessThan(wide.scale);
    const narrowCenterY = (bounds.minY + bounds.maxY) / 2;
    expect(Math.abs(narrowCenterY * narrow.scale + narrow.y - 230)).toBeLessThan(1.5);

    const empty = fitGraphToViewport(0, 0, []);
    expect(empty).toEqual({ x: 0, y: 0, scale: 1 });
  });

  test("zoomCameraAtPoint keeps world point under cursor invariant", () => {
    const start = { x: 40, y: -15, scale: 0.9 };
    const px = 310;
    const py = 210;
    const worldXBefore = (px - start.x) / start.scale;
    const worldYBefore = (py - start.y) / start.scale;

    const zoomedIn = zoomCameraAtPoint(start, 1.45, px, py);
    expect(Math.abs((px - zoomedIn.x) / zoomedIn.scale - worldXBefore)).toBeLessThan(0.15);
    expect(Math.abs((py - zoomedIn.y) / zoomedIn.scale - worldYBefore)).toBeLessThan(0.15);

    const clampedHigh = zoomCameraAtPoint(start, 9, px, py);
    expect(clampedHigh.scale).toBe(MAX_CANVAS_SCALE);
    expect(Math.abs((px - clampedHigh.x) / clampedHigh.scale - worldXBefore)).toBeLessThan(0.15);

    const clampedLow = zoomCameraAtPoint(start, 0.05, px, py);
    expect(clampedLow.scale).toBe(MIN_CANVAS_SCALE);
    expect(Math.abs((py - clampedLow.y) / clampedLow.scale - worldYBefore)).toBeLessThan(0.15);
  });

  test("focusNodeInViewport places node midpoint at viewport center", () => {
    const node = { x: 200, y: 120, width: 180, height: 60 };
    const cam = focusNodeInViewport(node, 800, 480, 1.2);
    const screenX = (node.x + node.width / 2) * cam.scale + cam.x;
    const screenY = (node.y + node.height / 2) * cam.scale + cam.y;
    expect(Math.abs(screenX - 400)).toBeLessThan(0.5);
    expect(Math.abs(screenY - 240)).toBeLessThan(0.5);
  });

  test("applyNodeOffsets preserves planar paths when empty and reroutes moved edges", () => {
    const model = createSampleModel();
    expect(applyNodeOffsets(model, {})).toBe(model);

    const origEdge = model.edges.find((edge) => edge.id === "mem-to-prompt")!;
    const movedRight = applyNodeOffsets(model, { "frozen-memory": { dx: 60, dy: -20 } });
    const rightEdge = movedRight.edges.find((edge) => edge.id === "mem-to-prompt")!;
    expect(rightEdge.startX).toBeCloseTo(origEdge.startX + 60, 1);
    expect(rightEdge.startY).toBeCloseTo(origEdge.startY - 20, 1);
    expect(rightEdge.path).not.toBe(origEdge.path);

    const untouched = movedRight.edges.find((edge) => edge.id === "user-to-prompt")!;
    const origUntouched = model.edges.find((edge) => edge.id === "user-to-prompt")!;
    expect(untouched.path).toBe(origUntouched.path);

    const movedFarRight = applyNodeOffsets(model, { "frozen-memory": { dx: 700, dy: 0 } });
    const flippedEdge = movedFarRight.edges.find((edge) => edge.id === "mem-to-prompt")!;
    const movedNode = movedFarRight.nodes.find((node) => node.id === "frozen-memory")!;
    expect(flippedEdge.startX).toBe(movedNode.x);

    const movedOverlap = applyNodeOffsets(model, { "frozen-memory": { dx: 350, dy: 240 } });
    const verticalEdge = movedOverlap.edges.find((edge) => edge.id === "mem-to-prompt")!;
    expect(verticalEdge.startX).not.toBe(origEdge.startX);
    expect(verticalEdge.path).toContain("C ");
  });
});
