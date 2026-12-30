"""The story-video function: its files hold together, its example is a script the play would take, and its voice script
puts lines, mouths and levels where a film needs them."""

import json
import math
import re
import shutil
import subprocess
import sys
from itertools import pairwise
from pathlib import Path

import pytest

import hermes_yaml as yaml

SKILLS = Path(__file__).resolve().parents[2] / "oma-bundle/skills"
FOLDER = SKILLS / "functions/story-video"
VOICE = FOLDER / "scripts/voice.py"
SKILL = (FOLDER / "SKILL.md").read_text(encoding="utf-8")
EXAMPLE = (FOLDER / "references/example.md").read_text(encoding="utf-8")
RATE = 48000

np = pytest.importorskip("numpy")
needs_ffmpeg = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg is not installed")


def _anchors(text):
    return {re.sub(r"[^\w\- ]", "", line.lstrip("# ").lower()).replace(" ", "-")
            for line in text.splitlines() if line.startswith("#")}


def _shapes():
    section = SKILL.split("## The four story shapes\n")[1].split("\n## ")[0]
    return set(re.findall(r"(?m)^\| `([\w-]+)` \|", section))


def test_the_skill_can_be_loaded_and_pinned():
    meta = yaml.safe_load(SKILL.split("---\n")[1])
    assert meta["name"] == FOLDER.name and isinstance(meta["version"], int)
    assert 0 < len(meta["description"].strip()) <= 220 and "does not post" in meta["description"]
    assert "MIT License" in (FOLDER / "LICENSE.txt").read_text(encoding="utf-8") and "LICENSE.txt" in SKILL


def test_links_lead_to_files_and_sections_that_exist():
    for page in (FOLDER / "SKILL.md", *(FOLDER / "references").glob("*.md")):
        text = page.read_text(encoding="utf-8")
        for target in re.findall(r"\]\(([^)\s]+)\)", text):
            if target.startswith("https://"):
                continue
            name, _, anchor = target.partition("#")
            file = (page.parent / name).resolve() if name else page
            assert file.is_file(), (page.name, target)
            assert not anchor or anchor in _anchors(file.read_text(encoding="utf-8")), (page.name, target)


def test_the_guide_to_writing_has_every_shape_of_the_table():
    guide = (FOLDER / "references/story.md").read_text(encoding="utf-8")
    assert len(_shapes()) == 4 and _shapes() == set(re.findall(r"(?m)^\*\*`([\w-]+)`:\*\*", guide))


def test_the_example_is_a_script_the_play_takes():
    """The play's rules for a script: the point in five words, lines a phone can show, a picture from its own material for
    every beat, and the brand's real screen or photo before the ending."""
    script = re.search(r"```md\n(# Script:.*?)```", EXAMPLE, re.DOTALL)[1]
    title = re.match(r"# Script: [\w-]+, `story-video`, `([\w-]+)`, Reel, about (\d+) s\n", script)
    assert title and title[1] in _shapes()
    play = yaml.safe_load((SKILLS / "oma/oma-campaigns/plays/product-social/play.yaml").read_text(encoding="utf-8"))
    limits = play["limits"]
    assert limits["min_short_video_seconds"] <= int(title[2]) <= limits["max_short_video_seconds"]
    fields = dict(re.findall(r"(?m)^(Story|Point|Facts|Material|Mood|Spoken|Use|Closing): (.+)$", script))
    assert set(fields) == {"Story", "Spoken", "Point", "Facts", "Material", "Mood", "Use", "Closing"}
    material = [item.strip() for item in fields["Material"].split(",")]
    beats = re.findall(r"(?m)^\| (\d+) \| (.*?) \| (.*?) \| (.*?) \|$", script)
    assert 5 <= len(beats) <= 8 and [int(number) for number, *_ in beats] == list(range(1, len(beats) + 1))
    assert len(beats[0][1].split()) <= 5
    for _, words, action, picture in beats:
        assert len(words.replace("*", "")) <= 34 and action and any(item in picture for item in material), words
    assert len(fields["Closing"].split(" + ")[0]) <= 34
    real = [int(number) for number, _, _, picture in beats if "cap-" in picture]
    assert real and max(real) < len(beats)


def test_the_example_scenes_follow_each_other_without_a_gap():
    rows = re.findall(r"(?m)^\| (?:\d|end) \| ([\d.]+) to ([\d.]+) \| (.+?) \| .* \| .*?, ([\d.]+) \|$", EXAMPLE)
    beats = re.findall(r"(?m)^\| \d+ \| .*? \| .*? \| .*? \|$", EXAMPLE.split("```md\n# Script:")[1].split("```")[0])
    assert len(rows) == len(beats) + 1 and float(rows[0][0]) == 0
    assert all(one[1] == two[0] for one, two in pairwise(rows))
    assert all(float(start) < float(says) < float(end) for start, end, _, says in rows)


# ---------------------------------------------------------------------------------------------------- voice.py


@pytest.fixture
def voice(monkeypatch):
    monkeypatch.syspath_prepend(str(VOICE.parent))
    monkeypatch.delitem(sys.modules, "voice", raising=False)
    import voice as module
    yield module
    sys.modules.pop("voice", None)


def _talk(seconds, loud=0.3, pitch=180, silence=0.4):
    """Syllables: a tone that opens and closes four times a second, with silence around it."""
    t = np.arange(int(seconds * RATE)) / RATE
    tone = loud * np.sin(2 * math.pi * pitch * t) * np.sin(math.pi * 4 * t) ** 2
    quiet = np.zeros(int(silence * RATE))
    return np.concatenate([quiet, tone, quiet])


@pytest.fixture
def film(voice, tmp_path):
    """A voice folder as voice.mjs leaves it, with one quiet and one loud line, and the script with their seconds."""
    lines = tmp_path / "voice/lines"
    lines.mkdir(parents=True)
    voice.write(lines / "one.wav", _talk(1.5, loud=0.1))
    voice.write(lines / "two.wav", _talk(1.0, loud=0.6, pitch=240))
    script = tmp_path / "script.json"
    script.write_text(json.dumps({"lines": [{"id": "one", "text": "One.", "at": 0.5},
                                            {"id": "two", "text": "Two.", "at": 3.0, "who": "gus"}]}), encoding="utf-8")
    return tmp_path


def _lay(folder):
    return subprocess.run([sys.executable, str(VOICE), "lay", str(folder / "script.json"), str(folder / "voice"), str(folder / "film")],
                          check=False, capture_output=True, text=True, timeout=60)


def test_the_mouth_opens_with_the_loudness_and_does_not_flicker(voice):
    shapes = voice.mouths(voice.trimmed(_talk(2.0)), 30)
    runs = [len(list(run)) for run in re.findall(r"0+|1+|2+", "".join(map(str, shapes)))]
    assert set(shapes) == {0, 1, 2} and shapes[-1] == 0
    assert min(runs[1:-2]) >= voice.HOLD  # the line may start open, and its end always closes the mouth
    assert "".join(map(str, shapes)).count("2" * voice.HOLD) >= 6  # eight syllables in two seconds


@needs_ffmpeg
def test_lay_puts_lines_on_their_frames_equally_loud_and_without_silence(voice, film):
    run = _lay(film)
    assert run.returncode == 0, run.stderr
    lines = json.loads((film / "film/src/films/main/voice.json").read_text(encoding="utf-8"))["lines"]
    assert (lines["one"]["at"], lines["two"]["at"]) == (15, 90)
    assert lines["two"]["who"] == "gus" and "who" not in lines["one"]
    assert all(len(line["mouth"]) == line["frames"] for line in lines.values())
    sounds = [voice.read(film / "film/public" / lines[name]["src"]) for name in ("one", "two")]
    assert abs(voice.speech(sounds[0]) - voice.speech(sounds[1])) < 0.5
    assert len(sounds[0]) / RATE < 1.7 and len(sounds[1]) / RATE < 1.2


@needs_ffmpeg
def test_lay_refuses_lines_that_overlap_or_have_no_second(film):
    script = film / "script.json"
    data = json.loads(script.read_text(encoding="utf-8"))
    data["lines"][1]["at"] = 1.0
    script.write_text(json.dumps(data), encoding="utf-8")
    run = _lay(film)
    assert run.returncode == 2 and "one ends at" in run.stderr
    del data["lines"][1]["at"]
    script.write_text(json.dumps(data), encoding="utf-8")
    run = _lay(film)
    assert run.returncode == 2 and "two" in run.stderr


@needs_ffmpeg
@pytest.mark.parametrize(("music", "missing", "says"), [
    (0.01, None, None),
    (0.09, None, "lower the music"),
    (0.01, "two", "two at 3.0 s: -"),
])
def test_check_finds_a_line_that_the_music_covers_or_that_is_not_there(voice, film, music, missing, says):
    assert _lay(film).returncode == 0
    lines = json.loads((film / "film/src/films/main/voice.json").read_text(encoding="utf-8"))["lines"]
    mix = music * np.random.default_rng(1).standard_normal(5 * RATE)
    for name, line in lines.items():
        if name != missing:
            sound, start = voice.read(film / "film/public" / line["src"]), int(line["at"] / 30 * RATE) + 300  # an encoder's delay
            mix[start:start + len(sound)] += sound
    voice.write(film / "mix.wav", mix * 0.8)
    run = subprocess.run([sys.executable, str(VOICE), "check", str(film / "mix.wav"), str(film / "film")],
                         check=False, capture_output=True, text=True, timeout=60)
    assert run.returncode == (1 if says else 0), run.stdout + run.stderr
    assert not says or says in run.stdout
    assert ("PASS one" in run.stdout) == (music < 0.05)
