import roster from "./champions.json" with { type: "json" };
export const championIds: Record<string, number> = Object.fromEntries(
  roster.champions.map((c) => [c.id, c.key]),
);
export const championKeys = roster.champions.map((c) => c.id) as [
  string,
  ...string[],
];
export const championDetails = roster.champions;
