# LOL101

[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

A League of Legends bot for practicing 1v1 laning. I worked on it for two weeks in October 2026 and stopped before it was any good.

The idea was a bot that could teach new players a lane and still give good players a hard time. I got as far as a rule-based bot that could walk to lane, farm, trade and recall, plus a small neural network trained on 25 minutes of recorded games. This repo has the data from 35 test games and a prototype of the app.

The bot itself isn't here, because Riot doesn't allow automation. Every test was a private game against the built-in Garen bot.

Full notes and all 11 graphs are in [`research/`](research).

## Neural network

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="research/figures/model-vs-baselines-dark.svg">
  <img src="research/figures/model-vs-baselines-light.svg" alt="Accuracy and cross-entropy of the trained model compared with always guessing the average and repeating the last input">
</picture>

I trained it once and never got back to it. On a game it hadn't seen, it guessed the next action right 50.3% of the time. Always guessing the average gets 49.6%, so it was no better than guessing. Almost all of the training data was right-clicks or doing nothing, so it hardly ever picked a spell.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="research/figures/model-by-situation-dark.svg">
  <img src="research/figures/model-by-situation-light.svg" alt="Share of right-click suggestions for each kind of bot action">
</picture>

I also let it watch 19 of the test games without controlling anything. It mostly suggested right-clicking in lane and doing nothing on the way back to base, and it seemed to get that from the minimap.

## Where the bot lost time

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="research/figures/time-use-dark.svg">
  <img src="research/figures/time-use-light.svg" alt="The twelve most common reasons for what the bot was doing, by share of logged time">
</picture>

The bot was told to do nothing whenever it wasn't sure what it was looking at. That happened a lot: 39% of the time it was waiting because it couldn't confirm a target, its own position or the state of the game.

## Progress

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="research/figures/progress-by-run-dark.svg">
  <img src="research/figures/progress-by-run-light.svg" alt="Vision updates per second, picture age and refused orders for each run">
</picture>

Each point is one test game. On October 5 I cut out a lot of repeated screen reading, and the bot went from acting on images 221 ms old to 92 ms.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="research/figures/state-share-by-run-dark.svg">
  <img src="research/figures/state-share-by-run-light.svg" alt="How each run spent its first 270 seconds">
</picture>

It also spent about twice as much of the early game farming and trading after that. R29 to R31 are the games where a new escape rule walked it out of lane and it got stuck there.

Over all 35 games (220 minutes) it got 4 kills and died 21 times. Every game ran a different version of the code, so don't read too much into any single one.

## The app

<p align="center">
  <img src="assets/screenshots/setup.png" width="100%" alt="The practice setup screen: a lane picker, two champion cards facing each other, the opponent rank list and a Request session button">
</p>

This is as far as the app got. You can pick a lane, a matchup and an opponent and click through a session, but there's no actual gameplay. The match is simulated and nothing connects to League.

**Requires:** [Node.js](https://nodejs.org) 22.12 or later and OpenSSL. On Windows, the copy that comes with [Git for Windows](https://gitforwindows.org) is found automatically.

```sh
npm ci
npm run demo
```

Open the **Player** at `http://127.0.0.1:5173` and the **Bot Host** at `http://127.0.0.1:4175`. Everything runs on your own computer.

<details>
<summary>Features</summary>

- Pick from four lanes and 173 champions, with search. It remembers your last setup.
- Click through the whole flow: request, lobby, ready check, champion select, loading, session and review.
- The Bot Host runs the session, so refreshing or losing connection doesn't start it twice.
- Sessions are saved to disk. If something goes wrong during a start, the host locks until someone confirms.
- You can pair two computers with a code, and it reconnects if the host's address changes.
- Works with a keyboard and on small screens, and has automated accessibility tests.

</details>

<details>
<summary>How the app works</summary>

```mermaid
flowchart LR
  UI[Player UI] -->|loopback| PG[Player gateway]
  OUI[Bot Host UI] -->|loopback| OG[Operator gateway]
  PG -->|pinned HTTPS| H[Bot Host]
  OG -->|pinned HTTPS| H
  H --> E[Session engine]
  E --> S[Match simulator]
```

| Folder           | What it holds                                                        |
| ---------------- | -------------------------------------------------------------------- |
| `src/`           | The React app for both roles                                         |
| `host/`          | Session engine, Bot Host server, gateways, pairing and LAN discovery |
| `host/adapters/` | The match simulator and the interface it implements                  |
| `shared/`        | The protocol both sides validate, and the champion list              |
| `scripts/`       | Command line entry points                                            |
| `research/`      | Test notes, data and the script that draws the graphs                |
| `training/`      | The offline training experiment (Python)                             |
| `tests/`         | Browser tests                                                        |

</details>

<details>
<summary>Run it on two computers</summary>

Both computers need the repository, `npm ci` and `npm run build`. Use the host computer's own private network address in place of `192.168.1.10`.

On the host computer:

```sh
npm run host -- --listen 192.168.1.10
npm run host:pair -- --url https://192.168.1.10:7443
```

On the player computer:

```sh
npm run player
```

Open `http://127.0.0.1:4174`, choose **Connection**, and paste the pairing code. Treat the code like a password.

To open the Bot Host screen on the host computer, run `npm run host:ui -- --url https://192.168.1.10:7443` and open `http://127.0.0.1:4175`.

The host accepts only private network addresses. It uses TCP port 7443, and UDP port 7442 for discovery. Certificates, tokens and the session journal stay in `.101/`, which Git ignores. If the host's address changes, or you want to cancel old pairing codes, run `npm run host:setup -- --rotate`, restart the host and pair again.

</details>

<details>
<summary>Commands</summary>

| Command               | Does                                                                      |
| --------------------- | ------------------------------------------------------------------------- |
| `npm run demo`        | Builds and runs both apps on this computer                                |
| `npm run build`       | Checks types and builds the web app                                       |
| `npm test`            | Unit and server tests                                                     |
| `npm run test:e2e`    | Browser tests; first run `npx playwright install chromium-headless-shell` |
| `npm run format`      | Formats the code                                                          |
| `npm run host:unlock` | Clears the lock left by a host that crashed                               |

</details>

The review screen shows the same sample numbers every time, and Iron is the only rank you can pick. Older commits mention parts that aren't in this repo and won't build on their own.

## Notices

LOL101 isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties. Riot Games, and all associated properties are trademarks or registered trademarks of Riot Games, Inc.

Free and non-commercial. Champion names and images belong to Riot Games. The app loads the images from Riot's public [Data Dragon](https://developer.riotgames.com/docs/lol#data-dragon) and shows initials when they are unavailable. The repository stores them only in the screenshot above and in one small game frame used to test the model. The code is released under the [MIT licence](LICENSE).
