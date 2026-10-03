"""Portable, screen-only Vex imitation model. NumPy CPU; no game/API access.

Inputs are RGB game-window pixels and explicitly projected *past own* controls.
This module never injects input. Probabilities describe requests, not cast success.
"""
import json
import hashlib
from pathlib import Path
import numpy as np

SCHEMA = "vex-screen-bc-1"
ACTIONS = ["idle", "right", "Q", "W", "E", "R", "A", "B", "S"]
HISTORY_KEYS = ["right", "Q", "W", "E", "R", "A", "B", "S", "Space"]
WIDTH, HEIGHT = 320, 180
GRID_W, GRID_H = 8, 6


def normalize_rgb(image):
    """Center-nearest normalization; uint8 RGB, full game client, no borders."""
    image = np.asarray(image)
    if image.ndim != 3 or image.shape[2] != 3 or image.dtype != np.uint8:
        raise ValueError("Expected HxWx3 uint8 RGB game-window image")
    h, w = image.shape[:2]
    if h < 180 or w < 320 or abs(w / h - 16 / 9) > .02:
        raise ValueError("First experiment supports 16:9 game windows only")
    y = np.minimum(h - 1, ((np.arange(HEIGHT) + .5) * h / HEIGHT).astype(int))
    x = np.minimum(w - 1, ((np.arange(WIDTH) + .5) * w / WIDTH).astype(int))
    return np.ascontiguousarray(image[y[:, None], x])


def pool(image, rows, cols):
    # Deterministic non-overlapping integer crops, preserving channel order.
    h, w = image.shape[:2]
    ys, xs = np.linspace(0, h, rows + 1).astype(int), np.linspace(0, w, cols + 1).astype(int)
    return np.array([image[ys[y]:ys[y+1], xs[x]:xs[x+1]].mean(axis=(0, 1))
                     for y in range(rows) for x in range(cols)], dtype=np.float32).reshape(rows, cols, -1)


def features(image, previous, history):
    """Past-only features. Unknown dict fields, including API stats, are ignored."""
    image = normalize_rgb(image)
    previous = normalize_rgb(previous) if previous is not None else image
    scene = pool(image, 18, 32) / 255
    old = pool(previous, 18, 32) / 255
    hud = pool(image[144:180, 96:240], 6, 40) / 255
    minimap = pool(image[132:180, 272:320], 12, 12) / 255
    motion = (scene - old).mean(axis=2)
    held = history.get("held", [])
    cursor = history.get("cursor", [.5, .5])
    if len(cursor) != 2 or not np.isfinite(cursor).all():
        raise ValueError("Invalid own cursor")
    own = np.array([float(k in held) for k in HISTORY_KEYS] + list(np.clip(cursor, 0, 1)), np.float32)
    return np.concatenate([scene.ravel(), hud.ravel(), minimap.ravel(), motion.ravel(), own]).astype(np.float32)


def softmax(logits):
    value = np.exp(logits - logits.max(axis=-1, keepdims=True))
    return value / value.sum(axis=-1, keepdims=True)


def forward(parameters, x):
    x = np.asarray(x, np.float32)
    z = np.clip((x - parameters["mean"]) / parameters["scale"], -5, 5)
    hidden = np.tanh(z @ parameters["w1"] + parameters["b1"])
    logits = hidden @ parameters["w2"] + parameters["b2"]
    return softmax(logits[..., :len(ACTIONS)]), softmax(logits[..., len(ACTIONS):len(ACTIONS)+48]), 1 / (1 + np.exp(-np.clip(logits[..., -1], -30, 30)))


class Model:
    def __init__(self, folder):
        folder = Path(folder)
        self.spec = json.loads((folder / "model.json").read_text())
        if self.spec.get("schema") != SCHEMA or self.spec.get("actions") != ACTIONS:
            raise ValueError("Unsupported model contract")
        if hashlib.sha256((folder / "model.npz").read_bytes()).hexdigest() != self.spec["weights_sha256"]:
            raise ValueError("Model checksum mismatch")
        with np.load(folder / "model.npz", allow_pickle=False) as archive:
            self.parameters = {k: archive[k].astype(np.float32) for k in ["mean", "scale", "w1", "b1", "w2", "b2"]}
        n, hidden = self.spec["feature_count"], self.spec["hidden_units"]
        expected = {"mean": (n,), "scale": (n,), "w1": (n, hidden), "b1": (hidden,), "w2": (hidden, len(ACTIONS)+49), "b2": (len(ACTIONS)+49,)}
        if any(self.parameters[k].shape != shape or not np.isfinite(self.parameters[k]).all() for k, shape in expected.items()) or (self.parameters["scale"] <= 0).any():
            raise ValueError("Invalid model parameters")

    def predict_features(self, x):
        x = np.asarray(x, np.float32)
        if x.ndim != 1 or x.shape[0] != self.spec["feature_count"] or not np.isfinite(x).all():
            raise ValueError("Invalid model input")
        action, aim, space = forward(self.parameters, x)
        cell = int(aim.argmax())
        return {"action": ACTIONS[int(action.argmax())], "action_probabilities": action.tolist(),
                "aim_probabilities": aim.tolist(), "point": [(cell % GRID_W + .5) / GRID_W, (cell // GRID_W + .5) / GRID_H],
                "space_probability": float(space), "opponent_identity": "unknown"}

    def predict(self, image, previous, history):
        return self.predict_features(features(image, previous, history))


def verify(folder):
    model = Model(folder)
    with np.load(Path(folder) / "test-input.npz", allow_pickle=False) as test:
        actual_features = features(test["rgb"], test["previous_rgb"], {"held": test["held"].tolist(), "cursor": test["cursor"].tolist()})
        np.testing.assert_allclose(actual_features, test["features"], rtol=0, atol=1e-6)
        actual = model.predict_features(actual_features)
    expected = json.loads((Path(folder) / "test-expected.json").read_text())
    for key in ["action_probabilities", "aim_probabilities", "space_probability", "point"]:
        np.testing.assert_allclose(actual[key], expected[key], rtol=1e-4, atol=1e-5)
    if actual["action"] != expected["action"]:
        raise AssertionError("Different predicted action")
    return actual


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("folder")
    args = parser.parse_args()
    print(json.dumps({"export_test": "passed", "output": verify(args.folder)}, indent=2))
