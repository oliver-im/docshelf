import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadCatalog } from '../src/core/catalog';
import { modifiedDocumentOrder } from '../src/core/document-order';

test('last modified uses local mtime, breaks ties by name, and puts unknown dates last', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'docshelf-order-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const shelf = path.join(root, 'shelf.json');
  const newer = 1_600_000_000;
  const older = 1_500_000_000;
  const fixtures = [
    ['a-missing.md', undefined],
    ['https://github.com/owner/repo/blob/main/b-remote.md', undefined],
    ['c-old.md', older],
    ['e-tie.md', newer],
    ['d-tie.html', newer],
  ] as const;
  for (const [name, time] of fixtures) if (time !== undefined) {
    const file = path.join(root, name);
    await writeFile(file, 'Fixture');
    // Reverse access and modification times to distinguish them.
    await utimes(file, time === newer ? older : newer, time);
  }
  await writeFile(shelf, JSON.stringify({ version: 1, artifacts: fixtures.map(([source], index) => ({
    project: 'Example', source, title: `Fixture ${index}`, route: `${index}.html`,
  })) }));
  const catalog = await loadCatalog(shelf, root, { allowUnavailableFiles: true });
  assert.deepEqual([...catalog.modifiedTimes], [['2.html', older * 1_000], ['3.html', newer * 1_000], ['4.html', newer * 1_000]]);
  const order = modifiedDocumentOrder(catalog, new Map());
  const routes = (documents: typeof catalog.artifacts) => documents.map(document => document.route);
  assert.deepEqual(routes(order.get('Example')!), ['4.html', '3.html', '2.html', '0.html', '1.html']);
  assert.deepEqual(routes(catalog.artifacts), ['0.html', '1.html', '2.html', '3.html', '4.html'], 'Sorting must not change the catalog order.');

  await appendFile(path.join(root, 'c-old.md'), 'External change');
  const updated = await loadCatalog(shelf, root, { allowUnavailableFiles: true });
  assert.deepEqual(routes(modifiedDocumentOrder(updated, new Map()).get('Example')!), ['2.html', '4.html', '3.html', '0.html', '1.html']);
});
