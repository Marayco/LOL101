import { expect, it } from "vitest";
import { reviewHtml } from "./review-html";
import {
  reviewDemonstration,
  reviewMarkdown,
  type ReviewInput,
} from "./demonstration-review";
const fixture = (): ReviewInput => ({
  manifest: {
    champion: "Vex",
    opponent: "Akali",
    cameraMode: "free",
    video: { epochMs: 100000 },
  },
  summary: { startedAt: new Date(100000).toISOString(), status: "completed" },
  stats: Array.from({ length: 241 }, (_, i) => ({
    epochMs: 100000 + i * 1000,
    gameTime: 300 + i,
    health: 500,
    maxHealth: 1000,
    mana: 200,
    maxMana: 500,
    level: 5,
    scores: {
      cs: 20 + Math.floor(i / 10),
      kills: i >= 100 ? 1 : 0,
      deaths: i >= 200 ? 1 : 0,
      assists: 0,
    },
    enemy: { scores: { cs: 12 }, level: 4 },
    abilities: { Q: 1, W: 1, E: 0, R: 0 },
    items: [],
  })),
  actions: [
    { kind: "input", key: "Control", down: true, epochMs: 101000 },
    { kind: "input", key: "Q", down: true, epochMs: 101100 },
    { kind: "input", key: "Control", down: false, epochMs: 101300 },
    { kind: "input", key: "Q", down: false, epochMs: 101400 },
    { kind: "input", key: "Q", down: true, epochMs: 102000 },
    { kind: "input", key: "right", down: true, epochMs: 102010 },
  ],
  passive: [{ epochMs: 101950, doom: "ready" }],
  holds: [],
  events: [],
});
it("new H.264 exports select their recorded file and report incomplete automatic analysis", () => {
  const input = fixture();
  input.manifest.video.file = "game.mp4";
  input.quality = { analysisStatus: "failed" };
  const review = reviewDemonstration(input);
  expect(reviewHtml(review)).toContain('src="game.mp4"');
  expect(
    review.improvements.some((i) => i.topic === "Recording analysis"),
  ).toBe(true);
  input.manifest.video.file = 'bad\" onerror=\"injected';
  expect(reviewHtml(reviewDemonstration(input))).toContain('src="game.webm"');
});
it("does not count keys already held on return as new ability or attack requests", () => {
  const input = fixture();
  input.actions = [
    {
      kind: "input",
      key: "Q",
      epochMs: 101000,
      down: true,
      startObserved: false,
    },
    {
      kind: "input",
      key: "right",
      epochMs: 101100,
      down: true,
      startObserved: false,
    },
  ];
  input.holds = [
    {
      key: "Q",
      complete: false,
      startEpochMs: 101000,
      durationMs: 200,
      endReason: "press_not_observed",
    },
  ];
  const r = reviewDemonstration(input);
  expect(r.combat.abilities.Q.activationInputs).toBe(0);
  expect(r.combat.rightClickRequests).toBe(0);
  expect(r.abilityReviewCandidates).toHaveLength(0);
  expect(r.partialInputHolds[0]).toMatchObject({
    key: "Q",
    observedSeconds: 0.2,
    reason: "press_not_observed",
  });
  expect(reviewHtml(r)).toContain("press not observed");
});
it("separates same-poll self-cast requests and upgrades and retains emote combinations", () => {
  const input = fixture();
  input.actions = [
    {
      kind: "input",
      key: "W",
      down: true,
      epochMs: 101000,
      modifiers: ["Alt"],
    },
    { kind: "input", key: "W", down: false, epochMs: 101100, modifiers: [] },
    {
      kind: "input",
      key: "Q",
      down: true,
      epochMs: 102000,
      modifiers: ["Control"],
    },
    {
      kind: "input",
      key: "1",
      down: true,
      epochMs: 102100,
      modifiers: ["Control"],
    },
    { kind: "input", key: "1", down: false, epochMs: 102130, modifiers: [] },
  ];
  const review = reviewDemonstration(input);
  expect(review.combat.abilities.W.selfCastRequests).toBe(1);
  expect(review.combat.abilities.Q.levelUpShortcuts).toBe(1);
  expect(review.abilityReviewCandidates[0]).toMatchObject({
    combination: "Alt+W",
    purpose: "self-cast request",
  });
  expect(review.inputCombinations["Ctrl+1"].heldMs).toBe(30);
});
it("exports offline video review with escaped recording text and real hold counters", () => {
  const input = fixture();
  input.manifest.opponent = '<img src=x onerror="alert(1)">';
  input.summary.inputCounts = {
    Space: {
      presses: 2,
      completeHolds: 1,
      censoredHolds: 1,
      heldMs: 2500,
      longestMs: 2500,
    },
  };
  input.actions.push(
    { kind: "input", key: "Space", down: true, epochMs: 101000 },
    { kind: "input", key: "Space", down: false, epochMs: 103500 },
    { kind: "input", key: "Space", down: true, epochMs: 104000 },
  );
  const html = reviewHtml(reviewDemonstration(input));
  expect(html).not.toContain("<img src=x");
  expect(html).toContain("&lt;img");
  expect(html).toContain(
    "<td>Space</td><td>2</td><td>1</td><td>2.5</td><td>1</td>",
  );
  expect(html).toContain('src="game.webm"');
  expect(html).toContain('data-seek="85"');
  expect(html).toContain("performance-review.json");
});
it("recognizes the recorder's cooling_down state and does not turn hidden fear into cooldown", () => {
  const input = fixture();
  input.passive = [
    { epochMs: 101950, doom: "cooling_down" },
    { epochMs: 102050, doom: "unknown", lastVisibleEpochMs: 101950 },
  ];
  const r = reviewDemonstration(input);
  expect(r.evidence.passiveKnownFraction).toBe(0.5);
  expect(r.combat.abilities.Q.fearSeenCooling).toBe(1);
  expect(r.combat.abilities.Q.fearSeenReady).toBe(0);
  expect(r.abilityReviewCandidates.at(-1)?.fear).toBe("cooling");
});
it("scores only the observed interval and keeps attack/spell accuracy unverified", () => {
  const r = reviewDemonstration(fixture());
  expect(r.stats).toMatchObject({
    finalObservedCS: 44,
    csGained: 24,
    csPerMinute: 6,
    observedSeconds: 240,
    kills: 1,
    deaths: 1,
  });
  expect(r.rating.categoryScores).toEqual({
    farming: 100,
    survival: 50,
    fightOutcomes: 50,
  });
  expect(r.rating.score).toBe(75);
  expect(r.combat.basicAttacksLanded).toBeNull();
  expect(r.combat.abilities.Q).toMatchObject({
    presses: 2,
    activationInputs: 1,
    levelUpShortcuts: 1,
    fearSeenReady: 1,
    confirmedHits: null,
    confirmedCasts: null,
  });
  expect(r.abilityReviewCandidates[1].videoSeconds).toBe(2);
  expect(r.reviewMoments.map((m) => m.kind)).toEqual(["kill", "death"]);
  expect(reviewMarkdown(r)).toContain("Unverified");
});
it("does not manufacture a score or missing stats for a short/gapped recording", () => {
  const input = fixture();
  input.stats = [
    input.stats[0],
    { ...input.stats[1], epochMs: 100001 + 120000, gameTime: 421 },
  ];
  const r = reviewDemonstration(input);
  expect(r.rating.score).toBeNull();
  expect(r.evidence.statsCoverage).toBeLessThan(0.8);
  input.stats = [];
  expect(reviewDemonstration(input).stats.csPerMinute).toBeNull();
});
it("resets held modifiers after focus loss and ignores stale fear labels", () => {
  const input = fixture();
  input.actions.splice(1, 0, { kind: "focus", active: false, epochMs: 101050 });
  input.passive = [{ epochMs: 100000, doom: "ready" }];
  const r = reviewDemonstration(input);
  expect(r.combat.abilities.Q.levelUpShortcuts).toBe(0);
  expect(r.combat.abilities.Q.fearSeenReady).toBe(0);
});
it("reports only allowed numeric end-of-game aggregates without identity data", () => {
  const input = fixture();
  input.result = {
    stats: {
      TOTAL_DAMAGE_DEALT_TO_CHAMPIONS: "1500",
      summonerName: "Private",
      puuid: 123,
      MINIONS_KILLED: "bad",
    },
  };
  expect(reviewDemonstration(input).stats.finalAggregateStats).toEqual({
    TOTAL_DAMAGE_DEALT_TO_CHAMPIONS: 1500,
  });
});
