import { TikiAPI, type ClientOptions } from "../src/index.js";

export interface Call {
  url: URL;
  method: string;
  headers: Headers;
  body: BodyInit | null | undefined;
  json: unknown;
  signal: AbortSignal | undefined;
}

type Reply = Response | Error | ((call: Call) => Response | Error | Promise<Response | Error>);

/** A client whose fetch answers from a script of replies, one per request, and records every request. */
export function mockClient(replies: Reply[], options: ClientOptions = {}) {
  const calls: Call[] = [];
  const queue = [...replies];
  const fetchMock = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    let json: unknown;
    if (typeof init?.body === "string" && headers.get("content-type") === "application/json") json = JSON.parse(init.body);
    const call: Call = { url: new URL(String(input)), method: init?.method ?? "GET", headers, body: init?.body, json, signal: init?.signal ?? undefined };
    calls.push(call);
    if (init?.signal?.aborted) throw abortError();
    const next = queue.shift();
    if (next === undefined) throw new Error(`unexpected request ${call.method} ${call.url}`);
    const reply = typeof next === "function" ? await next(call) : next;
    if (reply instanceof Error) throw reply;
    return reply;
  };
  const client = new TikiAPI({ apiKey: "tk_test_abc", fetch: fetchMock as typeof fetch, ...options });
  return { client, calls, remaining: () => queue.length };
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });
}

export function apiError(status: number, code: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}): Response {
  return json(
    { error: { code, message: `${code} happened`, retryable: false, docs_url: `https://tikiapi.com/docs/errors/${code}`, request_id: "req_1", ...extra } },
    status,
    headers,
  );
}

export function abortError(): Error {
  const err = new Error("This operation was aborted");
  err.name = "AbortError";
  return err;
}

export function generation(status: string, extra: Record<string, unknown> = {}) {
  return {
    id: "gen_1",
    object: "generation",
    model: "some-video-model",
    status,
    mode: "test",
    price: "0.50",
    charged: status === "succeeded" ? "0.50" : "0.00",
    input: {},
    outputs: status === "succeeded" ? [{ url: "https://cdn.example/v.mp4", content_type: "video/mp4", bytes: 10, preview_url: null, expires_at: null }] : [],
    error: null,
    end_user: null,
    metadata: {},
    created_at: "2026-01-01T00:00:00.000Z",
    finished_at: null,
    ...extra,
  };
}

/** A text/event-stream answer whose bytes arrive in the given pieces. */
export function sse(pieces: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const p of pieces) controller.enqueue(encoder.encode(p));
      controller.close();
    },
  });
  return new Response(stream, { status, headers: { "content-type": "text/event-stream" } });
}
