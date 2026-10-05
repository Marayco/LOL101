import { expect, test } from "vitest";
import { imagePoint } from "./verification-geometry";
test("CSS viewport geometry handles resizing, zoom, high DPI and letterboxing without double scaling", () => {
  for (const scale of [0.5, 1, 1.25, 2, 3]) {
    const rect = {
      left: 31.5,
      top: 60,
      width: 800 * scale,
      height: 450 * scale,
    };
    const point = imagePoint(
      rect.left + rect.width * 0.23,
      rect.top + rect.height * 0.71,
      rect,
      1920,
      1080,
    );
    expect(point?.x).toBeCloseTo(0.23, 12);
    expect(point?.y).toBeCloseTo(0.71, 12);
  }
  const rect = { left: 10, top: 20, width: 800, height: 800 };
  expect(imagePoint(410, 420, rect, 1920, 1080)).toEqual({ x: 0.5, y: 0.5 });
  expect(imagePoint(410, 30, rect, 1920, 1080)).toBeUndefined();
  expect(
    imagePoint(0, 0, { left: 0, top: 0, width: 0, height: 0 }, 1920, 1080),
  ).toBeUndefined();
});
