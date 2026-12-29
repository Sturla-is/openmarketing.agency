<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# OMA Console

## Where code goes

A feature has the same folder name everywhere, such as `campaigns`, `chat` or `publications`.

| Folder | Holds |
| --- | --- |
| `app/` | Routes. What only one page uses sits beside that page. |
| `components/<feature>/` | React components, each with its stylesheet beside it. |
| `lib/<feature>/` | Code the browser and the server share. |
| `lib/server/<feature>/` | Code only the server runs. |

`components/design-system/` and `components/ui/` hold what every feature draws with, and `shared/` the small helpers
several of them use.

## Keep it fast

- The chat sits beside every page, so what it imports is part of every page. Load charts, documents and other large
  parts with `lazy`, where they show, as `components/chat/reply/reply-blocks.tsx` does.
- A file with a component exports only components. Contexts, hooks and helpers get their own file: an edit then shows
  in place under `next dev` instead of reloading the page.
- A page reads the workspace with `loadPageWorkspace`, so its layout, chat and content share one read.
- `scripts/owner-bootstrap.ts` and what it imports run in plain Node: relative imports, and no React.
- When a screen is replaced, remove the old one with its styles, helpers and tests in the same change.
