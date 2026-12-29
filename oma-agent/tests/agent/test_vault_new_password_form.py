"""Which form and boxes a new password goes into (``select_new_password_form``), and which it never does."""

from __future__ import annotations

import pytest

from agent.vault_login_classifier import LoginControl, select_new_password_fills, select_new_password_form

PASSWORD, EMAIL = "dummy-pw", "me@example.com"


def _page(*boxes: dict) -> list[LoginControl]:
    base = {"autocomplete": "", "form_index": 0, "label": "", "name": "", "type": "password"}
    return [LoginControl(**{**base, "index": index, **box}) for index, box in enumerate(boxes)]


def _filled(controls: list[LoginControl], identifier: str = EMAIL, identifier_type: str = "email") -> dict[int, str] | str:
    form = select_new_password_form(controls)
    if isinstance(form, str):
        return form
    return {fill["index"]: fill["value"] for fill in select_new_password_fills(form, PASSWORD, identifier, identifier_type)}


@pytest.mark.parametrize("current", [
    {"label": "Current password"}, {"label": "Old password", "autocomplete": "new-password"}, {"name": "currentPassword"},
    {"name": "user[old_password]"}, {"autocomplete": "current-password"}, {"label": "Enter your existing password"},
    {"name": "password_current", "label": "Password"}, {"label": "Confirm your current password"},
    {"name": "new_password", "label": "Current password"}, {"name": "oldpwd"}, {"label": "New password", "autocomplete": "current-password"},
])
def test_a_current_password_box_is_never_filled(current):
    new, confirm = {"label": "New password"}, {"label": "Confirm new password"}
    assert _filled(_page(current, new, confirm)) == {1: PASSWORD, 2: PASSWORD}
    assert isinstance(_filled(_page(current)), str)


@pytest.mark.parametrize("second", [
    {"label": "Confirm password"}, {"name": "password_confirmation"}, {"name": "password2"}, {"label": "Password (again)"},
    {"label": "Re-enter password"}, {"label": "Retype your password"}, {"name": "repeatPassword"}, {"name": "rePassword"},
    {"label": "Verify password"}, {"label": "Password", "autocomplete": "new-password", "name": "passwordConfirm"},
])
def test_a_second_box_that_repeats_the_password_gets_it_too(second):
    assert _filled(_page({"label": "Password", "name": "password"}, second)) == {0: PASSWORD, 1: PASSWORD}


@pytest.mark.parametrize("label", [
    "New password (not your old password)", "Password (must differ from your old password)",
    "Password. It can't be your previous password.", "Password, different from the current password",
])
def test_a_label_that_warns_about_the_old_password_still_asks_for_the_new_one(label):
    assert _filled(_page({"label": label})) == {0: PASSWORD}


@pytest.mark.parametrize("label", [
    "Current password (not your old password)", "Password (enter your current password)", "Not your current password?",
])
def test_a_box_for_the_current_password_stays_one_whatever_else_its_label_says(label):
    assert _filled(_page({"label": label})) == "none"


@pytest.mark.parametrize("boxes", [
    [{"label": "Password"}, {"label": "New password"}],                        # the first may be the current one
    [{"label": "Password"}, {"label": "New password"}, {"label": "Confirm new password"}],
    [{"label": "Mot de passe actuel"}, {"label": "Nouveau mot de passe"}],    # wording it doesn't know
    [{"label": "Confirm password"}],                                           # asks again for the current one
    [{"autocomplete": "current-password"}, {"label": "Password"}],
    [{"name": "a", "form_index": None}, {"name": "b", "form_index": None}],     # a sign-in and a sign-up without <form>
    [{"label": "New password"}, {"label": "Confirm password"}, {"label": "New password"}, {"label": "Confirm password"}],
    [{"form_index": 0}, {"form_index": 1}],
    [{"autocomplete": "new-password", "form_index": 0}, {"autocomplete": "new-password", "form_index": 1}],
    [{"form_index": 0, "form_hint": "Sign up"}, {"form_index": 1, "form_hint": "Create account"}],
    [{"form_index": 0, "form_hint": "Sign up"}, {"form_index": 1}, {"form_index": 1}],
])
def test_an_unclear_page_is_refused(boxes):
    assert _filled(_page(*boxes)) == "ambiguous"


@pytest.mark.parametrize("boxes", [
    [], [{"type": "text", "label": "New password"}], [{"autocomplete": "one-time-code"}], [{"label": "Verification code"}],
    [{"autocomplete": "current-password"}], [{"form_hint": "login\nSign in"}],
])
def test_a_page_without_a_form_that_sets_a_password_is_refused(boxes):
    assert _filled(_page(*boxes)) == "none"


@pytest.mark.parametrize(("sign_in", "sign_up"), [
    ("/login\nLog in", ""), ("", "/register\nCreate your free account"), ("Sign in", "Sign up"),
    ("user_session", "new_user\nJoin now"),
])
def test_one_plain_password_box_is_filled_only_in_the_sign_up_form(sign_in, sign_up):
    page = _page({"type": "email", "form_index": 0, "form_hint": sign_in}, {"form_index": 0, "form_hint": sign_in},
                 {"type": "email", "form_index": 1, "form_hint": sign_up}, {"form_index": 1, "form_hint": sign_up})
    assert _filled(page) == {2: EMAIL, 3: PASSWORD}


def test_the_identifier_goes_only_into_a_box_that_asks_for_that_kind():
    sign_up = [{"type": "text", "label": "Username", "autocomplete": "username"}, {"type": "email", "name": "confirmEmail"},
               {"type": "email", "label": "Email"}, {"type": "text", "label": "Email verification code"}, {}]
    assert _filled(_page(*sign_up)) == {2: EMAIL, 4: PASSWORD}
    assert _filled(_page(*sign_up), "toolhub", "username") == {0: "toolhub", 4: PASSWORD}
    # A site whose only box is marked as the username takes the email there, unless it says it wants a user name.
    assert _filled(_page({"type": "text", "autocomplete": "username"}, {})) == {0: EMAIL, 1: PASSWORD}
    assert _filled(_page({"type": "text", "autocomplete": "username", "label": "Pick a user name"}, {})) == {1: PASSWORD}
    # The account of a change-password form exists; its email box may be a setting.
    assert _filled(_page({"type": "email"}, {"label": "Current password"}, {"label": "New password"})) == {2: PASSWORD}
    # Without a <form>, one of two email boxes may belong to the newsletter.
    loose = [{"type": "email", "form_index": None}, {"type": "email", "form_index": None},
             {"form_index": None, "autocomplete": "new-password"}]
    assert _filled(_page(*loose)) == {2: PASSWORD}
