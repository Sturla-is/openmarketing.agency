import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { takeDriveLetters } from '../src/windows';

test.skipIf(process.platform !== 'win32')("only the drive letter of this folder goes, and its files stay", () => {
  const root = mkdtempSync(join(tmpdir(), 'oma-letters-')), free = [...'WVUTSRQPLKJIHG'].filter(letter => !existsSync(`${letter}:\\`)).slice(0, 2).map(letter => `${letter}:`);
  const [mine, other] = ['mine', 'other'].map(name => { mkdirSync(join(root, name)); return join(root, name); }) as [string, string];
  writeFileSync(join(mine, 'a.txt'), '');
  try {
    execFileSync('subst', [free[0]!, mine]);
    execFileSync('subst', [free[1]!, other]);
    expect(existsSync(`${free[0]}\\a.txt`)).toBe(true);
    takeDriveLetters(mine.toUpperCase());
    expect([existsSync(`${free[0]}\\`), existsSync(`${free[1]}\\`), existsSync(join(mine, 'a.txt'))]).toEqual([false, true, true]);
    takeDriveLetters(other);
    expect(existsSync(`${free[1]}\\`)).toBe(false);
  } finally {
    for (const folder of [mine, other]) takeDriveLetters(folder);
    rmSync(root, { recursive: true, force: true });
  }
});
