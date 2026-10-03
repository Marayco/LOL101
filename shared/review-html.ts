import type { DemonstrationReview } from "./demonstration-review";

/** Self-contained offline review. Text from recordings is always escaped. */
export function reviewHtml(r: DemonstrationReview) {
  const esc = (v: unknown) =>
    String(v ?? "Unverified").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c]!,
    );
  const time = (v: number) =>
    `${Math.floor(v / 60)}:${String(Math.floor(v % 60)).padStart(2, "0")}`;
  const seek = (seconds: number, label: unknown) =>
    `<button data-seek="${Math.max(0, seconds)}">${esc(label)}</button>`;
  const track = r.statTrack;
  const chart = (title: string, values: (number | null)[], suffix = "") => {
    const max = Math.max(1, ...values.filter((v): v is number => v !== null));
    const duration = Math.max(1, ...track.map((s) => s.videoSeconds));
    // Separate paths around missing samples; an unknown value is not zero.
    let pen = false;
    const path = values
      .map((v, i) => {
        if (v === null) {
          pen = false;
          return "";
        }
        const command = pen ? "L" : "M";
        pen = true;
        return `${command}${(40 + (track[i].videoSeconds / duration) * 660).toFixed(1)},${(170 - (v / max) * 135).toFixed(1)}`;
      })
      .join(" ");
    return `<figure><figcaption>${esc(title)}</figcaption><svg viewBox="0 0 740 210" role="img" aria-label="${esc(title)} over recording time"><path class="axis" d="M40 30V170H710"/><path class="line" d="${path}"/><text x="40" y="23">${esc(Math.round(max * 100) / 100)}${esc(suffix)}</text><text x="40" y="196">0:00</text><text x="655" y="196">${time(duration)}</text></svg></figure>`;
  };
  const timing = Object.entries(r.inputTiming ?? {})
    .map(
      ([key, v]: [string, any]) =>
        `<tr><td>${esc(key)}</td><td>${esc(v.presses)}</td><td>${esc(v.completeHolds)}</td><td>${esc(v.heldMs == null ? null : Math.round(v.heldMs) / 1000)}</td><td>${esc(v.censoredHolds)}</td></tr>`,
    )
    .join("");
  const coverage = r.captureQuality
    ? `<h2>Recording coverage</h2><p>${Math.round(r.captureQuality.usableSeconds)} seconds in continuous foreground segments · ${r.captureQuality.gapCount} video gaps · largest gap ${r.captureQuality.maximumFrameGapSeconds.toFixed(1)}s. ${r.captureQuality.assessment === "review_gaps" ? "Substantial gaps: train only from the marked segments." : "Check the video before training."}</p><p>${esc(r.captureQuality.meaning)}</p><p><a href="capture-quality.json">Segment boundaries and capture gaps</a></p>`
    : "";
  const partial = r.partialInputHolds.length
    ? `<details><summary>Partial hold reasons (${r.partialInputHolds.length})</summary><p>Durations cover only the observed portion. Returning with a held key is not a new press.</p><table><thead><tr><th>Key</th><th>Video time</th><th>Observed seconds</th><th>Reason</th></tr></thead><tbody>${r.partialInputHolds.map((h) => `<tr><td>${esc(h.key)}</td><td>${time(h.videoSeconds)}</td><td>${esc(h.observedSeconds)}</td><td>${esc(h.reason.replaceAll("_", " "))}</td></tr>`).join("")}</tbody></table></details>`
    : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(r.champion)} 1v1 review</title><style>
  :root{color-scheme:dark;font-family:system-ui,sans-serif;background:#101718;color:#eef3ef}body{max-width:1100px;margin:auto;padding:30px 22px;line-height:1.55}h1{font-size:2.4rem;margin-bottom:6px}h2{margin-top:36px}p{color:#c4ceca}a{color:#d6fc71}button{background:#243331;color:#e9f5c8;border:1px solid #68824f;border-radius:6px;padding:7px 12px;cursor:pointer}button:hover{background:#344b35}.cards,.charts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}.card,figure,article{background:#182322;border:1px solid #344541;border-radius:12px;padding:18px;margin:0}.value{font-size:2rem;color:#d6fc71}figure svg{width:100%;height:auto}.axis{stroke:#51625c;fill:none}.line{stroke:#d6fc71;stroke-width:2;fill:none}svg text{fill:#b3c4bb;font-size:13px}.table{overflow-x:auto}table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:10px;border-bottom:1px solid #344541;vertical-align:top}th{color:#d6fc71}video{width:100%;max-height:600px;background:black}.muted{font-size:.88rem;color:#adc0b7}details{padding:12px;border:1px solid #344541;border-radius:8px}article{margin-bottom:10px}@media(max-width:600px){.cards,.charts{grid-template-columns:1fr}body{padding:16px}h1{font-size:1.8rem}}
  </style></head><body><h1>${esc(r.champion)} vs ${esc(r.opponent)}</h1><p>${esc(r.scope)} · ${esc(r.recordingStatus)}</p><div class="cards"><div class="card">Practice rating<div class="value">${r.rating.score === null ? "Not rated" : `${r.rating.score}/100`}</div><p>${esc(r.rating.label)}</p></div><div class="card">Lane results<div class="value">${esc(r.stats.csGained)} CS · ${esc(r.stats.csPerMinute)}/min</div><p>${esc(r.stats.kills)} kills · ${esc(r.stats.deaths)} deaths · ${esc(r.stats.assists)} assists<br>Final observed CS: ${esc(r.stats.finalObservedCS)} · Opponent: ${esc(r.stats.opponentFinalCS)} · Lead: ${esc(r.stats.csLead)}</p></div></div>
  <details><summary>How the rating is calculated</summary><p>${esc(r.rating.formula)}</p><p>${esc(r.rating.reason)}</p><p>Category scores: ${esc(JSON.stringify(r.rating.categoryScores))}. Weights: farming 50%, survival 30%, fight outcomes 20%.</p></details>
  ${coverage}${partial}<h2>Resource and farming tracks</h2><div class="charts">${chart(
    "CS",
    track.map((s) => s.cs),
  )}${chart(
    "Health",
    track.map((s) =>
      s.health !== null && s.maxHealth !== null && s.maxHealth > 0
        ? (s.health / s.maxHealth) * 100
        : null,
    ),
    "%",
  )}${chart(
    "Mana",
    track.map((s) =>
      s.mana !== null && s.maxMana !== null && s.maxMana > 0
        ? (s.mana / s.maxMana) * 100
        : null,
    ),
    "%",
  )}${chart(
    "Unspent gold",
    track.map((s) => s.gold),
  )}</div>
  <h2>Ability and attack evidence</h2><p>Basic attacks landed and spell hit rates: <strong>Unverified</strong>. Inputs request actions; they do not prove a cast or a hit. Right-click requests: ${r.combat.rightClickRequests}. Attack-move requests: ${r.combat.attackMoveRequests}.</p><div class="table"><table><thead><tr><th>Ability</th><th>Inputs</th><th>Activation requests</th><th>Level-up shortcuts</th><th>Self-cast requests</th><th>Fear seen ready / cooling / unknown</th><th>Confirmed hits</th></tr></thead><tbody>${Object.values(
    r.combat.abilities,
  )
    .map(
      (a) =>
        `<tr><td>${esc(a.key)} · ${esc(a.name)}</td><td>${a.presses}</td><td>${a.activationInputs}</td><td>${a.levelUpShortcuts}</td><td>${a.selfCastRequests}</td><td>${a.fearSeenReady} / ${a.fearSeenCooling} / ${a.fearUnknown}</td><td>Unverified</td></tr>`,
    )
    .join("")}</tbody></table></div>
  <h2>Automatic screen damage evidence</h2><p>${r.combat.visual.analyzed ? `${r.combat.visual.episodes.length} estimated health-loss episodes · enemy bar visible in ${Math.round((100 * r.combat.visual.visibleSamples) / r.combat.visual.samples)}% of analyzed samples.` : "This recording has no screen damage observations."} These estimates do not change the practice rating.</p><p>${esc(r.combat.visual.explanation)}</p><div class="table"><table><thead><tr><th>Video time</th><th>Estimated bar loss</th><th>Nearby inputs</th><th>Attribution</th></tr></thead><tbody>${r.combat.visual.episodes.map((e) => `<tr><td>${seek(e.startMediaTime - 3, `${time(e.startMediaTime)}–${time(e.mediaTime)}`)}</td><td>${Math.round(e.healthLossFraction * 100)} percentage points</td><td>${esc(e.associatedInputs.map((p) => p.combination).join(", ") || "None observed")}</td><td>Unverified</td></tr>`).join("") || '<tr><td colspan="4">No verified bar-loss episode detected; this does not mean no damage was dealt.</td></tr>'}</tbody></table></div>
  <h2>Improvements to investigate</h2>${r.improvements.map((i) => `<article><h3>${esc(i.topic)}</h3><p>${esc(i.evidence)}</p><p>${esc(i.action)}</p></article>`).join("") || "<p>No supported recommendation from these samples.</p>"}
  <h2>Video review</h2><video controls preload="metadata" src="${r.videoFile === "game.mp4" ? "game.mp4" : "game.webm"}"></video><p class="muted">Extract the entire ZIP into one folder before opening this report. Timestamp alignment is approximate. Buttons seek to 15 seconds before each event.</p>${r.reviewMoments.map((m) => `<p>${seek(m.videoSeconds - 15, `${time(m.videoSeconds)} · ${m.kind}`)} ${esc(m.detail)}</p>`).join("") || "<p>No event moments found.</p>"}
  <h2>30-second practice windows</h2><div class="table"><table><thead><tr><th>Video start</th><th>Game time</th><th>CS gained</th><th>Kills</th><th>Deaths</th><th>Ability requests</th></tr></thead><tbody>${r.windows.map((w) => `<tr><td>${seek(w.videoSeconds, time(w.videoSeconds))}</td><td>${time(w.startGameTime)}–${time(w.endGameTime)}</td><td>${esc(w.cs)}</td><td>${esc(w.kills)}</td><td>${esc(w.deaths)}</td><td>${w.abilityInputs}</td></tr>`).join("")}</tbody></table></div>
  <h2>Key and camera hold timing</h2><p>Camera mode: ${esc(r.camera.mode)}. ${esc(r.camera.meaning)} Partial holds retain the observed portion separately; full-hold totals exclude them.</p><div class="table"><table><thead><tr><th>Key</th><th>Presses</th><th>Completed holds</th><th>Held seconds</th><th>Partial holds</th></tr></thead><tbody>${timing || '<tr><td colspan="5">No timing summary available</td></tr>'}</tbody></table></div>
  <h2>Key combinations</h2><p>Modifiers are retained at the key press. Times measure the pressed key, not modifier/key overlap. Ctrl+1-4 are emote requests under the user's bindings. Self-cast requests depend on bindings and champion support.</p><div class="table"><table><thead><tr><th>Combination</th><th>Presses</th><th>Key held seconds</th><th>Incomplete</th></tr></thead><tbody>${
    Object.entries(r.inputCombinations)
      .map(
        ([key, c]) =>
          `<tr><td>${esc(key)}</td><td>${c.presses}</td><td>${Math.round(c.heldMs) / 1000}</td><td>${c.censoredHolds}</td></tr>`,
      )
      .join("") ||
    '<tr><td colspan="4">No modifier combinations observed</td></tr>'
  }</tbody></table></div>
  <h2>Whole-match final aggregates</h2><p>These may be absent when stopping an early 1v1. They are not per-spell or captured-interval damage.</p><div class="table"><table><tbody>${
    Object.entries(r.stats.finalAggregateStats)
      .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v}</td></tr>`)
      .join("") || "<tr><td>Not available</td></tr>"
  }</tbody></table></div>
  <h2>Evidence quality</h2><p>${r.evidence.statsSamples} stats samples · ${Math.round(r.evidence.statsCoverage * 100)}% stats coverage · Largest gap ${r.evidence.maximumStatsGapMs} ms<br>Fear known in ${r.evidence.passiveKnownFraction === null ? "unavailable" : `${Math.round(r.evidence.passiveKnownFraction * 100)}%`} of passive samples.</p><ul>${r.evidence.limitations.map((s) => `<li>${esc(s)}</li>`).join("")}</ul><details><summary>Capture diagnostics</summary><pre>${esc(JSON.stringify(r.evidence.quality, null, 2))}</pre></details><p><a href="performance-review.json">Full JSON review</a> · <a href="ability-review.csv">Timestamped ability candidates</a> · <a href="performance-review.md">Text report</a></p><p class="muted">Generated ${esc(r.generatedAt)}. Raw input states, holds, events, items, level-ups and video remain in this export.</p>
  <script>document.querySelectorAll('[data-seek]').forEach(button=>button.addEventListener('click',()=>{const video=document.querySelector('video');video.currentTime=Number(button.dataset.seek);video.scrollIntoView({behavior:'smooth',block:'center'});}));</script></body></html>`;
}
