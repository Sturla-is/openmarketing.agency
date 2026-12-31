"""Which commands are renders, and which are live recordings."""

import pytest

from hermes_cli.oma_desktop.renders import is_recording, is_render


@pytest.mark.parametrize("words", [
    "node --import tsx capture.mjs",
    "node -r ts-node/register /kit/capture.mjs",
    "node --require /tsx/preflight.cjs --import file:///tsx/loader.mjs capture.mjs --url https://a.example",
    "node --env-file .env --enable-source-maps node_modules/@playwright/test/cli.js test",
    "python3 -X utf8 -m playwright codegen",
    "node --no-warnings -C dev capture.mjs",
    "bun --preload ./setup.ts capture.mjs",
    "npx playwright test",
    "/opt/browsers/ffmpeg-1013/ffmpeg-mac -f matroska",
    "/home/me/.cache/ms-playwright/ffmpeg-1013/ffmpeg-linux -f matroska",
    "C:/ms-playwright/ffmpeg-1013/ffmpeg-win64.exe -f matroska",
])
def test_a_live_recording(words):
    assert is_recording(words.split()) and not is_render(words.split())


@pytest.mark.parametrize("words", [
    "ffmpeg -i a.mp4 b.mp4",
    "/opt/homebrew/bin/ffmpeg -i a.mp4 b.mp4",
    "node render.mjs",
    "node -r ts-node/register render.mjs",
    "node --env-file .env --import tsx kit/frames.mjs --fps 30",
    "npx -y hyperframes render",
    "npx -p @remotion/cli remotion render",
    "npm --prefix film exec remotion render",
    "python3 -W ignore render.py",
])
def test_a_render(words):
    assert is_render(words.split()) and not is_recording(words.split())


@pytest.mark.parametrize("words", [
    "node server.mjs render.mjs",
    "node --import tsx server.mjs capture.mjs",
    "node --enable-source-maps server.mjs render.mjs",
    "node --no-warnings app.mjs --out capture.mjs",
    "node --inspect server.js capture.mjs",
    "node -r ./capture.mjs server.mjs",
    "python3 -O serve.py render.py",
    "npm install playwright remotion",
    "node -e 1 capture.mjs",
    "node --eval 1 render.mjs",
    "python3 -c 1 render.py",
    "python3 -m http.server remotion",
    "node",
    "node --version",
    "grep ffmpeg render.mjs",
    "",
])
def test_neither(words):
    assert not is_render(words.split()) and not is_recording(words.split())
