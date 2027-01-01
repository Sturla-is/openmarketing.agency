import { mac } from './mac';
import type { Platform } from './types';
import { windows } from './windows';

/** The parts of this computer's system. Chosen here only, so no other file has to know which one it is. */
export const platform = (assets: string, helper: () => string): Platform => process.platform === 'darwin' ? mac(assets) : windows(assets, helper);
