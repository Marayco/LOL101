"""Rebuilds every number and figure in research/README.md from the files in this repository.

python analyse.py            rebuild results.json and the figures
python analyse.py --check    recompute the numbers and compare them with results.json
"""
import csv
import itertools
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np

HERE = Path(__file__).parent
DATA = HERE / "data"
MODEL = HERE.parent / "training" / "vex_baseline" / "model"
ACTIONS = ["idle", "right", "Q", "W", "E", "R", "A", "B", "S"]
NAMES = {"idle": "Nothing", "right": "Right-click", "A": "Attack-move", "B": "Recall", "S": "Stop"}
GROUPS = {
    "Farming and trading": ["farming", "trading"],
    "Holding distance": ["spacing"],
    "Walking to lane": ["walking_mid"],
    "Retreating, recalling, shopping": ["retreating", "recalling", "recovering", "shopping", "leveling"],
    "Unable to act": ["paused", "stuck", "dead"],
}
STATES = {
    "farming": "Farming", "trading": "Trading", "spacing": "Holding distance", "walking_mid": "Walking to lane",
    "retreating": "Retreating", "recalling": "Recalling", "recovering": "Recovering", "shopping": "Shopping",
    "leveling": "Levelling", "paused": "Paused", "stuck": "Stuck", "dead": "Dead",
}


def table(name):
    with open(DATA / name, newline="", encoding="utf-8") as stream:
        return list(csv.DictReader(stream))


def load(name):
    return json.loads((MODEL / name).read_text(encoding="utf-8"))


def wilson(hits, total, z=1.959964):
    share = hits / total
    middle = (share + z * z / (2 * total)) / (1 + z * z / total)
    half = z * np.sqrt(share * (1 - share) / total + z * z / (4 * total * total)) / (1 + z * z / total)
    return [middle - half, middle + half]


def rank_test(a, b):
    """Exact two-sided Mann-Whitney test, by listing every possible split."""
    values = np.array(a + b, float)
    size = len(a)

    def score(index):
        chosen = np.zeros(len(values), bool)
        chosen[list(index)] = True
        difference = values[chosen][:, None] - values[~chosen][None]
        return (difference > 0).sum() + .5 * (difference == 0).sum()

    centre = size * len(b) / 2
    observed = abs(score(range(size)) - centre)
    scores = [abs(score(index) - centre) for index in itertools.combinations(range(len(values)), size)]
    return float(np.mean(np.array(scores) >= observed - 1e-9))


def rank_correlation(a, b, tries=20000):
    """Spearman correlation with a two-sided permutation test."""
    def ranks(values):
        values = np.array(values, float)
        return np.array([((values < v).sum() + (values <= v).sum() + 1) / 2 for v in values])

    x, y = ranks(a), ranks(b)
    observed = np.corrcoef(x, y)[0, 1]
    generator = np.random.default_rng(101)
    more = sum(abs(np.corrcoef(x, generator.permutation(y))[0, 1]) >= abs(observed) - 1e-12 for _ in range(tries))
    return {"rho": observed, "p": (more + 1) / (tries + 1)}


def compute():
    evaluation, settings, audit = load("evaluation.json"), load("settings.json"), load("audit.json")
    out = {"offline": {}, "training": {}, "live": {}, "controller": {}}

    for key, name in [("trained_model", "model"), ("training_prior_baseline", "average_guess"), ("own_input_persistence_baseline", "repeat_last")]:
        result = evaluation[key]
        out["offline"][name] = {
            "accuracy": result["accuracy"],
            "accuracy_95": wilson(round(result["accuracy"] * result["samples"]), result["samples"]),
            "macro_f1": result["macro_f1_present_classes"],
            "cross_entropy": result["cross_entropy"],
        }
    out["offline"]["examples"] = evaluation["trained_model"]["samples"]
    matrix = np.array(evaluation["trained_model"]["confusion_matrix_actual_rows_predicted_columns"])
    out["offline"]["confusion"] = matrix.tolist()

    losses = [row["weighted_training_action_loss"] for row in settings["training_log"]]
    counts = Counter()
    for session in audit["sessions"]:
        if session["split"] == "training":
            counts.update(session["action_counts"])
    out["training"] = {"loss_first": losses[0], "loss_last": losses[-1], "examples": sum(counts.values()), "counts": {a: counts[a] for a in ACTIONS}}

    live = defaultdict(list)
    for row in table("model_live_predictions.csv"):
        live[row["run"]].append(row)
    rows = [row for run in live.values() for row in run]
    top = Counter(row["model_action"] for row in rows)
    spells = {"Q", "W", "E", "R"}
    during = defaultdict(list)
    for row in rows:
        during[row["controller_action"]].append(row["model_action"] == "right")
    casting = [row for row in rows if row["controller_action"] == "cast"]
    other = [row for row in rows if row["controller_action"] != "cast"]
    out["live"] = {
        "predictions": len(rows),
        "runs": len(live),
        "share": {a: top[a] / len(rows) for a in ACTIONS},
        "right_click_by_run": {run: np.mean([row["model_action"] == "right" for row in items]) for run, items in live.items()},
        "idle_by_run": {run: np.mean([row["model_action"] == "idle" for row in items]) for run, items in live.items()},
        "right_click_by_controller_action": {k: {"share": np.mean(v), "predictions": len(v)} for k, v in sorted(during.items()) if len(v) >= 200},
        "mean_confidence": np.mean([max(float(row["p_" + a]) for a in ACTIONS) for row in rows]),
        "spell_when_controller_cast": np.mean([row["model_action"] in spells for row in casting]),
        "spell_otherwise": np.mean([row["model_action"] in spells for row in other]),
        "controller_cast_rows": len(casting),
        "inference_ms_median": np.median([float(row["inference_ms"]) for row in rows]),
        "frame_age_ms_median": np.median([float(row["frame_age_ms"]) for row in rows if row["frame_age_ms"]]),
    }

    runs = table("runs.csv")
    seconds, first = defaultdict(Counter), defaultdict(Counter)
    for row in table("state_seconds.csv"):
        seconds[row["run"]][row["state"]] += float(row["seconds"])
        first[row["run"]][row["state"]] += float(row["seconds_first_270"])
    total = Counter()
    for item in seconds.values():
        total.update(item)
    logged = sum(total.values())
    full = [run["run"] for run in runs if sum(first[run["run"]].values()) >= 230]
    share = {run: {g: sum(first[run][s] for s in members) / sum(first[run].values()) for g, members in GROUPS.items()} for run in full}

    both = [run for run in full if run in live]
    out["live"]["right_click_vs_farming_by_run"] = rank_correlation(
        [out["live"]["right_click_by_run"][run] for run in both], [share[run]["Farming and trading"] for run in both])
    out["live"]["right_click_vs_farming_by_run"]["runs"] = len(both)

    def refused(run):
        return 1 - int(run["actions_accepted"]) / int(run["actions"])

    # The change point was chosen after looking at the data, so these tests are exploratory.
    before = [run for run in runs if "R05" <= run["run"] <= "R10" and run["run"] in full]
    after = [run for run in runs if "R11" <= run["run"] <= "R20" and run["run"] in full]
    compare = {}
    for name, value in {
        "picture_age_ms": lambda run: float(run["action_age_ms_median"]),
        "vision_updates_per_s": lambda run: float(run["perception_fps_median"]),
        "orders_refused": refused,
        "unable_to_act": lambda run: share[run["run"]]["Unable to act"],
        "farming_and_trading": lambda run: share[run["run"]]["Farming and trading"],
    }.items():
        a, b = [value(run) for run in before], [value(run) for run in after]
        compare[name] = {"median_before": np.median(a), "median_after": np.median(b), "p_exact": rank_test(a, b)}
    out["controller"] = {
        "runs": len(runs),
        "logged_minutes": logged / 60,
        "game_minutes": sum(float(run["last_game_s"]) for run in runs if run["last_game_s"]) / 60,
        "orders": sum(int(run["actions"]) for run in runs),
        "orders_accepted": sum(int(run["actions_accepted"]) for run in runs),
        "kills": sum(int(run["kills"] or 0) for run in runs),
        "deaths": sum(int(run["deaths"] or 0) for run in runs),
        "state_share": {STATES[s]: total[s] / logged for s in STATES},
        "held_back_share": (total["paused"] + total["stuck"] + sum(float(r["seconds"]) for r in table("reasons.csv") if "no verified target" in r["reason"])) / logged,
        "group_share": {g: sum(total[s] for s in members) / logged for g, members in GROUPS.items()},
        "first_270_share": share,
        "before_runs": [run["run"] for run in before],
        "after_runs": [run["run"] for run in after],
        "before_after": compare,
    }
    return json.loads(json.dumps(out, default=float), parse_float=lambda text: round(float(text), 5))


def draw(results):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.colors import LinearSegmentedColormap
    from matplotlib.patches import Rectangle

    themes = {
        "light": dict(surface="#ffffff", text="#191919", muted="#666666", grid="#e4e4e4", rest="#c9c9c9",
                      series=["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac"], ramp=["#ffffff", "#cce3fd", "#6aabf1", "#257de0", "#0e3d7e"]),
        "dark": dict(surface="#0d1117", text="#efefef", muted="#9c9c9c", grid="#2b3038", rest="#4a4f57",
                     series=["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b"], ramp=["#0d1117", "#0f2f5c", "#1b64be", "#519ced", "#cce3fd"]),
    }
    runs = table("runs.csv")
    offline, live, controller = results["offline"], results["live"], results["controller"]
    folder = HERE / "figures"
    folder.mkdir(exist_ok=True)

    for mode, t in themes.items():
        plt.rcParams.update({
            "font.family": "sans-serif", "font.sans-serif": ["Helvetica Neue", "Arial", "DejaVu Sans"], "font.size": 10.5,
            "figure.facecolor": t["surface"], "axes.facecolor": t["surface"], "savefig.facecolor": t["surface"],
            "text.color": t["text"], "axes.labelcolor": t["muted"], "xtick.color": t["muted"], "ytick.color": t["muted"],
            "axes.edgecolor": t["grid"], "grid.color": t["grid"], "grid.linewidth": .8, "axes.axisbelow": True,
            "axes.spines.top": False, "axes.spines.right": False, "axes.spines.left": False, "xtick.major.size": 0, "ytick.major.size": 0,
            "svg.hashsalt": "lol101", "svg.fonttype": "path", "axes.titlesize": 11, "axes.titlelocation": "left", "axes.titleweight": "bold", "axes.titlepad": 12,
        })
        blue, orange = t["series"][:2]
        ramp = LinearSegmentedColormap.from_list("ramp", t["ramp"])

        def save(figure, name):
            figure.savefig(folder / f"{name}-{mode}.svg", metadata={"Date": None}, bbox_inches="tight", pad_inches=.18)
            plt.close(figure)

        def label_rows(axis, labels):
            axis.set_yticks(range(len(labels)), labels, color=t["text"])
            axis.invert_yaxis()

        # 1. Training loss
        log = load("settings.json")["training_log"]
        figure, axis = plt.subplots(figsize=(7.6, 3))
        x, y = [row["epoch"] for row in log], [row["weighted_training_action_loss"] for row in log]
        axis.plot(x, y, color=blue, lw=2, solid_capstyle="round")
        for i in (0, -1):
            axis.plot(x[i], y[i], "o", ms=8, color=blue, mec=t["surface"], mew=2)
            axis.annotate(f"{y[i]:.2f}", (x[i], y[i]), xytext=(0, 9), textcoords="offset points", ha="left" if i == 0 else "right")
        axis.set(xlabel="Pass over the training data", ylabel="Weighted training loss", ylim=(0, 2.2), xlim=(0, 31))
        axis.grid(axis="y")
        save(figure, "training-loss")

        # 2. Model against two simple rules
        order = [("model", "Trained model"), ("average_guess", "Always guess the average"), ("repeat_last", "Repeat the last input")]
        figure, (left, right) = plt.subplots(1, 2, figsize=(9.4, 2.5), gridspec_kw={"wspace": .12})
        for i, (key, _) in enumerate(order):
            low, high = offline[key]["accuracy_95"]
            colour = blue if key == "model" else t["rest"]
            left.plot([low * 100, high * 100], [i, i], color=colour, lw=2)
            left.plot(offline[key]["accuracy"] * 100, i, "o", ms=9, color=colour, mec=t["surface"], mew=2)
            left.annotate(f"{offline[key]['accuracy']:.1%}", (offline[key]["accuracy"] * 100, i), xytext=(0, 9), textcoords="offset points", ha="center")
            right.barh(i, offline[key]["cross_entropy"], color=colour, height=.42)
            right.annotate(f"{offline[key]['cross_entropy']:.2f}", (offline[key]["cross_entropy"], i), xytext=(6, 0), textcoords="offset points", va="center")
        label_rows(left, [name for _, name in order])
        left.set(xlim=(38, 56), ylim=(2.5, -.6), xlabel="Correct next action, % (line: 95% interval)", title="Accuracy: higher is better")
        right.set(yticks=[], ylim=(2.5, -.6), xlim=(0, 12), xlabel="Cross-entropy", title="Penalty for confident mistakes: lower is better")
        left.grid(axis="x")
        right.grid(axis="x")
        save(figure, "model-vs-baselines")

        # 3. Confusion matrix
        matrix = np.array(offline["confusion"])
        keep = [i for i in range(len(ACTIONS)) if matrix[i].sum()]
        names = [NAMES.get(ACTIONS[i], ACTIONS[i]) for i in keep]
        rates = matrix[keep] / matrix[keep].sum(axis=1, keepdims=True)
        figure, axis = plt.subplots(figsize=(8.4, 3.9))
        axis.imshow(rates, cmap=ramp, vmin=0, vmax=1, aspect="auto")
        for r in range(len(keep)):
            for c in range(len(ACTIONS)):
                if matrix[keep[r], c]:
                    ink = ("#ffffff" if mode == "light" else "#191919") if rates[r, c] > .62 else t["text"]
                    axis.text(c, r, matrix[keep[r], c], ha="center", va="center", color=ink)
        axis.set_xticks(range(len(ACTIONS)), [NAMES.get(a, a) for a in ACTIONS], fontsize=9.5)
        axis.set_yticks(range(len(keep)), [f"{n}  ({matrix[i].sum()})" for n, i in zip(names, keep)], color=t["text"])
        axis.set(xlabel="What the model predicted", ylabel="What the player did (total)")
        axis.set_xticks(np.arange(-.5, len(ACTIONS)), minor=True)
        axis.set_yticks(np.arange(-.5, len(keep)), minor=True)
        axis.grid(which="minor", color=t["surface"], lw=2)
        axis.tick_params(which="minor", length=0)
        axis.spines[:].set_visible(False)
        save(figure, "confusion")

        # 4. What the model suggested in each live run
        order = list(live["right_click_by_run"])
        counts = offline["confusion"]
        human = np.array(counts).sum(axis=1) / np.sum(counts)
        guess = np.array(counts).sum(axis=0) / np.sum(counts)
        bars = [("Player, unseen game", human[1], human[0]), ("Model, unseen game", guess[1], guess[0])]
        bars += [(run, live["right_click_by_run"][run], live["idle_by_run"][run]) for run in order]
        figure, axis = plt.subplots(figsize=(8.4, 6.6))
        for i, (_, click, idle) in enumerate(bars):
            place, start = i + (.7 if i > 1 else 0), 0
            for value, colour in [(click, blue), (idle, orange), (1 - click - idle, t["series"][2])]:
                axis.barh(place, value * 100, left=start * 100, color=colour, height=.68, edgecolor=t["surface"], lw=1.6)
                start += value
            axis.text(1.6, place, f"{click:.0%}", va="center", color="#ffffff", fontsize=9)
        axis.set_yticks([i + (.7 if i > 1 else 0) for i in range(len(bars))], [bar[0] for bar in bars], color=t["text"])
        axis.set(xlim=(0, 100), xlabel="Share of predictions, %")
        axis.invert_yaxis()
        axis.legend([Rectangle((0, 0), 1, 1, color=c) for c in t["series"][:3]], ["Right-click", "Nothing", "Any spell or other key"],
                    ncol=3, frameon=False, loc="lower left", bbox_to_anchor=(-.01, 1), handlelength=.9, handleheight=.9)
        save(figure, "live-predictions")

        # 4b. What the model suggested while the controller was doing something else
        words = {"attack": "Attacking", "cast": "Casting a spell", "move_screen": "Moving nearby", "move_map": "Travelling", "recall": "Recalling", "item": "Using an item"}
        rows = sorted(((words.get(k, k), v) for k, v in live["right_click_by_controller_action"].items()), key=lambda row: -row[1]["share"])
        figure, axis = plt.subplots(figsize=(8.4, 2.6))
        for i, (_, row) in enumerate(rows):
            axis.barh(i, row["share"] * 100, color=blue, height=.56)
            axis.annotate(f"{row['share']:.0%}", (row["share"] * 100, i), xytext=(6, 0), textcoords="offset points", va="center")
        label_rows(axis, [f"{name}  ({row['predictions']:,})" for name, row in rows])
        axis.set(xlim=(0, 105), xlabel="Model suggested a right-click, % of predictions")
        axis.grid(axis="x")
        save(figure, "model-by-situation")

        # 5. Which inputs change the prediction
        rows = table("model_ablation.csv")
        figure, axis = plt.subplots(figsize=(8.4, 3.1))
        for i, row in enumerate(rows):
            axis.plot([float(row["top_low"]) * 100, float(row["top_high"]) * 100], [i, i], color=blue, lw=2)
            axis.plot(float(row["top_action_changed"]) * 100, i, "o", ms=9, color=blue, mec=t["surface"], mew=2)
        label_rows(axis, [row["change"] for row in rows])
        axis.set(xlim=(0, 35), xlabel="Frames where the predicted action changed, % (line: 95% interval)")
        axis.grid(axis="x")
        save(figure, "model-ablation")

        # 6. Where on the screen the model looks
        heat = np.loadtxt(DATA / "model_attention_map.csv", delimiter=",") * 100
        figure, axis = plt.subplots(figsize=(7.8, 4.1))
        image = axis.imshow(heat, cmap=ramp, vmin=0, vmax=np.ceil(heat.max()), extent=(0, 320, 180, 0))
        for box, name, at in [((272, 132, 48, 48), "Minimap", (318, 127)), ((96, 144, 144, 36), "Status bar", (98, 139))]:
            axis.add_patch(Rectangle(box[:2], *box[2:], fill=False, ec=orange, lw=1.6))
            axis.text(*at, name, ha="right" if name == "Minimap" else "left", va="bottom")
        axis.set(xticks=[], yticks=[])
        axis.spines[:].set_visible(True)
        axis.spines[:].set_color(t["grid"])
        bar = figure.colorbar(image, ax=axis, fraction=.03, pad=.03)
        bar.set_label("Prediction moved when hidden, points")
        bar.outline.set_visible(False)
        save(figure, "model-attention")

        # 7. Where the controller's time went
        rows = table("reasons.csv")[:12]
        waiting = {"stuck", "paused", "dead"}
        logged = controller["logged_minutes"] * 60
        figure, axis = plt.subplots(figsize=(8.4, 4.4))
        for i, row in enumerate(rows):
            share = float(row["seconds"]) / logged * 100
            blocked = row["state"] in waiting or "no verified target" in row["reason"]
            axis.barh(i, share, color=orange if blocked else blue, height=.6)
            axis.annotate(f"{share:.1f}%", (share, i), xytext=(6, 0), textcoords="offset points", va="center")
        label_rows(axis, [row["label"] for row in rows])
        axis.set(xlabel="Share of all logged time, %", xlim=(0, float(rows[0]["seconds"]) / logged * 112))
        axis.grid(axis="x")
        axis.legend([Rectangle((0, 0), 1, 1, color=c) for c in (orange, blue)], ["Held back: something it needed was not confirmed", "Acting, or waiting by choice"],
                    ncol=2, frameon=False, loc="lower left", bbox_to_anchor=(-.01, 1), handlelength=.9, handleheight=.9)
        save(figure, "time-use")

        # 8. How one state leads to the next
        keys = list(STATES)
        flow = np.zeros((len(keys), len(keys)))
        for row in table("transitions.csv"):
            flow[keys.index(row["from"]), keys.index(row["to"])] = int(row["count"])
        rates = flow / np.maximum(flow.sum(axis=1, keepdims=True), 1)
        figure, axis = plt.subplots(figsize=(8.4, 5.2))
        axis.imshow(rates, cmap=ramp, vmin=0, vmax=.8, aspect="auto")
        for r, c in zip(*np.nonzero(rates >= .1)):
            ink = ("#ffffff" if mode == "light" else "#191919") if rates[r, c] > .5 else t["text"]
            axis.text(c, r, f"{rates[r, c] * 100:.0f}", ha="center", va="center", color=ink, fontsize=9.5)
        axis.set_xticks(range(len(keys)), STATES.values(), rotation=35, ha="right", rotation_mode="anchor")
        axis.set_yticks(range(len(keys)), [f"{STATES[k]}  ({int(flow[i].sum())})" for i, k in enumerate(keys)], color=t["text"])
        axis.set(xlabel="Next state", ylabel="State (times left)")
        axis.set_xticks(np.arange(-.5, len(keys)), minor=True)
        axis.set_yticks(np.arange(-.5, len(keys)), minor=True)
        axis.grid(which="minor", color=t["surface"], lw=2)
        axis.tick_params(which="minor", length=0)
        axis.spines[:].set_visible(False)
        save(figure, "state-flow")

        # 9. The same first 270 seconds, run by run
        share = controller["first_270_share"]
        figure, axis = plt.subplots(figsize=(8.8, 4.2))
        base = np.zeros(len(share))
        for (name, _), colour in zip(GROUPS.items(), t["series"]):
            values = np.array([share[run][name] for run in share]) * 100
            axis.bar(range(len(share)), values, bottom=base, color=colour, width=.74, edgecolor=t["surface"], lw=1.6, label=name)
            base += values
        axis.set_xticks(range(len(share)), list(share), fontsize=9)
        axis.set(ylabel="Share of the first 270 seconds, %", ylim=(0, 100))
        axis.legend(ncol=3, frameon=False, loc="lower left", bbox_to_anchor=(-.01, 1), handlelength=.9, handleheight=.9)
        save(figure, "state-share-by-run")

        # 10. Speed and refusals, run by run
        shown = [run for run in runs if int(run["actions"]) >= 40]
        panels = [
            ("Vision updates per second", lambda run: run["perception_fps_median"], 1),
            ("Age of the picture when acting, ms (median)", lambda run: run["action_age_ms_median"], 1),
            ("Orders refused by the safety checks, %", lambda run: 1 - int(run["actions_accepted"]) / int(run["actions"]), 100),
        ]
        figure, axes = plt.subplots(3, 1, figsize=(8.8, 6.4), sharex=True, gridspec_kw={"hspace": .42})
        for axis, (title, value, scale) in zip(axes, panels):
            points = [(i, float(value(run)) * scale) for i, run in enumerate(shown) if value(run) not in ("", None)]
            axis.plot(*zip(*points), color=blue, lw=2)
            axis.plot(*zip(*points), "o", ms=7, color=blue, mec=t["surface"], mew=1.5)
            axis.set_title(title)
            axis.set_ylim(0, max(point[1] for point in points) * 1.12)
            axis.grid(axis="y")
            split = [run["run"] for run in shown].index("R11") - .5
            axis.axvline(split, color=t["muted"], lw=1.5, ls=(0, (4, 3)))
        axes[0].text(split + .2, axes[0].get_ylim()[1] * .93, "October 5 changes", color=t["muted"], va="top")
        axes[-1].set_xticks(range(len(shown)), [run["run"] for run in shown], rotation=90, fontsize=9)
        save(figure, "progress-by-run")


def main():
    results = compute()
    path = HERE / "results.json"
    if "--check" in sys.argv:
        saved = json.loads(path.read_text(encoding="utf-8"))

        def same(a, b, where=""):
            if isinstance(a, dict):
                assert a.keys() == b.keys(), where
                for key in a:
                    same(a[key], b[key], f"{where}/{key}")
            elif isinstance(a, list):
                assert len(a) == len(b), where
                for i, pair in enumerate(zip(a, b)):
                    same(*pair, f"{where}/{i}")
            elif isinstance(a, (int, float)):
                assert abs(a - b) < 2e-4, f"{where}: {a} is not {b}"
            else:
                assert a == b, where

        same(results, saved)
        print("results.json matches the data")
        return
    path.write_text(json.dumps(results, indent=2) + "\n", encoding="utf-8", newline="\n")
    draw(results)
    print("results.json and figures rebuilt")


if __name__ == "__main__":
    main()
