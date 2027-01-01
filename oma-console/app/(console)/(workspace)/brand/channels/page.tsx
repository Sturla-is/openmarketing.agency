/**
 * Brand · Links: the brand's website and its pages elsewhere, the ones OMA couldn't confirm or find (with a way to add
 * their address), and the launch and selling sites it looked at. "Add address" hands the page to the chat beside this
 * one, where the owner pastes the address.
 */

import { Suspense } from "react";
import { ArrowRight, ArrowUpRight, Globe } from "lucide-react";

import { ChannelMark } from "@/components/design-system";
import { BrandSkeleton } from "../brand-skeleton";
import { brandWebsite } from "@/lib/brand/brand-profile";
import { missingWords, sortPages, waitingWords, type BrandPage } from "@/lib/brand/missing-pages";
import { platformName } from "@/lib/onboarding/onboarding-findings";
import { BrandFrame, BrandMissing, CardHead, loadBrandPage } from "../brand-page";
import { AskToAdd } from "../brand-scope";
import "../brand.css";

export const metadata = { title: "Brand links" };

export default function BrandLinksPage() {
  return <Suspense fallback={<BrandSkeleton tab="channels" label="Loading the brand’s links…" />}><Links /></Suspense>;
}

function publicUrl(value: string) {
  const url = URL.parse(value);
  return url && (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url : undefined;
}

const hostOf = (url: URL) => url.hostname.replace(/^www\./, "") + url.pathname.replace(/\/+$/, "");

/** A page's mark in its warm tile. */
function Mark({ name, size }: { name: string; size: number }) {
  return <span className="bp-ch-mark" data-size={size} aria-hidden="true"><ChannelMark name={name} size={20} /></span>;
}

function Verified({ items }: { items: BrandPage[] }) {
  return items.map(({ label, url }) => {
    const address = publicUrl(url);
    return (
      <section key={label + url} className="bp-card bp-site" aria-label={platformName(label)}>
        <Mark name={label} size={44} />
        <div><b>{platformName(label)}</b>{address && <small>{hostOf(address)}</small>}</div>
        <span className="bp-tag" data-tone="good">Verified</span>
        {address && <a className="bp-soft" href={address.href} target="_blank" rel="noreferrer">Open<ArrowUpRight size={13} strokeWidth={2.4} aria-hidden="true" /></a>}
      </section>
    );
  });
}

/** Pages with an address nobody confirmed: only the owner can say whether they are the brand's. */
function Unconfirmed({ items }: { items: BrandPage[] }) {
  if (!items.length) return null;
  const [title, sub] = items.length === 1
    ? ["Is this yours?", "We found an address but couldn’t confirm it. Add the right one and OMA can use it."]
    : ["Are these yours?", "We found these addresses but couldn’t confirm them. Add the right ones and OMA can use them."];
  return (
    <section className="bp-card" aria-labelledby="bp-check">
      <CardHead id="bp-check" title={title} sub={sub} />
      <ul className="bp-check">
        {items.map(({ label, url }) => {
          const address = publicUrl(url);
          return (
            <li key={label + url}>
              <div className="bp-check-top">
                <Mark name={label} size={36} />
                <span><b>{platformName(label)}</b>{address && <small>{hostOf(address)}</small>}</span>
              </div>
              <div className="bp-check-foot">
                <span className="bp-tag" data-tone="warn">Not confirmed</span>
                <AskToAdd channel={platformName(label)} className="bp-soft">Add address</AskToAdd>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function AddGrid({ id, title, sub, items, total }: { id: string; title: string; sub: string; items: BrandPage[]; total?: number }) {
  if (!items.length) return null;
  return (
    <section className="bp-card" aria-labelledby={id}>
      <CardHead id={id} title={title} sub={sub}>{total && <span className="bp-tag">{items.length} of {total}</span>}</CardHead>
      <ul className="bp-add">
        {items.map(({ label }, index) => (
          <li key={label + index}>
            <Mark name={label} size={32} />
            <span>{platformName(label)}</span>
            <AskToAdd channel={platformName(label)} className="bp-go">Add address<ArrowRight size={14} strokeWidth={2} aria-hidden="true" /></AskToAdd>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What the owner can do about pages without an address. */
const nextStep = (pages: BrandPage[]) => pages.length === 1
  ? "Have one? Add its address. If not, there’s nothing to do." : "Have one of these? Add its address. If not, there’s nothing to do.";

async function Links() {
  const { brand, campaigns, error } = await loadBrandPage();
  if (!brand) return <BrandMissing error={error} />;
  const launches = brand.launches ?? [];
  const site = brandWebsite(brand);
  const { verified, unconfirmed, missing, waiting } = sortPages(brand.channels ?? []);
  const listings = sortPages(launches);
  const unlisted = [...listings.missing, ...listings.waiting];
  // The website heads the page; a list of verified pages that already names it doesn't repeat it.
  const listsSite = site && verified.some(({ url }) => publicUrl(url)?.hostname.replace(/^www\./, "") === site.host);
  return (
    <BrandFrame tab="channels" brand={brand} campaigns={campaigns}>
      {site && !listsSite && (
        <section className="bp-card bp-site" aria-label="Website">
          <span className="bp-ch-mark" data-size={44} aria-hidden="true"><Globe size={20} strokeWidth={1.8} /></span>
          <div><b>Website</b><small>{site.host}</small></div>
          <a className="bp-soft" href={site.href} target="_blank" rel="noreferrer">Open<ArrowUpRight size={13} strokeWidth={2.4} aria-hidden="true" /></a>
        </section>
      )}
      <Verified items={verified} />
      <Unconfirmed items={[...unconfirmed, ...listings.unconfirmed]} />
      <AddGrid id="bp-missing" title={missingWords(missing)} sub={nextStep(missing)} items={missing} />
      <AddGrid id="bp-waiting" title={waitingWords(waiting)} sub={nextStep(waiting)} items={waiting} />
      <AddGrid id="bp-launch" title="Launch and selling sites" items={unlisted} total={launches.length}
        sub={listings.waiting.length ? "We haven’t looked for listings here yet." : "We looked for listings here and found none."} />
      <Verified items={listings.verified} />
      {!brand.channels?.length && !launches.length && !site && <p className="bp-empty">No links saved yet.</p>}
    </BrandFrame>
  );
}
