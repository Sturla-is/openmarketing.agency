"""Finish a film that a video tool made whole: post size, the brand's real logo and address, -14 LUFS. Its voice, words
and music stay as they are.

Usage:
  python3 -I finish_film.py OUT.mp4 PART [PART ...] [--end END.png@SECOND] [--over LABEL.png] [--patch SHOT.mp4[@FROM-TO]=SECOND]
                            [--track MUSIC.mp3[@SECOND] | --under MUSIC.mp3[@SECOND]] [--cover SECOND]

  PART     a film, or seconds of it: film.mp4, film.mp4@3-, film.mp4@0-9.5. Several follow each other, which cuts a wrong
           shot out or puts another opening in front: opening-b.mp4@0-3 film.mp4@3-
  --end    a see-through 1080 x 1920 PNG with the logo and the address, shown from that second to the end
  --over   a see-through 1080 x 1920 PNG over the whole film, such as the "AI presenter" label
  --patch  the picture of a shot that was made again, laid over the film from that second. The film's sound goes on.
  --track  a licensed track in place of all the film's sound, for a film whose own voice failed. lay_voice.py comes next.
  --under  a licensed track under the film's own sound, for a film whose voice is right and whose music is thin or stops
  --cover  the second of the finished film that becomes cover.jpg beside OUT: give each post a folder of its own

Exit 0: done. 2: wrong usage, a missing tool or a file that doesn't fit; nothing is written.
Needs ffmpeg, ffprobe and numpy.
"""
import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from lay_voice import RATE, UNDER, level, master, np, read, stop
from sv.sound import NoSound

W, H, FPS = 1080, 1920, 30
JOIN = 0.01  # seconds of fade on both sides of a cut, so that it doesn't click
END_FADE = 0.3  # seconds in which the logo comes in
TRACK_OUT = 1.2  # seconds in which a licensed track goes out
FIT = f"fps={FPS},scale={W}:{H}:flags=lanczos,setsar=1,format=yuv420p"


def number(text, what):
    try:
        return float(text)
    except ValueError:
        stop(f"{what}: {text!r} is not a second.")


def probe(path):
    try:
        run = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json",
                              str(path)], check=False, capture_output=True, text=True)
    except FileNotFoundError:
        stop("ffprobe is not on the PATH.")
    try:
        about = json.loads(run.stdout)
        size = about["streams"][0]
        return size["width"], size["height"], float(about["format"].get("duration") or 0)
    except (ValueError, KeyError, IndexError):
        stop(f"{path} can't be read as a film or a picture.")


def piece(text):
    """(file, first second, frames) of "film.mp4", "film.mp4@3-" or "film.mp4@0-9.5"."""
    found = re.fullmatch(r"(.+?)(?:@([\d.]+)-([\d.]*))?", text)
    file, start, end = found.groups() if found else (text, None, None)
    width, height, seconds = probe(file)
    if abs(width / height - W / H) > 0.01:
        stop(f"{file} is {width} x {height}, not 9:16: ask the tool for 9:16, never crop or stretch a finished film.")
    first = number(start, text) if start else 0.0
    last = number(end, text) if end else seconds
    if not 0 <= first < last <= seconds + 0.05:
        stop(f"{text}: {file} runs from 0 to {seconds:.2f} s.")
    return file, first, max(1, int(min(last, seconds) * FPS + 0.01) - round(first * FPS))


def overlay(path):
    if probe(path)[:2] != (W, H):
        stop(f"{path} has to be {W} x {H}, see-through where the film shows.")
    return ["-loop", "1", "-framerate", str(FPS), "-i", str(path)]


def sound_of(parts):
    """The parts' own sound, each as long as its picture, with a short fade at every cut."""
    out, fade = [], int(JOIN * RATE)
    for n, (file, first, count) in enumerate(parts):
        whole = read(file, 2, "Make the film with its sound on, or give it a --track.")
        size = count * RATE // FPS
        part = whole[round(first * RATE):][:size]
        if not len(part) or level(part) < -60:
            stop(f"{file} is silent there: make the film with its sound on, or give it a --track.")
        part = np.concatenate([part, np.zeros((size - len(part), 2))])
        ramp = np.linspace(0, 1, fade)[:, None]
        if n:
            part[:fade] *= ramp
        if n < len(parts) - 1:
            part[-fade:] *= ramp[::-1]
        out.append(part)
    return np.concatenate(out)


def track(text, seconds):
    file, _, start = text.partition("@")
    music = read(file, 2, "Take another track.")[round(number(start or "0", "--track") * RATE):][:round(seconds * RATE)]
    if len(music) < round(seconds * RATE):
        stop(f"{file} is shorter than the film from there: start it earlier or take another track.")
    size = min(int(TRACK_OUT * RATE), len(music))
    music[-size:] *= np.linspace(1, 0, size)[:, None]
    return music


def picture(args, parts, total, out):
    """The film's picture at post size, with the patches, the label and the ending on it, without sound."""
    seconds = total / FPS
    command, graph = ["ffmpeg", "-nostdin", "-v", "error", "-y"], []
    for n, (file, first, count) in enumerate(parts):
        command += ["-i", str(file)]
        graph.append(f"[{n}:v]trim=start={first},setpts=PTS-STARTPTS,{FIT},tpad=stop=-1:stop_mode=clone,trim=end_frame={count},setpts=PTS-STARTPTS[p{n}]")
    graph.append("".join(f"[p{n}]" for n in range(len(parts))) + f"concat=n={len(parts)}:v=1:a=0[v0]")
    at, shown = len(parts), 0
    for text in args.patch:
        shot, _, second = text.rpartition("=")
        file, first, count = piece(shot or stop(f"--patch {text}: say where it goes, such as shot.mp4=6"))
        begin = round(number(second, "--patch") * FPS)
        if not 0 <= begin <= total - count:
            stop(f"--patch {text}: {count / FPS:.2f} s from {begin / FPS:.2f} s don't fit in a film of {seconds:.2f} s.")
        command += ["-i", str(file)]
        graph.append(f"[{at}:v]trim=start={first},setpts=PTS-STARTPTS,{FIT},trim=end_frame={count},setpts=PTS-STARTPTS+{begin / FPS}/TB[s{at}]")
        graph.append(f"[v{shown}][s{at}]overlay=0:0:eof_action=pass:enable='between(n,{begin},{begin + count - 1})'[v{shown + 1}]")
        at, shown = at + 1, shown + 1
    if args.over:
        command += overlay(args.over)
        graph.append(f"[v{shown}][{at}:v]overlay=0:0[v{shown + 1}]")
        at, shown = at + 1, shown + 1
    if args.end:
        file, _, second = args.end.rpartition("@")
        begin = number(second, "--end") if file else stop(f"--end {args.end}: say from which second, such as end.png@13")
        if not 0 <= begin < seconds - 1:
            stop(f"--end {args.end}: people need at least a second to read it, and the film runs {seconds:.2f} s.")
        command += overlay(file)
        graph.append(f"[{at}:v]format=rgba,fade=in:st={begin}:d={END_FADE}:alpha=1[end]")
        graph.append(f"[v{shown}][end]overlay=0:0:enable='gte(t,{begin})'[v{shown + 1}]")
        shown += 1
    command += ["-filter_complex", ";".join(graph), "-map", f"[v{shown}]", "-frames:v", str(total), "-r", str(FPS), "-c:v", "libx264", "-crf", "17",
                "-preset", "medium", "-pix_fmt", "yuv420p", str(out)]
    run = subprocess.run(command, check=False, capture_output=True, text=True)
    if run.returncode:
        stop(f"ffmpeg could not make the picture: {run.stderr[-500:]}")


def main(argv=None):
    parser = argparse.ArgumentParser(description="Finish a film that a video tool made whole.")
    parser.add_argument("out")
    parser.add_argument("parts", nargs="+", metavar="PART")
    parser.add_argument("--end")
    parser.add_argument("--over")
    parser.add_argument("--patch", action="append", default=[])
    parser.add_argument("--track")
    parser.add_argument("--under")
    parser.add_argument("--cover", type=float)
    args = parser.parse_args(argv)
    if args.track and args.under:
        stop("--track takes the place of the film's sound and --under keeps it: give one of them.")
    parts = [piece(text) for text in args.parts]
    if Path(args.out).resolve() in {Path(file).resolve() for file, *_ in parts}:
        stop("OUT has to be another file than the tool's film: keep the film as it came.")
    total = sum(count for *_, count in parts)
    seconds = total / FPS
    if args.cover is not None and not 0 <= args.cover < seconds:
        stop(f"--cover {args.cover}: the film runs {seconds:.2f} s.")
    sound = track(args.track, seconds) if args.track else sound_of(parts)
    if args.under:
        music = track(args.under, seconds)
        sound = sound + music * 10 ** ((level(sound) - UNDER - level(music)) / 20)
    with tempfile.TemporaryDirectory() as folder:
        silent, still = Path(folder) / "picture.mp4", Path(folder) / "cover.jpg"
        picture(args, parts, total, silent)
        if args.cover is not None:
            run = subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-ss", str(args.cover), "-i", str(silent), "-frames:v", "1", "-q:v", "2",
                                  str(still)], check=False, capture_output=True, text=True)
            if run.returncode or not still.is_file():
                stop(f"--cover {args.cover}: ffmpeg could not take that frame. {run.stderr[-300:]}")
        loud, peak = master(silent, sound, args.out)
        print(f"wrote {args.out}: {W}x{H}, {seconds:.2f} s, {loud:.1f} LUFS, peak {peak:.1f} dB")
        if args.cover is not None:
            cover = Path(args.out).with_name("cover.jpg")
            shutil.move(still, cover)
            print(f"wrote {cover}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except NoSound as error:
        stop(str(error))
