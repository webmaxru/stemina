import type { ModelContract, ModelDtype } from '../contract';
import {
  evictModel,
  inspectCache,
  loadModelWeights,
  type LoadModelOptions,
  type ModelCacheEntry,
} from './modelCache';
import { resolveModelStore, type ModelStoreKind } from './modelStore';
import {
  deleteOfflibraryModel,
  inspectOfflibraryModel,
  loadWithOfflibrary,
  restoreToLegacy,
  type ModelDiagnostic,
} from './offlibraryStore';

/**
 * The one door to the model weights, whichever store is selected
 * (`modelStore.ts`). The engine worker loads through it; the page inspects
 * and deletes through it.
 */

export async function inspectModel(
  contract: ModelContract,
  dtype: ModelDtype,
  kind: ModelStoreKind = resolveModelStore().kind,
): Promise<ModelCacheEntry> {
  if (kind === 'offlibrary') return inspectOfflibraryModel(contract, dtype);
  const legacy = await inspectCache(contract, dtype);
  if (legacy.complete) return legacy;
  // A copy in the offlibrary store is moved back on the next load.
  const other = await inspectOfflibraryModel(contract, dtype).catch(() => null);
  return other?.complete ? other : legacy;
}

export async function loadModel(
  contract: ModelContract,
  dtype: ModelDtype,
  kind: ModelStoreKind,
  options: LoadModelOptions & { readonly log?: ModelDiagnostic } = {},
): Promise<Uint8Array> {
  if (kind === 'offlibrary') return loadWithOfflibrary(contract, dtype, options);
  if (!options.forceRefresh) await restoreToLegacy(contract.variants[dtype], options.log);
  return loadModelWeights(contract, dtype, options);
}

/** Delete one variant from every store this build knows. */
export async function deleteModel(contract: ModelContract, dtype: ModelDtype): Promise<void> {
  await deleteOfflibraryModel(contract, dtype);
  await evictModel(contract, dtype);
}

/** Delete every variant of a model from every store. */
export async function deleteAllModels(contract: ModelContract): Promise<void> {
  for (const dtype of Object.keys(contract.variants) as ModelDtype[])
    await deleteModel(contract, dtype);
}
