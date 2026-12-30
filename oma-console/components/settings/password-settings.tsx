/**
 * Settings → Passwords: the accounts OMA keeps, in groups. The page itself holds no password; each row's Show and Copy
 * (password-reveal.tsx) fetch one when pressed.
 */

import Link from "next/link";
import { KeyRound } from "lucide-react";

import { lastChanged, madeByWords, type AccountKind, type SavedAccount, type SavedAccounts } from "@/lib/settings/saved-accounts";
import { Problem } from "@/components/shell/still-starting";
import { PasswordReveal } from "./password-reveal";

/** `source` is the part of OMA whose failure leaves the group unread. */
const groups: { kind: AccountKind; source: string; title: string; about: string }[] = [
  { kind: "directory", source: "accounts", title: "Online accounts", about: "The sites where OMA lists and launches your product." },
  { kind: "mailbox", source: "accounts", title: "Listing inbox", about: "The inbox where those sites send sign-up and reset emails." },
  { kind: "app", source: "apps", title: "Apps on this server",
    about: "Each password is the one from when the app was installed. If you changed it inside the app, OMA doesn’t know the new one." },
  { kind: "product", source: "product", title: "Your product’s test account", about: "What OMA signs in to your product with." },
];

function siteName(site: string) {
  return new URL(site).host.replace(/^www\./, "");
}

function AccountRow({ account }: { account: SavedAccount }) {
  const { id, name, site, identifier, madeBy, resetPending, hasPrevious, revealable, kind, changeHref } = account;
  const changed = lastChanged(account);
  return <li className="pwd-row">
    <div className="pwd-text">
      <p className="pwd-name"><strong>{name}</strong>{resetPending && <span className="hst-tag" data-tone="warn">Reset waiting</span>}</p>
      <p className="pwd-who">
        {identifier && <span>{identifier}</span>}
        {site && <a className="hst-link" href={site} target="_blank" rel="noreferrer">{siteName(site)}</a>}
      </p>
      <p className="pwd-made">{madeByWords[madeBy]}{changed && <> · <time dateTime={changed.at}>{changed.text}</time></>}</p>
    </div>
    {revealable && <PasswordReveal id={id} name={identifier ? `${name}, ${identifier}` : name} />}
    {resetPending && <p className="pwd-note">{hasPrevious
      ? "The site hasn’t confirmed this reset yet. If the new password doesn’t work, use the old one. Show gives you both."
      : "OMA is resetting this password. The one here works when the reset is done."}</p>}
    {!revealable && <p className="pwd-made pwd-wide">The password can’t be shown. {kind === "product" && (changeHref
      ? <Link className="hst-link" href={changeHref}>Change it in the campaign’s Setup</Link>
      : <>Change it in the Setup tab of a campaign for this product. <Link className="hst-link" href="/campaigns">Open Campaigns</Link></>)}</p>}
  </li>;
}

export function PasswordSettings({ saved: { accounts, unavailable, skipped, error }, desktop = false }: {
  saved: SavedAccounts;
  /** The desktop app installs no apps. */
  desktop?: boolean;
}) {
  if (error) return <div className="pwd-page"><Problem error={error}><p className="ds-warn" role="alert">{error}</p></Problem></div>;
  const shown = groups.flatMap((group) => {
    const rows = accounts.filter(({ kind }) => kind === group.kind);
    // The vault holds the online accounts and the inbox, so one line says that neither could be read.
    const problems = group.kind === "mailbox" ? [] : unavailable.filter(({ source }) => source === group.source);
    return rows.length || problems.length ? [{ ...group, rows, problems }] : [];
  });
  const others = unavailable.filter(({ source }) => !groups.some((group) => group.source === source));
  return <div className="pwd-page">
    <p className="hst-note">Every account OMA keeps a password for. A password is fetched only when you press Show or Copy.</p>
    {others.map(({ source, message }) => <p key={source} className="ds-warn" role="status">{message}</p>)}
    {skipped > 0 && <p className="ds-warn" role="status">
      {skipped === 1 ? "1 account has data OMA couldn’t read, so it isn’t listed." : `${skipped} accounts have data OMA couldn’t read, so they aren’t listed.`}
    </p>}
    {!shown.length && !others.length && !skipped && <section className="hst-card pwd-empty">
      <KeyRound size={18} aria-hidden="true" />
      <p><strong>No passwords yet</strong>{desktop
        ? "When OMA makes an account on a site or connects your listing inbox, its password shows here."
        : "When OMA makes an account on a site, connects your listing inbox or installs an app, its password shows here."}</p>
    </section>}
    {shown.map(({ kind, title, about, rows, problems }) => <section key={kind} className="hst-card" aria-labelledby={`pwd-${kind}`}>
      <div className="hst-card-top"><div><h3 id={`pwd-${kind}`}>{title}</h3><p>{about}</p></div></div>
      {problems.map(({ message }) => <p key={message} className="ds-warn" role="status">{message}</p>)}
      {rows.length > 0 && <ul className="pwd-rows">{rows.map((account) => <AccountRow key={account.id} account={account} />)}</ul>}
    </section>)}
  </div>;
}
