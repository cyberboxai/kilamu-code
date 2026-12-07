/** Registry of the adopted PreToolUse checks (ADOPTION.md). Each one runs only when flags.ts enables it. */
import { configProtection } from './config-protection.ts';
import type { AdoptedCheck } from './flags.ts';
import { noVerify } from './no-verify.ts';

export const ADOPTED_CHECKS: readonly AdoptedCheck[] = [noVerify, configProtection];
