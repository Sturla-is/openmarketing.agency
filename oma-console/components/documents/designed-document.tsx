"use client";

/** Shows readable Markdown while the workspace agent prepares a saved OpenUI layout. Either way in a person's words: without
 * the notes agents leave each other about files, and with the brand's colours and files by what they are. */

import { Renderer } from "@openuidev/react-lang";
import { BookOpen, LoaderCircle, PanelsTopLeft, RefreshCw } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";

import { DocumentReader } from "@/components/documents/document-reader";
import { useDocumentDesign, type DesignRequest } from "@/components/documents/use-document-design";
import { inBrandWords, layoutInBrandWords, type BrandLook } from "@/lib/brand/brand-look";
import { DocumentCoverTitle, documentLibrary } from "@/lib/documents/document-library";
import type { DocumentLayout } from "@/lib/server/documents/document-layout";
import { parseWorkspaceDocument } from "@/lib/documents/workspace-document";
import { Cushion } from "@/components/design-system";
import { usePlainWords } from "@/components/shell/desktop-mode";

type DocumentProps = DesignRequest & {
  markdown: string;
  name?: string;
  empty: string;
  heading?: ReactNode;
  /** The colours and files the document may name. */
  look?: BrandLook;
};

const noLook: BrandLook = { colors: [], files: {} };

export function DesignedDocument(props: DocumentProps) {
  const { target, contentHash, markdown } = props;
  if (!markdown.trim()) {
    return <>{props.heading}<p className="doc-empty">{props.empty}</p></>;
  }
  // A navigation or source edit should never receive the preceding document's in-flight response.
  const key = [target.kind, target.id, target.documentId, contentHash ?? markdown].join("/");
  return <DocumentPage key={key} {...props} />;
}

function OpenUIPage({ source, look = noLook, onFailure }: Pick<DocumentProps, "look"> & { source: string; onFailure: () => void }) {
  const shown = useMemo(() => layoutInBrandWords(source, look), [source, look]);
  return <div className="openui-document">
    <Renderer response={shown} library={documentLibrary} isStreaming={false} publishObservability={false}
      onError={(errors) => { if (errors.some(({ severity }) => severity !== "warning")) onFailure(); }} />
  </div>;
}

function MarkdownPage({ markdown, name, look = noLook }: Pick<DocumentProps, "markdown" | "name" | "look">) {
  const document = useMemo(() => parseWorkspaceDocument(inBrandWords(markdown, look)), [markdown, look]);
  return <DocumentReader document={document} name={name} />;
}

/** Keeps the same reader mounted from the first paint through generation errors and retries. */
export function DocumentDesignFallback({ markdown, name, look, error, retry, pending }: Pick<DocumentProps, "markdown" | "name" | "look"> & {
  error: string; retry: () => void; pending: boolean;
}) {
  return <>
    {error && !pending && <div className="document-design-error">
      <div role="alert">
        <strong>Showing the saved document</strong>
        <p>{error}</p>
      </div>
      <Cushion size="xs" type="button" onClick={retry}>
        <RefreshCw size={14} aria-hidden="true" />Retry design
      </Cushion>
    </div>}
    <MarkdownPage markdown={markdown} name={name} look={look} />
  </>;
}

function DocumentPage(props: DocumentProps) {
  const { heading, markdown, name, look } = props;
  const research = props.target.kind === "research";
  const [reading, setReading] = useState(false);
  const { layout, request, status, error, renderFailed, start } = useDocumentDesign(props);
  const showDesign = layout && !reading && !error;
  const allowResearchView = research && layout && !error;

  return (
    <div className="designed-document" data-kind={props.target.kind}>
      {(heading || request || allowResearchView || showDesign) && <div className="designed-document-bar">
        {heading}
        {allowResearchView && <div className="designed-document-toggle" role="group" aria-label="Document view">
          <button type="button" aria-pressed={!reading} onClick={() => setReading(false)}>
            <PanelsTopLeft size={15} aria-hidden="true" />Visual
          </button>
          <button type="button" aria-pressed={reading} onClick={() => setReading(true)}>
            <BookOpen size={15} aria-hidden="true" />Reader
          </button>
        </div>}
        {(request || (layout && layout !== props.layout && !error)) && <span className={request ? "designed-document-progress" : "sr-only"} role="status">
          {request ? <><LoaderCircle size={15} aria-hidden="true" />{status}</> : "Visual layout ready."}
        </span>}
        {showDesign && <Cushion size="xs" type="button" className="document-redesign"
          disabled={!!request} onClick={() => start("regenerate")}>
          <RefreshCw size={14} aria-hidden="true" />Redesign
        </Cushion>}
      </div>}
      {showDesign
        ? <DocumentCoverTitle value={name}>
          <OpenUIPage source={layout.source} look={look} onFailure={renderFailed} />
        </DocumentCoverTitle>
        : <DocumentDesignFallback markdown={markdown} name={name} look={look} error={error} pending={!!request}
          retry={() => start("retry")} />}
      {research && layout && !error && <DocumentGenerationDetails layout={layout} />}
    </div>
  );
}

/** Shows the saved prompts and OpenUI source behind a designed page, as the analytics dashboard does. */
function DocumentGenerationDetails({ layout }: { layout: DocumentLayout }) {
  const say = usePlainWords();
  return (
    <details className="document-generation">
      <summary>Generation details</summary>
      <div className="document-generation-body">
        <p>The default agent saved this layout on <time dateTime={new Date(layout.generatedAt).toISOString()}>{new Date(layout.generatedAt).toISOString().slice(0, 10)}</time>.</p>
        {layout.generation ? <>
          <GenerationText label="System prompt" text={layout.generation.systemPrompt} />
          <GenerationText label="User message" text={layout.generation.userMessage}>{say("The user message is unavailable for this oma-agent version.")}</GenerationText>
        </> : <p>Prompts were unavailable when this page was designed. Redesign to capture them.</p>}
        <GenerationText label="Agent-generated OpenUI source" text={layout.source} />
      </div>
    </details>
  );
}

function GenerationText({ label, text, children }: { label: string; text?: string; children?: string }) {
  return (
    <details>
      <summary>{label}</summary>
      {text ? <pre tabIndex={0} role="region" aria-label={label}><code>{text}</code></pre> : <p>{children}</p>}
    </details>
  );
}
