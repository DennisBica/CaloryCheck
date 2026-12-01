import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC_ROOT = path.join(process.cwd(), 'src');
const SELF_PATH = path.resolve(SRC_ROOT, '__tests__', 'encoding-hygiene.test.ts');
const MOJIBAKE_PATTERN = /Â·|Âµ|â€”|â€“|â€™|â€œ|â€|Ã—/;

function collectSourceFiles(dir: string): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectSourceFiles(fullPath));
    } else if (
      entry.isFile() &&
      (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) &&
      path.resolve(fullPath) !== SELF_PATH
    ) {
      files.push(fullPath);
    }
  }

  return files.sort();
}

describe('UTF-8 encoding hygiene', () => {
  it('contains no double-encoded UTF-8 mojibake sequences in src/ .ts/.tsx files', () => {
    const files = collectSourceFiles(SRC_ROOT);
    expect(files.length).toBeGreaterThan(0);

    const violations: string[] = [];

    for (const filePath of files) {
      const content = fs.readFileSync(filePath, 'utf8');
      const lines = content.split(/\r?\n/);
      const matchedLines: number[] = [];

      for (let i = 0; i < lines.length; i++) {
        if (MOJIBAKE_PATTERN.test(lines[i])) {
          matchedLines.push(i + 1);
        }
      }

      if (matchedLines.length > 0) {
        const relPath = path.relative(process.cwd(), filePath).replace(/\\/g, '/');
        violations.push(`${relPath} (lines: ${matchedLines.join(', ')})`);
      }
    }

    expect(
      violations,
      `Found double-encoded UTF-8 mojibake sequences in:\n${violations.join('\n')}`
    ).toEqual([]);
  });
});
