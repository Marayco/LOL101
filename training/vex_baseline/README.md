# Baseline 001: learning from recorded practice games

A small offline experiment. It trains a neural network on recordings of my own practice games to predict what the player would press next, then checks it against a game it never saw.

It works on saved files only. It does not read the screen, send input or connect to the game, and nothing in this repository can use the model to play.

## Result

It wasn't good enough to use.

| Measure on the unseen game | Model | Always guess the average | Repeat the last input |
|---|---:|---:|---:|
| Next action accuracy | 50.3% | 49.6% | 44.1% |
| Cross-entropy (lower is better) | 1.60 | 0.91 | 10.29 |
| Macro F1 | 0.152 | 0.083 | 0.126 |
| Ability key accuracy | 6.3% | 0.0% | 14.6% |
| Aim cell accuracy | 11.6% | 10.1% | 49.8% |
| Space key state accuracy | 78.1% | 71.2% | 98.0% |

It beats the average guess by 0.7 points overall, and is worse than repeating the last input for abilities, aim and the Space key. Its cross-entropy is also worse than the average guess, which means it was too sure of its mistakes. I only tested it on one game, so these numbers are rough.

Graphs, tests of what the model looks at and results from live runs are in the [test notes](../../research).

## Data

- Six recorded practice games as Vex against bots: five for training (6,142 examples from 25 minutes of video) and one kept back for the test (1,282 examples).
- The recordings are not in this repository because of their size. `model/audit.json` lists the checks and file hashes for each one, and `model/split.json` shows which game was kept back.
- `model/test-input.npz` holds one pair of 320x180 game frames, used to check that the model gives the same output on another computer.

## Model

- **Input:** 3,467 values from two frames 200 ms apart, plus the keys held and the cursor position at that moment.
- **Network:** one hidden layer of 32 tanh units, trained in NumPy on the CPU for 30 epochs with seed 101.
- **Output:** the next action within 300 ms (nine classes), one of 48 screen areas, and whether Space is held.
- **Size:** 440 KB. Settings and the training log are in `model/settings.json`.

## Run it

Needs Python 3.12 or later. From this folder:

```sh
pip install -r requirements.txt
python -m unittest                # tests, including a tiny training run
python runtime.py model           # check the saved model
python benchmark.py model         # time it on this computer
```

To train on your own recordings, `python experiment.py prepare --help` and `python experiment.py train --help` list the options. `prepare` also needs FFmpeg, and expects six recordings in the format described by `audit()` in `experiment.py`.
