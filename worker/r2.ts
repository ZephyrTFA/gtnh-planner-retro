/** The R2 surface used for plan JSON, kept local for Worker tests. */
export interface R2Object {
  key: string;
  text(): Promise<string>;
}

export interface R2Bucket {
  get(key: string): Promise<R2Object | null>;
  put(
    key: string,
    value: string | Uint8Array | ArrayBuffer,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
  delete(key: string): Promise<void>;
}
