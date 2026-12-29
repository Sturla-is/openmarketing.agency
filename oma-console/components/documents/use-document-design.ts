"use client";

/** Opens a page's saved design, or has the workspace agent make one, for documents and a campaign's plan. */

import { useEffect, useState } from "react";

import type { DocumentRetryHint, DocumentTarget } from "@/lib/documents/document-target";
import type { DocumentLayout, DocumentLayoutState } from "@/lib/server/documents/document-layout";

type StreamEvent =
  | { type: "delta"; text: string }
  | { type: "ping" }
  | { type: "retry"; message: string }
  | { type: "saved"; layout: DocumentLayout }
  | { type: "error"; message: string; status?: number; retryHint?: DocumentRetryHint };

/** A document is ready to render only after the server has validated and saved the entire program. */
async function readEvents(response: Response, onEvent: (event: StreamEvent) => void) {
  if (!response.body) throw new Error("The design response was empty. Try again.");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffered = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffered += value;
      const lines = buffered.split("\n");
      buffered = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) onEvent(JSON.parse(line) as StreamEvent);
    }
    if (buffered.trim()) onEvent(JSON.parse(buffered) as StreamEvent);
  } finally {
    reader.releaseLock();
  }
}

async function checkResponse(response: Response) {
  if (response.ok) return;
  const result = await response.json().catch(() => ({}));
  throw new Error(result.error ?? "Couldn’t open the design. Try again.");
}

/** What to design, and what the page already has of it. */
export type DesignRequest = {
  target: DocumentTarget;
  contentHash?: string;
  layout?: DocumentLayout;
  generating?: boolean;
};

type RequestMode = "reuse" | "regenerate" | "retry" | "watch";

/** Opens a saved design, or asks the agent for one, and keeps its progress; shared by documents and the campaign plan. */
export function useDocumentDesign({ target: { kind, id, documentId }, contentHash, layout: initial, generating }: DesignRequest) {
  const [layout, setLayout] = useState(initial);
  const [request, setRequest] = useState<RequestMode | null>(
    generating ? "watch" : !initial ? "reuse" : null
  );
  const [progress, setProgress] = useState("");
  const [failure, setFailure] = useState<{ message: string; retryHint?: DocumentRetryHint }>();
  const retryHint = failure?.retryHint ?? "fresh";
  const previousTime = layout?.generatedAt;

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    const { signal } = controller;
    const target = { kind, id, ...(documentId && { documentId }), ...(contentHash && { contentHash }) };
    let timer: ReturnType<typeof setTimeout>;
    let queueDeadline = 0;
    let retryDelay = 2000;

    function accept(saved: DocumentLayout) {
      if (signal.aborted) return;
      setLayout(saved);
      setFailure(undefined);
      setRequest(null);
    }

    function fail(cause: unknown, hint?: DocumentRetryHint) {
      if (signal.aborted) return;
      setFailure({ message: cause instanceof Error ? cause.message : "Couldn’t design this page. Try again.", retryHint: hint });
      setRequest(null);
    }

    async function watch() {
      try {
        const url = "/api/workspace/layouts?" + new URLSearchParams(target);
        const response = await fetch(url, { cache: "no-store", signal });
        await checkResponse(response);
        const state: DocumentLayoutState = await response.json();
        if (signal.aborted) return;
        if (state.generating) timer = setTimeout(watch, 3000);
        else if (state.layout && state.layout.generatedAt !== previousTime) accept(state.layout);
        else throw new Error("The other design request finished without saving a new layout.");
      } catch (cause) {
        fail(cause);
      }
    }

    async function generate() {
      let rejectedHint: DocumentRetryHint | undefined;
      try {
        const response = await fetch("/api/workspace/layouts", {
          method: "POST", cache: "no-store", signal, headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...target, reuseExisting: request === "reuse", ...(request === "retry" && { retryHint }) }),
        });
        await checkResponse(response);
        let saved: DocumentLayout | undefined;
        let busy: 409 | 429 | undefined;
        await readEvents(response, (event) => {
          if (signal.aborted) return;
          if (event.type === "saved") saved = event.layout;
          if (event.type === "error") {
            if (event.status === 409 || event.status === 429) busy = event.status;
            else {
              rejectedHint = event.retryHint;
              throw new Error(event.message);
            }
          }
          if (event.type === "retry") setProgress("The agent is correcting its draft (attempt 2 of 2)…");
          if (event.type === "delta" && queueDeadline) {
            queueDeadline = 0;
            setProgress("");
          }
        });
        if (signal.aborted) return;
        if (saved) accept(saved);
        else if (busy === 409) {
          setProgress("");
          setRequest("watch");
        } else if (busy === 429) {
          // The agent can design one document at a time. Another document has no lease for this page to watch.
          if (!queueDeadline) queueDeadline = Date.now() + 90_000;
          const remaining = queueDeadline - Date.now();
          if (remaining <= 0) throw new Error("The design agent is still busy. Try again in a moment.");
          setProgress("Waiting for the design agent…");
          timer = setTimeout(generate, Math.min(remaining, retryDelay));
          retryDelay = Math.min(retryDelay * 2, 12_000);
        } else throw new Error("The connection closed before the design was saved. Try again.");
      } catch (cause) {
        fail(cause, rejectedHint);
      }
    }

    // Strict Mode replays mount effects. Schedule the start so its cleanup cancels the first request before it is sent.
    timer = setTimeout(request === "watch" ? watch : generate, 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [kind, id, documentId, contentHash, request, retryHint, previousTime]);

  function start(mode: RequestMode) {
    setProgress("");
    setRequest(mode);
  }

  const status = progress || (request === "retry" ? "Retrying visual layout…" : layout ? "Redesigning layout…" : "Preparing visual layout…");
  const renderFailed = () => setFailure({ message: "The saved design couldn’t be displayed." });
  return { layout, request, status, error: failure?.message ?? "", renderFailed, start };
}
