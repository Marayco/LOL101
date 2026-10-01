import { afterEach, expect, it, vi } from "vitest";
import { readSetup } from "./catalog";
afterEach(() => vi.unstubAllGlobals());
it("preserves previous lane and champion choices while removing retired setup fields", () => {
  vi.stubGlobal("localStorage", {
    getItem: (key: string) =>
      key === "101-setup-v2"
        ? null
        : JSON.stringify({
            lane: "Mid",
            player: "Lux",
            opponent: "Yasuo",
            difficulty: "Intense",
            focus: "waves",
          }),
  });
  expect(readSetup()).toEqual({
    lane: "Mid",
    player: "Lux",
    opponent: "Vex",
    rank: "Silver",
  });
});
