import { S3Client } from "bun";
import { mkdir, readdir, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";

/** Where the Qurʾān files live between runs: the private R2 bucket, or a folder standing in for it. The
 *  bucket is the job's only memory: the previous manifest, with its ETags, is read back from it. */
export interface Store {
  /** The object's text, or undefined when there is none. */
  get(key: string): Promise<string | undefined>;
  put(key: string, path: string): Promise<void>;
  delete(key: string): Promise<void>;
  /** Delete every object under the prefix. */
  deleteAll(prefix: string): Promise<void>;
}

const R2_VARS = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"] as const;

/** The R2 bucket from the four R2_* variables; undefined when none is set (no bucket yet). Some but not all
 *  set is a mistake and throws. */
export function r2FromEnv(env: Record<string, string | undefined>): Store | undefined {
  const set = R2_VARS.filter((v) => env[v]);
  if (set.length === 0) return undefined;
  if (set.length < R2_VARS.length) throw new Error(`R2 needs all of ${R2_VARS.join(", ")}; missing ${R2_VARS.filter((v) => !env[v]).join(", ")}`);
  const client = new S3Client({
    endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    bucket: env.R2_BUCKET,
    region: "auto",
  });
  return {
    async get(key) {
      const f = client.file(key);
      return (await f.exists()) ? f.text() : undefined;
    },
    async put(key, path) {
      await client.write(key, Bun.file(path));
    },
    async delete(key) {
      await client.delete(key);
    },
    async deleteAll(prefix) {
      const { contents = [] } = await client.list({ prefix });
      for (const { key } of contents) await client.delete(key);
    },
  };
}

/** A folder standing in for the bucket: for the tests and for local runs (`--store <dir>`). */
export function folderStore(root: string): Store {
  return {
    async get(key) {
      const f = Bun.file(resolve(root, key));
      return (await f.exists()) ? f.text() : undefined;
    },
    async put(key, path) {
      await mkdir(dirname(resolve(root, key)), { recursive: true });
      await Bun.write(resolve(root, key), Bun.file(path));
    },
    async delete(key) {
      await rm(resolve(root, key), { force: true });
    },
    async deleteAll(prefix) {
      const dir = resolve(root, prefix);
      for (const name of await readdir(dir).catch(() => [])) await rm(resolve(dir, name), { recursive: true });
    },
  };
}
