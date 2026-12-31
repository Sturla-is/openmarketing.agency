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


def _finish(work, *args, small=True):
    """The films of these tests are small, so they are finished as tests."""
    return subprocess.run([sys.executable, "-I", str(SCRIPT), "out.mp4", *args, *(["--test"] if small else [])], cwd=work, check=False, capture_output=True, text=True, timeout=170)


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


def _brand(work, logo="#171717", url="https://www.lamplight.example/"):
    """A brand record with a logo of one colour, or with none."""
    folder = work / "brand"
    (folder / "logos").mkdir(parents=True)
    if logo:
        picture = Image.new("RGBA", (600, 200), (0, 0, 0, 0))
        for left in (100, 250, 400):  # three letters: a full block would count as a tile, which stands on the brand's paper
            picture.paste(logo, (left, 50, left + 90, 150))
        picture.save(folder / "logos/wordmark.png")
    (folder / "config.yaml").write_text(json.dumps({"name": "Lamplight", "website": {"url": url}, "palette": {"accent": "#2255ff", "ink": "#101010", "paper": "#ffffff"},
                                                    "logos": {"wordmark": "logos/wordmark.png"} if logo else {}}), encoding="utf-8")


def _frame(work, second):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(second), "-i", str(work / "out.mp4"), "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"],
                         check=True, capture_output=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(1920, 1080, 3).astype(int)


@pytest.mark.parametrize("logo", ["#171717", None])  # without a logo file the name stands in letters
def test_the_brand_is_on_the_film_and_on_a_card_after_it(work, logo):
    _brand(work, logo)
    run = _finish(work, "film.mp4", "--brand", "brand", "--line", "Join the club")
    assert run.returncode == 0, run.stderr
    assert "lamplight.example" in run.stdout and "www." not in run.stdout and ("name in letters" in run.stdout) == (logo is None)
    for second in (0, 0.5, 0.9):
        frame = _frame(work, second)
        assert np.abs(frame - frame[1500, 540]).max() < 12, "the first second has no logo"
    for second in (1.5, 3, 5.8):
        frame = _frame(work, second)
        changed = np.argwhere(np.abs(frame - frame[1500, 540]).sum(2) > 90)
        assert len(changed) and changed[:, 1].min() > 800 and changed[:, 0].max() < 400, "the small logo stands at the top right only"
    card = _frame(work, 7.2)
    assert card[100, 100].argmax() == 2 and card[100, 100].min() < 90, "the card is in the brand's colour"
    assert np.abs(card[700:1300] - card[100, 100]).sum(2).max() > 300, "with the logo and the words on it"
    assert _pitch(work, 1, 5) == 330


def test_the_small_logo_can_be_left_out_and_the_card_stays(work):
    _brand(work)
    run = _finish(work, "film.mp4", "--brand", "brand", "--watermark", "off")
    assert run.returncode == 0, run.stderr
    film, card = _frame(work, 3), _frame(work, 7.2)
    assert np.abs(film - film[1500, 540]).max() < 12 and card[100, 100].argmax() == 2


def test_the_small_logo_goes_under_words_at_the_top_and_the_label_stays_to_the_last_frame(work):
    _brand(work)
    label = Image.new("RGBA", (1080, 1920), (0, 0, 0, 0))
    label.paste((255, 255, 255, 255), (40, 372, 300, 436))
    label.save(work / "label.png")
    run = _finish(work, "film.mp4", "--brand", "brand", "--watermark", "low", "--over", "label.png")
    assert run.returncode == 0, run.stderr
    film, card = _frame(work, 3), _frame(work, 7.7)
    assert film[400, 100].min() > 200 and card[400, 100].min() > 200 and card[100, 100].min() < 90
    logo = np.argwhere(np.abs(film[:, 700:] - film[1500, 540]).sum(2) > 90)
    assert len(logo) and logo[:, 0].min() > 350


def test_a_film_too_small_for_a_post_is_named(work):
    _film(work / "sharp.mp4", "red", 330, 2, "720x1280")
    refused = _finish(work, "film.mp4@0-1", small=False)
    assert refused.returncode == 2 and "film.mp4 is 180 x 320: only for a test" in refused.stderr and not (work / "out.mp4").exists()
    asked = _finish(work, "film.mp4@0-1")
    assert asked.returncode == 0 and "TEST film.mp4 is 180 x 320" in asked.stdout
    sharp = _finish(work, "sharp.mp4", small=False)
    assert sharp.returncode == 0 and "TEST" not in sharp.stdout, sharp.stderr


@pytest.mark.parametrize("logo", ["#171717", "#e02020"])  # one that may take any ink, and one that keeps its colour
def test_each_account_gets_a_card_of_its_own_with_a_logo_that_can_be_seen(work, logo):
    _brand(work, logo)
    cards = []
    for kind in ("1", "2", "3"):
        run = _finish(work, "film.mp4@0-1", "--brand", "brand", "--card", kind)
        assert run.returncode == 0, run.stderr
        cards.append(_frame(work, 2.2))
        middle = cards[-1][700:1100, 200:880]
        assert np.abs(middle - cards[-1][500, 100]).sum(2).max() > 250
    for one, two in ((0, 1), (0, 2), (1, 2)):
        assert np.abs(cards[one] - cards[two]).sum(2).max() > 100


def test_the_card_of_a_short_film_that_ends_quietly_is_not_silent(work):
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(work / "film.mp4"), "-t", "5", "-af", "afade=t=out:st=4.2:d=0.6", "-c:v", "copy", str(work / "fades.mp4")], check=True)
    _brand(work)
    run = _finish(work, "fades.mp4", "--brand", "brand")
    assert run.returncode == 0, run.stderr
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(work / "out.mp4"), "-ac", "1", "-ar", str(RATE), "-f", "f32le", "-"], check=True, capture_output=True).stdout
    sound = np.frombuffer(raw, np.float32)[round(5.05 * RATE):round(6.7 * RATE)]
    tenths = [20 * np.log10(np.sqrt(np.mean(part ** 2)) + 1e-9) for part in np.array_split(sound, 16)]
    assert -50 < min(tenths) and max(tenths) < -20, "heard, and far under the film"


def test_only_the_small_logo_is_added_when_the_film_ends_on_the_tools_own_card(work):
    _brand(work)
    run = _finish(work, "film.mp4", "--brand", "brand", "--card", "0@4")
    assert run.returncode == 0, run.stderr
    assert "6.00 s" in run.stdout
    own = _frame(work, 5)
    assert np.abs(own - own[1500, 540]).max() < 12, "no second logo on the tool's own card"
    frame = _frame(work, 3.8)
    logo = np.argwhere(np.abs(frame - frame[1500, 540]).sum(2) > 90)
    assert len(logo) and logo[:, 1].min() > 800 and logo[:, 0].max() < 400


def _refs(work, *args):
    return subprocess.run([sys.executable, "-I", str(SCRIPT.with_name("brand_refs.py")), "refs", *args], cwd=work, check=False, capture_output=True, text=True, timeout=60)


@pytest.mark.parametrize("photos", [1, 2, 5])
def test_the_brand_and_the_photos_become_references_for_the_tool(work, photos):
    _brand(work)
    colours = ["#ff0000", "#00ff00", "#ffff00", "#ff00ff", "#00ffff"][:photos]
    names = [f"photo-{n}.png" for n in range(photos)]
    for name, colour in zip(names, colours, strict=True):
        Image.new("RGB", (900, 700), colour).save(work / name)
    run = _refs(work, "--brand", "brand", "--line", "Join the club", *(word for name in names for word in ("--photo", name)))
    assert run.returncode == 0, run.stderr
    assert all(name in run.stdout for name in names) and "lamplight.example" in run.stdout
    card, sheet = Image.open(work / "refs/card.png"), Image.open(work / "refs/sheet.png")
    assert card.size == sheet.size == (1080, 1920) and Image.open(work / "refs/logo.png").size == (1080, 540)
    seen = {f"#{r:02x}{g:02x}{b:02x}": count for count, (r, g, b) in sheet.getcolors(1080 * 1920)}
    assert all(seen[colour] > 256 * 256 for colour in colours), "each photo is large enough to copy"
    assert sheet.getpixel((2, 2)) == (0, 0, 0)


def test_references_need_a_brand_record_and_readable_photos(work):
    _brand(work)
    (work / "broken.png").write_text("no picture", encoding="utf-8")
    for args, says in ((["--brand", "nowhere"], "no brand record"), (["--brand", "brand", "--photo", "broken.png"], "can't be read as a picture"),
                       (["--brand", "brand", *["--photo", "end.png"] * 9], "at most 8")):
        run = _refs(work, *args)
        assert run.returncode == 2 and says in run.stderr and not (work / "refs").exists(), run.stderr


def test_a_record_without_an_address_and_a_second_ending_are_refused(work):
    _brand(work, url="")
    for args, says in ((["--brand", "brand"], "no website url"), (["--brand", "nowhere"], "no brand record"), (["--brand", "brand", "--end", "end.png@4"], "give one of them"),
                       (["--line", "Join the club"], "belong to --brand"), (["--brand", "brand", "--card", "0"], "0@SECOND"),
                       (["--brand", "brand", "--card", "0@9"], "runs 6.00 s")):
        run = _finish(work, "film.mp4", *args)
        assert run.returncode == 2 and says in run.stderr and not (work / "out.mp4").exists(), run.stderr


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
