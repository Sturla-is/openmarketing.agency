/**
 * One colour per campaign, everywhere it appears (its card's band, its page, its progress bar), so campaigns can be
 * told apart without reading. No two campaigns of a workspace share one: a known kind takes its own colour first (SEO
 * green, AEO sky, Social yellow, ABM peach, and the onboarding plan's others), any other campaign one from its id, and a
 * campaign whose colour another one has gets the next that is free. The server keeps what each was given
 * (`lib/server/campaigns/campaign-tones.ts`), so it never changes with the list.
 */

import { campaignWord, campaignWordTone } from "@/app/onboarding/campaign-look";
import type { HarborTone } from "@/components/design-system";

type Campaign = { id: string; name: string; description?: string };

/** Every colour a campaign can have, in the order they are given out: first those no kind of campaign has as its own. */
export const campaignPalette: readonly HarborTone[] = [
  "blue", "orchid", "lime", "slate", "lilac", "beige", "pink", "coral", "peach", "mint", "sky", "lemon",
];

/** For a kind the console doesn't know: the colours besides SEO's, AEO's, Social's and ABM's, so it never reads as one. */
const spare: HarborTone[] = ["lilac", "coral", "pink", "beige"];

/** Colours too close to tell apart in a small dot: a campaign gets one only when nothing else is free. */
const alike: Partial<Record<HarborTone, HarborTone[]>> = { peach: ["coral"], coral: ["peach", "pink"], pink: ["coral"] };

const kindTone = ({ name, description }: Campaign) => campaignWordTone(campaignWord(name, description));
const idTone = ({ id }: Campaign) => spare[hash(id) % spare.length];

/** A campaign's colour: the one it was given, or its kind's or its id's where the workspace's other campaigns aren't known. */
export function campaignTone(campaign: Campaign & { tone?: HarborTone }): HarborTone {
  return campaign.tone ?? kindTone(campaign) ?? idTone(campaign);
}

/** A colour for each campaign of a workspace, by its id. `kept` holds the ones given before, which stay. */
export function campaignTones(campaigns: Campaign[], kept: ReadonlyMap<string, HarborTone> = new Map()): Map<string, HarborTone> {
  const tones = new Map<string, HarborTone>();
  const taken = new Set<HarborTone>();
  const free = (tone: HarborTone) => !taken.has(tone);
  const clear = (tone: HarborTone) => free(tone) && !alike[tone]?.some((other) => taken.has(other));
  /** Gives the campaigns without a colour yet the one `choose` names, where it may be had. */
  const give = (choose: (campaign: Campaign) => HarborTone | undefined, may = clear) => {
    for (const campaign of campaigns) {
      const tone = tones.has(campaign.id) ? undefined : choose(campaign);
      if (!tone || !may(tone)) continue;
      tones.set(campaign.id, tone);
      taken.add(tone);
    }
  };
  give(({ id }) => kept.get(id), free);
  give(kindTone);
  give(idTone);
  give(() => campaignPalette.find(clear));
  give(() => campaignPalette.find(free), free);
  // More campaigns than colours: only then do two share one.
  campaigns.forEach(({ id }, index) => { if (!tones.has(id)) tones.set(id, kept.get(id) ?? campaignPalette[index % campaignPalette.length]); });
  return tones;
}

/** FNV-1a over the id: the same campaign always lands on the same colour. */
function hash(text: string) {
  let value = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 0x01000193) >>> 0;
  }
  return value;
}
