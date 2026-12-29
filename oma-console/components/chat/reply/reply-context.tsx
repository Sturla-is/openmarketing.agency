"use client";

/**
 * What the blocks of the chat's replies share: the follow-up action, and one read of the workspace. It is apart from
 * the blocks themselves (`reply-blocks.tsx`), so the chat can hold it without loading everything that draws them.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { Item } from "@/components/publications/native/parts";
import type { ReplyData } from "@/lib/chat/reply-blocks";
import type { BlockedTask } from "@/lib/server/campaigns/blocked-tasks";

type ReadResult = { ok: true; data: ReplyData } | { ok: false; message: string };
export type PublicationResult = { ok: true; data: Item } | { ok: false; message: string };
export type TaskResult = { ok: true; data: BlockedTask } | { ok: false; message: string };

export type ReplyBlocksValue = {
  /** Sends a follow-up as the person's next message. Absent while the chat can't send. */
  ask?: (text: string) => void;
  /** Reads one publication, with what Approvals shows of it. */
  readPublication?: (campaign: string, id: string) => Promise<PublicationResult>;
  /** Reads one blocked task, with what Approvals shows of it. */
  readTask?: (board: string, id: string) => Promise<TaskResult>;
  /** Asks for the workspace's data once for every block on screen; again after `version` changes. */
  request: () => void;
  /** Reads the workspace again, after the person approved or answered something here. */
  refresh: () => void;
  data?: ReplyData;
  error?: string;
};

const ReplyBlocksContext = createContext<ReplyBlocksValue | null>(null);

/**
 * Gives the chat's replies their follow-up action and one shared read of the workspace. The read happens only when a
 * block asks for it, and again once `version` changes (a new reply came in); the last read stays on screen meanwhile.
 */
export function ReplyBlocksProvider({ ask, read, readPublication, readTask, version, children }: {
  ask?: (text: string) => void;
  read: () => Promise<ReadResult>;
  readPublication?: (campaign: string, id: string) => Promise<PublicationResult>;
  readTask?: (board: string, id: string) => Promise<TaskResult>;
  version: number;
  children?: ReactNode;
}) {
  // A new reply, or an action taken here, asks for a fresh read.
  const [actions, setActions] = useState(0);
  const stamp = `${version}:${actions}`;
  const [result, setResult] = useState<{ stamp: string; data?: ReplyData; error?: string }>();
  const reading = useRef<string | null>(null);
  const request = useCallback(() => {
    if (reading.current === stamp || result?.stamp === stamp) return;
    reading.current = stamp;
    read()
      .then((answer) => setResult((last) => answer.ok
        ? { stamp, data: answer.data }
        : { stamp, data: last?.data, error: answer.message }))
      .catch(() => setResult((last) => ({ stamp, data: last?.data, error: "Couldn’t read your campaigns. Try again." })))
      .finally(() => { if (reading.current === stamp) reading.current = null; });
  }, [read, stamp, result?.stamp]);
  const refresh = useCallback(() => setActions((count) => count + 1), []);
  const value = useMemo(() => ({ ask, readPublication, readTask, request, refresh, data: result?.data, error: result?.error }),
    [ask, readPublication, readTask, request, refresh, result]);
  return <ReplyBlocksContext.Provider value={value}>{children}</ReplyBlocksContext.Provider>;
}

export function useReplyBlocks() {
  return useContext(ReplyBlocksContext);
}

/** The chat's blocks, and the one read of the workspace they share, asked for now. */
export function useReplyData() {
  const blocks = useReplyBlocks();
  const request = blocks?.request;
  useEffect(() => { request?.(); }, [request]);
  return blocks;
}
