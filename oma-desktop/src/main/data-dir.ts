/** The folder with everything of this OMA. */
import { resolve } from 'node:path';

/**
 * `asked` is `--oma-data-dir=<folder>`, for tests of the installed app. An environment value can come from anywhere, such as
 * `launchctl setenv`, and would move a person's work and keys without a word. So it counts only for a start from the source.
 */
export const dataDirOf = ({ packaged, asked, env, usual }: { packaged: boolean; asked: string; env: NodeJS.ProcessEnv; usual(): string }) =>
  asked ? resolve(asked) : (!packaged && env.OMA_DESKTOP_DIR) || usual();
