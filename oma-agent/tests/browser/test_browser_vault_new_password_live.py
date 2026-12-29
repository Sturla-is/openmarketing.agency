"""``browser_vault`` on real sign-in, sign-up, reset and change-password pages in a real Chromium.

Small local pages are filled on both channels the vault has: the task's CDP supervisor, and a
``BrowserPageBackend`` (how Camofox is reached) that runs the scripts in the same Chromium and has no
trusted typing. What each box holds afterwards is read from the page, not from the tool's answer.

Opt-in like ``test_browser_supervisor.py``, with ``chromium`` or ``google-chrome`` on PATH:
    HERMES_E2E_BROWSER=1 scripts/run_tests.sh -m integration \\
        tests/browser/test_browser_vault_new_password_live.py
"""

from __future__ import annotations

import http.server
import json
import threading
from unittest.mock import patch

import pytest

from agent.browser_page_backend import BrowserPageBackend
from agent.vault_backends.local import LocalLoginBackend
from agent.vault_store import VaultStore
from tests.browser.test_browser_supervisor import chrome_cdp, pytestmark  # the same browser and opt-in
from tests.waiting import wait_until

TASK, EMAIL, PASSWORD = "vault-new-password", "listing@example.com", "dummy-Pw-8842!"

_SIGN_IN = """<form action="/session"><h2>Welcome back</h2><label>Email <input id=in_email type=email></label>
<label>Password <input id=in_pw type=password></label><button>Log in</button></form>"""
_SIGN_UP = """<form action="/users"><h2>Create your account</h2><label>Username <input id=up_user name=username></label>
<label>Email <input id=up_email type=email></label><label>Password <input id=up_pw type=password></label>%s
<button>Sign up</button></form>"""
_CONFIRM = "<label>Confirm password <input id=up_pw2 type=password></label>"
# React's contract without React: its own setter on the node tracks what it wrote, an input event counts only when the
# value differs from that, and every render writes the state back.
_CONTROLLED = """<form action="/join"><input id=c_email type=email placeholder=Email>
<input id=c_pw type=password placeholder=Password autocomplete=new-password>
<input id=c_pw2 type=password placeholder="Re-enter password"><button>Join</button></form><pre id=state></pre><script>
const state = {}, own = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
for (const el of document.querySelectorAll("input")) {
  let tracked = ""; state[el.id] = "";
  Object.defineProperty(el, "value", { configurable: true, get() { return own.get.call(el); },
    set(v) { tracked = String(v); own.set.call(el, v); } });
  el.addEventListener("input", () => { const v = own.get.call(el); if (v !== tracked) { tracked = v; state[el.id] = v; } });
}
(function render() { for (const id in state) { const el = document.getElementById(id); if (el.value !== state[id]) el.value = state[id]; }
  document.body.dataset.state = JSON.stringify(state); setTimeout(render, 16); })();
</script>"""

PAGES = {
    "/sign-in": _SIGN_IN,
    "/sign-up": _SIGN_UP % _CONFIRM,
    "/sign-up-one-box": _SIGN_UP % "",
    "/reset": """<form><input type=hidden name=token value=t><input id=r1 name=user[password] type=password placeholder="New password">
        <input id=r2 name=user[password_confirmation] type=password placeholder="Confirm new password"><button>Save</button></form>""",
    "/change": """<form><label>Current password <input id=cur type=password autocomplete=new-password></label>
        <label>New password <input id=n1 type=password></label><label>Repeat new password <input id=n2 type=password></label></form>""",
    "/both": _SIGN_IN + _SIGN_UP % _CONFIRM,
    "/both-one-box": _SIGN_IN + _SIGN_UP % "",
    "/controlled": _CONTROLLED,
    "/shadow": """<x-join></x-join><script>document.querySelector("x-join").attachShadow({ mode: "open" }).innerHTML =
        `<form><input id=s_email type=email><input id=s_pw type=password autocomplete=new-password></form>`;</script>""",
    "/unclear": "<form><input id=a type=password><input id=b type=password></form>",
    "/two-plain-forms": "<form><input id=a type=password></form><form><input id=b type=password></form>",
    "/unclear-change": "<form><label>Password <input id=a type=password></label><label>New password <input id=b type=password></label></form>",
}

# Every visible box of the page and what it holds, open shadow roots included, and any stamp the fill left behind.
_READ = """(() => { const all = (r) => [...r.querySelectorAll("*")].flatMap((e) => e.shadowRoot ? [e, ...all(e.shadowRoot)] : [e]);
  const boxes = all(document).filter((e) => e.tagName === "INPUT" && e.type !== "hidden");
  return JSON.stringify({ values: Object.fromEntries(boxes.map((e) => [e.id, e.value])), state: document.body.dataset.state || "",
    stamps: boxes.filter((e) => e.getAttributeNames().some((n) => n.includes("vault"))).length }); })()"""


class _Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        page = PAGES.get(self.path)
        self.send_response(200 if page else 404)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(f"<!doctype html><title>{self.path}</title>{page}".encode())

    def log_message(self, *args):
        pass


class _MakesAccounts(LocalLoginBackend):
    fills_new_password = True


class _PageOverRest(BrowserPageBackend):
    """The same tab without CDP for the vault: scripts go in one at a time and only their value comes back."""

    name = "fakefox"

    def __init__(self, supervisor):
        self._supervisor = supervisor

    def has_page(self, task_id):
        return task_id == TASK

    def evaluate(self, task_id, expression, *, secret):
        answer = self._supervisor.evaluate_runtime(expression, await_promise=True)
        if not answer.get("ok"):
            raise RuntimeError(answer.get("error"))
        return answer.get("result")


class _Browser:
    def __init__(self, supervisor, origin, handle):
        self.supervisor, self.origin, self.handle = supervisor, origin, handle

    def open(self, path):
        self.supervisor.evaluate_runtime(f"location.href = {json.dumps(self.origin + path)}")
        wait_until(lambda: self.supervisor.evaluate_runtime(
            "document.readyState + ' ' + location.pathname").get("result") == f"complete {path}", timeout=15)

    def fill(self, **args):
        from tools.browser_vault_tool import _handle_vault

        raw = _handle_vault({"action": "fill", "handle": self.handle, **args}, task_id=TASK)
        assert PASSWORD not in raw
        return json.loads(raw)

    def read(self):
        page = json.loads(self.supervisor.evaluate_runtime(_READ)["result"])
        assert page["stamps"] == 0
        return page


@pytest.fixture(params=["cdp", "page backend"])
def browser(request, chrome_cdp, tmp_path):
    from agent import browser_page_registry, redact
    from browser.supervisor import SUPERVISOR_REGISTRY
    from tools import browser_vault_tool

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{server.server_address[1]}"
    store = VaultStore(base_dir=tmp_path / "vault")
    handle = store.add_item("login", "Toolhub", {"identifier_type": "email", "identifier": EMAIL, "password": PASSWORD},
                            origin=origin).id
    supervisor = SUPERVISOR_REGISTRY.get_or_start(task_id=TASK, cdp_url=chrome_cdp[0], dialog_policy="must_respond",
                                                  dialog_timeout_s=30)
    no_cdp = patch.object(browser_vault_tool, "_ensure_supervisor", side_effect=AssertionError("the vault used CDP"))
    if request.param == "page backend":
        browser_page_registry.register_provider(_PageOverRest(supervisor))
        no_cdp.start()
    with patch("agent.vault_store.get_vault_store", return_value=store), \
            patch("agent.vault_backends.enabled_backends", return_value=[_MakesAccounts()]), \
            patch("agent.vault_backends.backend_for_handle", return_value=_MakesAccounts()):
        yield _Browser(supervisor, origin, handle)
    if request.param == "page backend":
        no_cdp.stop()
        browser_page_registry._reset_for_tests()
    SUPERVISOR_REGISTRY.stop_all()
    server.shutdown()
    server.server_close()
    redact.clear_vault_redaction_values()


FILLED = {
    "/sign-up": {"up_user": "", "up_email": EMAIL, "up_pw": PASSWORD, "up_pw2": PASSWORD},
    "/sign-up-one-box": {"up_user": "", "up_email": EMAIL, "up_pw": PASSWORD},
    "/reset": {"r1": PASSWORD, "r2": PASSWORD},
    "/change": {"cur": "", "n1": PASSWORD, "n2": PASSWORD},
    "/both": {"in_email": "", "in_pw": "", "up_user": "", "up_email": EMAIL, "up_pw": PASSWORD, "up_pw2": PASSWORD},
    "/both-one-box": {"in_email": "", "in_pw": "", "up_user": "", "up_email": EMAIL, "up_pw": PASSWORD},
    "/controlled": {"c_email": EMAIL, "c_pw": PASSWORD, "c_pw2": PASSWORD},
    "/shadow": {"s_email": EMAIL, "s_pw": PASSWORD},
}


def test_a_new_password_goes_into_every_box_of_the_one_form_that_sets_it(browser):
    for path, expected in FILLED.items():
        browser.open(path)
        out = browser.fill(new_password=True)
        assert out["success"] is True, (path, out)
        page = browser.read()
        assert page["values"] == expected, path
        assert out["filled_fields"] == sum(bool(value) for value in expected.values()), path
        assert out["identifier_filled"] is (EMAIL in expected.values()), path
        if page["state"]:  # what the framework would submit, not only what the box shows
            assert json.loads(page["state"]) == expected


def test_a_form_that_is_not_clearly_a_sign_up_or_reset_is_left_empty(browser):
    for path, error_type in {"/sign-in": "no_new_password_form", "/unclear": "ambiguous_form",
                             "/two-plain-forms": "ambiguous_form", "/unclear-change": "ambiguous_form"}.items():
        browser.open(path)
        out = browser.fill(new_password=True)
        assert (out["success"], out.get("error_type")) == (False, error_type), path
        assert not any(browser.read()["values"].values()), path


def test_a_sign_in_fill_still_only_signs_in(browser):
    browser.open("/sign-in")
    assert browser.fill()["filled_fields"] == 2
    assert browser.read()["values"] == {"in_email": EMAIL, "in_pw": PASSWORD}
    browser.open("/reset")
    assert browser.fill()["success"] is False
    assert not any(browser.read()["values"].values())
    browser.open("/both")
    assert browser.fill()["success"] is True
    assert browser.read()["values"] == {"in_email": EMAIL, "in_pw": PASSWORD, "up_user": "", "up_email": "", "up_pw": "",
                                        "up_pw2": ""}


def test_another_site_gets_nothing(browser):
    browser.open("/sign-up")
    browser.supervisor.evaluate_runtime(f"location.href = {json.dumps(browser.origin.replace('127.0.0.1', 'localhost') + '/sign-up')}")
    wait_until(lambda: browser.supervisor.evaluate_runtime("document.readyState + location.hostname").get("result")
               == "completelocalhost", timeout=15)
    assert browser.fill(new_password=True)["error_type"] == "origin_mismatch"
    assert not any(browser.read()["values"].values())
