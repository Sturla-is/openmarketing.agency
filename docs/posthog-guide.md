# How to read OMA in PostHog

A guide for anyone on the team: what the words mean, what each dashboard tells you, and how to answer your own question.
For every event and property, see [Everything OMA sends to PostHog](./posthog-events.md). For the setup, see
[Product analytics](./product-analytics.md).

- [Five words to know](#five-words-to-know)
- [Where to look](#where-to-look)
- [The dashboards, chart by chart](#the-dashboards-chart-by-chart)
- [How to read each kind of chart](#how-to-read-each-kind-of-chart)
- [Follow one installation](#follow-one-installation)
- [Answer your own question](#answer-your-own-question)
- [Recipes](#recipes)
- [Traps](#traps)
- [Every week, in ten minutes](#every-week-in-ten-minutes)

## Five words to know

| Word | Meaning | Example |
| --- | --- | --- |
| **Event** | One thing that happened, once | `publication_approved`: an owner approved a draft |
| **Property** | A detail of that event | `platform = linkedin`, `hours_since_draft = 2.5` |
| **Person** | One OMA installation, not a human. On the website and docs, one browser | A random ID, such as `0c9b0d42-…` |
| **Insight** | One saved chart | "New installations per week" |
| **Dashboard** | A page of insights | "OMA: Activation" |

Events come in three kinds:

| Kind | Tells you | Events |
| --- | --- | --- |
| **Page** | Where they went | `$pageview`, shown as "Pageview" |
| **Click** | What they pressed, whether it worked or not | `control_used`, and `$autocapture`, shown as "clicked button" without saying which |
| **Result** | What really happened | All the others, such as `campaign_started` |

Pressing **Approve** sends a click (`control_used`, `control = Approve`). When it worked, a result follows (`publication_approved`).
Many clicks with few results mean something is in people's way.

## Where to look

| In PostHog's sidebar | Use it to |
| --- | --- |
| **Dashboards** | See how OMA is doing. Start here |
| **Activity** | Watch single events arrive, newest first |
| **People and groups** | Open one installation and read its whole story |
| **Product analytics** | Make a chart of your own |
| **Error tracking** | See what breaks, and for how many installations |
| **Session replay** | Watch a visit to the website or the docs. The Console is never recorded |

## The dashboards, chart by chart

Open **Dashboards**. Ours start with "OMA:".

### OMA: Activation

*Do new installations get as far as a published post?*

| Chart | Read it as | Worry when |
| --- | --- | --- |
| How far real installations get | How many installations reached each stage. **The best chart to start with** | One stage loses far more than the others |
| From first start to first published post | The same as a strict funnel: each step counts only after the one before | See [Traps](#traps) before you trust a 0 |
| New installations per week | First starts. Includes ones that stopped within minutes | It grows while "Used over 30 minutes" doesn't |
| Setup steps that failed | Saving a model, channel or tool went wrong | One bar stands out |
| Plays people start | Which campaigns people choose | |
| Hours from first start to first published post | The median, fastest and slowest | The median rises |
| Chat activity errors; Errors per day, by issue | What broke, per day | A line that stays up for days. One peak is often one installation |

### OMA: Retention

*Do they keep using it?*

| Chart | Read it as | Worry when |
| --- | --- | --- |
| Installations still running, week by week | Each row is the group that started its first campaign that week. Week 1 is how many of them still ran OMA a week later | The Week 1 column falls from row to row |
| Active installations per week | One line for all that ran OMA, one for those with a campaign running | The gap between the two grows |
| Versions in use | Each color is a version | Old versions don't shrink after a release |

### OMA: Draft quality

*Is what the agents write good enough?*

| Chart | Read it as | Worry when |
| --- | --- | --- |
| What owners do with drafts | New drafts against approved, edited and skipped | Skipped gets close to approved |
| Why drafts are skipped | The reasons owners pick | One reason leads: that is what to fix in the writing |
| Hours until a draft is approved | The median, by kind | It rises: owners stopped looking, or have to think too long |
| How publishing ends | Published, held for the owner, or failed | Held and failed grow |
| Publications that failed or were held, per day | The same trouble, day by day | More than 2 a day: an alert is set for it |

### OMA: AI cost

*What does it cost to run?*

| Chart | Read it as | Worry when |
| --- | --- | --- |
| AI spend per week, by model | Everyone's spend together, estimated in US dollars | It jumps. Then check "AI cost per installation": one heavy installation can be most of it |
| What a published post costs | All spend divided by published posts | It rises |
| AI cost per installation, 90 days | `median_usd` is what a typical one spends. `highest_usd` close to `total_usd` means one installation is nearly all of it | The median rises |
| Main model of each installation | What people choose | |
| How agent tasks end, by model | Finished against failed | A model with a large share of the failures and a small share of the finished |

### OMA: Website traffic

*Do visitors become installations?*

| Chart | Read it as |
| --- | --- |
| Visitors per day | The website and the docs together |
| Where visitors come from | `$direct` typed the address or came from an app. Our own addresses are people moving between our pages |
| Landing page to copied install command | Of those who opened the landing page, how many copied the command within a day |
| Most read docs pages | What people need help with |

**OMA: Local testing** holds our own test installations, which the others leave out. "Your starter dashboard" came with PostHog.

## How to read each kind of chart

- **Line or bars:** time runs from left to right. **A dashed line is a day or week that isn't over yet**, so a drop there means nothing.
- **Funnel:** each bar is a step. The percentage is how many got there from the first step, the red number how many were lost.
- **Retention table:** read along a row. Darker is better, and a dashed box is a week that isn't over yet.
- **Total count** counts every time it happened. **Unique persons** counts installations. Ten approvals by one owner are 10 and 1.
- **Median** is the one in the middle. Prefer it to the average, which one extreme installation can pull anywhere.

Click a point or a bar to see which installations are in it. The **ⓘ** beside a title explains the chart.

## Follow one installation

The quickest way to understand someone's trouble.

1. Open **Activity**, set the time, and press **Reload**.
2. Click an ID in the **Person** column. Its page lists everything that installation did, in order.
3. Press the arrows at the left of an event to see its properties.

Your own installation's ID is what `oma analytics status` prints. To see your own tests, switch **Filter out internal and test
users** off.

The story often reads like this:

```text
Pageview /approvals            opened Approvals
control_used  Post card        opened a post
Pageview /approvals/:id/:id    is reading it
control_used  Approve          pressed Approve
publication_approved           it worked
publication_finished           it went out: outcome = published
```

`:id` stands for a campaign or a post. Names are never sent.

## Answer your own question

**Product analytics → New insight.** Four choices make almost any chart:

1. **The kind.** *Trends*: how many, over time. *Funnels*: where people stop. *Retention*: whether they come back. *User paths*: where
   they go next.
2. **Series:** the event. Beside it, choose **Total count** or **Unique persons**.
3. **Filters:** keep only some of them, such as `outcome` equals `failure`.
4. **Breakdown:** split it by a property, such as `platform`.

Leave **Filter out internal and test users** on. Then **Save**, and add it to a dashboard.

## Recipes

| Question | Kind | Event | Breakdown or filter |
| --- | --- | --- | --- |
| Which pages are used most? | Trends, unique persons | `$pageview`, filter `oma_surface = console` | by `$pathname` |
| Which buttons are pressed on Approvals? | Trends | `control_used`, filter `$pathname = /approvals` | by `control` |
| Does anyone use this button? | Trends, unique persons | `control_used`, filter `control =` its label | |
| Which part of a page is used? | Trends | `control_used`, filter by `$pathname` | by `section` |
| Do they press Approve but it fails? | Trends | `control_used` with `control = Approve`, and `publication_approved` | compare the two lines |
| Where do people stop in setting up a campaign? | Funnel | `campaign_setup_step`, one step for each `step`: `pick`, `plan`, `agents`, `instructions`, `connect` | each with `action = done`, `outcome = success` |
| Which tools don't connect? | Trends | `tool_connected`, filter `outcome = failure` | by `tool` |
| Where does publishing fail? | Trends | `publication_finished`, filter `outcome` is not `published` | by `platform` |
| Why do people skip drafts? | Trends | `publication_skipped` | by `reasons` |
| Where do they go after the plan? | User paths | start at `/onboarding/plan` | |

More are in [Insights to build](./product-analytics.md#insights-to-build).

## Traps

- **A new event is empty until people update.** It starts with the release that has it, and only for installations on that version.
  Everything before stays 0. Break down by `oma_version` to see who can send it.
- **A 0 in a funnel can mean "not counted", not "nobody".** The strict Activation funnel asks for `owner_registered`, and older versions
  didn't count an account made with `oma register`. Everything after that step is then 0 too. Use "How far real installations get".
- **Small numbers jump.** With 4 installations, one is 25%. Look at who they are instead of the percentage.
- **First starts include our own early tests** from 22 December 2026, before they were marked.
- **One person can be several humans, or one human several persons:** a team shares an installation, and someone who reinstalls is new.
- **The website and the installation aren't joined.** A visitor and the installation they made later are two persons.
- **Clicks and page views are missing for a browser with Do Not Track on.** Results still arrive: the server sends those.
- **Reworded buttons split.** After "Start" becomes "Launch", `control` has both words.
- **Cost is an estimate,** and a subscription counts as 0.

## Every week, in ten minutes

1. **Activation → How far real installations get:** which stage loses the most? That is the week's problem to solve.
2. **Follow one installation** that stopped there. What was the last thing it did?
3. **Draft quality → What owners do with drafts,** then the reasons for skipping.
4. **Retention → Week 1:** is the newest full row better than the one above?
5. **Error tracking:** anything new that more than one installation has?
