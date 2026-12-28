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

function keptTones(database: DatabaseSync): Record<string, HarborTone> {
  const rows = database.prepare("SELECT campaign_id, tone FROM campaign_tones").all() as { campaign_id: string; tone: HarborTone }[];
  return Object.fromEntries(rows.filter(({ tone }) => campaignPalette.includes(tone)).map(({ campaign_id, tone }) => [campaign_id, tone]));
}

/** Each campaign's colour by its id. Takes all of the workspace's campaigns: one left out could lose its colour to another. */
export function workspaceTones(campaigns: SavedCampaign[]): Record<string, HarborTone> {
  const database = db();
  const kept = keptTones(database);
  const tones = campaignTones(campaigns, kept);
  if (campaigns.every(({ id }) => tones[id] === kept[id])) return tones;
  return writeTransaction(database, () => {
    // Read again under the lock: another page may have given out colours meanwhile.
    const given = campaignTones(campaigns, keptTones(database));
    const save = database.prepare(`
      INSERT INTO campaign_tones (campaign_id, tone) VALUES (?, ?) ON CONFLICT (campaign_id) DO UPDATE SET tone = excluded.tone
    `);
    for (const { id } of campaigns) save.run(id, given[id]);
    return given;
  });
}

export function withCampaignTones(records: AgentWorkspace): TonedWorkspace {
  const tones = workspaceTones(records.campaigns);
  return { ...records, campaigns: records.campaigns.map((campaign) => ({ ...campaign, tone: tones[campaign.id] })) };
}
