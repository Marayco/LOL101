# Test notes

Notes and data from the 35 test games I ran between October 3 and 13, 2026. I stopped working on the project after that, so a lot of this is half answered.

All of the games were private, against the built-in Garen bot. The bot isn't in this repo because Riot doesn't allow automation.

The short version:

- The neural network guessed the next action right 50.3% of the time. Always guessing the average gets 49.6%.
- It could roughly tell whether it was in lane, mostly from the minimap.
- The bot spent 39% of its time waiting because it couldn't confirm what it was seeing.
- After the October 5 changes it reacted to newer images (92 ms old, down from 221 ms) and spent more of the early game farming and trading (43%, up from 22%).
- It finished with 4 kills and 21 deaths over 220 minutes. No game passed the test I had set for it.

## Setup

There were two parts:

| | Rule-based bot | Neural network |
|---|---|---|
| Job | Made every decision that was carried out | Watched and logged what it would have done |
| Saw | The screen, plus its own health, mana, gold and items | Two screen pictures, plus its own recent keys and cursor |
| Came from | Hand-written rules | 6,142 examples from 25 minutes of one player's games |
| Tested on | 35 runs, October 3 to 13, 2026 | One unseen game, then 19 of the live runs |

Runs are named R01 to R35 in order of date. Most stopped at a planned time limit of about four and a half minutes. Setup failures are left out: a run counts if it logged at least 50 decisions or 40 orders. [`data/runs.csv`](data/runs.csv) lists each one with its commit.

## The neural network

### Training

The training loss dropped from 1.90 to 0.23 over 30 passes, but very little of that carried over to a game it hadn't seen.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="figures/training-loss-dark.svg">
  <img src="figures/training-loss-light.svg" alt="Training loss over 30 passes, falling from 1.90 to 0.23">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="figures/model-vs-baselines-dark.svg">
  <img src="figures/model-vs-baselines-light.svg" alt="Accuracy and cross-entropy of the trained model compared with always guessing the average and repeating the last input">
</picture>

The model and the average guess are too close to separate with 1,282 examples. The examples are also only 200 ms apart, so many are nearly identical and the real error bars should be wider. Cross-entropy punishes confident wrong answers, and there the model (1.60) did worse than the average guess (0.91).

### Spells

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="figures/confusion-dark.svg">
  <img src="figures/confusion-light.svg" alt="Table of what the player did against what the model predicted for the unseen game">
</picture>

The player cast 48 spells in that game and the model got 3 of them. 96% of the training examples were "nothing" or "right-click", and there were only 10 for R.

### Live games

On the recorded game the model picked each action about as often as the player did. In live games it picked right-click 72% of the time, and it varied a lot from game to game.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="figures/live-predictions-dark.svg">
  <img src="figures/live-predictions-light.svg" alt="Share of right-click, nothing and other predictions for the unseen game and for each live run">
</picture>

My first guess was the camera key. From R09 on, the bot held Space to keep the camera centred, and the model might have linked that to clicking. I replayed 224 saved frames from 19 games and changed one input at a time.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="figures/model-ablation-dark.svg">
  <img src="figures/model-ablation-light.svg" alt="How often the predicted action changed when each input was hidden or altered">
</picture>

It wasn't that. Changing Space only affected 2% of predictions. Hiding the minimap changed 24%, and hiding the main view or the status bar changed 17% each.

It looks more like the model could tell when it was in lane:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="figures/model-by-situation-dark.svg">
  <img src="figures/model-by-situation-light.svg" alt="Share of right-click suggestions for each kind of bot action">
</picture>

It suggested right-clicking 92% of the time while the bot was attacking and 24% while it was recalling. Games with more farming and trading also had more right-click suggestions (Spearman 0.74, p = 0.001, 17 games).

The part of the screen that mattered most was the corner of the minimap with its own base:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="figures/model-attention-dark.svg">
  <img src="figures/model-attention-light.svg" alt="Map of the screen showing how far predictions moved when each square was hidden">
</picture>

Part of that is because the model gets more detail from the minimap than from the rest of the screen. It didn't react to fights: it suggested a spell 0.9% of the time while the bot was casting one, and 1.7% the rest of the time.

## How the bot decided

It went down a list of rules and used the first one that applied:

```mermaid
flowchart TD
  A[New picture] --> B{Position and match confirmed?}
  B -- no --> H[Do nothing]
  B -- yes --> C{In danger?}
  C -- yes --> D[Step away, shield or Flash]
  C -- no --> E{Health or mana critical?}
  E -- yes --> F[Go back and recall]
  E -- no --> G{Minion low enough to last-hit?}
  G -- yes --> I[Attack it]
  G -- no --> J{Opponent in range and mana to spare?}
  J -- yes --> K[Short trade]
  J -- no --> L{Wave in sight?}
  L -- yes --> M[Walk up to it]
  L -- no --> N[Hold position]
```

This is simplified, and the order changed a bit between versions. The bot also refused to act on any image older than 400 ms, and did nothing when it wasn't sure. That second rule cost a lot of time:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="figures/time-use-dark.svg">
  <img src="figures/time-use-light.svg" alt="The twelve most common reasons for what the bot was doing, by share of logged time">
</picture>

"No target it was sure about" includes times when there really was nothing nearby. The logs don't show which.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="figures/state-flow-dark.svg">
  <img src="figures/state-flow-light.svg" alt="How often each state led to each other state, in percent">
</picture>

Each row adds up to 100%, and anything under 10 is left blank. It mostly went back and forth between farming and holding distance. "Paused" is usually the bot losing track of something on screen, and 12% to 27% of moves out of farming, trading, walking and retreating ended up there.

## Changes over time

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="figures/progress-by-run-dark.svg">
  <img src="figures/progress-by-run-light.svg" alt="Vision updates per second, picture age and refused orders for each run">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="figures/state-share-by-run-dark.svg">
  <img src="figures/state-share-by-run-light.svg" alt="How each run spent its first 270 seconds">
</picture>

| First 270 seconds | R05 to R10 | R11 to R20 | p |
|---|---:|---:|---:|
| Age of the picture when acting | 221 ms | 92 ms | 0.001 |
| Vision updates per second | 1.3 | 3.1 | 0.001 |
| Time farming and trading | 22% | 43% | 0.03 |
| Orders refused | 3.7% | 6.5% | 0.42 |
| Time unable to act | 5.5% | 4.8% | 0.80 |

These are medians of 5 and 9 full-length games, using exact Mann-Whitney tests. I picked the split after seeing the data and didn't correct for testing five things, so the p-values are only a rough guide.

In R29 to R31 it got a lot worse, and the bot couldn't act for 64% to 71% of the opening. I had added an escape rule that checked each step but never how far it had gone in total. It walked out of lane one step at a time, and then another rule told it to stand still.

### Main problems

| Date | Problem | Cause | Fix | Did it work? |
|---|---|---|---|---|
| Oct 3 | Ignored champions in plain view | Health bars were assumed to be 77 px wide; they were 106 px | Measured the real bars and checked the level badge too | Yes, the next run fought |
| Oct 3 | Slow, and skipped farming at random | A built-in wait of 0.8 to 1.65 s and a 24% random skip | Decide every 180 ms | Partly, vision was still slower than that |
| Oct 4 | Lost sight of champions at low health | A nearly empty bar failed a shape test | Trust the level badge when the bar is short | Better: missed checks went from 88 of 1,077 to 20 of 954 |
| Oct 4 | Cancelled its own recall | A short loss of minimap position counted as a stop | Keep the recall going unless there is danger | Yes, in the next run |
| Oct 4 | Acted on old pictures | Vision ran up to three times per decision | Look again just before acting, and skip work that cannot matter | Yes, see the chart above |
| Oct 5 | Never reached the lane | A ban on map movement also covered the walk from base | Allow it until the lane is reached | Yes, after a second fix |
| Oct 5 | 56% of orders refused in R15 | Two checks disagreed by one pixel about the edge of the map | Use the same tolerance in both | Yes |
| Oct 6 | A stricter filter for false minions | It also removed a real minion | Not used | No, left out |
| Oct 8 | Stood still beside the enemy and died | Both escape rules refused to act | Added a short step directly away | It moved, but this led to the next problem |
| Oct 11 | Stood off the lane for minutes | Escape steps added up with no limit | Limit the steps and return by the map | Better in R35, the only run with this fix |
| Oct 13 | Lost its position after respawning | The minimap border check was too strict for that background | Check the parts of the border that do not change | Yes on 63 of 63 saved pictures |

Causes and before-and-after counts come from the project's own notes. Many fixes were only confirmed by replaying saved pictures, which shows that a decision changed, not that the bot played better.

## Limits

- Every game ran a different version of the code and I never repeated one under the same conditions, so some of the differences are probably chance.
- There's no farming score. The game reported minion kills in steps of ten and it didn't match what was on screen. `creep_score_step` is that raw value.
- Some logs are missing. Long runs kept only their latest entries: 150 of 220 minutes have decision logs. R25, R26, R28 and R32 have none from the opening.
- The model was trained on one person playing Vex against four different bots, then tested against two it had never seen.
- Games before R01 aren't included because the logs didn't exist yet. In the first full game the bot lost with 0 kills and 8 deaths.
- Only one picture of each pair was saved, so the replayed frames had no movement in them and I couldn't test how much that matters. The replay still gave the original answer 96% of the time.

## What I would have done next

1. Record more games, from more than one player, with hundreds of examples per spell instead of 10 to 112.
2. Test on several games instead of one.
3. Stop training earlier, using a separate game to decide when.
4. Label some of the screenshots so I could measure how well the bot saw things.
5. Run the same version several times before deciding a change helped.

## Rebuild it

Needs Python 3.12 or later. From this folder:

```sh
pip install numpy matplotlib
python analyse.py            # rebuild results.json and the figures
python analyse.py --check    # check the numbers against the data
```

| File in `data/` | What it holds |
|---|---|
| `runs.csv` | One row per run: date, commit, length, orders, timing, score |
| `state_seconds.csv`, `transitions.csv`, `reasons.csv` | What the bot was doing, for how long, and what came next |
| `actions.csv`, `scores.csv` | Orders accepted and refused, and score changes |
| `model_live_predictions.csv` | All 11,528 live predictions with their probabilities |
| `model_ablation.csv`, `model_attention_map.csv` | Results of hiding parts of the input |

The tables were made from the original logs, with names, accounts and pictures left out. The last two need the saved game pictures to recreate, so only their results are here. How the model was trained is in [`training/vex_baseline`](../training/vex_baseline).
