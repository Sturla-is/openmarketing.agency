"""What a Product Hunt launch campaign leaves to the brand's social campaigns.

The campaign uses YouTube for one thing: it uploads the launch film, because Product Hunt plays a film only from its
YouTube link (``launch_film``). Every other video, reply and change to the channel, and everything on the brand's other
social accounts, is its social campaigns' work, which the launch's team lead asks for with campaign messages. So in a
campaign of that play OMA saves no such draft or planned post, sets up no activity watcher on YouTube and plans no
numbers from it.
"""

from functools import cache
from pathlib import Path

from hermes_cli.oma_campaigns.kickoff import campaign_play
from hermes_cli.oma_campaigns.launch_film import film_item
from hermes_cli.oma_campaigns.platform_rules import rules

PLAY = "product-hunt-launch"
NOT_WATCHED = "This campaign only uploads its launch film to YouTube. Comments there are for the brand's social campaigns."
NOT_MEASURED = "Nothing to measure: this campaign only uploads its launch film there. Plan no measure and no gap for it."
# Social platforms and communities OMA has no post rules for.
_WITHOUT_RULES = {"bluesky": "Bluesky", "hackernews": "Hacker News", "mastodon": "Mastodon", "slack": "Slack"}
_KINDS = frozenset({"post", "reply", "profile-update"})


@cache
def _social() -> dict[str, str]:
    """Every social platform by its ID, with the name people know it by."""
    return {**_WITHOUT_RULES, **{platform: rule["name"].removesuffix(" Page") for platform, rule in rules().items()}}


def is_launch(home: Path, config: dict) -> bool:
    """Whether the campaign was made from the Product Hunt launch play."""
    return campaign_play(home, config) == PLAY


def only_uploads_film(home: Path, config: dict, tool: str) -> bool:
    """Whether the campaign has this tool for its launch film's upload alone."""
    return tool == "youtube" and is_launch(home, config)


def left_to_social(home: Path, config: dict, draft: object) -> str | None:
    """Why a draft or a planned post is the work of the brand's social campaigns and not of this launch, else None. The
    launch film's upload is the launch's own."""
    if not isinstance(draft, dict) or draft.get("kind") not in _KINDS or not isinstance(draft.get("platform"), str):
        return None
    name = _social().get(draft["platform"])
    if name is None or film_item(draft) is not None or not is_launch(home, config):
        return None
    ask = "the brand's social campaigns: the team lead asks them with a campaign message."
    if draft["platform"] == "youtube":
        return ("This campaign uses YouTube only to upload its launch film, the 16:9 video of its launch-film preview. "
                f"Other videos, replies and changes to the channel are for {ask}")
    return f"This campaign posts nothing on {name}. Posts, replies and profile changes there are for {ask}"
