/**
 * What the dashboard library takes from `@openuidev/react-components`: its style function, and the default theme that
 * package writes to the page when it loads. The package's index also loads each of its components, with Markdown, math
 * and code highlighting, which no chart uses, so `next.config.ts` puts this file in its place.
 */

import "../../node_modules/@openuidev/react-components/dist/styles/defaults.mjs";

export { css } from "../../node_modules/@openuidev/react-components/dist/styles/css.mjs";
