import roster from "./champions.json" with { type: "json" };
export const championKeys = roster.champions.map((c) => c.id) as [
  string,
  ...string[],
];
export const championDetails = roster.champions;
