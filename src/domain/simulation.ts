import type { PracticeSetup, Rank } from "./catalog";
export interface Opponent {
  name: string;
  champion: string;
  rank: Rank;
  simulated: true;
}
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
  completed: boolean;
  elapsed: number;
  cs: number;
  csTarget: number;
  trades: string;
  recall: string;
  moments: Moment[];
}
export interface QueueAdapter {
  search(setup: PracticeSetup, signal: AbortSignal): Promise<Opponent>;
}
export interface OpponentAdapter {
  create(setup: PracticeSetup): Opponent;
}
export interface SessionAdapter {
  duration: number;
  summarize(
    setup: PracticeSetup,
    elapsed: number,
    completed: boolean,
  ): DemoResult;
}
export const DEMO_TIMINGS = { queue: 5500, ready: 15000, loading: 3000 };
const delay = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted)
      return reject(new DOMException("Aborted", "AbortError"));
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
export const simulatedOpponent: OpponentAdapter = {
  create: (s) => ({
    name: "Sparring partner",
    champion: s.opponent,
    rank: s.rank,
    simulated: true,
  }),
};
export const simulatedQueue: QueueAdapter = {
  async search(s, signal) {
    await delay(DEMO_TIMINGS.queue, signal);
    return simulatedOpponent.create(s);
  },
};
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
export const simulatedSession: SessionAdapter = {
  duration: 600,
  summarize(_setup, elapsed, completed) {
    return {
      demo: true,
      completed,
      elapsed,
      cs: 67,
      csTarget: 70,
      trades: "4 / 6",
      recall: "1 clean reset",
      moments: examples,
    };
  },
};
