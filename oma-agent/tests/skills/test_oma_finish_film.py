"""Behaviour contracts of ``finish_film.py``: a video tool's whole film becomes a post, and keeps its own sound."""

import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

np = pytest.importorskip("numpy")
Image = pytest.importorskip("PIL.Image")

SCRIPT = Path(__file__).resolve().parents[2] / "oma-bundle/skills/functions/physical-product-video/scripts/finish_film.py"
RATE = 48000
pytestmark = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg is not installed")


def _film(path, colour, pitch, seconds, size="180x320"):
    """A film as a video tool gives it: small, 24 frames a second, with its own sound."""
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c={colour}:s={size}:r=24:d={seconds}", "-f", "lavfi", "-i",
                    f"sine=frequency={pitch}:sample_rate=48000:duration={seconds}", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", str(path)], check=True, timeout=60)


@pytest.fixture
def work(tmp_path):
    _film(tmp_path / "film.mp4", "red", 330, 6)
    _film(tmp_path / "other.mp4", "blue", 880, 3)
    end = Image.new("RGBA", (1080, 1920), (0, 0, 0, 0))
    end.paste((255, 255, 255, 255), (0, 900, 1080, 1100))
    end.save(tmp_path / "end.png")
    return tmp_path


def _finish(work, *args):
    return subprocess.run([sys.executable, "-I", str(SCRIPT), "out.mp4", *args], cwd=work, check=False, capture_output=True, text=True, timeout=170)


def _pixel(work, second, y=300):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(second), "-i", str(work / "out.mp4"), "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"],
                         check=True, capture_output=True).stdout
    return "red green blue".split()[int(np.argmax(frame))] if (frame := np.frombuffer(raw, np.uint8).reshape(1920, 1080, 3)[y, 540]).min() < 150 else "white"


def _pitch(work, start, end):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(work / "out.mp4"), "-ac", "1", "-ar", str(RATE), "-f", "f32le", "-"], check=True, capture_output=True).stdout
    part = np.frombuffer(raw, np.float32)[int(start * RATE):int(end * RATE)]
    return round(np.argmax(np.abs(np.fft.rfft(part * np.hanning(len(part))))) * RATE / len(part), -1)


def test_the_film_gets_the_size_of_a_post_and_the_ending_and_keeps_its_sound(work):
    run = _finish(work, "film.mp4", "--end", "end.png@4", "--cover", "1")
    assert run.returncode == 0, run.stderr
    about = json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,width,height,avg_frame_rate:format=duration", "-of", "json",
                                       str(work / "out.mp4")], check=True, capture_output=True, text=True).stdout)
    picture = next(stream for stream in about["streams"] if stream["codec_type"] == "video")
    assert (picture["width"], picture["height"], picture["avg_frame_rate"]) == (1080, 1920, "30/1")
    assert abs(float(about["format"]["duration"]) - 6) < 0.1 and "LUFS" in run.stdout
    assert _pixel(work, 2, 1000) == "red" and _pixel(work, 5, 1000) == "white" and _pixel(work, 5) == "red"
    assert _pitch(work, 1, 5) == 330
    assert Image.open(work / "cover.jpg").size == (1080, 1920)


def test_another_opening_comes_with_its_own_sound_and_a_patch_changes_only_the_picture(work):
    run = _finish(work, "other.mp4", "film.mp4@3-", "--patch", "other.mp4@0-1=4")
    assert run.returncode == 0, run.stderr
    assert [_pixel(work, second) for second in (1, 2.9, 3.1, 3.9, 4.1, 4.9, 5.1)] == ["blue", "blue", "red", "red", "blue", "blue", "red"]
    assert _pitch(work, 0.5, 2.5) == 880 and _pitch(work, 3.5, 5.5) == 330


@pytest.mark.parametrize("seconds", ["2.5", "1"])  # the second one is shorter than the track's fade
def test_a_track_takes_the_place_of_a_sound_that_failed(work, seconds):
    run = _finish(work, f"film.mp4@0-{seconds}", "--track", "other.mp4@0.2")
    assert run.returncode == 0, run.stderr
    assert _pitch(work, 0.2, 0.8) == 880


def test_a_track_under_the_film_leaves_its_own_sound_in_front(work):
    run = _finish(work, "film.mp4@0-2.5", "--under", "other.mp4")
    assert run.returncode == 0, run.stderr
    assert _pitch(work, 0.2, 1.2) == 330
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(work / "out.mp4"), "-ac", "1", "-ar", str(RATE), "-f", "f32le", "-"], check=True, capture_output=True).stdout
    found = np.abs(np.fft.rfft(np.frombuffer(raw, np.float32)[:RATE] * np.hanning(RATE)))
    assert 8 < 20 * np.log10(found[320:340].max() / found[870:890].max()) < 16
    both = _finish(work, "film.mp4", "--under", "other.mp4", "--track", "other.mp4")
    assert both.returncode == 2 and "give one of them" in both.stderr


@pytest.mark.parametrize(("args", "says"), [
    (["film.mp4@2-9"], "runs from 0 to 6"), (["wide.mp4"], "not 9:16"), (["mute.mp4"], "sound on"), (["film.mp4", "--end", "end.png"], "from which second"),
    (["film.mp4", "--end", "end.png@5.5"], "at least a second"), (["film.mp4", "--over", "small.png"], "has to be 1080 x 1920"),
    (["film.mp4", "--patch", "other.mp4=4"], "don't fit"), (["film.mp4", "--track", "other.mp4"], "shorter than the film"), (["film.mp4", "--cover", "7"], "runs 6.00 s"),
])
def test_what_does_not_fit_is_named_and_nothing_is_written(work, args, says):
    _film(work / "wide.mp4", "red", 330, 2, "320x180")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(work / "film.mp4"), "-an", "-c:v", "copy", str(work / "mute.mp4")], check=True)
    Image.new("RGBA", (400, 100)).save(work / "small.png")
    run = _finish(work, *args)
    assert run.returncode == 2 and says in run.stderr and not (work / "out.mp4").exists(), run.stderr
