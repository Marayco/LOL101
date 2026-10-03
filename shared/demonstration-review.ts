import {
  reviewVisualCombat,
  type VisualCombatObservation,
} from "./visual-combat";
import { inputModifiers, inputChord, inputIntent } from "./input-chords";
import { InputTimeline } from "./input-timeline";
import type { CaptureQuality } from "./capture-quality";
/** Offline review of observed public stats and inputs. Never infer spell hits from key presses. */
export interface ReviewInput {
  manifest: any;
  summary: any;
  quality?: any;
  result?: any;
  stats: any[];
  actions: any[];
  holds: any[];
  passive: any[];
  events: any[];
  visualObservations?: VisualCombatObservation[];
  captureQuality?: CaptureQuality;
}
const number = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
const round = (v: number) => Math.round(v * 100) / 100;
const clamp = (v: number) => Math.max(0, Math.min(1, v));
const stamp = (v: number) =>
  `${Math.floor(v / 60)}:${String(Math.floor(v % 60)).padStart(2, "0")}`;
export function reviewDemonstration(input: ReviewInput) {
  const { manifest, summary } = input;
  const origin =
    number(manifest.video?.epochMs) ?? Date.parse(summary.startedAt);
  const stats = input.stats
    .filter((s) => number(s.epochMs) !== null && number(s.gameTime) !== null)
    .sort((a, b) => a.epochMs - b.epochMs);
  const first = stats[0],
    last = stats.at(-1);
  const seconds =
    first && last ? Math.max(0, last.gameTime - first.gameTime) : 0;
  const delta = (field: string) => {
    const a = number(first?.scores?.[field]),
      b = number(last?.scores?.[field]);
    return a !== null && b !== null && b >= a ? b - a : null;
  };
  const cs = delta("cs"),
    kills = delta("kills"),
    deaths = delta("deaths"),
    assists = delta("assists");
  const csPerMinute =
    cs !== null && seconds > 0 ? round(cs / (seconds / 60)) : null;
  const at = (epoch: number) => round(Math.max(0, (epoch - origin) / 1000));
  const nearest = (rows: any[], epoch: number, maxAge: number) => {
    let left = 0,
      right = rows.length - 1,
      result;
    while (left <= right) {
      const mid = (left + right) >> 1;
      if (rows[mid].epochMs <= epoch) {
        result = rows[mid];
        left = mid + 1;
      } else right = mid - 1;
    }
    return result && epoch - result.epochMs <= maxAge ? result : undefined;
  };
  const passive = input.passive
    .filter((p) => number(p.epochMs) !== null)
    .sort((a, b) => a.epochMs - b.epochMs);
  const fearState = (p: any) =>
    p?.doom === "ready"
      ? "ready"
      : ["cooling_down", "cooling"].includes(p?.doom)
        ? "cooling"
        : "unknown";
  const abilityInputs: Record<string, any> = Object.fromEntries(
    ["Q", "W", "E", "R"].map((key) => [
      key,
      {
        key,
        name: last?.abilityDetails?.[key]?.name ?? key,
        presses: 0,
        activationInputs: 0,
        levelUpShortcuts: 0,
        selfCastRequests: 0,
        beforeLearned: 0,
        whileDead: 0,
        fearSeenReady: 0,
        fearSeenCooling: 0,
        fearUnknown: 0,
        confirmedCasts: null,
        confirmedHits: null,
        misses: null,
        hitRate: null,
        explanation:
          "Inputs are requests. Cast execution, targets and hits require verified video labels.",
      },
    ]),
  );
  const held = new Set<string>();
  const candidates: {
    videoSeconds: number;
    key: string;
    combination: string;
    modifiers: string[];
    purpose: string;
    gameTime: number | null;
    healthFraction: number | null;
    manaFraction: number | null;
    fear: string;
    status: string;
  }[] = [];
  let rightClickRequests = 0,
    attackMoveRequests = 0,
    movementSamples = 0,
    wheelEvents = 0;
  const inputTimeline = new InputTimeline(() => {});
  for (const a of [...input.actions].sort((a, b) => a.epochMs - b.epochMs)) {
    inputTimeline.consume(a);
    if ((a.kind === "focus" && !a.active) || (a.kind === "chat" && a.open))
      held.clear();
    if (a.kind === "move") movementSamples++;
    if (a.kind === "wheel") wheelEvents++;
    if (a.kind !== "input") continue;
    if (!a.down) {
      held.delete(a.key);
      continue;
    }
    // Returning with a key already held does not establish a new cast request.
    if (a.startObserved === false) {
      held.add(a.key);
      continue;
    }
    if (a.key === "right") rightClickRequests++;
    if (a.key === "A") attackMoveRequests++;
    if (abilityInputs[a.key]) {
      const row = abilityInputs[a.key],
        s = nearest(stats, a.epochMs, 1500),
        p = nearest(passive, a.epochMs, 500);
      const modifiers = inputModifiers(a, held);
      const purpose = inputIntent(a.key, modifiers);
      const upgrade = purpose === "level-up shortcut";
      row.presses++;
      if (upgrade) row.levelUpShortcuts++;
      else {
        row.activationInputs++;
        if (purpose === "self-cast request") row.selfCastRequests++;
        if (s?.abilities?.[a.key] === 0) row.beforeLearned++;
        if (s?.ownDead === true) row.whileDead++;
        if (fearState(p) === "ready") row.fearSeenReady++;
        else if (fearState(p) === "cooling") row.fearSeenCooling++;
        else row.fearUnknown++;
      }
      candidates.push({
        videoSeconds: at(a.epochMs),
        key: a.key,
        combination: inputChord(a.key, modifiers),
        modifiers,
        purpose,
        gameTime: number(s?.gameTime),
        healthFraction:
          s && s.maxHealth > 0 ? round(s.health / s.maxHealth) : null,
        manaFraction: s && s.maxMana > 0 ? round(s.mana / s.maxMana) : null,
        fear: fearState(p),
        status: "unreviewed; not a confirmed cast/hit",
      });
    }
    held.add(a.key);
  }
  const reconstructed = inputTimeline.finish(
    input.actions.reduce(
      (end, a) => Math.max(end, a.epochMs),
      Date.parse(summary.startedAt) + (summary.duration ?? 0) * 1000,
    ),
  );
  const hasInputEvents = input.actions.some((a) => a.kind === "input");
  const inputTiming = hasInputEvents
    ? reconstructed.keys
    : (summary.inputCounts ?? null);
  const inputCombinations: ReturnType<
    InputTimeline["summary"]
  >["combinations"] = hasInputEvents
    ? reconstructed.combinations
    : (summary.inputCombinations ?? {});
  const partialInputHolds = input.holds
    .filter((h) => h.complete === false)
    .map((h) => ({
      key: h.key,
      reason: h.endReason,
      observedSeconds: round((number(h.durationMs) ?? 0) / 1000),
      videoSeconds: at(h.startEpochMs),
    }));
  const moments: {
    videoSeconds: number;
    gameTime: number;
    kind: string;
    detail: string;
  }[] = [];
  let deadSeconds = 0,
    lowHealthSeconds = 0,
    lowManaSeconds = 0,
    highGoldSeconds = 0,
    coveredSeconds = 0,
    maximumStatsGapMs = 0;
  const windows = new Map<
    number,
    {
      videoSeconds: number;
      startGameTime: number;
      endGameTime: number;
      cs: number | null;
      kills: number | null;
      deaths: number | null;
      healthLosses: number;
      abilityInputs: number;
    }
  >();
  const gains = (a: any, b: any, key: string) =>
    number(a?.scores?.[key]) !== null && number(b?.scores?.[key]) !== null
      ? Math.max(0, b.scores[key] - a.scores[key])
      : null;
  for (let i = 1; i < stats.length; i++) {
    const prev = stats[i - 1],
      s = stats[i],
      gap = s.epochMs - prev.epochMs;
    maximumStatsGapMs = Math.max(maximumStatsGapMs, gap);
    const dt = Math.max(0, Math.min(2, gap / 1000));
    if (gap <= 2000) {
      coveredSeconds += dt;
      if (prev.ownDead) deadSeconds += dt;
      else if (prev.maxHealth > 0 && prev.health / prev.maxHealth < 0.25)
        lowHealthSeconds += dt;
      if (!prev.ownDead && prev.maxMana > 0 && prev.mana / prev.maxMana < 0.1)
        lowManaSeconds += dt;
      if (!prev.ownDead && prev.gold >= 1000) highGoldSeconds += dt;
    }
    const bin = Math.floor(Math.max(0, s.gameTime - first.gameTime) / 30);
    const w = windows.get(bin) ?? {
      videoSeconds: at(prev.epochMs),
      startGameTime: prev.gameTime,
      endGameTime: s.gameTime,
      cs: cs === null ? null : 0,
      kills: kills === null ? null : 0,
      deaths: deaths === null ? null : 0,
      healthLosses: 0,
      abilityInputs: 0,
    };
    w.endGameTime = s.gameTime;
    for (const key of ["cs", "kills", "deaths"] as const) {
      const gain = gains(prev, s, key);
      if (w[key] !== null && gain !== null) w[key]! += gain;
      else w[key] = null;
    }
    if ((gains(prev, s, "kills") ?? 0) > 0)
      moments.push({
        videoSeconds: at(s.epochMs),
        gameTime: s.gameTime,
        kind: "kill",
        detail: "Player kill score increased; review the preceding fight.",
      });
    if ((gains(prev, s, "deaths") ?? 0) > 0)
      moments.push({
        videoSeconds: at(s.epochMs),
        gameTime: s.gameTime,
        kind: "death",
        detail:
          "Player death score increased; review the previous 15 seconds for positioning and unused resources.",
      });
    if (
      gap <= 2000 &&
      !s.ownDead &&
      !prev.ownDead &&
      prev.maxHealth > 0 &&
      s.maxHealth > 0 &&
      prev.health / prev.maxHealth - s.health / s.maxHealth >= 0.25
    ) {
      w.healthLosses++;
      moments.push({
        videoSeconds: at(s.epochMs),
        gameTime: s.gameTime,
        kind: "health_loss",
        detail:
          "At least 25 percentage points of health lost between samples. Damage source and trade outcome need video review.",
      });
    }
    windows.set(bin, w);
  }
  for (const c of candidates) {
    const s = nearest(stats, origin + c.videoSeconds * 1000, 1500);
    if (s) {
      const w = windows.get(
        Math.floor(Math.max(0, s.gameTime - first.gameTime) / 30),
      );
      if (w && c.purpose === "ability input") w.abilityInputs++;
    }
  }
  const levelUps = stats
    .filter((s, i) => i > 0 && s.level > stats[i - 1].level)
    .map((s) => ({
      videoSeconds: at(s.epochMs),
      gameTime: s.gameTime,
      level: s.level,
    }));
  const itemChanges = stats
    .filter(
      (s, i) =>
        i === 0 ||
        JSON.stringify(s.items) !== JSON.stringify(stats[i - 1].items),
    )
    .map((s) => ({
      videoSeconds: at(s.epochMs),
      gameTime: s.gameTime,
      items: s.items ?? [],
      gold: number(s.gold),
    }));
  const knownPassive = passive.filter((p) => fearState(p) !== "unknown").length;
  const categoryScores = {
    farming: csPerMinute === null ? null : round(100 * clamp(csPerMinute / 6)),
    survival:
      deaths === null || !seconds
        ? null
        : round(100 * (1 - clamp(deaths / (seconds / 60) / 0.5))),
    fightOutcomes:
      kills === null || deaths === null || kills + deaths === 0
        ? null
        : round((100 * kills) / (kills + deaths)),
  };
  const weights = { farming: 0.5, survival: 0.3, fightOutcomes: 0.2 };
  let weighted = 0,
    weight = 0;
  for (const key of Object.keys(weights) as (keyof typeof weights)[]) {
    const value = categoryScores[key];
    if (value !== null) {
      weighted += value * weights[key];
      weight += weights[key];
    }
  }
  const coverage = seconds > 0 ? clamp(coveredSeconds / seconds) : 0;
  const score =
    seconds >= 120 && coverage >= 0.8 && weight >= 0.5
      ? Math.round(weighted / weight)
      : null;
  const improvements: { topic: string; evidence: string; action: string }[] =
    [];
  if (input.quality?.analysisStatus === "failed")
    improvements.push({
      topic: "Recording analysis",
      evidence:
        "Automatic video analysis did not finish. Recorded video and input data are retained.",
      action:
        "Review the saved video before training. Partial visual labels do not cover the whole recording.",
    });
  if (csPerMinute !== null && csPerMinute < 6)
    improvements.push({
      topic: "Last-hitting",
      evidence: `${cs} CS gained over ${round(seconds / 60)} observed minutes (${csPerMinute}/min).`,
      action:
        "Review the 30-second farming windows and last-hit timing. Six CS/min is this report's practice target, not a universal standard; missed minions are not directly counted.",
    });
  if ((deaths ?? 0) > 0)
    improvements.push({
      topic: "Survival",
      evidence: `${deaths} observed death(s); ${round(deadSeconds)} sampled seconds dead.`,
      action:
        "Use the death timestamps to review the preceding 15 seconds. Check spacing, available mana, fear visibility and whether a defensive spell was requested.",
    });
  if (highGoldSeconds >= 30)
    improvements.push({
      topic: "Spending",
      evidence: `Gold was at least 1,000 for ${round(highGoldSeconds)} sampled seconds.`,
      action:
        "Review recall and purchase timing in those windows. High gold alone does not prove a mistake.",
    });
  if (lowManaSeconds >= 10)
    improvements.push({
      topic: "Mana",
      evidence: `Below 10% mana for ${round(lowManaSeconds)} sampled seconds while alive.`,
      action:
        "Review spell usage and recall timing; compare with the mana track before each fight.",
    });
  if (lowHealthSeconds >= 10)
    improvements.push({
      topic: "Health management",
      evidence: `Below 25% health for ${round(lowHealthSeconds)} sampled seconds while alive.`,
      action:
        "Review whether continued trading, retreat or recall fit the visible opponent state.",
    });
  if (knownPassive < passive.length * 0.8)
    improvements.push({
      topic: "Fear evidence",
      evidence: `Fear state known in ${passive.length ? round((100 * knownPassive) / passive.length) : 0}% of sampled frames.`,
      action:
        "Review unknown/hidden frames before labeling fear decisions. A hidden bar is not a cooldown or a wasted fear.",
    });
  const aggregateKeys = [
    "TOTAL_DAMAGE_DEALT_TO_CHAMPIONS",
    "PHYSICAL_DAMAGE_DEALT_TO_CHAMPIONS",
    "MAGIC_DAMAGE_DEALT_TO_CHAMPIONS",
    "TRUE_DAMAGE_DEALT_TO_CHAMPIONS",
    "TOTAL_DAMAGE_TAKEN",
    "DAMAGE_SELF_MITIGATED",
    "TOTAL_HEAL",
    "GOLD_EARNED",
    "MINIONS_KILLED",
    "NEUTRAL_MINIONS_KILLED",
    "VISION_SCORE",
    "TOTAL_TIME_SPENT_DEAD",
  ];
  const finalStats = Object.fromEntries(
    aggregateKeys.flatMap((k) => {
      const raw = input.result?.stats?.[k];
      const v =
        typeof raw === "string" && raw.trim() ? Number(raw) : number(raw);
      return typeof v === "number" && Number.isFinite(v) ? [[k, v]] : [];
    }),
  );
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    champion: manifest.champion ?? "Unknown",
    videoFile: manifest.video?.file === "game.mp4" ? "game.mp4" : "game.webm",
    opponent: manifest.opponent ?? summary.opponent?.champion ?? "Unknown",
    scope: "Focused 1v1 practice; whole-game completion is not required",
    recordingStatus: summary.status,
    captureQuality: input.captureQuality ?? null,
    partialInputHolds,
    rating: {
      score,
      max: 100,
      label: "Heuristic 1v1 practice score, not a ranked-skill estimate",
      categoryScores,
      weights,
      formula:
        "Farming: CS/min / 6, capped at 100. Survival: 100 × (1 − deaths/min / 0.5), clamped. Fight outcomes: kills / (kills + deaths). Available categories renormalized; no-combat windows omit fight outcomes.",
      reason:
        score === null
          ? "At least two minutes, 80% stats coverage and farming/survival evidence are needed."
          : "Rates describe this opponent/difficulty and captured interval only; attacks and spell accuracy are not scored.",
    },
    stats: {
      observedGameTimeStart: number(first?.gameTime),
      observedGameTimeEnd: number(last?.gameTime),
      observedSeconds: round(seconds),
      finalObservedCS: number(last?.scores?.cs),
      csGained: cs,
      csPerMinute,
      kills,
      deaths,
      assists,
      opponentFinalCS: number(last?.enemy?.scores?.cs),
      csLead:
        last &&
        number(last.scores?.cs) !== null &&
        number(last.enemy?.scores?.cs) !== null
          ? last.scores.cs - last.enemy.scores.cs
          : null,
      finalLevel: number(last?.level),
      opponentFinalLevel: number(last?.enemy?.level),
      deadSeconds: round(deadSeconds),
      lowHealthSeconds: round(lowHealthSeconds),
      lowManaSeconds: round(lowManaSeconds),
      highGoldSeconds: round(highGoldSeconds),
      finalAggregateStats: finalStats,
    },
    combat: {
      visual: reviewVisualCombat(input.visualObservations ?? [], input.actions),
      basicAttacksLanded: null,
      basicAttackHitRate: null,
      confirmedDamageSource: "Not collected per attack/spell",
      rightClickRequests,
      attackMoveRequests,
      abilities: abilityInputs,
    },
    camera: {
      mode: manifest.cameraMode ?? "unknown",
      space: inputTiming?.Space ?? null,
      meaning:
        "Space holds observe camera-center requests; free-camera movement and world camera position require video review.",
    },
    inputTiming,
    inputCombinations,
    evidence: {
      statsSamples: stats.length,
      statsCoverage: round(coverage),
      maximumStatsGapMs,
      passiveSamples: passive.length,
      passiveKnownFraction: passive.length
        ? round(knownPassive / passive.length)
        : null,
      movementSamples,
      wheelEvents,
      quality: input.quality ?? null,
      timestampOrigin:
        "manifest.video.epochMs when available; otherwise recording start; sampling/capture alignment is approximate",
      limitations: [
        "Right clicks can move or attack. Key presses do not prove casts or hits.",
        "CS updates may be coarse; missed minion opportunities are not observed.",
        "Damage totals, when present, are whole-match final aggregates, not spell accuracy or captured-interval totals.",
        "Screen-only enemy health fractions are estimates; exact health, hidden fear/Gloom, positions and damage attribution are not verified.",
        "Video is retained for review; heuristic suggestions are observations to investigate, not established mistakes.",
      ],
    },
    improvements,
    reviewMoments: moments,
    abilityReviewCandidates: candidates,
    windows: [...windows.values()],
    levelUps,
    itemChanges,
    statTrack: stats
      .filter((_, i) => i % Math.max(1, Math.floor(stats.length / 600)) === 0)
      .map((s) => ({
        videoSeconds: at(s.epochMs),
        gameTime: s.gameTime,
        cs: number(s.scores?.cs),
        health: number(s.health),
        maxHealth: number(s.maxHealth),
        mana: number(s.mana),
        maxMana: number(s.maxMana),
        gold: number(s.gold),
        level: number(s.level),
      })),
  };
}
export type DemonstrationReview = ReturnType<typeof reviewDemonstration>;
export function reviewMarkdown(r: DemonstrationReview) {
  const q = r.captureQuality;
  const coverage = q
    ? `\n## Recording coverage\n\n${Math.round(q.usableSeconds)} seconds in continuous foreground segments; ${q.gapCount} video gaps. ${q.meaning}\n\nSegment boundaries are in capture-quality.json.\n`
    : "";
  const partial = r.partialInputHolds.length
    ? `\n## Partial holds\n\nThese durations retain only the observed portion. A held key on return is not a new press.\n\n${r.partialInputHolds.map((h) => `- ${String(h.key).replace(/[\r\n]/g, " ")}: ${h.observedSeconds}s observed; ${String(h.reason).replace(/[\r\n]/g, " ")}`).join("\n")}\n`
    : "";
  return reviewMarkdownBody(r) + coverage + partial;
}
function reviewMarkdownBody(r: DemonstrationReview) {
  const text = (v: unknown) =>
    v === null || v === undefined
      ? "Unverified"
      : String(v).replace(/[\r\n|]/g, " ");
  return `# ${text(r.champion)} vs ${text(r.opponent)} — 1v1 review\n\n${r.scope}\n\n## Practice rating\n\n**${r.rating.score === null ? "Not rated" : `${r.rating.score}/100`}** — ${r.rating.label}. ${r.rating.reason}\n\n${r.rating.formula}\n\n## Measured lane results\n\n${Object.entries(
    r.stats,
  )
    .filter(([k]) => k !== "finalAggregateStats")
    .map(([k, v]) => `- ${k}: ${text(v)}`)
    .join(
      "\n",
    )}\n\n## Ability evidence\n\n| Ability | Input presses | Activation requests | Level-up shortcuts | Confirmed casts | Confirmed hits |\n|---|---:|---:|---:|---|---|\n${Object.values(
    r.combat.abilities,
  )
    .map(
      (a) =>
        `| ${text(a.key)} · ${text(a.name)} | ${a.presses} | ${a.activationInputs} | ${a.levelUpShortcuts} | Unverified | Unverified |`,
    )
    .join(
      "\n",
    )}\n\nBasic attacks landed: **Unverified**. Right-click requests: ${r.combat.rightClickRequests}; attack-move requests: ${r.combat.attackMoveRequests}. These do not count hits.\n\n## Automatic screen damage evidence\n\n${r.combat.visual.analyzed ? `${r.combat.visual.episodes.length} estimated health-loss episodes; enemy bar visible in ${Math.round((100 * r.combat.visual.visibleSamples) / r.combat.visual.samples)}% of analyzed samples.` : "No screen damage observations."} ${r.combat.visual.explanation} Estimates do not affect the rating. Full episodes and possible preceding inputs are in visual-damage-review.json.\n\n## Improvements to investigate\n\n${r.improvements.map((i) => `### ${i.topic}\n\n${i.evidence}\n\n${i.action}`).join("\n\n") || "No supported recommendation from these samples."}\n\n## Video review moments\n\n${r.reviewMoments.map((m) => `- ${stamp(m.videoSeconds)} · ${m.kind}: ${m.detail}`).join("\n") || "No event moments found."}\n\n## 30-second windows\n\n| Video start | Game time | CS gained | Kills | Deaths | Ability requests |\n|---|---|---:|---:|---:|---:|\n${r.windows.map((w) => `| ${stamp(w.videoSeconds)} | ${stamp(w.startGameTime)}–${stamp(w.endGameTime)} | ${text(w.cs)} | ${text(w.kills)} | ${text(w.deaths)} | ${w.abilityInputs} |`).join("\n")}\n\n## Key combinations\n\nModifiers are retained at press. Times measure key holds, not modifier/key overlap. Self-cast labels are requests, not successful casts.\n\n${
    Object.entries(r.inputCombinations)
      .map(
        ([key, c]) =>
          `- ${text(key)}: ${c.presses} presses; ${c.heldMs / 1000} key-held seconds; ${c.censoredHolds} incomplete`,
      )
      .join("\n") || "No modifier combinations observed."
  }\n\n## Data coverage\n\nStats: ${r.evidence.statsSamples} samples; ${round(r.evidence.statsCoverage * 100)}% interval coverage; largest gap ${r.evidence.maximumStatsGapMs} ms. Fear known: ${r.evidence.passiveKnownFraction === null ? "unavailable" : `${round(r.evidence.passiveKnownFraction * 100)}%`}.\n\n${r.evidence.limitations.map((s) => `- ${s}`).join("\n")}\n\nFull hold timing, resource tracks, item changes, level-ups and timestamped ability review candidates are in performance-review.json.\n`;
}
