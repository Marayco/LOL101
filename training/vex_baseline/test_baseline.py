import argparse
import json
import tempfile
import unittest
from pathlib import Path
import numpy as np
from adapter import proposal
from experiment import control_history, target, train, write_json
from runtime import ACTIONS, features, normalize_rgb, Model, verify


class CausalityTests(unittest.TestCase):
    def test_future_inputs_and_privileged_fields_cannot_change_current_features(self):
        events = [
            {"kind":"focus", "epochMs":0, "active":True},
            {"kind":"move", "epochMs":1, "x":.2, "y":.4, "health":.123},
            {"kind":"input", "epochMs":2, "key":"Space", "down":True, "x":.2, "y":.4},
            {"kind":"input", "epochMs":200, "key":"E", "down":True, "x":.8, "y":.7, "modifiers":[]},
        ]
        history, _, _ = control_history(events, 100)
        self.assertEqual(history, {"held":["Space"], "cursor":[.2,.4]})
        rgb = np.full((180,320,3), 100, np.uint8)
        a = features(rgb, None, history)
        history.update(health=.1, gold=999999, opponent="Fizz", isDead=True, heldMs=2000)
        np.testing.assert_array_equal(a, features(rgb,None,history))
        self.assertEqual(target(events, [e["epochMs"] for e in events],100,300)[:4], (ACTIONS.index("E"), 4*8+6,1,1))

    def test_modifier_requests_and_unobserved_press_starts_are_not_cast_labels(self):
        events = [{"kind":"focus","epochMs":0,"active":True},
                  {"kind":"input","epochMs":50,"key":"Q","down":True,"x":.5,"y":.5,"modifiers":["Control"]},
                  {"kind":"input","epochMs":80,"key":"right","down":True,"x":.5,"y":.5,"startObserved":False}]
        self.assertEqual(target(events,[e["epochMs"] for e in events],10,100)[0],0)

    def test_focus_loss_clears_uncertain_holds(self):
        events = [{"kind":"focus","epochMs":0,"active":True},
                  {"kind":"input","epochMs":2,"key":"Space","down":True,"x":.5,"y":.5},
                  {"kind":"focus","epochMs":30,"active":False}]
        history, valid, _ = control_history(events, 40)
        self.assertFalse(valid)
        self.assertEqual(history["held"],[])

    def test_preprocessing_is_deterministic_rgb_and_rejects_wrong_geometry(self):
        rgb = np.arange(1080*1920*3, dtype=np.uint8).reshape(1080,1920,3)
        np.testing.assert_array_equal(normalize_rgb(rgb), rgb[3::6,3::6])
        self.assertEqual(features(rgb,None,{"held":[],"cursor":[.5,.5]}).shape,(3467,))
        with self.assertRaises(ValueError):
            normalize_rgb(np.zeros((200,200,3),np.uint8))


class IntegrationTests(unittest.TestCase):
    def test_real_training_export_and_whole_session_normalization_isolation(self):
        with tempfile.TemporaryDirectory(prefix="101-baseline-test-") as tmp:
            dataset, model = Path(tmp)/"dataset", Path(tmp)/"model"
            dataset.mkdir()
            write_json(dataset/"split.json", {"training":["train"],"evaluation":["held"]})
            write_json(dataset/"audit.json", {"test_fixture":True})
            image=np.full((180,320,3),90,np.uint8)
            x=features(image,None,{"held":[],"cursor":[.5,.5]})
            np.savez_compressed(dataset/"train-test.npz",rgb=image,previous_rgb=image,held=np.array([],dtype="<U16"),cursor=np.array([.5,.5],np.float32),features=x)
            for sid, value in [("train", x), ("held", x+2)]:
                n=16
                np.savez_compressed(dataset/f"{sid}.npz",x=np.tile(value,(n,1)),action=np.zeros(n,np.int64),aim=np.zeros(n,np.int64),space=np.zeros(n,np.int64),aim_mask=np.zeros(n,np.int64),baseline_action=np.zeros(n,np.int64),baseline_aim=np.zeros(n,np.int64),baseline_space=np.zeros(n,np.int64),epoch=np.arange(n))
            train(argparse.Namespace(dataset=str(dataset),output=str(model),seed=101,epochs=1,learning_rate=.001,init_model=None))
            loaded=Model(model)
            np.testing.assert_allclose(loaded.parameters["mean"],x,atol=1e-6)
            verify(model)
            # A fine-tune cannot smuggle a previous training session into evaluation.
            write_json(dataset/"split.json", {"training":["held"],"evaluation":["train"]})
            with self.assertRaisesRegex(ValueError,"held-out"):
                train(argparse.Namespace(dataset=str(dataset),output=str(Path(tmp)/"next"),seed=101,epochs=1,learning_rate=.001,init_model=str(model)))
            with (model/"model.npz").open("ab") as stream:
                stream.write(b"corruption")
            with self.assertRaisesRegex(ValueError,"checksum"):
                Model(model)

    def test_adapter_defaults_to_fallback_and_requires_visual_safety(self):
        p={"action":"Q","action_probabilities":[0,0,1,0,0,0,0,0,0],"aim_probabilities":[1]+[0]*47,"point":[.5,.4]}
        guards={k:True for k in ["fresh","focused","chat_closed","shop_closed","alive_visible","lane_safe_visible","enemy_visible"]}
        guards.update(retreat_required_visible=False,ability_ready_visible={"Q":True})
        self.assertIsNone(proposal(p,guards))
        self.assertIsNone(proposal(p,{},mode="assist"))
        self.assertEqual(proposal(p,guards,mode="assist"),{"kind":"cast","key":"Q","point":[.5,.4]})
        guards["retreat_required_visible"]=True
        self.assertIsNone(proposal(p,guards,mode="assist"))


if __name__=="__main__":
    unittest.main()
