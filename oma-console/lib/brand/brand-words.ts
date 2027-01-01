/** The Brand pages' small wordings: which campaigns follow the brand, and what its saved files and documents are called. */

/** Which campaigns follow the brand, as the end of a sentence: "your campaign", "all 7 campaigns". */
export function followingCampaigns(count: number) {
  return count === 1 ? "your campaign" : `all ${count} campaigns`;
}

/** Initials that read as a slip when only their first letter is a capital: "Faq", "Dm sans". */
const initials = /\b(?:faq|cta|dm|og)\b/gi;

/** A name agents save something under, as words: "accent-soft" reads "Accent soft", "faq-desktop" "FAQ desktop". */
export function assetLabel(name: string) {
  const words = name.replaceAll(/[_-]/g, " ").replace(initials, (word) => word.toUpperCase());
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A saved file by its own label, else by its file's name: "screens/about-desktop.png" reads "About desktop". */
export function assetName({ label, file }: { label: string; file: string }) {
  return assetLabel(label || (file.split("/").at(-1) ?? file).replace(/\.[a-z0-9]{1,8}$/i, ""));
}

/** A research document by its title. The workspace's own name for the summary of the brand's help pages says little. */
export function documentName(title: string) {
  return title === "Internal documentation" ? "All help pages" : assetLabel(title);
}
