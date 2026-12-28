# Email: channel rules

Checked 2026-11-23. Covers newsletters, lifecycle email (welcome, abandoned cart, win-back) and one-to-one outreach.

## Who sends
The publisher uses the authorized sending service or mailbox. Submit new outbound sends through OMA: nothing is sent, answered or forwarded before the owner approved that email, and OMA refuses the mailbox's send tools on any other card. Preparing a draft or editing an existing authorized sequence without sending or activating it does not need publication approval.

Newsletters also follow `channels/newsletter.md`.

## One message to one person
A correction to a directory, a pitch to a host, a question to a site: each goes out in the brand's name to someone who reads it. Save each one as its own publication, so the owner sees who gets it and every word of it:

```json
{"platform": "email", "kind": "post", "scheduled_at": "<now>",
 "account": {"id": "hello@plumcart.example", "name": "Plumcart"},
 "target": {"id": "support@toolhub.example", "author_name": "Toolhub"},
 "content": {"title": "Correction to the Plumcart page on Toolhub",
             "text": "Hi,\n\nThe Plumcart page on Toolhub says there is no free plan. There is one: https://plumcart.example/pricing\n\nCould you change the price line to \"Free, paid plans from $9\"?\n\nThank you,\nthe Plumcart team"},
 "rationale": "Toolhub shows an old price, and its page has no edit button."}
```

- `target.id` is the one address that gets it, `content.title` the subject, `content.text` the whole message. One person per publication: never a list, a copy or a blind copy.
- Through a contact form, `target.id` is the site's domain and `target.url` the form's page.
- After the owner's yes, OMA opens a card that sends exactly this message to exactly this address. An answer to their reply is a new message.
- A message is never sent to find something out that a page, a search or the brand record can tell.

## Consent
- Marketing email goes only to people who agreed to receive it, or where the law allows email without prior consent, such as an existing customer and similar products in the UK and EU, with an easy opt-out in every message. Follow the strictest rule that applies to the recipient.
- Use the consent status recorded in the store or list. Never email people who unsubscribed or never opted in, and never buy or scrape lists.
- One-to-one outreach, such as podcast or press pitches, goes to a real person whose role makes the email relevant, written for them, with a way to say no.

## Every commercial email
- Honest sender name and subject line that matches the content.
- The sender's identity and a valid postal address in the footer.
- A working unsubscribe link and one-click unsubscribe headers for bulk mail. Honor opt-outs promptly; US law allows at most 10 business days, and Gmail expects bulk senders to act within 2 days.
- Authenticated sending domain (SPF, DKIM, DMARC).

## Limits
- Keep the spam complaint rate below 0.1%, and never let it reach 0.3%.
- At most 2 marketing sends a week to the same list.
- Abandoned cart: at most 3 emails per cart, and stop as soon as the order is placed.

## Sources to re-check
- FTC CAN-SPAM compliance guide: https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business
- Gmail email sender guidelines: https://support.google.com/a/answer/81126
- ICO, electronic mail marketing (UK PECR): https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/guide-to-pecr/electronic-and-telephone-marketing/electronic-mail-marketing/
