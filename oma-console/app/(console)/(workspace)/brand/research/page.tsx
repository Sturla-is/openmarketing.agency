/**
 * Brand · Research: what OMA read about the brand. Its documents down the left with the open one beside them, then
 * its repositories, competitors and what its website shows. `?document=` opens a document.
 */

import { Suspense } from "react";

import { BrandResearch } from "@/components/brand/brand-sources";
import { brandColors, brandFonts } from "@/lib/brand/brand-look";
import { loadBrandDocument } from "@/lib/server/agent/agent-workspace";
import { readDocumentLayout } from "@/lib/server/documents/document-layout";
import { BrandFrame, BrandMissing, loadBrandPage } from "../brand-page";
import { ColorSwatches, FontSamples } from "../brand-look";
import "@/components/documents/workspace-record-detail.css";
import "@/components/documents/workspace-document.css";
import "@openuidev/react-ui/components.css";
import "@/components/documents/designed-document.css";
import "@/components/documents/document-reader.css";
import "@/components/documents/workspace-record-view.css";
import { BrandSkeleton } from "../brand-skeleton";
import "../brand.css";

export const metadata = { title: "Brand research" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default function BrandResearchPage(props: Props) {
  return <Suspense fallback={<BrandSkeleton tab="research" label="Loading the brand’s research…" />}><Research {...props} /></Suspense>;
}

async function Research({ searchParams }: Props) {
  const [query, { user, brand, campaigns, error }] = await Promise.all([searchParams, loadBrandPage()]);
  if (!brand) return <BrandMissing error={error} />;
  // The reader opens the first document, so reading never starts with an extra click.
  const documentId = typeof query.document === "string" ? query.document : brand.documents?.[0]?.id;
  const selected = documentId !== undefined ? await loadBrandDocument(brand.id, documentId) : undefined;
  const content = selected?.document?.content;
  const colors = brandColors(brand.palette);
  const fonts = brandFonts(brand);
  return (
    <BrandFrame tab="research" brand={brand} campaigns={campaigns}>
      <div className="bp-research">
        <BrandResearch brand={brand} path="/brand/research" selected={selected}
          layout={content?.trim() ? readDocumentLayout(user.id, content) : undefined}
          samples={(colors.length > 0 || fonts.length > 0) && (
            <div className="bp-samples">
              {colors.length > 0 && <ColorSwatches colors={colors} />}
              {fonts.length > 0 && <FontSamples fonts={fonts} text={brand.name} />}
            </div>
          )} />
      </div>
    </BrandFrame>
  );
}
