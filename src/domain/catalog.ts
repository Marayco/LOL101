import { setupSchema, type Setup } from "../../shared/protocol";
import { championDetails } from "../../shared/champion-ids";
export const lanes = ["Top", "Mid", "Bottom", "Support"] as const;
export type Lane = (typeof lanes)[number];
export const champions = championDetails;
export const ranks = [
  "Iron",
  "Bronze",
  "Silver",
  "Gold",
  "Platinum",
  "Emerald",
  "Diamond",
  "Master",
  "Grandmaster",
  "Challenger",
] as const;
export type Rank = (typeof ranks)[number];
export type PracticeSetup = Setup;
export const defaultSetup: PracticeSetup = {
  lane: "Mid",
  player: "Ahri",
  opponent: "Vex",
  rank: "Iron",
};
export const champion = (id: string) =>
  champions.find((c) => c.id === id) ?? champions[0];
export function readSetup(): PracticeSetup {
  try {
    const current = localStorage.getItem("101-setup-v2");
    const old = JSON.parse(
      current ?? localStorage.getItem("101-setup") ?? "null",
    );
    const candidate = old && {
      lane: old.lane,
      player: old.player,
      opponent: current ? old.opponent : "Vex",
      rank: "Iron",
    };
    const parsed = setupSchema.safeParse(candidate);
    if (parsed.success) return parsed.data;
  } catch {
    /* Storage may be unavailable. */
  }
  return { ...defaultSetup };
}
