import { TikiAPIError } from "./error.js";

/**
 * A server-sent event stream of JSON chunks (chat with stream: true). Read it with `for await`; `abort()` stops it.
 */
export class Stream<T> implements AsyncIterable<T> {
  readonly response: Response;
  private readonly controller: AbortController;
  private used = false;

  constructor(response: Response, controller: AbortController) {
    this.response = response;
    this.controller = controller;
  }

  /** Stops reading and closes the connection. */
  abort(): void {
    this.controller.abort();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    if (this.used) throw new Error("tikiapi: a stream can be read only once.");
    this.used = true;
    const body = this.response.body;
    if (!body) return;
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let finished = false;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
        buffer = buffer.replace(/\r\n?/g, "\n");
        const events = buffer.split("\n\n");
        buffer = done ? "" : (events.pop() ?? "");
        for (const event of events) {
          const data = eventData(event);
          if (data === undefined) continue;
          if (data === "[DONE]") {
            finished = true;
            return;
          }
          const chunk = parse(data);
          if (chunk === undefined) continue;
          throwIfError(chunk, this.response);
          yield chunk as T;
        }
        if (done) {
          finished = true;
          return;
        }
      }
    } finally {
      if (!finished) await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
}

function eventData(event: string): string | undefined {
  const lines = event.split("\n").filter((line) => line.startsWith("data:"));
  if (!lines.length) return undefined;
  return lines.map((line) => line.slice(5).replace(/^ /, "")).join("\n");
}

function parse(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

function throwIfError(chunk: unknown, response: Response): void {
  if (!chunk || typeof chunk !== "object" || !("error" in chunk)) return;
  const err = (chunk as { error: unknown }).error;
  if (!err || typeof err !== "object") return;
  const e = err as Record<string, unknown>;
  throw new TikiAPIError({
    code: typeof e.code === "string" ? e.code : "stream_error",
    message: typeof e.message === "string" ? e.message : "The stream ended with an error.",
    requestId: (typeof e.request_id === "string" ? e.request_id : undefined) ?? response.headers.get("x-request-id") ?? undefined,
    retryable: e.retryable === true,
    body: chunk,
  });
}
