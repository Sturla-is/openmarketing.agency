import pytest

from hermes_cli.oma_desktop import ProgressReader

LENGTH = "  Duration: 00:00:40.00, start: 0.000000, bitrate: 905 kb/s\n"


def step(at):
    return f"frame=  300 fps=120 q=28.0 size=    512KiB time=00:00:{at:05.2f} bitrate= 419.4kbits/s speed=4x    \r"


@pytest.mark.parametrize(("printed", "percent"), [
    ('@hf-progress {"stage":"render","pct":42}\n', 42),
    ("  25 %\n  50 %\n", 50),
    ("███████░░░  71% capturing\n", 71),
    ("Rendered 90/360, time remaining: 12s\r", 25),
    ("npm warn 50 % of nothing\nready\n", None),
    (step(10), None),  # made from nothing, so no length to compare with
    (LENGTH + step(10), 25),
    (LENGTH + step(40), 99),  # only its end says that it is ready
])
def test_reads_what_renders_print(printed, percent):
    assert ProgressReader().feed(printed) == percent


def test_a_line_may_come_in_pieces():
    reader = ProgressReader()
    assert reader.feed('@hf-progress {"stage":"ren') is None
    assert reader.feed('der","pct":7}\n') == 7


def test_unknown_when_ffmpeg_runs_again_and_nobody_knows_how_often():
    reader = ProgressReader()
    assert reader.feed(LENGTH + step(30)) == 75
    assert reader.feed(LENGTH + step(5)) is None


def test_the_renders_own_number_wins_over_ffmpegs():
    reader = ProgressReader()
    reader.feed("  25 %\n")
    assert reader.feed(LENGTH + step(30)) == 25
