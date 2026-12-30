import { loadShelf, syncArtifacts } from './artifacts.mjs';

const shelf = await loadShelf();
for (const warning of shelf.warnings || []) console.warn(`[shelf] ${warning}`);
await syncArtifacts(shelf);

console.log(`Synchronized ${shelf.artifacts.length} artifacts.`);
