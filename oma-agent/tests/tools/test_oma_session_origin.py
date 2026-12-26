"""Who a command runs for: only a person's own message makes an owner turn, whatever the environment says."""

from contextlib import ExitStack
from types import SimpleNamespace

import pytest

from agent.delegation_context import delegated_child_context, non_dispatcher_owned_context
from agent.subagent_lifecycle import bind_subagent_parent
from agent.turn_facade import bind_detached_fork_origin
from gateway import session_context
from gateway.config import Platform
from gateway.platforms.event import MessageEvent
from gateway.session import SessionSource
from gateway.session_finite import finite_turn_scope
from gateway.session_ingress import viewer_turn
from terminal_backends.session_origin import current_origin
from tools import terminal_tool


@pytest.fixture(autouse=True)
def _context(monkeypatch):
    for name in ("HERMES_KANBAN_TASK", "HERMES_CRON_SESSION", "HERMES_SESSION_ID", "HERMES_DELEGATED_CHILD_CONTEXT"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(terminal_tool, "_container_aliases", {})
    session_context.reset_session_vars()
    yield
    session_context.reset_session_vars()


def agent(session="chat-1", task="chat-1", depth=0):
    return SimpleNamespace(session_id=session, _current_task_id=task, _delegate_depth=depth)


def message(platform=Platform.TELEGRAM, text="make it short", source=None, **fields):
    fields = {"message_id": "m1", **fields}
    return MessageEvent(text=text, source=SessionSource(platform=platform, chat_id="c", user_id="u", user_name="Ann",
                                                        **(source or {})), **fields)


def origin(event=None, *scopes, running=None):
    with ExitStack() as stack:
        stack.enter_context(bind_subagent_parent(running or agent()))
        if event is not None:
            source = event.source
            session_context.set_session_vars(platform=source.platform.value, user_id=source.user_id or "",
                                             user_name=source.user_name or "", session_id="chat-1", cron_session="",
                                             turn_event=event)
        for scope in scopes:
            stack.enter_context(scope)
        return current_origin()


def test_a_persons_message_is_the_owners_turn():
    found = origin(message())
    assert (found.turn, found.actor, found.chat_session_id, found.subagent) == ("owner", "Ann (telegram)", "chat-1", False)
    assert found.profile == "default" and found.home.is_absolute()


def test_the_console_marks_its_own_persons_messages():
    event = message(Platform.API_SERVER, internal=True)
    assert origin(event).turn == "oma"
    event._person_wrote = True
    found = origin(event)
    assert (found.turn, found.actor) == ("owner", "Ann (console)")


def _set(event, **values):
    for name, value in values.items():
        setattr(event, name, value)
    return event


@pytest.mark.parametrize("event", [
    None,
    message(internal=True),
    message(inherit_channel_pin=True),
    message(text="reaction:added:\N{THUMBS UP SIGN}"),
    message(voice_consult=True),
    message(user_id=""),
    message(message_id=None),
    message(source={"is_bot": True}),
    message(Platform.WEBHOOK),
    message(Platform.EMAIL),
    message(Platform("a2a")),
    message(Platform.LOCAL),
    _set(message(), _turn_origin="kanban_wake"),
    _set(message(), _heartbeat_session_id="chat-1"),
], ids=["no event", "internal", "goal", "reaction", "voice model", "two people", "leftover text", "bot", "webhook",
        "email", "another agent", "local without a viewer", "wake", "heartbeat"])
def test_everything_else_is_not_the_owners(event):
    found = origin(event)
    assert (found.turn, found.actor) == ("oma", None)


def test_a_message_typed_in_a_local_client():
    event = message(Platform.LOCAL)
    token = viewer_turn.set(object())
    try:
        assert origin(event).turn == "owner"
        assert origin(event, finite_turn_scope(True)).turn == "oma"  # `hermes chat -q`: maybe a script
    finally:
        viewer_turn.reset(token)


def test_a_subagent_and_a_fork_never_have_the_owners_turn():
    terminal_tool._container_aliases["sa-1"] = "chat-1"
    found = origin(message(), delegated_child_context("child-session"), running=agent("child-session", "sa-1", 1))
    assert (found.turn, found.subagent, found.chat_session_id, found.actor) == ("oma", True, "chat-1", None)
    assert origin(message(), bind_detached_fork_origin("background_review")).turn == "oma"


def test_schedules_and_cards(monkeypatch):
    event = message()
    monkeypatch.setenv("HERMES_KANBAN_TASK", "t_1")
    found = origin(event)
    assert (found.turn, found.task_id, found.actor) == ("task", "t_1", None)
    child = origin(event, delegated_child_context("child"), running=agent("child", "sa-1", 1))
    assert (child.turn, child.task_id, child.subagent) == ("task", "t_1", True)
    with non_dispatcher_owned_context():
        session_context.set_session_vars(session_id="cron_1", cron_session="1")
        found = origin(running=agent("cron_1", "cron:job:run"))
    assert (found.turn, found.task_id, found.chat_session_id) == ("schedule", None, "cron_1")


def test_environment_variables_never_make_an_owner_turn(monkeypatch):
    for name, value in (("HERMES_SESSION_PLATFORM", "telegram"), ("HERMES_SESSION_ACTOR_NAME", "Ann"),
                        ("HERMES_SESSION_USER_ID", "u"), ("HERMES_SESSION_AUTOMATIC", ""), ("HERMES_SESSION_ID", "other")):
        monkeypatch.setenv(name, value)
    found = origin()
    assert (found.turn, found.actor, found.chat_session_id) == ("oma", None, "chat-1")
    assert current_origin().chat_session_id == ""  # outside a turn nothing is known, and nothing is guessed
