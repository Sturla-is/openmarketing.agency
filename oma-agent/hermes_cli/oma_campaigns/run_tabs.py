"""Whether the run that just ended leaves Camofox tabs to close. Every agent's turn asks, so this imports little."""

from __future__ import annotations

import os

from hermes_constants import get_hermes_home


def close_role_run_tabs(platform: str | None, task_id: str) -> None:
    """Close the tabs of a campaign role's card or scheduled run. A chat with the role keeps its page."""
    profile, card_id = get_hermes_home(), os.environ.get("HERMES_KANBAN_TASK", "").strip()
    if "__" not in profile.name or not (card_id or platform == "cron"):
        return
    from hermes_cli.oma_campaigns.directory_live import close_run_tabs  # only a campaign role needs it
    close_run_tabs(profile, task_id, card_id)
