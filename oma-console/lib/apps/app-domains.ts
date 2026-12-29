/**
 * An app's web addresses in words: how far each domain is, what its owner can do about it, and the DNS record to add.
 * The host does the looking (oma-cli's domain-status.ts); self-hosted installations and ones with a hosting
 * controller answer in the same shape, so the Domains dialog reads the same for both.
 */

import type { AppDomainsStatus, AppDomainStatus, DomainRecord } from "./apps";

export type DomainTone = "good" | "busy" | "plain" | "warn";
/** What helps under the sentence: the DNS record, the settings of a Cloudflare tunnel, or a command for the server. */
export type DomainHelp = { kind: "records"; records: DomainRecord[] } | { kind: "tunnel"; service: string } | { kind: "command"; command: string };
export type DomainView = { tone: DomainTone; label: string; note: string; help?: DomainHelp };

/** Endings such as `co.uk`, under which `customer.co.uk` is a domain of its own. */
const SHARED_ENDING = /^(?:ac|co|com|edu|gob|gov|net|or|org)\.[a-z]{2}$/;
const HOSTNAME = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** What someone typed or pasted (`https://Blog.Example.com/`) as a hostname; null when it isn't one. */
export function cleanDomain(value: string): string | null {
  const text = value.trim().replace(/^https?:\/\//i, "").replace(/[/?#].*$/, "").replace(/\.$/, "");
  if (!text || /[\s:@*]/.test(text)) return null;
  const host = URL.parse(`http://${text}`)?.hostname ?? "";
  return HOSTNAME.test(host) && !/^[\d.]+$/.test(host) ? host : null;
}

/** The name in front of the owner's domain: `blog` of `blog.example.com`, nothing for `example.com` itself. */
export function recordName(host: string): { short?: string; domain: string } {
  const labels = host.split(".");
  const own = labels.length > 2 && SHARED_ENDING.test(labels.slice(-2).join(".")) ? 3 : 2;
  return { ...(labels.length > own ? { short: labels.slice(0, -own).join(".") } : {}), domain: labels.slice(-own).join(".") };
}

/** Something may still change by itself, so the page keeps looking. */
export const domainsMoving = (status?: AppDomainsStatus) =>
  status?.domains.some(({ state, paused, problem }) => !["live", "private"].includes(state) && !paused && problem !== "not_connected") ?? false;

type Around = Pick<AppDomainsStatus, "mode" | "server" | "service"> & { app: string };

function help({ host, records }: AppDomainStatus, { mode, service }: Around): DomainHelp | undefined {
  if (records?.length) return { kind: "records", records };
  if (mode === "tunnel" && service) return { kind: "tunnel", service };
  if (mode === "oma-tunnel") return { kind: "command", command: `sudo oma hosting sync --publish ${host} --apply` };
  if (mode === "controller") return { kind: "command", command: "oma console provision" };
}

export function domainView(domain: AppDomainStatus, around: Around): DomainView {
  const { mode, app, server } = around;
  const cloud = mode === "cloud";
  const missing = help(domain, around);
  const view = (tone: DomainTone, label: string, note: string, withHelp = false): DomainView => ({ tone, label, note, ...(withHelp && missing ? { help: missing } : {}) });

  if (domain.state === "live") {
    return view("good", "Live", domain.given ? `The address OMA gave ${app}.`
      : domain.confirmed ? "You checked that this opens. OMA can’t see it from your server." : mode === "public-http" ? `Opens ${app}, without encryption.` : `Opens ${app}.`);
  }
  if (domain.state === "private") {
    return view("plain", "Saved", mode === "local" ? "Starts working once OMA is open to the web." : "Works only on your server and its own network.");
  }
  if (domain.state === "removing") return view("busy", "Being removed", `This takes a minute. ${app} keeps its other addresses.`);
  if (domain.paused) return view("warn", "Not found", "OMA looked for this record for a week and stopped. Add it, then press Check now.", true);

  switch (domain.problem) {
    case "record_elsewhere":
      return view("warn", "Change the record", `This domain leads to ${domain.found ?? "another place"} now. Change its record to this one:`, true);
    case "record_hidden":
      return view("warn", "Change the record", "Remove this domain’s other records and add this one. In Cloudflare, set it to “DNS only”.", true);
    case "bare_domain":
      return view("warn", "Can’t be used", `Put a name in front of it. Remove this one, then add www.${domain.host} instead.`);
    case "moving":
      return view("busy", "Setting up", "Your record is right. The domain is moving here from another workspace, which takes a few minutes.");
    case "certificate":
      if (mode === "external") return view("warn", "Almost there", "Your own web server answers, but its certificate doesn’t cover this domain. Add one for it there.");
      return view("warn", "Taking longer", cloud ? "Your record is right, but the secure connection takes longer than usual. OMA keeps trying."
        : "Your record is right, but OMA can’t get a certificate for this domain yet. Check that ports 80 and 443 of your server are open. OMA keeps trying.");
    case "caa":
      return view("warn", "Not allowed yet", "This domain only allows certain certificate companies, in its CAA records. Allow letsencrypt.org, pki.goog and ssl.com there, or remove those records.");
    case "app_missing":
      return view("warn", "Not working", `${app} isn’t installed any more. Install it again to use this domain.`);
    case "app_stopped":
      return view("warn", "Waiting", `${app} is stopped. Start it, and OMA finishes this domain by itself.`);
    case "name_in_use":
      return view("warn", "Already used", "Another app here uses this domain. Remove it there first.");
    case "machine":
    case "service":
      return view("warn", domain.state === "broken" ? "Not working" : "Held up", "Something went wrong on our side. OMA tries again by itself.");
    case "not_reached": {
      const port = URL.parse(domain.url ?? "")?.port;
      return view("warn", "No answer", mode === "external" ? "The record is right, but nothing answered there. Check that your own web server is running and open to visitors."
        : `The record is right, but your server didn’t answer. Check that its firewall lets in ${port ? `port ${port}` : mode === "public-http" ? "port 80" : "ports 80 and 443"}.`);
    }
    case "not_passed_on":
      if (mode === "external") return view("warn", "Almost there", `Your own web server answers, but doesn’t pass this domain on to OMA. Set it up there the same way as ${server ?? "the Console"}.`);
      if (mode === "tunnel") return view("warn", "Almost there", "Cloudflare answers, but doesn’t send this domain to OMA yet. Check these settings in your tunnel:", true);
      return missing ? view("warn", "Almost there", "Run this on your server to publish it:", true)
        : view("busy", "Almost there", `Your server answers, but doesn’t show ${app} here yet. This can take a minute.`);
    case "not_published":
      return view("plain", "One step left", "Run this on your server to publish it:", true);
    case "not_connected":
      return view("warn", "Not connected", "Your hosting doesn’t know this domain, so it leads nowhere. You can remove it.");
    case "unknown":
      return view("plain", "Not checked", "OMA couldn’t look this domain up just now. It tries again by itself.", true);
  }
  if (domain.state === "connecting") {
    return view("busy", "Setting up", domain.given ? "OMA is setting this address up. It takes about a minute."
      : "Your record is right. OMA is making the connection secure, which takes a few minutes.");
  }
  if (domain.state === "broken") {
    return view("warn", "Not working", domain.problem === "record_missing" ? "This domain’s record is gone. Add it again and the domain comes back:" : "OMA is checking this domain again.", true);
  }
  const next = mode === "tunnel" ? "Add the domain to your tunnel in Cloudflare:"
    : missing?.kind === "command" ? "Run this on your server to publish it:"
    : missing ? "Add this record where you manage the domain, such as GoDaddy, Namecheap or Cloudflare:" : "Add an A record for this domain that leads to your server’s IP address.";
  return view("plain", "One step left", next, true);
}
