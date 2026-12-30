import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as pagefind from 'pagefind';

/**
 * Replace the Pagefind output beneath a built site with one English-base index of every HTML file
 * in it. A full build has already produced Starlight's default language-detected index at this
 * point; rebuilding it as a single index lets the same search UI find mixed-language artifact
 * content instead of loading only the page's detected language.
 *
 * @param {string} outputRoot
 * @returns {Promise<number>} the number of indexed HTML files
 */
export async function writeSearchIndex(outputRoot) {
  const searchOutput = path.join(outputRoot, 'pagefind');

  try {
    const response = await pagefind.createIndex({ forceLanguage: 'en' });
    if (!response.index || response.errors.length > 0) {
      throw new Error(response.errors.join('\n') || 'Pagefind did not create an index.');
    }

    const indexed = await response.index.addDirectory({ path: outputRoot });
    if (indexed.errors.length > 0) {
      throw new Error(indexed.errors.join('\n'));
    }

    // Pagefind 1.5 can return from writeFiles with pending writes. Closing the
    // service then left zero-byte files in otherwise successful watcher builds.
    const { files, errors } = await response.index.getFiles();
    if (errors.length) throw new Error(errors.join('\n'));
    await rm(searchOutput, { recursive: true, force: true });
    for (const file of files) {
      if (!file.content.length || file.path.split('/').some(part => !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part))) {
        throw new Error(`Invalid Pagefind output: ${file.path}`);
      }
      const target = path.join(searchOutput, file.path);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, file.content);
    }

    return indexed.page_count ?? 0;
  } finally {
    await pagefind.close();
  }
}
