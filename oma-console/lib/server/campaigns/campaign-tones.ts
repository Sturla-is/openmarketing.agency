/**
 * Gives every campaign of the workspace a colour of its own and keeps it, so one that is added or removed later never
 * changes another's. A side table, created when first used, like `user_marks`.
 */

import type { DatabaseSync } from "node:sqlite";

import type { HarborTone } from "@/components/design-system";
import { campaignPalette, campaignTones } from "@/lib/campaigns/campaign-tone";
import { getDb, writeTransaction } from "@/lib/db";
import type { AgentWorkspace, SavedCampaign } from "@/lib/server/agent/agent-workspace";

/** The workspace with each campaign's colour on it. */
export type TonedWorkspace = Omit<AgentWorkspace, "campaigns"> & { campaigns: (SavedCampaign & { tone: HarborTone })[] };

let opened: DatabaseSync | undefined;

function db() {
  const database = getDb();
  if (opened !== database) {
    database.exec(`
      CREATE TABLE IF NOT EXISTS campaign_tones (
        campaign_id TEXT PRIMARY KEY NOT NULL,
        tone TEXT NOT NULL
      ) STRICT;
    `);
    opened = database;
  }
  return database;
}

function keptTones(database: DatabaseSync): Map<string, HarborTone> {
  const rows = database.prepare("SELECT campaign_id, tone FROM campaign_tones").all() as { campaign_id: string; tone: HarborTone }[];
  return new Map(rows.filter(({ tone }) => campaignPalette.includes(tone)).map(({ campaign_id, tone }) => [campaign_id, tone]));
}

/**
 * Each campaign's colour by its id. Takes all of the workspace's campaigns: one left out could lose its colour to another.
 * Where colours can't be read or saved, such as on a full disk, the campaigns still get some: no page fails over one.
 */
export function workspaceTones(campaigns: SavedCampaign[]): Map<string, HarborTone> {
  let kept = new Map<string, HarborTone>();
  try {
    const database = db();
    kept = keptTones(database);
    const tones = campaignTones(campaigns, kept);
    if (campaigns.every(({ id }) => tones.get(id) === kept.get(id))) return tones;
    return writeTransaction(database, () => {
      // Read again under the lock: another page may have given out colours meanwhile.
      const given = campaignTones(campaigns, keptTones(database));
      const save = database.prepare(`
        INSERT INTO campaign_tones (campaign_id, tone) VALUES (?, ?) ON CONFLICT (campaign_id) DO UPDATE SET tone = excluded.tone
      `);
      for (const [id, tone] of given) save.run(id, tone);
      return given;
    });
  } catch (error) {
    console.error("Campaign colours not saved", error instanceof Error ? error.message : "Unknown error");
    return campaignTones(campaigns, kept);
  }
}

export function withCampaignTones(records: AgentWorkspace): TonedWorkspace {
  const tones = workspaceTones(records.campaigns);
  return { ...records, campaigns: records.campaigns.map((campaign) => ({ ...campaign, tone: tones.get(campaign.id)! })) };
}
