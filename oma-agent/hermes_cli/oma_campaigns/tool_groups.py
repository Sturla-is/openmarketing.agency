"""Alternative tools for one job: the ``integration_groups`` of a campaign or a play.

A campaign may offer several tools for the same job, such as video generation. The owner connects one or more of them,
and the others never hold the campaign back. Nothing links a member by itself, because some of them spend the owner's
Composio balance: a member has no source until the owner chooses it.
"""

from collections.abc import Iterable, Mapping

from hermes_cli.oma_campaigns.connection_state import COMPOSIO, IDENTIFIER, matches, selected_ids
from hermes_cli.oma_campaigns.integrations import canonical_integration_id, connectable, integration_catalog

FIELD = "integration_groups"
NEEDED = ("one", "none")
MAX_NAME = 60
_KEYS = {"id", "name", "needed", "integrations"}


def groups(record: Mapping) -> list[dict]:
    """The record's groups as {id, name, needed, integrations}, with canonical IDs of tools it declares. A group left
    without tools is not listed."""
    selected, taken, found = set(selected_ids(record)), set(), []
    raw = record.get(FIELD)
    for group in raw if isinstance(raw, list) else []:
        if not isinstance(group, Mapping) or not isinstance(group.get("integrations"), list):
            continue
        members = [tool for tool in dict.fromkeys(canonical_integration_id(tool) for tool in group["integrations"]
                                                  if isinstance(tool, str)) if tool in selected and tool not in taken]
        if members:
            taken.update(members)
            found.append({"id": str(group.get("id")), "name": str(group.get("name") or group.get("id")),
                          "needed": "none" if group.get("needed") == "none" else "one", "integrations": members})
    return found


def members(record: Mapping) -> dict[str, str]:
    """Each grouped tool with the ID of its group."""
    return {tool: group["id"] for group in groups(record) for tool in group["integrations"]}


def optional(found: list[dict], ready: set[str]) -> set[str]:
    """The unconnected tools nobody has to connect: every one of a group that needs none or has a tool in *ready*."""
    return {tool for group in found if group["needed"] == "none" or ready & set(group["integrations"])
            for tool in group["integrations"]} - ready


def prune(record: dict) -> None:
    """Take the tools the record no longer declares out of its groups, and drop a group with none left."""
    raw = record.get(FIELD)
    if not isinstance(raw, list):
        return
    selected, kept = set(selected_ids(record)), []
    for group in raw:
        if isinstance(group, Mapping) and isinstance(group.get("integrations"), list):
            left = [tool for tool in group["integrations"]
                    if isinstance(tool, str) and canonical_integration_id(tool) in selected]
            if not left:
                continue
            if left != group["integrations"]:
                group = {**group, "integrations": left}
        kept.append(group)
    if not kept:
        del record[FIELD]
    elif kept != raw:
        record[FIELD] = kept


def rejoin(record: dict, tool: str, offered: list[dict]) -> None:
    """Put *tool*, which the owner adds again, back in the group its play offers it in (*offered*). Outside the group
    it would count as needed, and an Instant one would link itself."""
    group = next((group for group in offered if tool in group["integrations"]), None)
    if group is None or tool in members(record):
        return
    raw = [dict(item) for item in record.get(FIELD) or [] if isinstance(item, Mapping)]
    mine = next((item for item in raw if item.get("id") == group["id"]), None)
    if mine is None:
        raw.append({**group, "integrations": [tool]})
    else:
        mine["integrations"] = [*mine["integrations"], tool]
    record[FIELD] = raw


def require(record: dict, tools: Iterable[str], offered: list[dict]) -> None:
    """Make the groups of *tools*, which the owner said they use, hold back the start until one is connected. With only
    tools that take the owner's own key, a group is as needed as its play has it (*offered*): they may have no way to
    connect one here."""
    catalog, group_of = integration_catalog(), members(record)
    picked = [tool for tool in tools if tool in group_of]
    needed = {group["id"]: group["needed"] for group in offered if group["id"] in {group_of[tool] for tool in picked}}
    needed.update({group_of[tool]: "one" for tool in picked if connectable(catalog.get(tool, {}))})
    if needed:
        record[FIELD] = [{**group, "needed": needed[str(group.get("id"))]}
                         if isinstance(group, Mapping) and str(group.get("id")) in needed else group for group in record[FIELD]]


def reselect(record: dict, tools: list[str], offered: list[dict]) -> None:
    """Save *tools* as the record's whole choice: dropped ones leave their group, and new ones ``rejoin`` theirs."""
    before = set(selected_ids(record))
    record["integrations"] = tools
    prune(record)
    for tool in tools:
        if tool not in before:
            rejoin(record, tool, offered)


def _member_problems(where: str, tools: list, selected: set[str] | None, owners: dict[str, str]) -> list[str]:
    catalog, found = integration_catalog(), []
    for name in tools:
        if not isinstance(name, str):
            found.append(f"{where}: integrations must be a list of tool IDs")
            continue
        tool = canonical_integration_id(name)
        if tool not in catalog or tool == COMPOSIO:
            found.append(f"{where}: {name!r} is not a tool in the integration catalog")
        elif tool in owners:
            found.append(f"{where}: {tool} is already in {owners[tool]}; a tool belongs to one group, once")
        elif selected is not None and tool not in selected:
            found.append(f"{where}: add {tool} to `integrations` too")
        owners.setdefault(tool, where)
    return found


def problems(value: object, *, selected: list[str] | None = None, minimum: int = 2) -> list[str]:
    """What is wrong with authored groups. *selected* are the tools the campaign declares; None for a play, which
    declares none and so needs a member in each group that the owner can connect without their own key."""
    if not isinstance(value, list):
        return [f"{FIELD} must be a list of groups"]
    catalog, found, ids, owners = integration_catalog(), [], set(), {}
    declared = None if selected is None else set(selected)
    for index, group in enumerate(value):
        where = f"{FIELD}[{index}]"
        if not isinstance(group, Mapping):
            found.append(f"{where}: must be a mapping {{id, name, needed, integrations}}")
            continue
        found += [f"{where}: unknown field {key!r}" for key in group if key not in _KEYS]
        ident, name, tools = group.get("id"), group.get("name"), group.get("integrations")
        if not matches(IDENTIFIER, ident):
            found.append(f"{where}: id must be a lowercase, hyphen-separated slug")
        elif ident in ids:
            found.append(f"{where}: another group already has the id {ident!r}")
        else:
            ids.add(ident)
            where = f"{FIELD} {ident!r}"
        if not isinstance(name, str) or not name.strip() or len(name) > MAX_NAME:
            found.append(f"{where}: name must be a short text of at most {MAX_NAME} characters")
        if group.get("needed") not in NEEDED:
            found.append(f"{where}: needed must be 'one' (one tool is connected before the start) or 'none' (optional)")
        if not isinstance(tools, list) or len(tools) < minimum:
            found.append(f"{where}: integrations must list at least {minimum} tools")
            continue
        found += _member_problems(where, tools, declared, owners)
        if declared is None and not any(
                connectable(catalog.get(canonical_integration_id(tool), {})) for tool in tools if isinstance(tool, str)):
            found.append(f"{where}: at least one tool must be one the owner can connect without their own key")
    return found


def check(record: Mapping, *, minimum: int = 2) -> None:
    """Refuse a campaign whose groups are not usable."""
    if FIELD in record and (found := problems(record[FIELD], selected=selected_ids(record), minimum=minimum)):
        raise ValueError(f"The campaign's tool groups need a change: {'; '.join(found[:8])}.")
