"""One module per area. Each has ``rules()``; ``table.py`` finds every module in this folder by itself.

A whole module, for a command that the real ``hermes`` answers::

    from ..protocol import Refused, Rule
    from ..runner import run_command
    from ..table import agent_roles, everyone

    def _own_campaign(caller, args):
        if args.positionals[0] != caller.session.campaign_id:
            raise Refused("You can only save the plan of your own campaign.")

    def rules():
        return [
            Rule("hermes", ("--run-module", "hermes_cli.oma_campaigns", "plan-save"), run_command,
                 agent_roles("orchestrator"),
                 options=frozenset({"--summary", "--file", "--json"}),
                 values=frozenset({"--summary", "--file"}),
                 files=frozenset({"--file"}),
                 positionals=1, check=_own_campaign, help="Save your campaign's plan"),
        ]

- ``run_command`` runs the command as typed, with every file swapped for the contents the caller sent.
- ``check`` gets ``table.Args``: a tuple of the arguments after the words, with ``.positionals``, ``.value("--file")``,
  ``.values("--tag")`` (repeated options) and ``.has("--json")``. It runs before any file is asked for.
- A handler of your own is a generator ``(caller, request)`` that yields ``Output`` and one last ``Exit``. It gets the
  parsed command from ``table.find(request, caller)`` and may change ``parsed.argv`` before ``runner.run_hermes``.
- Options between the words work too: ``hermes kanban --board x show t_1`` matches ``("kanban", "show")`` when that rule
  lists ``--board``.
- ``values`` may name ``--ids+`` for an option that takes several values at once (argparse ``nargs="+"``).
- ``files`` may name ``@0``, or ``@1+`` for that positional and all after it. ``-`` always means stdin.
- A rule with ``approval=True`` is described to the owner by ``summaries()`` in the same module: a dict from the rule's
  words to ``(caller, args) -> str``. Without one the owner sees ``help`` and the command itself.
- ``-p <name>`` of the caller's own profile is dropped. A rule may name another one on purpose:
  ``("-p", "default", "config", "path")``.
- ``--help`` works for every listed command and needs no option in the rule.
"""
