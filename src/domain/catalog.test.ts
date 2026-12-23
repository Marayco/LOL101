import { afterEach, expect, it, vi } from "vitest";
import { defaultSetup, readSetup } from "./catalog";
const stored = (value: string | null) =>
  vi.stubGlobal("localStorage", { getItem: () => value });
afterEach(() => vi.unstubAllGlobals());
it("restores a saved setup and always uses the Iron preset", () => {
  const saved = { lane: "Top", player: "Lux", opponent: "Yasuo", rank: "Gold" };
  stored(JSON.stringify(saved));
  expect(readSetup()).toEqual({ ...saved, rank: "Iron" });
});
it.each([null, "not json", '{"lane":"Jungle"}', '{"player":"Nobody"}'])(
  "falls back to the default setup for %s",
  (value) => {
    stored(value);
    expect(readSetup()).toEqual(defaultSetup);
  },
);
