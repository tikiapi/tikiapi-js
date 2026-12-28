import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import TikiAPI, { TikiAPIError, VERSION } from "../src/index.js";
import { abortError, apiError, generation, json, mockClient, sse } from "./helpers.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("client setup", () => {
  it("reads the key and base URL from the environment", async () => {
    vi.stubEnv("TIKIAPI_API_KEY", "tk_live_env");
    vi.stubEnv("TIKIAPI_BASE_URL", "https://example.test/");
    const seen: string[] = [];
    const client = new TikiAPI({
      fetch: (async (url: string, init: RequestInit) => {
        seen.push(url, new Headers(init.headers).get("authorization") ?? "");
        return json({ object: "account" });
      }) as unknown as typeof fetch,
    });
    expect(client.apiKey).toBe("tk_live_env");
    await client.account.get();
    expect(seen).toEqual(["https://example.test/v1/account", "Bearer tk_live_env"]);
  });

  it("an explicit key wins over the environment", () => {
    vi.stubEnv("TIKIAPI_API_KEY", "tk_live_env");
    expect(new TikiAPI({ apiKey: "tk_test_mine" }).apiKey).toBe("tk_test_mine");
  });

  it("refuses calls that need a key when there is none, without a request", async () => {
    vi.stubEnv("TIKIAPI_API_KEY", "");
    const { client, calls } = mockClient([], { apiKey: null });
    const err = await client.account.get().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TikiAPIError);
    expect((err as TikiAPIError).code).toBe("missing_api_key");
    expect(calls).toHaveLength(0);
  });

  it("lists models and reads the status without a key", async () => {
    const { client, calls } = mockClient([json({ object: "list", data: [] }), json({ object: "status", groups: [] })], { apiKey: null });
    expect(await client.models.list()).toEqual({ object: "list", data: [] });
    expect(await client.status.get()).toEqual({ object: "status", groups: [] });
    expect(calls.map((c) => [c.method, c.url.pathname, c.headers.get("authorization")])).toEqual([
      ["GET", "/v1/models", null],
      ["GET", "/v1/status", null],
    ]);
  });

  it("sends the key, JSON accept and its own user agent", async () => {
    const { client, calls } = mockClient([json({ object: "list", data: [] })], { defaultHeaders: { "X-Extra": "1" } });
    await client.models.list({ headers: { "X-Per-Call": "2" } });
    const h = calls[0]!.headers;
    expect(h.get("authorization")).toBe("Bearer tk_test_abc");
    expect(h.get("accept")).toBe("application/json");
    expect(h.get("user-agent")).toBe(`tikiapi-js/${VERSION}`);
    expect(h.get("x-extra")).toBe("1");
    expect(h.get("x-per-call")).toBe("2");
    expect(calls[0]!.url.toString()).toBe("https://api.tikiapi.com/v1/models");
  });
});

describe("generations", () => {
  it("create posts the body with a fresh Idempotency-Key", async () => {
    const { client, calls } = mockClient([json(generation("queued"), 202), json(generation("queued"), 202)]);
    const gen = await client.generations.create({ model: "m", prompt: "a cat", duration: 5 });
    await client.generations.create({ model: "m" });
    expect(gen.status).toBe("queued");
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url.pathname).toBe("/v1/generations");
    expect(calls[0]!.json).toEqual({ model: "m", prompt: "a cat", duration: 5 });
    expect(calls[0]!.headers.get("content-type")).toBe("application/json");
    const k1 = calls[0]!.headers.get("idempotency-key");
    const k2 = calls[1]!.headers.get("idempotency-key");
    expect(k1).toMatch(/^[0-9a-f-]{36}$/);
    expect(k2).not.toBe(k1);
    expect(calls[0]!.headers.get("prefer")).toBeNull();
  });

  it("create takes your own Idempotency-Key and Prefer: wait (60 s at most)", async () => {
    const { client, calls } = mockClient([json(generation("succeeded"))]);
    await client.generations.create({ model: "m" }, { idempotencyKey: "order-42", wait: 120 });
    expect(calls[0]!.headers.get("idempotency-key")).toBe("order-42");
    expect(calls[0]!.headers.get("prefer")).toBe("wait=60");
  });

  it("create is retried after a 5xx with the same Idempotency-Key", async () => {
    const { client, calls } = mockClient([apiError(503, "server_busy", { retryable: true }, { "retry-after": "0" }), json(generation("queued"), 202)]);
    const gen = await client.generations.create({ model: "m" });
    expect(gen.id).toBe("gen_1");
    expect(calls).toHaveLength(2);
    expect(calls[1]!.headers.get("idempotency-key")).toBe(calls[0]!.headers.get("idempotency-key"));
  });

  it("estimate, batch, get, list, cancel", async () => {
    const estimate = { object: "estimate", model: "m", price: "0.60", can_order_now: true };
    const batch = { object: "list", placed: 1, refused: 0, data: [{ index: 0, ok: true, generation: generation("queued") }] };
    const list = { object: "list", data: [generation("succeeded")], next: null };
    const { client, calls } = mockClient([
      json(estimate),
      json(batch),
      json(generation("running")),
      json(list),
      json(generation("canceled")),
    ]);
    expect(await client.generations.estimate({ model: "m", duration: 5 })).toEqual(estimate);
    expect(await client.generations.batch({ orders: [{ model: "m", prompt: "x" }] }, { idempotencyKey: "b1" })).toEqual(batch);
    expect((await client.generations.get("gen/1")).status).toBe("running");
    expect(await client.generations.list({ limit: 5, end_user: "u1" })).toEqual(list);
    expect((await client.generations.cancel("gen_1")).status).toBe("canceled");
    expect(calls.map((c) => `${c.method} ${c.url.pathname}${c.url.search}`)).toEqual([
      "POST /v1/generations/estimate",
      "POST /v1/generations/batch",
      "GET /v1/generations/gen%2F1",
      "GET /v1/generations?limit=5&end_user=u1",
      "POST /v1/generations/gen_1/cancel",
    ]);
    expect(calls[0]!.json).toEqual({ model: "m", duration: 5 });
    expect(calls[0]!.headers.get("idempotency-key")).toBeNull();
    expect(calls[1]!.headers.get("idempotency-key")).toBe("b1");
  });

  it("iterate follows next page by page", async () => {
    const { client, calls } = mockClient([
      json({ object: "list", data: [generation("succeeded", { id: "a" }), generation("succeeded", { id: "b" })], next: "b" }),
      json({ object: "list", data: [generation("failed", { id: "c" })], next: null }),
    ]);
    const ids: string[] = [];
    for await (const g of client.generations.iterate({ limit: 2 })) ids.push(g.id);
    expect(ids).toEqual(["a", "b", "c"]);
    expect(calls[1]!.url.search).toBe("?limit=2&before=b");
  });

  it("createAndWait polls until the order succeeds and reports progress", async () => {
    const { client, calls } = mockClient([json(generation("queued"), 202), json(generation("running")), json(generation("succeeded"))]);
    const seen: string[] = [];
    const done = await client.generations.createAndWait({ model: "m", prompt: "p" }, { pollInterval: 1, onProgress: (g) => void seen.push(g.status) });
    expect(done.status).toBe("succeeded");
    expect(done.outputs[0]!.url).toBe("https://cdn.example/v.mp4");
    expect(seen).toEqual(["queued", "running", "succeeded"]);
    expect(calls.map((c) => `${c.method} ${c.url.pathname}`)).toEqual(["POST /v1/generations", "GET /v1/generations/gen_1", "GET /v1/generations/gen_1"]);
  });

  it("createAndWait does not poll an order finished at once", async () => {
    const { client, calls } = mockClient([json(generation("succeeded"))]);
    expect((await client.generations.createAndWait({ model: "m" })).status).toBe("succeeded");
    expect(calls).toHaveLength(1);
  });

  it("createAndWait throws the order's own error when it fails", async () => {
    const failed = generation("failed", { error: { code: "content_refused", message: "The model refused this prompt." } });
    const { client } = mockClient([json(generation("queued"), 202), json(failed)]);
    const err = (await client.generations.createAndWait({ model: "m" }, { pollInterval: 1 }).catch((e: unknown) => e)) as TikiAPIError;
    expect(err).toBeInstanceOf(TikiAPIError);
    expect(err.code).toBe("content_refused");
    expect(err.message).toBe("The model refused this prompt.");
    expect(err.status).toBeUndefined();
    expect(err.job).toEqual(failed);
  });

  it("createAndWait returns a failed order with throwOnFailure: false", async () => {
    const { client } = mockClient([json(generation("canceled"))]);
    expect((await client.generations.createAndWait({ model: "m" }, { throwOnFailure: false })).status).toBe("canceled");
  });

  it("createAndWait gives up with wait_timeout and the last state", async () => {
    const { client } = mockClient([json(generation("queued"), 202), json(generation("running")), json(generation("running"))]);
    const err = (await client.generations
      .createAndWait({ model: "m" }, { pollInterval: 20, timeout: 50 })
      .catch((e: unknown) => e)) as TikiAPIError;
    expect(err).toBeInstanceOf(TikiAPIError);
    expect(err.code).toBe("wait_timeout");
    expect((err.job as { status: string }).status).toBe("running");
    expect(err.message).toContain("gen_1");
  });

  it("wait takes an id and stops on abort", async () => {
    const controller = new AbortController();
    const { client } = mockClient([
      json(generation("running")),
      (call) => {
        controller.abort();
        return call.signal?.aborted ? abortError() : json(generation("running"));
      },
    ]);
    const err = (await client.generations.wait("gen_1", { pollInterval: 1, signal: controller.signal }).catch((e: unknown) => e)) as TikiAPIError;
    expect(err.code).toBe("aborted");
  });
});

describe("uploads", () => {
  it("sends bytes as the raw body", async () => {
    const { client, calls } = mockClient([json({ id: "up_1", url: "https://cdn.example/up_1" }, 201)]);
    const up = await client.uploads.create(new Uint8Array([1, 2, 3]), { filename: "face.png" });
    expect(up).toEqual({ id: "up_1", url: "https://cdn.example/up_1" });
    const call = calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url.pathname).toBe("/v1/uploads");
    expect(call.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await (call.body as Blob).arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("sends a Blob with its own type, and a path read from disk", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tikiapi-"));
    try {
      const path = join(dir, "clip.mp4");
      writeFileSync(path, Buffer.from("video-bytes"));
      const { client, calls } = mockClient([json({ id: "a", url: "u" }, 201), json({ id: "b", url: "u" }, 201), json({ id: "c", url: "u" }, 201)]);
      await client.uploads.create(new Blob(["abc"], { type: "audio/mpeg" }));
      await client.uploads.create(path);
      await client.uploads.create(Buffer.from("x"));
      expect(calls[0]!.headers.get("content-type")).toBe("audio/mpeg");
      expect(calls[1]!.headers.get("content-type")).toBe("video/mp4");
      expect(await (calls[1]!.body as Blob).text()).toBe("video-bytes");
      expect(calls[2]!.headers.get("content-type")).toBe("application/octet-stream");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is not retried (a POST without an idempotency key)", async () => {
    const { client, calls } = mockClient([apiError(500, "internal", { retryable: true })]);
    await expect(client.uploads.create(new Uint8Array([1]))).rejects.toMatchObject({ status: 500, code: "internal" });
    expect(calls).toHaveLength(1);
  });
});

describe("chat", () => {
  it("creates a completion", async () => {
    const completion = { id: "c1", object: "chat.completion", created: 1, model: "m", choices: [{ index: 0, message: { role: "assistant", content: "Hi" }, finish_reason: "stop" }] };
    const { client, calls } = mockClient([json(completion)]);
    const res = await client.chat.completions.create({ model: "m", messages: [{ role: "user", content: "Hello" }], temperature: 0.2 });
    expect(res.choices[0]!.message.content).toBe("Hi");
    expect(calls[0]!.url.pathname).toBe("/v1/chat/completions");
    expect(calls[0]!.json).toEqual({ model: "m", messages: [{ role: "user", content: "Hello" }], temperature: 0.2 });
  });

  it("streams chunks split anywhere in the bytes", async () => {
    const c = (text: string) => JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: { content: text }, finish_reason: null }] });
    const body = `data: ${c("Hel")}\n\n: keep-alive\n\ndata: ${c("lo")}\r\n\r\ndata: [DONE]\n\n`;
    const { client, calls } = mockClient([sse([body.slice(0, 7), body.slice(7, 60), body.slice(60)])]);
    const stream = await client.chat.completions.create({ model: "m", messages: [{ role: "user", content: "x" }], stream: true });
    let text = "";
    for await (const chunk of stream) text += chunk.choices[0]?.delta.content ?? "";
    expect(text).toBe("Hello");
    expect(calls[0]!.headers.get("accept")).toBe("text/event-stream");
  });

  it("throws an error sent inside the stream", async () => {
    const { client } = mockClient([sse([`data: {"error":{"code":"provider_unavailable","message":"Gone"}}\n\n`])]);
    const stream = await client.chat.completions.create({ model: "m", messages: [{ role: "user", content: "x" }], stream: true });
    const read = async () => {
      for await (const _ of stream) void _;
    };
    await expect(read()).rejects.toMatchObject({ code: "provider_unavailable", message: "Gone" });
  });

  it("is not retried on 5xx (no idempotency key on chat)", async () => {
    const { client, calls } = mockClient([apiError(502, "provider_unavailable", { retryable: true })]);
    await expect(client.chat.completions.create({ model: "m", messages: [{ role: "user", content: "x" }] })).rejects.toMatchObject({ status: 502 });
    expect(calls).toHaveLength(1);
  });
});

describe("audio", () => {
  it("speech answers with a link, or with the MP3 bytes", async () => {
    const speech = { id: "s1", object: "audio.speech", model: "m", status: "succeeded", url: "https://cdn.example/s.mp3", duration: 1, characters: 5, price: "0.01", charged: "0.01" };
    const { client, calls } = mockClient([json(speech), new Response(new Uint8Array([73, 68, 51]), { headers: { "content-type": "audio/mpeg" } })]);
    expect(await client.audio.speech.create({ model: "m", input: "Hello" })).toEqual(speech);
    const bytes = await client.audio.speech.createAudio({ model: "m", input: "Hello", voice: "v" });
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(Array.from(bytes)).toEqual([73, 68, 51]);
    expect(calls[0]!.headers.get("accept")).toBe("application/json");
    expect(calls[1]!.headers.get("accept")).toBe("audio/mpeg");
    expect(calls[1]!.json).toEqual({ model: "m", input: "Hello", voice: "v" });
  });

  it("transcribes a link as JSON", async () => {
    const { client, calls } = mockClient([json({ text: "hello", usage: { type: "duration", seconds: 3 } })]);
    const t = await client.audio.transcriptions.create({ model: "w", url: "https://example.com/a.mp3", language: "en" });
    expect(t.text).toBe("hello");
    expect(calls[0]!.json).toEqual({ model: "w", url: "https://example.com/a.mp3", language: "en" });
  });

  it("transcribes a file as multipart/form-data and returns text formats as strings", async () => {
    const { client, calls } = mockClient([new Response("1\n00:00:00,000 --> 00:00:01,000\nhello\n", { headers: { "content-type": "application/x-subrip; charset=utf-8" } })]);
    const srt = await client.audio.transcriptions.create({
      model: "w",
      file: new Uint8Array([1, 2, 3]),
      filename: "talk.mp3",
      response_format: "srt",
      timestamp_granularities: ["word", "segment"],
    });
    expect(srt).toContain("hello");
    const form = calls[0]!.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get("model")).toBe("w");
    expect(form.get("response_format")).toBe("srt");
    expect(form.getAll("timestamp_granularities[]")).toEqual(["word", "segment"]);
    const file = form.get("file") as File;
    expect(file.name).toBe("talk.mp3");
    expect(file.type).toBe("audio/mpeg");
    expect(calls[0]!.headers.get("content-type")).toBeNull(); // fetch sets the multipart boundary itself
  });
});

describe("characters", () => {
  it("create, list, get, delete", async () => {
    const ch = { id: "ch_1", name: "Kate" };
    const { client, calls } = mockClient([json(ch, 201), json({ object: "list", data: [ch] }), json(ch), json({ id: "ch_1", deleted: true })]);
    expect(await client.characters.create({ name: "Kate", face_image: "up_1" })).toEqual(ch);
    expect((await client.characters.list()).data).toEqual([ch]);
    expect(await client.characters.get("ch_1")).toEqual(ch);
    expect(await client.characters.delete("ch_1")).toEqual({ id: "ch_1", deleted: true });
    expect(calls.map((c) => `${c.method} ${c.url.pathname}`)).toEqual([
      "POST /v1/characters",
      "GET /v1/characters",
      "GET /v1/characters/ch_1",
      "DELETE /v1/characters/ch_1",
    ]);
    expect(calls[0]!.json).toEqual({ name: "Kate", face_image: "up_1" });
  });
});

describe("edits", () => {
  const edit = (status: string) => ({ id: "ed_1", object: "edit", status, error: null });
  const body = { operation: "reframe" as const, input: "https://cdn.example/v.mp4", aspect_ratio: "9:16" as const };

  it("create, list, get, cancel", async () => {
    const { client, calls } = mockClient([json(edit("queued"), 202), json({ object: "list", data: [edit("queued")] }), json(edit("running")), json(edit("canceled"))]);
    expect((await client.edits.create(body, { wait: 30 })).status).toBe("queued");
    await client.edits.list({ limit: 10 });
    expect((await client.edits.get("ed_1")).status).toBe("running");
    expect((await client.edits.cancel("ed_1")).status).toBe("canceled");
    expect(calls.map((c) => `${c.method} ${c.url.pathname}${c.url.search}`)).toEqual([
      "POST /v1/edits",
      "GET /v1/edits?limit=10",
      "GET /v1/edits/ed_1",
      "POST /v1/edits/ed_1/cancel",
    ]);
    expect(calls[0]!.json).toEqual(body);
    expect(calls[0]!.headers.get("prefer")).toBe("wait=30");
    expect(calls[0]!.headers.get("idempotency-key")).toBeTruthy();
  });

  it("editAndWait polls until done; createAndWait is the same", async () => {
    const { client } = mockClient([json(edit("queued"), 202), json(edit("succeeded")), json(edit("succeeded"))]);
    expect((await client.edits.editAndWait(body, { pollInterval: 1 })).status).toBe("succeeded");
    expect((await client.edits.createAndWait(body, { pollInterval: 1 })).status).toBe("succeeded");
  });

  it("editAndWait throws when the edit fails", async () => {
    const { client } = mockClient([json({ ...edit("failed"), error: { code: "bad_input", message: "Not a video." } })]);
    await expect(client.edits.editAndWait(body)).rejects.toMatchObject({ code: "bad_input", message: "Not a video." });
  });
});

describe("account, usage, status", () => {
  it("reads them", async () => {
    const { client, calls } = mockClient([json({ object: "account", id: "a" }), json({ object: "usage", from: "2026-01-01", to: "2026-01-31", group_by: ["day"] }), json({ object: "status" })]);
    expect((await client.account.get()).id).toBe("a");
    await client.usage.get({ from: "2026-01-01", to: "2026-01-31", group_by: "day,model" });
    await client.status.get();
    expect(calls.map((c) => `${c.method} ${c.url.pathname}${c.url.search}`)).toEqual([
      "GET /v1/account",
      "GET /v1/usage?from=2026-01-01&to=2026-01-31&group_by=day%2Cmodel",
      "GET /v1/status",
    ]);
  });
});

describe("errors and retries", () => {
  it("carries every field of the error shape", async () => {
    const { client } = mockClient([
      apiError(402, "insufficient_balance", { path: "model", hint: "Top up.", price: "2.50", request_id: "req_xyz" }, { "x-request-id": "req_header" }),
    ]);
    const err = (await client.generations.create({ model: "m" }).catch((e: unknown) => e)) as TikiAPIError;
    expect(err).toBeInstanceOf(TikiAPIError);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("TikiAPIError");
    expect(err.status).toBe(402);
    expect(err.code).toBe("insufficient_balance");
    expect(err.message).toBe("insufficient_balance happened");
    expect(err.requestId).toBe("req_xyz");
    expect(err.path).toBe("model");
    expect(err.hint).toBe("Top up.");
    expect(err.retryable).toBe(false);
    expect(err.docsUrl).toBe("https://tikiapi.com/docs/errors/insufficient_balance");
    expect((err.body as { error: { price: string } }).error.price).toBe("2.50");
  });

  it("takes the request id from the header and copes with a non-JSON answer", async () => {
    const { client } = mockClient([new Response("<html>Bad gateway</html>", { status: 502, headers: { "content-type": "text/html", "x-request-id": "req_h" } })], { maxRetries: 0 });
    const err = (await client.models.list().catch((e: unknown) => e)) as TikiAPIError;
    expect(err.status).toBe(502);
    expect(err.code).toBe("internal");
    expect(err.requestId).toBe("req_h");
    expect(err.retryable).toBe(true);
    expect(err.message).toContain("Bad gateway");
  });

  it("retries a GET after 429 and honours Retry-After", async () => {
    vi.useFakeTimers();
    const { client, calls } = mockClient([apiError(429, "rate_limited", { retryable: true }, { "retry-after": "2" }), json({ object: "list", data: [] })]);
    const p = client.models.list();
    await vi.advanceTimersByTimeAsync(1999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(p).resolves.toEqual({ object: "list", data: [] });
    expect(calls).toHaveLength(2);
  });

  it("backs off on 5xx without Retry-After and gives up after maxRetries", async () => {
    vi.useFakeTimers();
    const { client, calls } = mockClient([
      apiError(500, "internal", { retryable: true }),
      apiError(500, "internal", { retryable: true }),
      apiError(500, "internal", { retryable: true }),
    ]);
    const p = client.account.get().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    const err = (await p) as TikiAPIError;
    expect(err.status).toBe(500);
    expect(calls).toHaveLength(3); // the first try and 2 retries
  });

  it("does not retry what the API calls not retryable", async () => {
    const { client, calls } = mockClient([apiError(429, "too_many_concurrent_jobs", { retryable: false })]);
    await expect(client.generations.get("g")).rejects.toMatchObject({ code: "too_many_concurrent_jobs", status: 429 });
    expect(calls).toHaveLength(1);
  });

  it("does not retry 4xx", async () => {
    const { client, calls } = mockClient([apiError(404, "not_found")]);
    await expect(client.characters.get("nope")).rejects.toMatchObject({ code: "not_found", status: 404 });
    expect(calls).toHaveLength(1);
  });

  it("retries a GET after a network error", async () => {
    const { client, calls } = mockClient([new TypeError("fetch failed"), json({ object: "status" })], { maxRetries: 1 });
    vi.useFakeTimers();
    const p = client.status.get();
    await vi.advanceTimersByTimeAsync(1000);
    await expect(p).resolves.toEqual({ object: "status" });
    expect(calls).toHaveLength(2);
  });

  it("does not retry a chat call after a network error", async () => {
    const { client, calls } = mockClient([new TypeError("fetch failed")]);
    const err = (await client.chat.completions.create({ model: "m", messages: [{ role: "user", content: "x" }] }).catch((e: unknown) => e)) as TikiAPIError;
    expect(err.code).toBe("connection_error");
    expect(err.status).toBeUndefined();
    expect(err.cause).toBeInstanceOf(TypeError);
    expect(calls).toHaveLength(1);
  });

  it("times out a slow request", async () => {
    const hang = (call: { signal: AbortSignal | undefined }) =>
      new Promise<Error>((resolve) => call.signal?.addEventListener("abort", () => resolve(abortError())));
    const { client } = mockClient([hang], { timeout: 20, maxRetries: 0 });
    await expect(client.account.get()).rejects.toMatchObject({ code: "request_timeout" });
  });

  it("stops on the caller's abort signal", async () => {
    const controller = new AbortController();
    const hang = (call: { signal: AbortSignal | undefined }) =>
      new Promise<Error>((resolve) => call.signal?.addEventListener("abort", () => resolve(abortError())));
    const { client, calls } = mockClient([hang]);
    const p = client.account.get({ signal: controller.signal });
    controller.abort();
    await expect(p).rejects.toMatchObject({ code: "aborted" });
    expect(calls).toHaveLength(1);
  });
});
