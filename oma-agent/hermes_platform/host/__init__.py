"""Cached facts about the machine running this Python process.

Facts use hardware sources without environment-variable input or subprocesses.
"""

from hermes_platform.host.facts import boot_id, interactive_session, machine_name, windows_session_id

__all__ = ["boot_id", "interactive_session", "machine_name", "windows_session_id"]
