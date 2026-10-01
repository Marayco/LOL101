import { setupSchema, type Setup } from "../../shared/protocol";
export const lanes = ["Top", "Mid", "Bottom", "Support"] as const;
export type Lane = (typeof lanes)[number];
export const champions = [
  { id: "Vex", title: "The Gloomist", lanes: ["Mid"] },
  { id: "Irelia", title: "The Blade Dancer", lanes: ["Top", "Mid"] },
  { id: "Darius", title: "The Hand of Noxus", lanes: ["Top"] },
  { id: "Garen", title: "The Might of Demacia", lanes: ["Top"] },
  { id: "Fiora", title: "The Grand Duelist", lanes: ["Top"] },
  { id: "Ahri", title: "The Nine-Tailed Fox", lanes: ["Mid"] },
  { id: "Yasuo", title: "The Unforgiven", lanes: ["Mid", "Top"] },
  { id: "Lux", title: "The Lady of Luminosity", lanes: ["Mid", "Support"] },
  { id: "Zed", title: "The Master of Shadows", lanes: ["Mid"] },
  { id: "Caitlyn", title: "The Sheriff of Piltover", lanes: ["Bottom"] },
  { id: "Ashe", title: "The Frost Archer", lanes: ["Bottom"] },
  { id: "Jinx", title: "The Loose Cannon", lanes: ["Bottom"] },
  { id: "Thresh", title: "The Chain Warden", lanes: ["Support"] },
  { id: "Leona", title: "The Radiant Dawn", lanes: ["Support"] },
];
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
  rank: "Silver",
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
      rank: ranks.includes(old.rank) ? old.rank : defaultSetup.rank,
    };
    const parsed = setupSchema.safeParse(candidate);
    if (parsed.success) return parsed.data;
  } catch {
    /* Storage may be unavailable. */
  }
  return { ...defaultSetup };
}
