"""OMA Desktop: keeps background work small on the owner's own computer. Used only while ``OMA_DESKTOP=1``.

``limits``    how many agents may run, and whether the computer has memory for one more
``governor``  runs one render at a time, slowly, and holds it on Pause and when the battery is low
``guard``     a helper process that lets everything run again when the governor dies
``progress``  how far a render is, read from what it prints
``files``     the JSON files the app, the Console and the sandbox share with the governor
``renders``   which commands are renders
``machine``   what the governor needs from the operating system; ``mac`` answers for macOS
"""

from hermes_cli.oma_desktop.files import held_seconds
from hermes_cli.oma_desktop.limits import agent_cap, on_desktop
from hermes_cli.oma_desktop.progress import ProgressReader

__all__ = ["ProgressReader", "agent_cap", "held_seconds", "on_desktop"]
