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
| **Dashboard** | A page of insights | "OMA 01 · Getting started" |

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
| **Dashboards** | See how OMA is doing. Open "OMA 00 · Start here" |
| **Activity** | Watch single events arrive, newest first |
| **People and groups** | Open one installation and read its whole story |
| **Product analytics** | Make a chart of your own |
| **Error tracking** | See what breaks, and for how many installations |
| **Session replay** | Watch a visit to the website or the docs. The Console is never recorded |

## The dashboards, chart by chart

Open **Dashboards**. Ours are numbered, and each answers one question. Every one has a note on top, then big numbers for the last
7 days against the 7 before, then the charts.

| Your question | Dashboard |
| --- | --- |
| How is OMA doing? | [OMA 00 · Start here](https://us.posthog.com/project/836393/dashboard/2585467) |
| Do new installations reach a published post? | [OMA 01 · Getting started](https://us.posthog.com/project/836393/dashboard/2543106) |
| Do they get through onboarding? | [OMA 02 · Onboarding](https://us.posthog.com/project/836393/dashboard/2585470) |
| Which pages and buttons do people use? | [OMA 03 · Using the Console](https://us.posthog.com/project/836393/dashboard/2585472) |
| Which campaigns do they run? | [OMA 04 · Campaigns](https://us.posthog.com/project/836393/dashboard/2585473) |
| Is the writing good, and does it go out? | [OMA 05 · Drafts and publishing](https://us.posthog.com/project/836393/dashboard/2543109) |
| Do the agents finish their work? | [OMA 06 · Agents at work](https://us.posthog.com/project/836393/dashboard/2585475) |
| What does it cost? | [OMA 07 · AI cost](https://us.posthog.com/project/836393/dashboard/2543110) |
| What do people connect, and does it work? | [OMA 08 · Tools, channels and AI clients](https://us.posthog.com/project/836393/dashboard/2585476) |
| What breaks? | [OMA 09 · Problems](https://us.posthog.com/project/836393/dashboard/2585482) |
| Do people stay? | [OMA 10 · Do people stay](https://us.posthog.com/project/836393/dashboard/2543107) |
| Do visitors install it? | [OMA 11 · Website and docs](https://us.posthog.com/project/836393/dashboard/2543111) |

**OMA 99 · Our own tests** holds our test installations, which the others leave out. "Your starter dashboard" came with PostHog.

### What to look at first on each

| Dashboard | Look at | Worry when |
| --- | --- | --- |
| 01 | How far real installations get: how many reached each stage | One stage loses far more than the others |
| 02 | From onboarding to a running campaign | One step has most of the drop |
| 03 | Pages most people use; Buttons people press; Pages with angry clicks (several quick clicks in one place) | A page has many angry clicks: something there doesn't react |
| 04 | Plays people start, beside Plays people pause | A play is paused about as often as it is started |
| 05 | What owners do with drafts, then Why drafts are skipped | Skipped gets close to approved, or more than 2 posts a day fail or are held (an alert is set for it) |
| 06 | How tasks end, per day, then Which agents fail | One role has most of the failures |
| 07 | AI cost per installation, 90 days: `median_usd` is a typical one | `highest_usd` is close to `total_usd`: one installation is nearly all of it, so the total says little |
| 08 | Tools people connect, beside Tools that fail to connect | A tool fails more often than it connects |
| 09 | Errors per day, by issue | A line stays up for days. One tall peak is often one installation |
| 10 | Installations still running, week by week: each row started its first campaign that week, and Week 1 is how many still ran OMA a week later | The Week 1 column falls from row to row |
| 11 | Landing page to copied install command | Visitors grow and copies don't |

Some charts stay empty until installations update to the release that sends their event. Their description says so.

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
- **A 0 in a funnel can mean "not counted", not "nobody".** In a funnel, everything after an
  event that older versions didn't send is 0 too. `owner_registered` is one: accounts made with `oma register` weren't counted before.
- **Small numbers jump.** With 4 installations, one is 25%. Look at who they are instead of the percentage.
- **First starts include our own early tests** from 22 December 2026, before they were marked.
- **One person can be several humans, or one human several persons:** a team shares an installation, and someone who reinstalls is new.
- **The website and the installation aren't joined.** A visitor and the installation they made later are two persons.
- **Clicks and page views are missing for a browser with Do Not Track on.** Results still arrive: the server sends those.
- **Reworded buttons split.** After "Start" becomes "Launch", `control` has both words.
- **Cost is an estimate,** and a subscription counts as 0.

## Every week, in ten minutes

1. **01 → How far real installations get:** which stage loses the most? That is the week's problem to solve.
2. **Follow one installation** that stopped there. What was the last thing it did?
3. **05 → What owners do with drafts,** then the reasons for skipping.
4. **10 → Week 1:** is the newest full row better than the one above?
5. **09, then Error tracking:** anything new that more than one installation has?
