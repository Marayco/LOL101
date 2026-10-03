"""Measure portable preprocessing + inference locally, without League or inputs."""
import os
os.environ.setdefault("OPENBLAS_NUM_THREADS","2")
os.environ.setdefault("OMP_NUM_THREADS","2")
import argparse
import json
import platform
import time
from pathlib import Path
import numpy as np
from runtime import Model, verify


def main():
    p=argparse.ArgumentParser()
    p.add_argument("folder");p.add_argument("--iterations",type=int,default=500)
    args=p.parse_args()
    model=Model(args.folder);verify(args.folder)
    with np.load(Path(args.folder)/"test-input.npz",allow_pickle=False) as sample:
        # Same memory dimensions as a 1080p game window; this is not live capture.
        rgb=np.repeat(np.repeat(sample["rgb"],6,axis=0),6,axis=1)
        previous=np.repeat(np.repeat(sample["previous_rgb"],6,axis=0),6,axis=1)
        history={"held":sample["held"].tolist(),"cursor":sample["cursor"].tolist()}
    for _ in range(10):model.predict(rgb,previous,history)
    times=[]
    for _ in range(args.iterations):
        start=time.perf_counter();model.predict(rgb,previous,history)
        times.append((time.perf_counter()-start)*1000)
    rss=None
    try:
        import resource
        raw=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        rss=raw/(1024*1024 if platform.system()=="Darwin" else 1024)
    except ImportError:pass
    print(json.dumps({"platform":platform.platform(),"numpy":np.__version__,"iterations":args.iterations,
                      "median_ms":float(np.median(times)),"p95_ms":float(np.percentile(times,95)),
                      "max_ms":max(times),"peak_process_rss_mb":rss,
                      "includes_live_capture_or_league":False,"input_shape":list(rgb.shape)}))


if __name__=="__main__":main()
