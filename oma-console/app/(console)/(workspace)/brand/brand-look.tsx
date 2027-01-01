/** How the brand looks, drawn: its colours as swatches with their names and values, and its fonts as samples of themselves. */

import type { BrandColor } from "@/lib/brand/brand-look";
import { FontSpecimen } from "./brand-hero";

export function ColorSwatches({ colors }: { colors: BrandColor[] }) {
  return (
    <ul className="bp-swatches">
      {colors.map(({ key, name, hex }) => (
        <li key={key}><i style={{ background: hex }} aria-hidden="true" /><b>{name}</b><small>{hex}</small></li>
      ))}
    </ul>
  );
}

/** Each font shows `text` set in it, with the font's name under it. */
export function FontSamples({ fonts, text }: { fonts: { name: string; url: string }[]; text: string }) {
  return (
    <ul className="bp-fonts">
      {fonts.map(({ name, url }) => <li key={name}><FontSpecimen url={url} text={text} /><b>{name}</b></li>)}
    </ul>
  );
}
