import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function loadUiAudit() {
  const path = pathToFileURL(
    resolve(homedir(), '.agents/skills/balance-ui-ux-rules/scripts/ui-audit.mjs'),
  ).href;
  return import(path);
}
