# First Vex training experiment — October 3, 2026

A real compact model was trained locally on Windows. It is suitable for a first
**shadow-mode experiment**, not a replacement for the working Mac bot. No new
dependencies, pretrained weights or cloud compute were downloaded/used. Vex only.

## Recordings and isolation

The five chronological training sessions were Akali, Lux, Ahri, Intro Xerath and
Beginner Xerath. The newest Beginner Fizz session was reserved in its entirety
for evaluation. No Fizz frame, clip, label, normalization statistic or optimizer
update entered training; settings were fixed before its evaluation.

| Session | Recording ID prefix | Actual video | Usable examples | Role |
| --- | --- | ---: | ---: | --- |
| Beginner Akali | f997aa75 | 5:41 | 1,355 | Train |
| Beginner Lux | ba28ff10 | 4:30 | 1,082 | Train |
| Beginner Ahri | 10b8b5af | 5:42 | 1,457 | Train |
| Intro Xerath | baa8e273 | 3:27 | 803 | Train |
| Beginner Xerath | e0bffe5b | 5:42 | 1,445 | Train |
| Beginner Fizz | 920006a5 | 5:39 | 1,282 | Evaluate only |

All six actual H.264 videos decoded successfully. Their **54,530 encoded frames**
matched the saved frame indexes; none had a gap over 500 ms. All **3,736 complete
holds** matched native down/up edges and monotonic durations. The 21 censored
holds were not treated as complete duration labels. Native epoch/monotonic clock
offset spread was only 2–3 ms per recording. Six cursor overlays, one per session,
were inspected against saved footage and showed no gross position/time mismatch.

This verifies file/index/edge consistency, **not independently measured capture
latency**. Absolute video-to-input alignment remains approximate. Prediction uses
a 300 ms horizon; millisecond reaction speed cannot be inferred from these files.
These are complete saved practice segments, not necessarily nexus-complete games.
Displayed durations include startup time and can be longer than actual footage.

A separate interrupted Lux startup (`56b6712d-ec3e-4b67-bca1-d822a1e1897d`) has no
video or inputs and was excluded. Focus/chat, menu/modifier boundaries, missing
previous frames and incomplete future windows were excluded from examples.
Original demonstrations were not edited or deleted.

## What trained

One 32-unit tanh network, 3,467 pixel/history features, nine primary-request
classes, a 48-cell aim head and a Space-state head. Thirty fixed CPU epochs,
seed 101, on **6,142 training examples from 25:02 of source video**. Input is only
actual screen RGB plus causal past own key/cursor state. No statistics API,
API-assisted fear labels, review scores, hidden state, future controls or damage
annotations were consumed as features. Session identities are provenance only.

Training action targets were 3,424 idle windows, 2,460 right clicks, 112 Q,
41 W, 63 E, 10 R, four A, 18 B and 10 S. These count sampled request windows,
not independent casts: overlapping 300 ms windows can contain the same press.
Requests do not prove successful abilities, attacks, damage or useful decisions.
Some demonstrations visibly include risky tower approaches; imitation alone
must not be treated as a safety policy.

Specific opponent identity, damage attribution, retreat intent, tower danger,
projectile prediction and dodging were **not trained**. The existing visible
enemy locator, conservative lane/retreat rules and fallback must remain in
charge. Missing visual safety evidence vetoes learned proposals. Space prediction
is exported for inspection but should not drive the camera in this version.

## Offline held-out results

| Measure | Learned model | Training-prior baseline | Own-input persistence |
| --- | ---: | ---: | ---: |
| Primary request accuracy | 50.3% | 49.6% | 44.1% |
| Macro F1 over present classes | 0.152 | 0.083 | 0.126 |
| Vex key request accuracy | 6.3% | 0.0% | 14.6% |
| Aim cell accuracy | 11.6% | 10.1% | 49.8% |
| Mean normalized aim distance | 0.265 | 0.269 | 0.106 |
| Space next-state accuracy | 78.1% | 71.2% | 98.0% |

There were 1,282 evaluation windows, including 48 Vex-key targets. Overall
accuracy was only **0.7 percentage points** above the prior baseline. The model
was worse than persistence at spell requests, aiming and Space. This is weak
generalization to an unseen opponent, not evidence of useful match improvement.
Nearby frames/windows are correlated; one held-out game does not provide six
independent test games or a ranked-strength assessment. The current live bot was
not played against this model; the comparison here is to explicit offline baselines.

Keep this version for reproducibility and rollback. Do not enable its controls
merely because training/export passed. It supplies a measurable first baseline
and exposes which labels and representation need improvement.

## Export and handoff

The numeric NumPy model is **440,352 bytes** (about 430 KiB); parameter arrays
occupy 479,296 bytes. Its portable CPU export loaded successfully and matched
64 representative feature inputs within **9.54e-7** maximum output difference
(required tolerance 1e-5). The separate RGB/history preprocessing test passed.
It does not require Windows, CUDA, PyTorch, ONNX or Core ML.

The Windows 500-iteration 1080p preprocessing/inference benchmark measured
**8.9 ms median, 9.4 ms p95**. This excludes live capture, the rest of the bot and
League. M3 latency, total memory alongside League, thermal behavior, permissions,
actual controls, fallback and private-match performance remain **unverified**.
No automatic integration or live input injection was performed on Windows.

The handoff ZIP under `.101/training/LOL101-Vex-Baseline-001-Mac-Handoff.zip`
contains weights, matching source and source hashes, the base Git commit, frozen
session split and recording hashes, settings, training log, per-action evaluation,
export verification, an actual RGB/history test input with expected output,
Windows benchmark, a shadow-default adapter and full Mac instructions. Raw games
and the large prepared feature cache are not bundled; retain them on Windows for
retraining. `training/vex_baseline/README.md` defines exact preprocessing,
output/action mapping, required guards, repeatable commands and rollback.

## Next useful collection

Collect balanced examples of visible opponents, Q/W/E aiming, low-health
disengagement, backing out from towers, safe/unsafe trades and camera changes.
Include misses, failed dodges and deaths as well as successes. Add validated
visible enemy/tower boxes and cast/impact/danger/retreat labels; raw key presses
cannot supply them automatically with confidence. Calibrate recording latency.
Repeat the same opponents across separate sessions so a later held-out game can
test generalization beyond just memorizing one player's scene. Keep a fresh full
session for the next final check once Fizz becomes a development comparison.

Future versions can retrain or fine-tune with replay. Never overwrite this model
or move its reserved Fizz footage into training. LeBlanc comes afterward with a
separate champion/action contract.
