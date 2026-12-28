/** Which campaigns follow the brand, as the end of a sentence: "your campaign", "all 7 campaigns". */
export function followingCampaigns(count: number) {
  return count === 1 ? "your campaign" : `all ${count} campaigns`;
}
