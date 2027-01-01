#!/usr/bin/env node
// Compila ed esegue sul Mac le prove del cuore dell'app (ios/prove.swift + ios/ClaudeVoce/Conversazione.swift).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const qui = path.dirname(fileURLToPath(import.meta.url));
const temp = mkdtempSync(path.join(tmpdir(), 'claudevoce-prove-'));
try {
  const eseguibile = path.join(temp, 'prove');
  execFileSync('xcrun', ['swiftc', '-parse-as-library', '-swift-version', '5', '-o', eseguibile, path.join(qui, 'ClaudeVoce/Conversazione.swift'), path.join(qui, 'prove.swift')], { stdio: 'inherit' });
  execFileSync(eseguibile, { stdio: 'inherit' });
} catch {
  process.exitCode = 1;
} finally {
  rmSync(temp, { recursive: true, force: true });
}
