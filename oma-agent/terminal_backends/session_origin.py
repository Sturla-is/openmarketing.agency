"""Who a command runs for: the profile, the chat session and what started its turn.

The session sandbox puts this in every command's pass, and the broker decides by it. It comes only from the agent's
own in-process state: the running agent, the turn's bound event, the cron run and the Kanban worker. A command, a
profile's ``.env`` or a stray environment variable can't make a turn the owner's.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from pathlib import Path
import re
from typing import Any

from hermes_cli.oma_broker.protocol import Turn

# Channels where a signed-in person writes. Email and SMS senders can be faked, and the others carry machines.
_PERSON_CHANNELS = frozenset({"telegram", "slack", "discord", "whatsapp", "whatsapp_cloud", "signal", "bluebubbles",
                              "mattermost", "matrix", "teams", "google_chat", "line"})
_REACTION = re.compile(r"\s*reaction:(added|removed):")  # how adapters write a tapback as a message


@dataclass(frozen=True, slots=True)
class Origin:
    profile: str  # "default" or the profile's folder name; "" for a home that is no profile
    home: Path  # its Hermes home on the host
    chat_session_id: str  # "" when no session is bound; a subagent has its parent's
    turn: Turn  # "owner" only when a person's message started this turn
    task_id: str | None = None  # the Kanban card of a card worker
    subagent: bool = False
    actor: str | None = None  # "Name (channel)" of the person, in an owner turn only


def current_origin() -> Origin:
    """The origin of the code running in this context. Unsure means ``turn="oma"``, never ``"owner"``."""
    from agent.delegation_context import is_dispatcher_owned_worker_context, owned_kanban_task
    from gateway.session_context import bound_session_env, get_session_env
    from hermes_constants import get_hermes_home, profile_name_for_home
    from utils import is_truthy_value

    home = get_hermes_home().resolve()
    subagent = _in_subagent()
    origin = Origin(profile=profile_name_for_home(home) or "", home=home, chat_session_id=session_for(), turn="oma",
                    subagent=subagent)
    if is_truthy_value(get_session_env("HERMES_CRON_SESSION", "")):
        return replace(origin, turn="schedule")
    if task := owned_kanban_task() or (subagent and _parents_card()):
        return replace(origin, turn="task", task_id=task)
    if subagent or not is_dispatcher_owned_worker_context() or not _person_started_turn():
        return origin
    channel = bound_session_env("HERMES_SESSION_PLATFORM")
    channel = "console" if channel in ("", "api_server", "local") else channel
    name = bound_session_env("HERMES_SESSION_ACTOR_NAME") or bound_session_env("HERMES_SESSION_USER_NAME") or "Owner"
    return replace(origin, turn="owner", actor=f"{' '.join(name.split())[:80]} ({channel})")


def session_for(task_id: str | None = None) -> str:
    """The chat session whose container runs this call: the running agent's own, a subagent's parent's. Outside a turn
    it is *task_id*, which is a session ID there, else the session bound to this context, else ``""``."""
    from gateway.session_context import bound_session_env
    from terminal_backends.sandbox_required import NO_SESSION
    from tools.terminal_tool import _resolve_container_alias

    agent, subagent = _running_agent(), _in_subagent()
    if agent is not None and not subagent and (session := _text(agent, "session_id")):
        return session
    for task in (task_id, _text(agent, "_current_task_id")):
        if task and (owner := _resolve_container_alias(task)) != NO_SESSION:
            return owner
    return "" if subagent else bound_session_env("HERMES_SESSION_ID")


def _running_agent() -> Any:
    """The agent whose turn runs in this context. ``run_conversation`` binds it, so no task ID or setting names it."""
    from agent.subagent_lifecycle import get_active_subagent_parent

    return get_active_subagent_parent()


def _text(agent: Any, name: str) -> str:
    value = getattr(agent, name, None)
    return value if isinstance(value, str) else ""


def _in_subagent() -> bool:
    from agent.delegation_context import is_delegated_child_context

    depth = getattr(_running_agent(), "_delegate_depth", 0)
    return is_delegated_child_context() or (isinstance(depth, int) and depth > 0)


def _parents_card() -> str:
    """The card a subagent's parent works on. The subagent doesn't own it, but its turn is still that card's."""
    import os

    from agent.delegation_context import _NON_DISPATCHER_OWNED_CONTEXT

    return "" if _NON_DISPATCHER_OWNED_CONTEXT.get() else os.environ.get("HERMES_KANBAN_TASK", "").strip()


def _person_started_turn() -> bool:
    from agent.turn_facade import detached_fork_origin
    from gateway.session_context import _SESSION_TURN_EVENT
    from gateway.session_finite import finite_turn_required, hermes_launched_turn
    from gateway.session_ingress import viewer_turn

    event = _SESSION_TURN_EVENT.get()
    if event is None or detached_fork_origin():  # a background review or side question runs in a copy of the turn
        return False
    source = getattr(event, "source", None)
    channel = getattr(getattr(source, "platform", None), "value", None)
    if channel == "api_server":  # every API turn is internal; the Console marks the ones its signed-in person wrote
        return getattr(event, "_person_wrote", False) is True
    if (event.internal is not False or event.turn_origin() is not None or event.inherit_channel_pin
            or getattr(event, "_heartbeat_session_id", None) or event.voice_consult
            or getattr(source, "is_bot", False) is not False or _REACTION.match(event.text or "")):
        return False
    if event.user_id == "":  # a second person's message joined this turn
        return False
    if channel == "local":  # typed in one of the owner's own clients; a one-shot run may be a script
        return viewer_turn.get() is not None and not finite_turn_required() and not hermes_launched_turn()
    written = event.raw_message is not None or event.message_id is not None or event._restored_native_input
    return channel in _PERSON_CHANNELS and written and bool(event.sender_id())
