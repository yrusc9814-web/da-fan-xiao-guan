import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const dir = join(dirname(fileURLToPath(import.meta.url)), '../../../docs/visual-baseline');
const manifest: { screenshots: Array<{ file: string; bytes: number; sha256: string; width: number; height: number }> } =
  JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));

it('matches the archived capture inventory to the actual PNG files', () => {
  expect(manifest.screenshots.length).toBeGreaterThan(0);
  expect(manifest.screenshots.map((entry) => entry.file).sort()).toEqual(
    readdirSync(dir)
      .filter((file) => file.endsWith('.png'))
      .sort()
  );
});

it.each(manifest.screenshots)('preserves captured bytes and PNG dimensions: $file', (entry) => {
  const bytes = readFileSync(join(dir, entry.file));
  expect(bytes.length).toBe(entry.bytes);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(entry.sha256);
  expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  expect(bytes.toString('ascii', 12, 16)).toBe('IHDR');
  expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([entry.width, entry.height]);
});
