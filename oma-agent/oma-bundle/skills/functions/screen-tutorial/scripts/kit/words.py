"""Word times for captions: faster-whisper on the narration -> [{w, s, e}] (seconds).
usage: .venv/bin/python -I words.py <narration.wav> <out.json> [language code, "en" when left out]"""
import json, sys
import os
_models = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".models")
if os.path.isdir(_models): os.environ.setdefault("HF_HOME", _models)  # setup.sh makes it where the home folder isn't kept
from faster_whisper import WhisperModel
m = WhisperModel("small", device="cpu", compute_type="int8")
segs, _ = m.transcribe(sys.argv[1], language=sys.argv[3] if len(sys.argv) > 3 else "en", word_timestamps=True, beam_size=5, vad_filter=False)
out = [{"w": w.word.strip(), "s": round(w.start, 3), "e": round(w.end, 3)} for s in segs for w in (s.words or [])]
json.dump(out, open(sys.argv[2], "w"))
print(len(out), "words")
