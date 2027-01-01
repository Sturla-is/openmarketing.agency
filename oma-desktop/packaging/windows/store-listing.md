# The listing in the Microsoft Store

What to enter in Partner Center for **OpenMarketing Agency** (product ID `9PJXQN23GF6M`), in the order of its pages. How the package is built is in
[the packaging README](../README.md).

> [!IMPORTANT]
> Don't submit it yet. Agents can't run commands on Windows, so research and campaigns don't start ([WINDOWS.md](../../WINDOWS.md)). The text below
> is true from the release that has the sandbox. The name is reserved until the end of March 2027, and is lost without a submission.

## Pricing and availability

Free, all markets, no trial.

## Properties

| Field | Value |
| --- | --- |
| Category | Business |
| Does it use, collect or send personal information? | Yes |
| Privacy policy | `https://docs.openmarketing.agency/docs/user/privacy` |
| Website | `https://github.com/useoma/openmarketing.agency` |
| Support contact | `https://github.com/useoma/openmarketing.agency/issues` |
| Memory | 8 GB at least, 16 GB recommended |

## Age ratings

The owner of the account answers these, because they are a declaration. What matters for them: OMA reaches the internet, its text comes from an AI model
that the person chooses, and it can publish to accounts that the person connects.

## Packages

`build/dist/OMA-<version>-x64.appx`. Windows 10 or 11 on the desktop, x64.

Partner Center asks why the app needs `runFullTrust`:

> OMA is a desktop app (Electron). It starts its own agent, database and local web server as processes on the person's computer, and keeps their files in
> the person's own folder. That needs full trust. It doesn't ask for administrator rights, and it installs no service or driver.

## Store listing, English (United States)

**Short description**

> An open-source marketing agency on your own computer. Give OMA your website: its AI agents research your market, plan campaigns, and write posts for you to approve.

**Description**

> Building a product and marketing it are two full-time jobs. OMA does the second one with you.
>
> Give OMA your website. Its agents study your business and your market, suggest campaigns, write the content, and bring you every decision that needs a
> person: an approval, a sign-in, a yes or no. You see each post the way it will look on its platform before it goes out.
>
> OMA runs on your own computer. Your brand, plans, drafts and passwords stay there, and you choose the AI model that does the work.
>
> What you need:
> • An API key from an AI provider, such as Anthropic, OpenAI or OpenRouter. The provider charges you for what your agents use.
> • A Composio API key, which connects OMA to your other apps.
>
> Your computer has to be on for your agents to work. OMA is open source under the Apache 2.0 license. It sends usage data only if
> you turn that on in Settings → Privacy, and never your content.

**Features**

- Researches your business, competitors and audience from your website
- Plans campaigns for social media, search, communities, email and more
- Shows each post as it will look, and waits for your approval
- A calendar of everything that is planned, waiting and published
- A chat where you can ask for anything, or change the plan
- Alerts and approvals in WhatsApp, Telegram, Discord or Slack
- Your own AI model and key, with no OMA subscription
- Open source: every play is a text that you can read and change

**Search terms:** marketing, AI agents, social media, content calendar, campaigns, SEO, open source

**Copyright:** the text of `LICENSE` in the repository: Apache License 2.0

**Screenshots:** PNG, at least 1366 × 768, one at least and four or more recommended. Take them from the installed app with a real campaign: Home,
Campaigns, an approval, the calendar, and Brand.

**Store logo:** 300 × 300 at least, and 1080 × 1080 or 2160 × 2160 looks best. The largest one in this repository has 256 × 256, so this needs the original artwork.

## Notes for certification

> At the first start OMA prepares its files for some minutes, then asks for an AI provider's API key and a Composio API key. Nothing works without them, so
> please use the test keys below. OMA has no account or sign-in of its own.
>
> [The owner of the account adds test keys here for each submission. Never keep them in this file.]
