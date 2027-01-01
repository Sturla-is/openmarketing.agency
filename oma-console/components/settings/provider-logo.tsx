/** A model provider's logo beside its name. Without one: a plug for an endpoint of the owner's own, else its first letter. */

import { Blend, Plug } from "lucide-react";

import { providerLogo } from "@/components/settings/provider-logos";

export function ProviderLogo({ id, name, own = false }: { id: string; name: string; own?: boolean }) {
  const src = providerLogo(id);
  // eslint-disable-next-line @next/next/no-img-element -- a small logo from the design system
  if (src) return <img src={src} alt="" width={18} height={18} />;
  if (own) return <Plug size={18} strokeWidth={1.75} aria-hidden="true" />;
  // Mixture of Agents is no company: it has several models work on one answer.
  if (id === "moa") return <Blend size={18} strokeWidth={1.75} aria-hidden="true" />;
  return <span className="provider-letter" aria-hidden="true">{name.trim().slice(0, 1).toUpperCase()}</span>;
}
