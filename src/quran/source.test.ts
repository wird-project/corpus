import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { quranFoundation } from "./source";

const GRANULAR = "content.sync.read content.quran.read";
afterEach(() => mock.restore());

/** A token endpoint that, like Quran Foundation's, refuses the whole request if the keys lack the scope. */
function keysHolding(held: string[]): string[] {
  const asked: string[] = [];
  spyOn(globalThis, "fetch").mockImplementation((async (url: string, init: RequestInit) => {
    const scope = new URLSearchParams(String(init.body)).get("scope") ?? "";
    asked.push(scope);
    const ok = scope.split(" ").every((s) => held.includes(s));
    const res = Response.json(ok ? { access_token: "t" } : { error: "invalid_scope" }, { status: ok ? 200 : 400 });
    Object.defineProperty(res, "url", { value: url });
    return res;
  }) as unknown as typeof fetch);
  return asked;
}

test("older keys sign in with `content`, in one request", async () => {
  const asked = keysHolding(["content"]);
  await quranFoundation("id", "secret");
  expect(asked).toEqual(["content"]);
});

test("newer keys, refused `content`, sign in with the granular scopes", async () => {
  const asked = keysHolding(GRANULAR.split(" "));
  await quranFoundation("id", "secret");
  expect(asked).toEqual(["content", GRANULAR]);
});

test("keys holding neither fail with the status", async () => {
  keysHolding([]);
  await expect(quranFoundation("id", "secret")).rejects.toThrow("/oauth2/token: HTTP 400");
});
