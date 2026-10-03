"""Read-only visual clock spot checks; red circles are logged cursor positions.

Not a calibrated end-to-end latency measurement. Use actual encoded frames only.
"""
import argparse
import bisect
import io
from pathlib import Path
import subprocess
from PIL import Image, ImageDraw
from experiment import read_json, rows, write_json


def main():
    p=argparse.ArgumentParser()
    p.add_argument("--recordings",required=True);p.add_argument("--dataset",required=True)
    p.add_argument("--ffmpeg",required=True);p.add_argument("--output",required=True)
    args=p.parse_args()
    split=read_json(Path(args.dataset)/"split.json")
    out=Path(args.output);out.mkdir(parents=True,exist_ok=True)
    entries=[]
    for sid in split["training"]+split["evaluation"]:
        folder=Path(args.recordings)/sid
        manifest=read_json(folder/"manifest.json")
        epoch=manifest["video"]["epochMs"]
        frames=rows(folder/"frames.jsonl");stamps=[f["epochMs"] for f in frames]
        events=[e for e in rows(folder/"actions.jsonl") if e["kind"]=="input" and e["down"] and e["key"]=="right" and not e.get("modifiers") and e["epochMs"]>epoch+60000]
        # One mid-lane click per recording. Audit only; never creates extra training clips.
        event=events[len(events)//2]
        f=frames[max(0,bisect.bisect_right(stamps,event["epochMs"])-1)]
        data=subprocess.check_output([args.ffmpeg,"-hide_banner","-loglevel","error","-threads","2","-ss",str(f["mediaTime"]),"-i",str(folder/manifest["video"]["file"]),"-frames:v","1","-f","image2pipe","-c:v","png","pipe:1"],timeout=60)
        image=Image.open(io.BytesIO(data)).convert("RGB")
        draw=ImageDraw.Draw(image);x,y=event["x"]*image.width,event["y"]*image.height
        draw.ellipse((x-28,y-28,x+28,y+28),outline="red",width=3)
        opponent=read_json(folder/"summary.json")["opponent"]["champion"]
        label=f"{sid[:8]} {opponent} | video {f['mediaTime']:.3f}s | input - frame = {event['epochMs']-f['epochMs']:.1f}ms"
        draw.rectangle((0,0,image.width,40),fill="black");draw.text((10,10),label,fill="white")
        image.save(out/f"{sid}.png")
        entries.append({"id":sid,"frame_media_seconds":f["mediaTime"],"input_minus_frame_ms":event["epochMs"]-f["epochMs"],"input_cursor":[event["x"],event["y"]]})
    write_json(out/"checks.json",{"samples":entries,"meaning":"Logged cursor overlaid on nearest preceding indexed frame; visual spot check only, not proof of absolute capture latency"})
    images=[Image.open(out/f"{e['id']}.png").resize((960,540)) for e in entries]
    sheet=Image.new("RGB",(1920,1620))
    for i,image in enumerate(images):sheet.paste(image,((i%2)*960,(i//2)*540))
    sheet.save(out/"contact-sheet.jpg")


if __name__=="__main__":main()
