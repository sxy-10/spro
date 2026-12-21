const { pool } = require('/app/dist/db/connection');
const { createEsClientFromEnv } = require('/app/dist/search/esClient');
const { SEARCH_INDEX, SEARCH_INDEX_ALIAS } = require('/app/dist/search/indexDefinition');
const { SearchSyncService } = require('/app/dist/search/syncService');

async function bootstrap() {
  const search = createEsClientFromEnv();
  for (let attempt = 0; attempt < 15; attempt++) {
    if (await search.indexExists(SEARCH_INDEX)) break;
    if (attempt === 14) throw new Error(`Search index ${SEARCH_INDEX} did not become ready`);
    await new Promise(resolve => setTimeout(resolve, 1000));
  }

  const targets = await search.getAliasIndices(SEARCH_INDEX_ALIAS);
  if (targets.length && !targets.includes(SEARCH_INDEX)) {
    throw new Error(`Search alias ${SEARCH_INDEX_ALIAS} points to a different index`);
  }

  const existing = await search.count(SEARCH_INDEX);
  if (existing === 0) {
    const result = await new SearchSyncService(search).rebuild();
    if (!result.consistent) throw new Error('Search index count does not match MySQL');
    console.log(`Search index initialized with ${result.esCount} documents.`);
  } else {
    console.log(`Search index already contains ${existing} documents.`);
  }

  if (targets.length === 0) await search.switchAlias(SEARCH_INDEX_ALIAS, SEARCH_INDEX);
}

bootstrap().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(() => pool.end());
