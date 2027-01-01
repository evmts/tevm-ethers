"""Render the videos: python3 render.py state|product|engineering|all [--out DIR] [--still SECONDS] [--captions]"""
import argparse
import importlib
import subprocess
from pathlib import Path

from kit import FPS, H, ROOT, W, vtt

KEYS = ("state", "product", "engineering")


def load(key):
    return importlib.import_module(f"scenes_{key}").VIDEO


def render(video, out):
    target, captions = out / f"tevm-ethers-{video.key}.mp4", ROOT / "captions" / f"{video.key}.vtt"
    command = ["ffmpeg", "-y", "-loglevel", "error", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
               "-i", str(captions), "-map", "0:v", "-map", "1:s", "-an", "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-threads", "1",
               "-pix_fmt", "yuv420p", "-c:s", "mov_text", "-metadata:s:s:0", "language=eng", "-disposition:s:0", "0", "-movflags", "+faststart", str(target)]
    with subprocess.Popen(command, stdin=subprocess.PIPE) as process:
        for n in range(video.frames):
            process.stdin.write(video.frame(n).img.tobytes())
        process.stdin.close()
        if process.wait():
            raise SystemExit(f"ffmpeg failed for {video.key}")
    print(target, f"{video.duration:.2f}s", video.frames, "frames")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("key", choices=(*KEYS, "all"))
    parser.add_argument("--out", type=Path, default=ROOT / "out")
    parser.add_argument("--still", type=float, nargs="+", help="write PNG frames at these times instead of a movie")
    parser.add_argument("--captions", action="store_true", help="only rewrite captions/*.vtt from the scene source")
    args = parser.parse_args()
    for key in KEYS if args.key == "all" else (args.key,):
        video = load(key)
        if args.captions:
            (ROOT / "captions").mkdir(exist_ok=True)
            (ROOT / "captions" / f"{key}.vtt").write_text(vtt(video))
            print(key, f"{video.duration:.2f}s", len(video.captions()), "captions")
            continue
        args.out.mkdir(parents=True, exist_ok=True)
        if args.still:
            for t in args.still:
                video.frame(min(video.frames - 1, round(t * FPS))).img.save(args.out / f"{key}-{t:05.1f}.png")
        else:
            render(video, args.out)


if __name__ == "__main__":
    main()
