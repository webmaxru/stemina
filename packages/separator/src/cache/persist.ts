/**
 * Ask the browser to keep the model through storage pressure. Page only:
 * `navigator.storage.persist()` does not exist in a dedicated worker.
 */
export async function requestModelPersistence(): Promise<boolean> {
  const storage = typeof navigator === 'undefined' ? undefined : navigator.storage;
  if (!storage?.persist) return false;
  try {
    return (await storage.persisted?.()) || (await storage.persist());
  } catch {
    return false;
  }
}
