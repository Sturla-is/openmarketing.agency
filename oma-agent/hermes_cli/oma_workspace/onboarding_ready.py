"""Whether onboarding can start: its research needs agents that can run commands, a model that answers and Composio.

Saving a key doesn't try it, so without this check onboarding opened with a key that nobody accepts and then waited for its
first card without an end. Only a clear no counts. A provider that can't be reached now may answer in a minute, and the
research tries again by itself.

Run as a script (``python -m hermes_cli.oma_workspace.onboarding_ready``) it asks the model once, in a process of its own: only
there are the agent's keys and settings loaded the way the agent loads them.
"""

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryFile

from hermes_cli._startup_fast import project_root_str
from hermes_cli.oma_broker.protocol import ENV_RUNTIME
from pm.environments import project_python
from terminal_backends import sandbox_required

from . import custom_mcp, host_keys
from .errors import WorkspaceError
from .process import run_campaign_command

PATH = "/workspace/onboarding/ready"
# Together under the 25 seconds the Console waits for the answer.
ASK_SECONDS, MODEL_SECONDS = 12, 20
KEYS = ("model", "composio")  # what the owner can put right where they entered the keys

# What the model's provider said, and what the owner can do about it.
_MODEL = {
    "missing": "Your AI model has no API key yet. Add it, then try again.",
    "key": "Your AI model’s provider didn’t accept the API key. Check the key, then try again.",
    "credit": "Your AI model’s account has no credit left. Add credit with the provider, then try again.",
    "model": "Your AI model’s provider doesn’t offer this model with your key. Choose another model, then try again.",
}
_COMPOSIO = {
    "missing": "Add your Composio API key, then try again.",
    "key": "Composio didn’t accept the API key. Check the key, then try again.",
}
_COMMANDS = "Your agents can’t run commands on this computer yet, so OMA can’t research your business. Nothing was started."
# A host's keys aren't the owner's to look after.
_HOSTED = "OMA can’t use its AI model or tools right now, so it didn’t start. Try again later."


def _commands_run() -> bool:
    """OMA Desktop closes every command in. Where it can't, no command runs, and each card waits for good. A server has its
    own switch for this, and says so in Settings."""
    return not sandbox_required.desktop() or bool(os.environ.get(ENV_RUNTIME, "").strip())


def _model_problem(home: Path) -> str | None:
    interpreter = project_python(Path(project_root_str()))
    python = str(interpreter) if interpreter.is_file() else sys.executable
    try:
        with TemporaryFile() as answer:
            run_campaign_command(home / "oma", [python, "-m", __name__], {"HERMES_HOME": str(home)}, stdout=answer, timeout=MODEL_SECONDS)
            answer.seek(0)
            problem = json.loads(answer.read(4096).splitlines()[-1])["problem"]
    except (OSError, ValueError, LookupError, TypeError, subprocess.SubprocessError):
        return None  # no answer is not a no
    return problem if problem in _MODEL else None


def _composio_problem(home: Path) -> str | None:
    from .server import composio_credentials  # the server imports this module

    composio, key = composio_credentials(home / "oma")
    if not key:
        # A host that left Composio out did so on purpose, and its owner has no key to add.
        return None if host_keys.supplied(home / "oma") else "missing"
    return "key" if custom_mcp.refuses(composio["url"], {composio["header"]: key}, seconds=ASK_SECONDS) else None


def problem(home: Path) -> dict | None:
    """What keeps onboarding from starting, as ``{code, message}``, or ``None``."""
    with ThreadPoolExecutor(2) as pool:
        model, composio = pool.submit(_model_problem, home), pool.submit(_composio_problem, home)
        found = [(code, words[said]) for code, words, said in (("model", _MODEL, model.result()), ("composio", _COMPOSIO, composio.result())) if said]
    if not found:
        # Last: the screen where the owner enters the keys passes over what no key can put right, and must still hear of a refused one.
        return None if _commands_run() else {"code": "commands", "message": _COMMANDS}
    code, message = found[0]
    return {"code": code, "message": _HOSTED if host_keys.supplied(home / "oma") else message}


def require(home: Path) -> None:
    """Refuse to start onboarding while something it needs doesn't work."""
    if found := problem(home):
        raise WorkspaceError(422, found["message"], code=f"not_ready_{found['code']}")


def ask_model() -> str | None:
    """Ask the default agent's model for one word, and return what is wrong with its key or name, if anything."""
    from agent.auxiliary_client import resolve_provider_client
    from agent.error_classifier import FailoverReason, classify_api_error
    from hermes_cli.auth import MODEL_RATE_LIMITED_CODE, AuthError
    from hermes_cli.config import load_config_readonly
    from hermes_cli.runtime_provider import resolve_runtime_provider

    model = str(((load_config_readonly() or {}).get("model") or {}).get("default") or "").strip()
    try:
        runtime = resolve_runtime_provider()
    except AuthError as error:
        return None if error.code == MODEL_RATE_LIMITED_CODE else "missing"  # a key that rests for a while does work
    provider, base_url, key = runtime.get("provider") or "", runtime.get("base_url") or "", runtime.get("api_key") or ""
    client, name = resolve_provider_client(provider, model or None, explicit_base_url=base_url or None, explicit_api_key=key or None,
                                           api_mode=runtime.get("api_mode"))
    if client is None:
        return "missing"
    try:
        client.chat.completions.create(model=name or model, messages=[{"role": "user", "content": "Say OK."}], max_tokens=16,
                                       timeout=ASK_SECONDS)
    except Exception as error:
        reason = classify_api_error(error, provider=provider, model=model, base_url=base_url, api_key=key).reason
        return {FailoverReason.auth: "key", FailoverReason.auth_permanent: "key", FailoverReason.billing: "credit",
                FailoverReason.model_not_found: "model", FailoverReason.model_entitlement: "model"}.get(reason)
    return None


def main() -> None:
    from hermes_cli.env_loader import load_hermes_dotenv

    load_hermes_dotenv(hermes_home=os.environ["HERMES_HOME"])
    sys.stdout.write(json.dumps({"problem": ask_model()}) + "\n")


if __name__ == "__main__":
    main()
