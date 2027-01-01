import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The vendored contracts are generated in sonic-rights (npm run contracts:export) and must not be
// edited by hand. Line 3 of the header carries the sha256 of the canonical source; recompute it.
describe('vendored @see/contracts', () => {
  const file = readFileSync(join(__dirname, '..', 'contracts.ts'), 'utf8');
  const lines = file.split('\n');

  it('carries the generated header', () => {
    expect(lines[0]).toBe('/* eslint-disable */');
    expect(lines[1]).toMatch(/^\/\/ GENERATED FILE: do not edit\./);
    expect(lines[2]).toMatch(/^\/\/ @see\/contracts \S+ sha256:[0-9a-f]{64}$/);
  });

  it('matches the checksum in its header (no hand edits)', () => {
    const expected = /sha256:([0-9a-f]{64})/.exec(lines[2] ?? '')?.[1];
    const body = lines.slice(4).join('\n');
    const actual = createHash('sha256').update(body, 'utf8').digest('hex');
    expect(actual).toBe(expected);
  });
});
