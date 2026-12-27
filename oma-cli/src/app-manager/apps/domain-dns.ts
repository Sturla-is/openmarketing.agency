/**
 * Where a domain's DNS record leads right now. The question goes to the domain's own name servers: the host's resolver
 * remembers for up to hours that a name didn't exist, and would keep saying so after its owner added the record. The
 * host's resolver finds those servers, and answers itself only when they can't be reached.
 */
import { lookup, Resolver } from 'node:dns/promises';

export type DomainDns = {
  /** The name a CNAME record leads to. */
  cname?: string;
  addresses: string[];
  /** The name is a domain of its own (`example.com`), where DNS allows no CNAME record. */
  bare: boolean;
};
/** Undefined when nobody answered, which says nothing about the record. */
export type ReadDns = (hostname: string) => Promise<DomainDns | undefined>;
/** The part of a DNS resolver this needs, so tests can stand in for it. */
export type Lookups = Pick<Resolver, 'resolveCname' | 'resolve4' | 'resolve6' | 'resolveNs'>;

const MAX_SERVERS = 3;
/** Endings such as `co.uk`, under which `customer.co.uk` is a domain of its own. */
const SHARED_ENDING = /^(?:ac|co|com|edu|gob|gov|net|or|org)\.[a-z]{2}$/;
const name = (value: string) => value.replace(/\.$/, '').toLowerCase();

function resolver(servers?: string[]): Lookups {
  const made = new Resolver({ timeout: 2_000, tries: 2 });
  if (servers) made.setServers(servers);
  return made;
}

/** The records of one kind; none when the name or this kind of record isn't there. Throws when nobody could say. */
async function records(ask: () => Promise<string[]>): Promise<string[]> {
  try { return await ask(); }
  catch (error) {
    if (['ENODATA', 'ENOTFOUND'].includes(String((error as NodeJS.ErrnoException).code))) return [];
    throw error;
  }
}

export const looksBare = (hostname: string) => {
  const labels = hostname.split('.');
  return labels.length === 2 || labels.length === 3 && SHARED_ENDING.test(labels.slice(1).join('.'));
};

export function dnsReader(make: (servers?: string[]) => Lookups = resolver,
  system: (hostname: string) => Promise<string[]> = async hostname => (await lookup(hostname, { all: true })).map(({ address }) => address)): ReadDns {
  const host = make();

  async function serversOf(zone: string): Promise<Lookups | undefined> {
    const names = await records(() => host.resolveNs(zone));
    const found = await Promise.all(names.slice(0, MAX_SERVERS).map(server => records(() => host.resolve4(server)).catch(() => [])));
    const addresses = found.flatMap(list => list.slice(0, 1));
    return addresses.length ? make(addresses) : undefined;
  }

  return async hostname => {
    const labels = hostname.split('.');
    let own: Lookups | undefined, bare = false;
    try {
      // The host's resolver is never asked about the name itself unless it surely exists: it would remember a "no".
      for (let count = 2; count <= labels.length; count++) {
        if (count === labels.length && !looksBare(hostname)) break;
        const servers = await serversOf(labels.slice(-count).join('.'));
        if (servers) { own = servers; bare = count === labels.length; }
      }
      if (own) {
        const [cname] = await records(() => own!.resolveCname(hostname));
        // The target usually lives elsewhere, and exists.
        const from = cname ? host : own, at = cname ? name(cname) : hostname;
        const [four, six] = await Promise.all([records(() => from.resolve4(at)), records(() => from.resolve6(at)).catch(() => [])]);
        return { ...(cname ? { cname: name(cname) } : {}), addresses: [...four, ...six], bare };
      }
    } catch { /* Its servers don't answer us directly; the host's resolver may still know. */ }
    try { return { addresses: await system(hostname), bare: bare || looksBare(hostname) }; }
    catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOTFOUND' ? { addresses: [], bare: bare || looksBare(hostname) } : undefined;
    }
  };
}
