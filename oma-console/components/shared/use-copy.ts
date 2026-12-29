/** Copies text and says so for a moment; `error` is what stopped it, and `copy` answers with it too. */

"use client";

import { useEffect, useState } from "react";

import { copyText } from "@/lib/shared/copy-text";

export function useCopy() {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<Error>();
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  async function copy(text: Parameters<typeof copyText>[0]) {
    setError(undefined);
    try {
      await copyText(text);
      setCopied(true);
    } catch (failure) {
      const problem = failure instanceof Error ? failure : new Error("Couldn’t copy it. Try again.");
      setCopied(false);
      setError(problem);
      return problem;
    }
  }
  return { copied, error, copy };
}
