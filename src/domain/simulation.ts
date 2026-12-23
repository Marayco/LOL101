export interface Moment {
  time: string;
  kind: "adjust" | "keep";
  title: string;
  observation: string;
  consequence: string;
  alternative: string;
  drill: string;
}
export interface DemoResult {
  demo: true;
  elapsed: number;
  cs: number;
  csTarget: number;
  moments: Moment[];
}
const examples: Moment[] = [
  {
    time: "03:20",
    kind: "adjust",
    title: "The wave was doing the fighting.",
    observation:
      "In this example, an extended trade begins into a larger enemy minion wave.",
    consequence:
      "Minion damage costs health and forces the player to give up the next last hits.",
    alternative:
      "Let the wave thin out, then take a short trade after an opposing ability is used.",
    drill: "Count nearby enemy minions before your next three trades.",
  },
  {
    time: "07:30",
    kind: "keep",
    title: "The wave creates a reset.",
    observation: "A slow push builds into a full wave crash before a recall.",
    consequence: "The player has a cleaner return with fewer minions lost.",
    alternative:
      "Use the same sequence when resources are low and the lane is safe.",
    drill: "Repeat one slow-push, crash, recall sequence.",
  },
];
/** Fixed sample numbers. Nothing here is measured from a session. */
export const sampleReview = (elapsed: number): DemoResult => ({
  demo: true,
  elapsed,
  cs: 67,
  csTarget: 70,
  moments: examples,
});
