"""Auditable local CPU experiment. Entire-session split, no API feature files.

Subcommands prepare/train/package are resumable. Original recordings are read-only.
Only manifest (video clock), summary (session selection), frames and raw controls
are read; stats/passive/review/result/vision labels are deliberately never opened.
"""
import os
os.environ.setdefault("OPENBLAS_NUM_THREADS", "2")
os.environ.setdefault("OMP_NUM_THREADS", "2")
import argparse
import bisect
import hashlib
import json
import platform
import shutil
import subprocess
import sys
import time
import zipfile
from collections import Counter
from pathlib import Path
import numpy as np
from runtime import ACTIONS, HISTORY_KEYS, SCHEMA, features, forward, Model, normalize_rgb


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


def write_json(path, value):
    Path(path).write_text(json.dumps(value, indent=2, allow_nan=False) + "\n", encoding="utf-8")


def rows(path):
    with Path(path).open(encoding="utf-8-sig") as source:
        return [json.loads(line) for line in source if line.strip()]


def sha(path):
    h = hashlib.sha256()
    with Path(path).open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def control_history(events, at):
    """Project only past, player-known fields; reset uncertain holds on focus loss."""
    held, cursor, focused, chat, last = set(), [.5, .5], False, False, "idle"
    blocked_until = -1
    for event in events:
        if event["epochMs"] > at:
            break
        kind = event["kind"]
        if kind == "focus":
            focused = bool(event["active"])
            if not focused:
                held.clear()
        elif kind == "chat":
            chat = bool(event["open"])
        elif kind in ("move", "input"):
            cursor = [event["x"], event["y"]]
            if kind == "input":
                key = event["key"]
                if event["down"]:
                    held.add(key)
                    if key in ("P", "left", "Tab", "Alt", "Control", "Shift"):
                        blocked_until = max(blocked_until, event["epochMs"] + 1500)
                    if key in ACTIONS and not event.get("modifiers") and event.get("startObserved", True):
                        last = key
                else:
                    held.discard(key)
    return {"held": sorted(held), "cursor": cursor}, focused and not chat and not (held & {"P", "Tab", "Alt", "Control", "Shift"}) and at > blocked_until, last


def target(events, times, at, horizon):
    future = events[bisect.bisect_right(times, at):bisect.bisect_right(times, at + horizon)]
    eligible = [e for e in future if e["kind"] == "input" and e["down"] and e["key"] in ACTIONS
                and not e.get("modifiers") and e.get("startObserved", True)]
    event = eligible[0] if eligible else None
    action = ACTIONS.index(event["key"]) if event else 0
    cell, aim = 0, False
    if event and event["key"] in ("right", "Q", "E", "R", "A"):
        cell = min(5, int(event["y"] * 6)) * 8 + min(7, int(event["x"] * 8))
        aim = True
    after, valid, _ = control_history(events, at + horizon)
    return action, cell, int("Space" in after["held"]), int(aim), valid


def audit(folder, ffprobe):
    summary, manifest = read_json(folder / "summary.json"), read_json(folder / "manifest.json")
    video = folder / manifest.get("video", {}).get("file", "game.mp4")
    # Do not let a manifest point outside its original recording directory.
    if video.parent.resolve() != folder.resolve() or not video.is_file() or not video.stat().st_size:
        raise ValueError("Missing actual video")
    events, frames = rows(folder / "actions.jsonl"), rows(folder / "frames.jsonl")
    if not frames or not any(e.get("kind") == "input" for e in events):
        raise ValueError("Missing actual video frame index or inputs")
    probe = json.loads(subprocess.check_output([str(ffprobe), "-v", "error", "-threads", "2", "-select_streams", "v:0", "-show_frames", "-show_entries", "frame=best_effort_timestamp_time,width,height", "-of", "json", str(video)], timeout=120))
    pts = np.array([float(f["best_effort_timestamp_time"]) for f in probe["frames"]])
    if len(pts) != len(frames) or (np.diff(pts) <= 0).any():
        raise ValueError("Frame index disagrees with encoded footage")
    if any((f["width"], f["height"]) != (1920, 1080) for f in probe["frames"]):
        raise ValueError("First experiment expects consistent 1920x1080 footage")
    indexed_pts = np.array([f["mediaTime"] for f in frames])
    epoch = float(manifest["video"]["epochMs"])
    clock_error = float(np.max(np.abs(np.array([f["epochMs"] for f in frames]) - (epoch + pts * 1000))))
    if np.max(np.abs(indexed_pts - pts)) > .00001 or clock_error > 1:
        raise ValueError("Video and input epoch clock index mismatch")
    times = [e["epochMs"] for e in events]
    if any(b < a for a, b in zip(times, times[1:])):
        raise ValueError("Input log goes backwards")
    native = [e for e in events if "monotonicMs" in e]
    offsets = np.array([e["epochMs"] - e["monotonicMs"] for e in native])
    if not len(offsets) or np.ptp(offsets) > 50:
        raise ValueError("Input wall/monotonic clocks drift beyond 50 ms")
    # Validate all complete holds against observed native edges and monotonic lengths.
    by_edge = {(e.get("key"), e["epochMs"], e.get("down")): e for e in events if e["kind"] == "input"}
    hold_errors, complete_holds, censored = 0, 0, 0
    for hold in rows(folder / "holds.jsonl"):
        if not hold["complete"]:
            censored += 1
            continue
        complete_holds += 1
        down = by_edge.get((hold["key"], hold["startEpochMs"], True))
        up = by_edge.get((hold["key"], hold["endEpochMs"], False))
        if not down or not up or abs(up["monotonicMs"] - down["monotonicMs"] - hold["durationMs"]) > 2:
            hold_errors += 1
    if hold_errors:
        raise ValueError(f"{hold_errors} complete holds cannot be matched to native edges")
    inputs = [e for e in events if e["kind"] == "input" and e["down"] and e.get("startObserved", True)]
    in_range = int(sum(epoch <= e["epochMs"] <= epoch + pts[-1] * 1000 for e in inputs))
    return {"id": summary["id"], "opponent": summary["opponent"], "status": summary["status"],
            "video_bytes": video.stat().st_size, "video_seconds": float(pts[-1]), "encoded_frames": len(pts),
            "frame_pts_index_max_error_ms": clock_error, "input_clock_offset_range_ms": float(np.ptp(offsets)),
            "complete_holds_verified": complete_holds, "censored_holds_excluded_from_duration_labels": censored,
            "observed_presses": len(inputs), "presses_within_video": in_range,
            "gaps_over_500ms": int((np.diff(pts) > .5).sum()), "max_frame_gap_seconds": float(np.max(np.diff(pts))),
            "synchronization": "Index/epoch and native edge consistency verified; actual capture-vs-input latency remains approximate and uncalibrated",
            "hashes": {name: sha(folder / name) for name in [video.name, "manifest.json", "actions.jsonl", "frames.jsonl", "holds.jsonl"]}}, frames, events, video


def selected_frames(frames, hz):
    selected, last = [], -1e9
    for f in frames:
        if f["mediaTime"] - last >= 1 / hz - .001:
            selected.append(f)
            last = f["mediaTime"]
    return selected


def read_exact(stream, n):
    chunks, read = [], 0
    while read < n:
        chunk = stream.read(n-read)
        if not chunk:
            return b"" if read == 0 else b"".join(chunks)
        chunks.append(chunk)
        read += len(chunk)
    return b"".join(chunks)


def decode(video, ffmpeg, hz):
    # Decode actual selected frames without time-resampling, duplication or interpolation.
    expression = f"select=isnan(prev_selected_t)+gte(t-prev_selected_t\\,{1/hz-.001:.6f})"
    p = subprocess.Popen([str(ffmpeg), "-hide_banner", "-loglevel", "error", "-threads", "2", "-i", str(video),
                          "-an", "-vf", expression, "-filter_threads", "1", "-fps_mode", "passthrough",
                          "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        while True:
            raw = read_exact(p.stdout, 1920*1080*3)
            if not raw:
                break
            if len(raw) != 1920*1080*3:
                raise ValueError("Partial decoded frame")
            # Normalize after RGB decode using the exact same portable code as
            # the Mac actor. FFmpeg YUV resize before RGB conversion differs.
            yield normalize_rgb(np.frombuffer(raw, np.uint8).reshape(1080, 1920, 3))
        error = p.stderr.read().decode(errors="replace")
        if p.wait() != 0 or error.strip():
            raise ValueError("Video decode failure: " + error[-1000:])
    finally:
        if p.poll() is None:
            p.kill()
        p.wait()


def build_session(folder, output, ffmpeg, ffprobe, hz=5, horizon=300):
    report, frames, events, video = audit(folder, ffprobe)
    selected = selected_frames(frames, hz)
    times = [e["epochMs"] for e in events]
    stamps = np.array([f["epochMs"] for f in frames])
    arrays = {k: [] for k in ["x", "action", "aim", "space", "aim_mask", "epoch", "baseline_action", "baseline_aim", "baseline_space"]}
    previous, previous_at, saved_test, skip = None, None, False, Counter()
    count = 0
    for index, rgb in enumerate(decode(video, ffmpeg, hz)):
        count += 1
        if index >= len(selected):
            raise ValueError("Decoder emitted unexpected frames")
        f = selected[index]
        at = f["epochMs"]
        history, valid, last = control_history(events, at)
        labels = target(events, times, at, horizon)
        left, right = bisect.bisect_left(stamps, at - 220), bisect.bisect_right(stamps, at + horizon)
        gap = right - left < 2 or (np.diff(stamps[left:right]) > 500).any()
        reason = None
        if not valid or not labels[-1]:
            reason = "focus_chat_modifier_or_menu_boundary"
        elif at + horizon > stamps[-1]:
            reason = "incomplete_future_window"
        elif gap or previous_at is None or at - previous_at > 500:
            reason = "video_or_temporal_gap"
        if reason:
            skip[reason] += 1
        else:
            x = features(rgb, previous, history)
            arrays["x"].append(x)
            arrays["action"].append(labels[0]); arrays["aim"].append(labels[1]); arrays["space"].append(labels[2]); arrays["aim_mask"].append(labels[3]); arrays["epoch"].append(at)
            arrays["baseline_action"].append(ACTIONS.index(last))
            cx, cy = history["cursor"]
            arrays["baseline_aim"].append(min(5, int(cy*6))*8+min(7, int(cx*8)))
            arrays["baseline_space"].append(int("Space" in history["held"]))
            if not saved_test:
                np.savez_compressed(output / f"{report['id']}-test.npz", rgb=rgb, previous_rgb=previous, held=np.array(history["held"], dtype="<U16"), cursor=np.array(history["cursor"], np.float32), features=x)
                saved_test = True
        previous, previous_at = rgb, at
    if count != len(selected):
        raise ValueError("Actual decoder/frame index count mismatch")
    if not arrays["x"]:
        raise ValueError("No usable screen/input examples")
    data = {k: np.array(v, np.float32 if k == "x" else np.float64 if k == "epoch" else np.int64) for k, v in arrays.items()}
    np.savez_compressed(output / f"{report['id']}.npz", **data)
    report.update({"decoded_sample_frames": count, "full_video_decode": "passed", "examples": len(data["x"]), "excluded_samples": dict(skip), "action_counts": dict(zip(ACTIONS, np.bincount(data["action"], minlength=len(ACTIONS)).tolist()))})
    write_json(output / f"{report['id']}-audit.json", report)
    return report


def prepare(args):
    root, out = Path(args.recordings), Path(args.output)
    out.mkdir(parents=True, exist_ok=True)
    split_path = Path(args.split) if args.split else out / "split.json"
    if split_path.exists():
        split = read_json(split_path)
    else:
        complete, excluded = [], []
        for folder in root.iterdir():
            if not (folder / "summary.json").is_file():
                continue
            summary = read_json(folder / "summary.json")
            if summary["status"] == "completed" and summary.get("bytes", 0):
                complete.append(summary)
            else:
                excluded.append({"id": summary["id"], "status": summary["status"], "reason": "incomplete_or_missing_video"})
        complete.sort(key=lambda r: r["startedAt"])
        if len(complete) != 6:
            raise ValueError("Expected exactly six complete sessions for the first split; provide an explicit --split thereafter")
        split = {"training": [s["id"] for s in complete[:5]], "evaluation": [complete[5]["id"]], "excluded": excluded, "policy": "Newest entire game held out; no test frame/clip/normalization/optimization use. Fixed settings before evaluation."}
        write_json(split_path, split)
    if not split["training"] or len(split["evaluation"]) != 1 or set(split["training"]) & set(split["evaluation"]) or len(set(split["training"])) != len(split["training"]):
        raise ValueError("Invalid or overlapping session split")
    write_json(out / "split.json", split)
    reports = []
    for sid in split["training"] + split["evaluation"]:
        if Path(sid).name != sid or len(sid) != 36:
            raise ValueError("Invalid recording ID")
        audit_path = out / f"{sid}-audit.json"
        if audit_path.exists() and (out / f"{sid}.npz").exists():
            report = read_json(audit_path)
            if any(sha(root / sid / name) != digest for name, digest in report["hashes"].items()):
                raise ValueError("Recording changed since cached preparation")
        else:
            print("Auditing and decoding", sid, flush=True)
            report = build_session(root / sid, out, Path(args.ffmpeg), Path(args.ffprobe))
        report["split"] = "evaluation" if sid in split["evaluation"] else "training"
        reports.append(report)
        print(json.dumps({"id": sid, "video_seconds": report["video_seconds"], "examples": report["examples"], "gaps": report["gaps_over_500ms"], "split": report["split"]}), flush=True)
    write_json(out / "audit.json", {"sessions": reports, "excluded": split.get("excluded", []), "actor_feature_sources": ["actual RGB footage", "past own control edges and cursor"], "never_opened": ["stats.jsonl", "passive.jsonl", "input-state.jsonl", "result.json", "events.jsonl", "performance-review.json", "visual-observations.jsonl"], "timing_limit": "No independently calibrated capture/input latency; 300ms request horizon, not reaction-time claims"})


def load_dataset(root, ids):
    pieces = []
    for sid in ids:
        with np.load(root / f"{sid}.npz", allow_pickle=False) as archive:
            pieces.append({k: archive[k] for k in archive.files})
    return {k: np.concatenate([p[k] for p in pieces]) for k in pieces[0]}


def metrics(data, probabilities, aim_probabilities, space, name):
    y, prediction = data["action"], probabilities.argmax(axis=1)
    confusion = np.zeros((len(ACTIONS), len(ACTIONS)), np.int64)
    np.add.at(confusion, (y, prediction), 1)
    per_class, fs = {}, []
    for i, key in enumerate(ACTIONS):
        tp = int(confusion[i, i]); support = int(confusion[i].sum()); predicted = int(confusion[:, i].sum())
        precision = tp / predicted if predicted else 0.
        recall = tp / support if support else 0.
        f1 = 2*precision*recall/(precision+recall) if precision+recall else 0.
        if support:
            fs.append(f1)
        per_class[key] = {"support": support, "precision": precision, "recall": recall, "f1": f1}
    aim = aim_probabilities.argmax(axis=1)
    mask = data["aim_mask"].astype(bool)
    centers = lambda cells: np.column_stack(((cells % 8 + .5)/8, (cells//8+.5)/6))
    distances = np.linalg.norm(centers(aim[mask])-centers(data["aim"][mask]), axis=1)
    spell = np.isin(y, [ACTIONS.index(k) for k in "QWER"])
    return {"name": name, "samples": len(y), "accuracy": float((prediction == y).mean()),
            "macro_f1_present_classes": float(np.mean(fs)), "cross_entropy": float(-np.log(np.maximum(probabilities[np.arange(len(y)), y], 1e-8)).mean()),
            "per_action": per_class, "confusion_matrix_actual_rows_predicted_columns": confusion.tolist(),
            "vex_key_request_accuracy": float((prediction[spell] == y[spell]).mean()) if spell.any() else None,
            "aim_target_samples": int(mask.sum()), "aim_grid_accuracy": float((aim[mask] == data["aim"][mask]).mean()) if mask.any() else None,
            "aim_normalized_distance_mean": float(distances.mean()) if len(distances) else None,
            "space_next_state_accuracy": float(((space >= .5) == data["space"]).mean()),
            "space_brier": float(np.square(space-data["space"]).mean())}


def train(args):
    root, out = Path(args.dataset), Path(args.output)
    if out.exists():
        raise ValueError("Model version directory already exists; retain it and choose a new version")
    split = read_json(root / "split.json")
    if set(split["training"]) & set(split["evaluation"]):
        raise ValueError("Held-out game appears in training")
    train_data = load_dataset(root, split["training"])
    x, n = train_data["x"], len(train_data["x"])
    rng = np.random.default_rng(args.seed)
    mean, scale = x.mean(axis=0), np.maximum(x.std(axis=0), .05)
    hidden = 32
    p = {"mean": mean, "scale": scale, "w1": (rng.standard_normal((x.shape[1], hidden)) * np.sqrt(1/x.shape[1])).astype(np.float32), "b1": np.zeros(hidden, np.float32), "w2": (rng.standard_normal((hidden, len(ACTIONS)+49))*.05).astype(np.float32), "b2": np.zeros(len(ACTIONS)+49, np.float32)}
    if args.init_model:
        previous = Model(args.init_model)
        if set(previous.spec["training_sessions"]) & set(split["evaluation"]):
            raise ValueError("Previous model trained on the held-out session")
        if not set(previous.spec["training_sessions"]).issubset(split["training"]):
            raise ValueError("Fine-tuning requires replay of earlier training sessions")
        p = previous.parameters
    z = np.clip((x-p["mean"])/p["scale"], -5, 5)
    counts = np.bincount(train_data["action"], minlength=len(ACTIONS))
    weights = np.minimum(4., np.sqrt(n/np.maximum(counts, 1)/len(ACTIONS))).astype(np.float32)
    weights[counts == 0] = 0
    m, v = {k: np.zeros_like(p[k]) for k in ["w1", "b1", "w2", "b2"]}, {k: np.zeros_like(p[k]) for k in ["w1", "b1", "w2", "b2"]}
    t, logs = 0, []
    began = time.monotonic()
    for epoch in range(args.epochs):
        order, losses = rng.permutation(n), []
        for start in range(0, n, 128):
            idx = order[start:start+128]; batch = z[idx]; b = len(idx)
            h = np.tanh(batch @ p["w1"]+p["b1"])
            logits = h @ p["w2"]+p["b2"]
            from runtime import softmax
            pa, pm = softmax(logits[:, :len(ACTIONS)]), softmax(logits[:, len(ACTIONS):-1])
            ps = 1/(1+np.exp(-np.clip(logits[:, -1], -30, 30)))
            ya, ym, ys, mask = (train_data[k][idx] for k in ["action", "aim", "space", "aim_mask"])
            sample_weights = weights[ya]
            loss = -(np.log(np.maximum(pa[np.arange(b), ya], 1e-8))*sample_weights).sum()/sample_weights.sum()
            da = pa.copy(); da[np.arange(b), ya] -= 1; da *= sample_weights[:, None]/sample_weights.sum()
            dm = pm.copy(); dm[np.arange(b), ym] -= 1; dm *= mask[:, None]*.3/max(1, mask.sum())
            ds = (ps-ys)*.5/b
            grad = np.column_stack((da, dm, ds)).astype(np.float32)
            dh = (grad @ p["w2"].T)*(1-h*h)
            gradients = {"w2": h.T@grad + 1e-4*p["w2"], "b2": grad.sum(axis=0), "w1": batch.T@dh + 1e-4*p["w1"], "b1": dh.sum(axis=0)}
            t += 1
            for key, g in gradients.items():
                g = np.clip(g, -5, 5)
                m[key] = .9*m[key]+.1*g; v[key] = .999*v[key]+.001*g*g
                p[key] -= args.learning_rate*(m[key]/(1-.9**t))/(np.sqrt(v[key]/(1-.999**t))+1e-8)
            losses.append(float(loss))
        logs.append({"epoch": epoch+1, "weighted_training_action_loss": float(np.mean(losses))})
        print(json.dumps(logs[-1]), flush=True)
    # First test load occurs after all settings/optimization steps are finished.
    test = load_dataset(root, split["evaluation"])
    pa, pm, ps = forward(p, test["x"])
    priors = counts/counts.sum()
    aim_counts = np.bincount(train_data["aim"][train_data["aim_mask"].astype(bool)], minlength=48)
    aim_priors = aim_counts/max(1, aim_counts.sum())
    evaluation = {"held_out_sessions": split["evaluation"], "training_sessions": split["training"], "trained_model": metrics(test, pa, pm, ps, "screen + own history MLP"),
                  "training_prior_baseline": metrics(test, np.tile(priors, (len(test["x"]),1)), np.tile(aim_priors, (len(test["x"]),1)), np.full(len(test["x"]), train_data["space"].mean()), "training-set priors"),
                  "own_input_persistence_baseline": metrics(test, np.eye(len(ACTIONS))[test["baseline_action"]], np.eye(48)[test["baseline_aim"]], test["baseline_space"], "past last request/cursor/Space state"),
                  "scope": "Offline request prediction on one unseen Fizz session; no bot match performance or ranked strength evaluated"}
    out.mkdir(parents=True)
    np.savez_compressed(out / "model.npz", **p)
    base = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    sources = {f.name: sha(f) for f in Path(__file__).parent.glob("*.py")}
    spec = {"schema": SCHEMA, "actions": ACTIONS, "feature_count": x.shape[1], "hidden_units": hidden, "training_sessions": split["training"], "evaluation_sessions": split["evaluation"], "weights_sha256": sha(out / "model.npz"), "base_git_commit": base, "matching_source_sha256": sources, "input": "past RGB game client pixels + own past held keys/cursor only", "target": "first plain primary down edge within next 300ms; 8x6 target cell when aimed; Space held at +300ms", "human_timing": "5Hz observations; approximate capture clock; no instantaneous reactions established", "deployment_default": "shadow", "parent_model": str(args.init_model) if args.init_model else None}
    write_json(out / "model.json", spec)
    write_json(out / "evaluation.json", evaluation)
    write_json(out / "settings.json", {"seed": args.seed, "epochs": args.epochs, "learning_rate": args.learning_rate, "batch_size":128, "hidden_units":32, "l2":1e-4, "aim_loss_weight":.3, "space_loss_weight":.5, "class_weights": weights.tolist(), "sampler_hz":5, "horizon_ms":300, "fixed_before_test":True, "python":sys.version, "numpy":np.__version__, "platform":platform.platform(), "training_seconds":time.monotonic()-began, "cpu_threads":os.environ["OPENBLAS_NUM_THREADS"], "optimizer":"Adam", "training_log":logs})
    shutil.copy2(root / "audit.json", out / "audit.json"); shutil.copy2(root / "split.json", out / "split.json")
    shutil.copy2(root / f"{split['training'][0]}-test.npz", out / "test-input.npz")
    model = Model(out)
    with np.load(out / "test-input.npz", allow_pickle=False) as sample:
        expected = model.predict_features(sample["features"])
    write_json(out / "test-expected.json", expected)
    # Compare trained in-memory parameters with the exported portable implementation.
    differences = []
    for i in np.linspace(0, len(test["x"])-1, min(64,len(test["x"]))).astype(int):
        actual = model.predict_features(test["x"][i])
        differences.extend([float(np.max(np.abs(np.array(actual["action_probabilities"])-pa[i]))), float(np.max(np.abs(np.array(actual["aim_probabilities"])-pm[i]))), abs(actual["space_probability"]-float(ps[i]))])
    from runtime import verify
    verify(out)
    benchmark = []
    with np.load(out / "test-input.npz", allow_pickle=False) as sample:
        for _ in range(50):
            start = time.perf_counter()
            model.predict(sample["rgb"], sample["previous_rgb"], {"held":sample["held"].tolist(), "cursor":sample["cursor"].tolist()})
            benchmark.append((time.perf_counter()-start)*1000)
    export = {"loads":True, "representative_inputs":min(64,len(test["x"])), "maximum_output_difference":max(differences), "tolerance":1e-5, "test_input_passed":True, "model_file_bytes":(out/"model.npz").stat().st_size, "parameter_bytes":sum(a.nbytes for a in p.values()), "windows_preprocess_inference_ms_median":float(np.median(benchmark)), "windows_preprocess_inference_ms_p95":float(np.percentile(benchmark,95)), "mac_performance":"unverified", "live_match_performance":"unverified"}
    if export["maximum_output_difference"] > 1e-5:
        raise ValueError("Export output mismatch")
    write_json(out / "export-verification.json", export)
    print(json.dumps({"evaluation":evaluation, "export":export}), flush=True)


def package(args):
    folder = Path(args.model)
    destination = Path(args.zip)
    if destination.exists():
        raise ValueError("Retain old handoffs; use a new ZIP filename")
    with zipfile.ZipFile(destination, "w", zipfile.ZIP_DEFLATED) as archive:
        for path in folder.iterdir():
            if path.is_file():
                archive.write(path, "model/"+path.name)
        for path in Path(__file__).parent.iterdir():
            if path.is_file() and path.suffix in (".py", ".txt", ".md"):
                archive.write(path, "code/"+path.name)
    print(json.dumps({"zip":str(destination.resolve()), "bytes":destination.stat().st_size, "sha256":sha(destination)}))


def main():
    parser = argparse.ArgumentParser()
    subs = parser.add_subparsers(dest="command", required=True)
    p = subs.add_parser("prepare")
    for name in ["recordings", "output", "ffmpeg", "ffprobe"]:
        p.add_argument("--"+name, required=True)
    p.add_argument("--split")
    p = subs.add_parser("train")
    p.add_argument("--dataset", required=True); p.add_argument("--output", required=True)
    p.add_argument("--epochs", type=int, default=30); p.add_argument("--learning-rate", type=float, default=.001)
    p.add_argument("--seed", type=int, default=101); p.add_argument("--init-model")
    p = subs.add_parser("package")
    p.add_argument("--model", required=True); p.add_argument("--zip", required=True)
    args = parser.parse_args()
    {"prepare":prepare, "train":train, "package":package}[args.command](args)


if __name__ == "__main__":
    main()
