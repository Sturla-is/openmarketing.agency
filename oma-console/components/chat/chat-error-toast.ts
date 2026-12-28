"use client";

/** Lets the chat show an error over the page. The shell draws it; it has its own file so that an edit of the shell doesn't reload the page under `next dev`. */

import { createContext } from "react";

export const ChatErrorToastContext = createContext<(message: string) => void>(() => {});
