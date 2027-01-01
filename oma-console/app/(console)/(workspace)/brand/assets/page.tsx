/** Brand · Assets: the brand's colours, logos, images and fonts, the files the owner gave, and the way to add more. */

import { Suspense } from "react";

import { brandAssetCards, forDark } from "@/components/brand/brand-assets";
import { brandColors } from "@/lib/brand/brand-look";
import { assetName } from "@/lib/brand/brand-words";
import { BrandSkeleton } from "../brand-skeleton";
import { fileSize, maxAttachmentBytes } from "@/lib/chat/chat-attachments";
import { listUploads } from "@/lib/server/agent/uploads";
import { BrandFrame, BrandMissing, loadBrandPage } from "../brand-page";
import { BrandAssetGrid, type BrandAssetItem } from "./asset-grid";
import "../brand.css";

export const metadata = { title: "Brand assets" };

/** Each saved category, the filter it shows under, the word on its card, and how its preview fills the card. */
const categories = [
  ["logos", "logos", "Logo", undefined], ["icons", "logos", "Icon", undefined],
  ["images", "images", "Image", "cover"], ["illustrations", "images", "Illustration", undefined],
  ["backgrounds", "images", "Background", "cover"], ["screenshots", "images", "Screenshot", "top"], ["fonts", "fonts", "Font", undefined],
] as const;
const imageTypes = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** "logo.svg" reads "SVG". */
function fileType(name: string) {
  return /\.([a-z0-9]{1,8})$/i.exec(name)?.[1].toUpperCase() ?? "File";
}

export default function BrandAssetsPage() {
  return <Suspense fallback={<BrandSkeleton tab="assets" label="Loading the brand’s assets…" />}><Assets /></Suspense>;
}

async function Assets() {
  const { brand, campaigns, error } = await loadBrandPage();
  if (!brand) return <BrandMissing error={error} />;
  // An agent built before onboarding files has no such list: the page shows what there is.
  const [uploads] = await Promise.allSettled([listUploads()]);
  const colors = brandColors(brand.palette);
  const items: BrandAssetItem[] = [];
  if (colors.length) items.push({
    key: "palette", show: "colours", badge: "Colours", name: "Brand colours",
    meta: colors.length === 1 ? "1 colour" : `${colors.length} colours`, colors,
  });
  for (const [category, show, badge, fit] of categories) {
    for (const card of brandAssetCards(brand, category)) {
      const type = fileType(card.file);
      items.push({
        key: category + card.key, show, badge, name: assetName(card), meta: type, kind: card.kind,
        // A file of icons draws nothing by itself: its preview shows the icons in it.
        url: card.url && type === "SVG" ? card.url + "?preview=1" : card.url,
        download: card.download, fit, dark: show === "logos" && forDark.test(card.label || card.file) || undefined,
      });
    }
  }
  for (const file of uploads.status === "fulfilled" ? uploads.value : []) {
    // A file over 8 MB is too large for one reply from the agent: it shows by name and size, without a preview.
    const url = file.size <= maxAttachmentBytes ? "/api/uploads/" + file.id : undefined;
    items.push({
      key: "upload" + file.id, show: "files", badge: "Your file", name: file.name,
      meta: `${fileType(file.name)} · ${fileSize(file.size)}`, url, kind: url && imageTypes.has(file.type) ? "image" : undefined,
      download: url && url + "?download=1",
    });
  }

  return (
    <BrandFrame tab="assets" brand={brand} campaigns={campaigns}>
      <BrandAssetGrid items={items} />
    </BrandFrame>
  );
}
