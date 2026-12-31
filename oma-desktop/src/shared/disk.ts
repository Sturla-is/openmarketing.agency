/** Whether something failed because the disk is full. The person can solve that, so OMA says it. */
import { statfsSync } from 'node:fs';

/** The last one is from the packaging part's first start, which looks for 3 GB before it downloads the browsers. */
const codes = new Set<unknown>(['ENOSPC', 'EDQUOT', 'OMA_DISK_FULL']);

/** The code of an error, or of what caused it, when it is about a full disk. */
export function fullDiskCode(error: unknown): string | undefined {
  for (let one = error, left = 8; one instanceof Error && left > 0; one = one.cause, left--) {
    const { code } = one as NodeJS.ErrnoException;
    if (codes.has(code)) return code;
  }
}

/** OMA's programs often say only that they failed. When there is no space left either, that is why. */
export function diskIsFull(error: unknown, dir: string, space: (dir: string) => { bavail: number; bsize: number } = statfsSync): boolean {
  if (fullDiskCode(error)) return true;
  try {
    const { bavail, bsize } = space(dir);
    return bavail * bsize < 100 * 2 ** 20;
  } catch { return false; }
}
