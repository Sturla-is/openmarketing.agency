/** Chooses a provider and model from this installation's Hermes catalog, including account sign-in. */

"use client";

import { Bot } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { catalogRowFor, type ModelCatalog, type ModelCatalogProvider, type SavedModel } from "@/lib/settings/model-catalog";
import type { ProviderAuthStarted, ProviderAuthStatus } from "@/lib/settings/provider-auth";
import { Select, type SelectGroup, type SelectOption } from "@/components/design-system";
import { Button } from "@/components/ui/button";
import { ClaudeSubscriptionGuide } from "@/components/settings/claude-subscription";
import { ProviderLogo } from "@/components/settings/provider-logo";
import { useDesktopMode } from "@/components/shell/desktop-mode";
import { Input } from "@/components/ui/input";

export type PickerField = ComponentType<{ id: string; label: string; hint?: string; wide?: boolean; children: ReactNode }>;

/** Whether the chosen provider takes an API key; unknown providers keep the key field. */
export function pickerTakesKey(catalog: ModelCatalog | undefined, value: SavedModel) {
  const row = catalog && catalogRowFor(catalog, value);
  return !row || row.auth === "api_key";
}

/** Anthropic's key field also takes a Claude Code setup-token, which Hermes sends as subscription OAuth.
 *  Only on Anthropic's own endpoint: a gateway base URL would receive the token as an API key. */
export function acceptsClaudeToken(row: ModelCatalogProvider | undefined, baseUrl = "") {
  if (row?.id !== "anthropic") return false;
  if (!baseUrl.trim()) return true;
  try {
    return new URL(baseUrl).hostname === "api.anthropic.com";
  } catch {
    return false;
  }
}

/** A Claude sign-in's key, kept only while the form still points at Anthropic's own endpoint.
 *  The agent can ask Anthropic for this account's models right after the sign-in, so a new key reloads the list. */
export function useClaudeKey(catalog: ModelCatalog | undefined, value: SavedModel, reload: (refresh?: boolean) => void) {
  const [reference, setReference] = useState("");
  const setClaudeKey = useCallback((next: string) => {
    setReference(next);
    if (next) reload(true);
  }, [reload]);
  const accepted = acceptsClaudeToken(catalog && catalogRowFor(catalog, value), value.baseUrl);
  return { claudeKey: accepted ? reference : "", setClaudeKey };
}

/** The key field's label: Anthropic names the Claude token it also accepts. */
export function keyFieldLabel(catalog: ModelCatalog | undefined, value: SavedModel, apiKeyLabel: string) {
  return acceptsClaudeToken(catalog && catalogRowFor(catalog, value), value.baseUrl) ? "API key or Claude token" : apiKeyLabel;
}

const SAVED = "__saved";
const OTHER = "__other";

export function ModelPicker({ idPrefix, catalog, failed, reload, refreshing = false, value, onChange, Field, optional = false,
  modelLabel = "Model ID", claudeKey = "", onClaudeKey }: {
  idPrefix: string;
  catalog?: ModelCatalog;
  failed?: boolean;
  /** `true` rediscovers models live instead of reading the agent's cache. */
  reload: (refresh?: boolean) => void;
  refreshing?: boolean;
  value: SavedModel;
  onChange: (next: SavedModel) => void;
  Field: PickerField;
  /** Campaign overrides may leave every field blank to inherit the default agent's model. */
  optional?: boolean;
  modelLabel?: string;
  /** The key a Claude sign-in left for the form to save. Without `onClaudeKey` the form offers the Claude guide itself. */
  claudeKey?: string;
  onClaudeKey?: (reference: string) => void;
}) {
  const desktop = useDesktopMode();
  const row = catalog ? catalogRowFor(catalog, value) : undefined;
  // Until the list is there, the fields say so and show what is saved. Without one they are free text.
  const loading = !catalog && !failed;
  const modelsLoading = loading && Boolean(value.provider) && value.provider !== "custom";
  // Every listed model shows in a list; a saved ID it lacks, or "Other", keeps free text.
  const listed = modelsLoading ? [value.modelId].filter(Boolean) : row?.models ?? [];
  const [customModel, setCustomModel] = useState(false);
  const otherModel = customModel || (Boolean(value.modelId) && !listed.includes(value.modelId));
  const selected = row?.id ?? (value.provider || value.baseUrl ? SAVED : "");
  const savedName = value.provider || "Custom endpoint";
  const required = !optional || Boolean(value.provider || value.baseUrl);
  const fromHermes = row && row.provider === "custom" && row.id !== "custom";
  // Named providers use their standard endpoint; a saved URL stays visible so saving doesn't silently drop it.
  // While the catalog loads, predict its answer so the field doesn't flash in and out on refresh.
  const showBaseUrl = Boolean(value.baseUrl) || (catalog
    ? (row ? row.provider === "custom" : selected === SAVED)
    : Boolean(failed) || value.provider === "custom");
  const baseUrlRequired = !catalog ? value.provider === "custom" : Boolean(row?.needsBaseUrl);

  function choose(id: string) {
    if (id === SAVED) return;
    setCustomModel(false);
    const next = catalog?.providers.find((item) => item.id === id);
    if (!next) return onChange({ provider: "", modelId: "", baseUrl: "" });
    const keepModel = !next.models.length || next.models.includes(value.modelId);
    onChange({ provider: next.provider, modelId: keepModel ? value.modelId : "", baseUrl: next.baseUrl });
  }

  function pickModel(model: string, searched: string) {
    setCustomModel(model === OTHER);
    // An ID searched for that the list lacks goes on into the field for it.
    if (model !== OTHER || searched.trim()) onChange({ ...value, modelId: model === OTHER ? searched.trim() : model });
  }

  return (
    <>
      <Field id={`${idPrefix}-provider`} label="Provider"
        hint={failed ? `Couldn’t load the agent’s provider list yet, still trying. Enter a ${desktop ? "" : "Hermes "}provider ID to go on without it.` : undefined}>
        {catalog || loading ? (
          <>
            <Select id={`${idPrefix}-provider`} className="ds-input" value={selected} required={!optional} onChange={choose}
              placeholder="Choose a provider" loading={loading ? "Loading providers…" : undefined} search="Search providers" searchable options={[
                ...(optional ? [{ value: "", label: "Default agent model", icon: <Bot size={18} strokeWidth={1.75} aria-hidden="true" /> }] : []),
                ...(selected === SAVED ? [{ value: SAVED, label: loading ? savedName : `${savedName} (current)`,
                  icon: <ProviderLogo id={value.provider} name={savedName} own={!value.provider || value.provider === "custom"} /> }] : []),
                ...providerOptions(catalog?.providers ?? [], desktop),
              ]} />
            <input type="hidden" name="provider" value={value.provider} />
          </>
        ) : (
          <Input id={`${idPrefix}-provider`} name="provider" value={value.provider} required={!optional}
            onChange={(event) => onChange({ ...value, provider: event.target.value })}
            aria-describedby={failed ? `${idPrefix}-provider-hint` : undefined}
            maxLength={80} placeholder={optional ? "custom" : "openrouter"} spellCheck={false} />
        )}
      </Field>
      <Field id={`${idPrefix}-model`} label={modelLabel}>
        {!failed && !optional && !selected ? (
          <>
            <Select id={`${idPrefix}-model`} className="ds-input" options={[]} placeholder="Choose a provider first" disabled />
            <input type="hidden" name="modelId" value={value.modelId} />
          </>
        ) : modelsLoading || listed.length > 0 ? (
          <>
            <Select id={`${idPrefix}-model`} className="ds-input" value={otherModel ? OTHER : value.modelId} required={required} onChange={pickModel}
              placeholder="Choose a model" loading={modelsLoading ? "Loading models…" : undefined} search="Search models" searchable options={[
                ...(required ? [] : [{ value: "", label: "Default agent model" }]),
                ...listed.map((model) => ({ value: model, label: model })),
                { value: OTHER, label: "Other model ID…", pinned: true },
              ]} />
            {otherModel ? (
              <Input id={`${idPrefix}-model-other`} name="modelId" value={value.modelId} required={required}
                className="model-other"
                aria-label="Other model ID" onChange={(event) => onChange({ ...value, modelId: event.target.value })}
                maxLength={200} placeholder={listed[0]} spellCheck={false} autoFocus={customModel} />
            ) : <input type="hidden" name="modelId" value={value.modelId} />}
          </>
        ) : (
          <Input id={`${idPrefix}-model`} name="modelId" value={value.modelId} required={required}
            onChange={(event) => onChange({ ...value, modelId: event.target.value })} maxLength={200}
            placeholder={optional ? "model-id" : "deepseek/deepseek-v4.1-flash"} spellCheck={false} />
        )}
        {row && row.provider !== "custom" && (
          <Button type="button" variant="link" size="sm" className="model-refresh" onClick={() => reload(true)}
            disabled={refreshing}>{refreshing ? "Refreshing models…" : "Refresh models"}</Button>
        )}
      </Field>
      {showBaseUrl ? (
        <Field id={`${idPrefix}-base-url`} label="Provider base URL" wide
          hint={fromHermes ? `From ${desktop ? "your own" : "the Hermes custom"} provider “${row.name}”.`
            : baseUrlRequired ? undefined : "Optional. Leave blank for the provider’s standard endpoint."}>
          <Input id={`${idPrefix}-base-url`} name="baseUrl" type="url" value={value.baseUrl} required={baseUrlRequired}
            readOnly={fromHermes} onChange={(event) => onChange({ ...value, baseUrl: event.target.value })}
            aria-describedby={fromHermes || !baseUrlRequired ? `${idPrefix}-base-url-hint` : undefined}
            placeholder="https://provider.example.com/v1" maxLength={2048} />
        </Field>
      ) : <input type="hidden" name="baseUrl" value="" />}
      {row && (row.auth === "account" || row.auth === "unsupported") && (
        <Field id={`${idPrefix}-sign-in`} label="Account" wide>
          <ProviderSignIn id={`${idPrefix}-sign-in`} row={row} onChanged={reload} />
        </Field>
      )}
      {onClaudeKey && acceptsClaudeToken(row, value.baseUrl) && (
        <Field id={`${idPrefix}-claude`} label="Claude subscription (optional)" wide>
          <ClaudeSubscriptionGuide id={`${idPrefix}-claude`} claudeKey={claudeKey} onClaudeKey={onClaudeKey} />
        </Field>
      )}
    </>
  );
}

/** The providers to choose from: the known ones, the owner's own, and an endpoint to fill in. */
export function providerOptions(providers: ModelCatalogProvider[], desktop: boolean): (SelectOption | SelectGroup)[] {
  const option = (item: ModelCatalogProvider) => ({
    value: item.id, label: item.name, note: providerNote(item), icon: <ProviderLogo id={item.id} name={item.name} own={item.provider === "custom"} />,
  });
  return [
    { label: "Providers", options: providers.filter(({ provider }) => provider !== "custom").map(option) },
    { label: desktop ? "Your own providers" : "Hermes custom providers", options: providers.filter(({ id, provider }) => provider === "custom" && id !== "custom").map(option) },
    ...providers.filter(({ id }) => id === "custom").map(option),
  ];
}

/** How a provider lets the agents in, beside its name in the list. */
function providerNote(row: ModelCatalogProvider) {
  if (row.id === "anthropic") return "API key or Claude subscription";
  if (row.auth === "account") return row.signedIn ? "Signed in" : "Account sign-in";
  return row.auth === "unsupported" ? "Sign in on the agent host" : undefined;
}

async function providerAuth<T>(body: object): Promise<T> {
  const response = await fetch("/api/agent/provider-auth", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : "Sign-in failed. Try again.");
  return data as T;
}

/** Device-code sign-in: the provider shows a code to approve; the agent stores the credential.
 *  An approval reloads the catalog live, so models only the account can see appear at once. */
export function ProviderSignIn({ id, row, onChanged }: {
  id: string; row: ModelCatalogProvider; onChanged: (refresh?: boolean) => void;
}) {
  const [session, setSession] = useState<ProviderAuthStarted>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  // Each sign-in gets a ticket; cancelling or unmounting retires it so a late poll result is ignored.
  const ticket = useRef(0);
  useEffect(() => () => { ticket.current += 1; }, []);

  async function waitForApproval(started: ProviderAuthStarted, mine: number) {
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, started.pollInterval * 1000));
      if (ticket.current !== mine) return;
      let result: ProviderAuthStatus;
      try {
        result = await providerAuth<ProviderAuthStatus>({ action: "poll", provider: row.id, sessionId: started.sessionId });
      } catch (error) {
        result = { status: "error", message: error instanceof Error ? error.message : "Sign-in failed. Try again." };
      }
      if (ticket.current !== mine) return;
      if (result.status === "pending") continue;
      setSession(undefined);
      setMessage(result.status === "approved" ? "" : result.message);
      if (result.status === "approved") onChanged(true);
      return;
    }
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try {
      await action();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Sign-in failed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const start = () => run(async () => {
    const started = await providerAuth<ProviderAuthStarted>({ action: "start", provider: row.id });
    setSession(started);
    void waitForApproval(started, ++ticket.current);
  });
  const cancel = () => run(async () => {
    ticket.current += 1;
    if (session) await providerAuth({ action: "cancel", sessionId: session.sessionId });
    setSession(undefined);
  });
  const signOut = () => run(async () => {
    await providerAuth({ action: "disconnect", provider: row.id });
    onChanged();
  });

  if (row.auth === "unsupported") {
    return <p className="model-sign-in" id={id}>{row.name} needs a sign-in Console can’t start. Choose another provider.</p>;
  }
  return (
    <div className="model-sign-in" id={id} aria-live="polite">
      {session ? (
        <>
          <p>Open <a href={session.verificationUrl} target="_blank" rel="noopener noreferrer">{row.name} sign-in</a>
            {session.userCode && <> and enter <code>{session.userCode}</code></>}. This page updates when you approve.</p>
          <Button type="button" variant="outline" onClick={cancel} disabled={busy}>Cancel</Button>
        </>
      ) : row.signedIn ? (
        <>
          <p>Signed in. Both agents and campaign overrides use this account.</p>
          {row.canSignIn && <Button type="button" variant="outline" onClick={signOut} disabled={busy}>Sign out</Button>}
        </>
      ) : (
        <>
          <p>Sign in to {row.name} with your account; no API key is needed.</p>
          <Button type="button" onClick={start} disabled={busy || !row.canSignIn}>{busy ? "Starting…" : "Sign in"}</Button>
        </>
      )}
      {message && <p className="form-error" role="alert">{message}</p>}
    </div>
  );
}
