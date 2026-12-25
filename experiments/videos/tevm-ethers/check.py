"""Checks for the bundle.

python3 check.py [--repo TEVM_ETHERS_ROOT] [--movies DIR]
--repo compares code excerpts and bench data with a checkout; --movies also checks rendered MP4s.
"""
import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageStat

from kit import FPS, H, ROOT, W, Canvas, vtt
from render import KEYS, load

results = []


def check(name, ok, detail=""):
    results.append(bool(ok))
    print("PASS" if ok else "FAIL", name, detail)


def code_only(text):
    """Drop JSDoc casts, whitespace, brackets and commas, so only layout and type comments may differ."""
    return re.sub(r"[\s(),\[\];]", "", re.sub(r"/\*\*.*?\*/", "", text, flags=re.S))


def layout(video):
    clipped, overlaps = set(), set()
    for n in range(0, video.frames, FPS // 4):
        canvas = video.frame(n)
        clipped.update(canvas.problems)
        for i, (a, left) in enumerate(canvas.boxes):
            for b, right in canvas.boxes[i + 1:]:
                if min(a[2], b[2]) - max(a[0], b[0]) > 1 and min(a[3], b[3]) - max(a[1], b[1]) > 1:
                    overlaps.add((left, right))
    check(f"{video.key}: no clipped or overflowing text (4 samples a second)", not clipped, sorted(clipped)[:4] or "")
    check(f"{video.key}: no overlapping text", not overlaps, sorted(overlaps)[:4] or "")


def captions(video):
    cues = video.captions()
    covered = sum(end - start for start, end, _ in cues) / video.duration
    fastest = max(len(text) / (end - start) for start, end, text in cues)
    check(f"{video.key}: duration 45 to 90 s", 45 <= video.duration <= 90, f"{video.duration:.2f}s")
    check(f"{video.key}: captions cover at least 90%", covered >= 0.9, f"{covered:.1%}")
    check(f"{video.key}: reading speed at most 17 characters a second", fastest <= 17, f"{fastest:.1f}")
    check(f"{video.key}: cues ordered, no overlap", all(a[1] <= b[0] + 1e-6 for a, b in zip(cues, cues[1:])))
    check(f"{video.key}: sidecar VTT matches scene source", (ROOT / "captions" / f"{video.key}.vtt").read_text() == vtt(video))


def excerpts(repo):
    import scenes_engineering as eng
    for i, (name, first, rows) in enumerate(eng.EXCERPTS):
        source = (repo / name).read_text()
        body = code_only("\n".join(source.splitlines()[first - 1:first - 1 + len(rows)] if first else [source]))
        # "..." marks an elision: every part around it must be present in the source, in order.
        parts, at = [code_only(p) for p in "\n".join(rows).split("...")], 0
        for part in parts:
            found = body.find(part, at)
            at = found + len(part) if found >= 0 else -1
            if at < 0:
                break
        check(f"engineering excerpt {i + 1} matches {name}", at >= 0)
    same = json.loads((repo / "bench/results/cloudflare-node26.json").read_text()) == eng.BENCH
    check("evidence/bench.json equals the repository file", same)


def hidden_code():
    canvas = Canvas()
    blank = canvas.img.copy()
    canvas.code(100, 100, 600, ["const hidden = true"], a=0, title="hidden")
    check("a code panel that has not faded in draws nothing", ImageChops.difference(blank, canvas.img).getbbox() is None)


def snippets():
    import scenes_product as product
    source = code_only((ROOT / "examples/allowance.mjs").read_text())
    for name, rows in product.SNIPPETS.items():
        check(f"product snippet {name} is in allowance.mjs", all(code_only(row) in source for row in rows))
    check("recorded example output ends in OK", product.OUTPUT[-1] == "OK: all checks passed")


def movie(video, folder):
    path = folder / f"tevm-ethers-{video.key}.mp4"
    probe = json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path)]))
    kinds = [s["codec_type"] for s in probe["streams"]]
    v = next(s for s in probe["streams"] if s["codec_type"] == "video")
    check(f"{video.key}.mp4: one video stream, one subtitle stream, no audio", sorted(kinds) == ["subtitle", "video"], kinds)
    check(f"{video.key}.mp4: {W}x{H} at {FPS} fps", (v["width"], v["height"], v["avg_frame_rate"]) == (W, H, f"{FPS}/1"))
    length = float(v["duration"])
    check(f"{video.key}.mp4: duration matches the timeline", abs(length - video.duration) < 0.1, f"{length:.2f}s, {path.stat().st_size / 1e6:.1f} MB")
    embedded = subprocess.check_output(["ffmpeg", "-v", "error", "-i", str(path), "-map", "0:s:0", "-f", "srt", "-"], text=True)
    flat = " ".join(line for line in embedded.splitlines() if line and not line.isdigit() and "-->" not in line)
    check(f"{video.key}.mp4: embedded captions carry every cue", all(text in flat for _, _, text in video.captions()))
    worst = 0
    for scene, start in zip(video.scenes, video.starts):
        n = round((start + scene.duration * 0.7) * FPS)
        raw = subprocess.check_output(["ffmpeg", "-v", "error", "-ss", f"{(n + 0.25) / FPS - 0.5 / FPS:.4f}", "-i", str(path), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"])
        worst = max(worst, max(ImageStat.Stat(ImageChops.difference(Image.frombytes("RGB", (W, H), raw), video.frame(n).img)).mean))
    check(f"{video.key}.mp4: one frame per scene matches its source drawing", worst < 3, f"largest mean difference {worst:.2f} of 255")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo", type=Path)
    parser.add_argument("--movies", type=Path)
    args = parser.parse_args()
    hidden_code()
    snippets()
    if args.repo:
        excerpts(args.repo)
    for key in KEYS:
        video = load(key)
        captions(video)
        layout(video)
        if args.movies:
            movie(video, args.movies)
    print(f"{sum(results)} of {len(results)} checks passed")
    sys.exit(not all(results))


if __name__ == "__main__":
    main()
