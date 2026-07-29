/**
 * Ambient declarations for the parts of the File System Access API that
 * TypeScript's bundled DOM library still omits.
 *
 * As of TypeScript 5.9, `lib.dom.d.ts` describes `FileSystemDirectoryHandle`,
 * `FileSystemFileHandle` and `FileSystemWritableFileStream`, but not the
 * synchronous access handles (worker-only, and the fastest way to write a
 * 700 MB file) nor the async iteration protocol on directory handles. Both are
 * shipped in every browser this app targets, so they are declared here rather
 * than worked around.
 */

interface FileSystemSyncAccessHandle {
  read(buffer: ArrayBufferView, options?: { at?: number }): number;
  write(buffer: ArrayBufferView | ArrayBuffer, options?: { at?: number }): number;
  truncate(newSize: number): void;
  getSize(): number;
  flush(): void;
  close(): void;
}

interface FileSystemFileHandle {
  createSyncAccessHandle?(): Promise<FileSystemSyncAccessHandle>;
}

interface FileSystemDirectoryHandle {
  keys(): AsyncIterableIterator<string>;
  values(): AsyncIterableIterator<FileSystemHandle>;
  entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
  [Symbol.asyncIterator](): AsyncIterableIterator<[string, FileSystemHandle]>;
}
