import { TikiAPIError } from "./error.js";
import { Stream } from "./streaming.js";

export const DEFAULT_BASE_URL = "https://api.tikiapi.com";
export const VERSION = "0.1.0";

export interface ClientOptions {
  /** Your key: tk_live_… or a test key tk_test_… (sample results, never charged). Defaults to the TIKIAPI_API_KEY environment variable. */
  apiKey?: string | null;
  /** Defaults to TIKIAPI_BASE_URL, then https://api.tikiapi.com. */
  baseURL?: string;
  /** Milliseconds one HTTP request may take before it is given up. Default 600 000 (10 minutes). */
  timeout?: number;
  /** How many times a safe request is tried again after a network error, 429 or 5xx. Default 2. */
  maxRetries?: number;
  /** Your own fetch, e.g. for a proxy or tests. Defaults to the global fetch. */
  fetch?: typeof fetch;
  /** Headers sent with every request. */
  defaultHeaders?: Record<string, string>;
}

export interface RequestOptions {
  signal?: AbortSignal;
  /** Milliseconds for this request; overrides the client's timeout. */
  timeout?: number;
  /** Overrides the client's maxRetries for this request. */
  maxRetries?: number;
  /** Extra headers for this request. */
  headers?: Record<string, string>;
}

/** Options of calls that place an order: the same key again returns the same order and is never charged twice. */
export interface OrderOptions extends RequestOptions {
  /** Your own Idempotency-Key. Without one the client makes a fresh key per call, so its retries are safe. */
  idempotencyKey?: string;
}

/** Options of calls that may hold the answer until the result is ready (Prefer: wait=N). */
export interface WaitHeaderOptions extends OrderOptions {
  /** Seconds the API may hold the answer until the result is ready, 60 at most. */
  wait?: number;
}

type Query = Record<string, string | number | boolean | null | undefined>;

export interface APIRequest {
  method: "GET" | "POST" | "DELETE";
  path: string;
  query?: Query;
  /** A JSON body. */
  body?: unknown;
  /** A raw body (uploads, forms); its content type comes from contentType or from fetch itself. */
  rawBody?: BodyInit;
  contentType?: string;
  /** "required" (default): needs a key. "optional": sends one if set. */
  auth?: "required" | "optional";
  /** Safe to send again: retried on network errors, 429 and 5xx. */
  retry?: boolean;
  idempotencyKey?: string;
  accept?: string;
  /** How to read a 2xx answer. "auto": JSON when the answer says JSON, text otherwise. */
  as?: "auto" | "bytes" | "stream";
  options?: RequestOptions;
}

const FINAL = new Set(["succeeded", "failed", "canceled"]);

/** Whether a generation or an edit has reached a status it will not leave. */
export function isFinalStatus(status: string): boolean {
  return FINAL.has(status);
}

export class APIClient {
  readonly apiKey: string | null;
  readonly baseURL: string;
  readonly timeout: number;
  readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;
  private readonly defaultHeaders: Record<string, string>;

  constructor(options: ClientOptions = {}) {
    this.apiKey = options.apiKey !== undefined ? options.apiKey : (readEnv("TIKIAPI_API_KEY") ?? null);
    this.baseURL = (options.baseURL ?? readEnv("TIKIAPI_BASE_URL") ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.timeout = options.timeout ?? 600_000;
    this.maxRetries = options.maxRetries ?? 2;
    const f = options.fetch ?? (typeof fetch === "function" ? fetch : undefined);
    if (!f) throw new Error("tikiapi: no fetch in this runtime. Use Node 18+ or pass { fetch } to the client.");
    this.fetchImpl = f;
    this.defaultHeaders = options.defaultHeaders ?? {};
  }

  async request<T>(req: APIRequest): Promise<T> {
    const auth = req.auth ?? "required";
    if (auth === "required" && !this.apiKey) {
      throw new TikiAPIError({
        code: "missing_api_key",
        message: "No API key. Pass { apiKey } to new TikiAPI() or set the TIKIAPI_API_KEY environment variable. Keys: https://tikiapi.com/dashboard",
      });
    }
    const opts = req.options ?? {};
    const maxRetries = req.retry ? (opts.maxRetries ?? this.maxRetries) : 0;
    const url = this.buildURL(req.path, req.query);
    const headers: Record<string, string> = {
      Accept: req.accept ?? "application/json",
      "User-Agent": `tikiapi-js/${VERSION}`,
      ...this.defaultHeaders,
    };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
    if (req.idempotencyKey) headers["Idempotency-Key"] = req.idempotencyKey;
    let body: BodyInit | undefined;
    if (req.rawBody !== undefined) {
      body = req.rawBody;
      if (req.contentType) headers["Content-Type"] = req.contentType;
    } else if (req.body !== undefined) {
      body = JSON.stringify(req.body);
      headers["Content-Type"] = "application/json";
    }
    Object.assign(headers, opts.headers);

    for (let attempt = 0; ; attempt++) {
      let error: TikiAPIError;
      const timeoutMs = opts.timeout ?? this.timeout;
      const call = linkedAbort(opts.signal, timeoutMs);
      try {
        let res: Response;
        try {
          res = await this.fetchImpl(url, { method: req.method, headers, body, signal: call.signal });
        } catch (cause) {
          throw networkError(cause, opts.signal, call.timedOut(), timeoutMs);
        }
        if (res.ok) {
          if (req.as === "stream") {
            call.clear(); // a stream may run longer than the request timeout; the caller's signal still stops it
            return new Stream(res, call.controller) as T;
          }
          try {
            return (await readBody(res, req.as ?? "auto")) as T;
          } catch (cause) {
            throw networkError(cause, opts.signal, call.timedOut(), timeoutMs);
          }
        }
        let errBody: unknown;
        try {
          errBody = await readBody(res, "auto");
        } catch {
          errBody = undefined;
        }
        error = TikiAPIError.fromResponse(res.status, res.headers, errBody);
      } catch (e) {
        if (!(e instanceof TikiAPIError)) throw e;
        error = e;
      } finally {
        if (req.as !== "stream") call.clear();
      }
      if (attempt >= maxRetries || !shouldRetry(error)) throw error;
      await sleep(retryDelay(attempt, error.retryAfter), opts.signal);
    }
  }

  private buildURL(path: string, query?: Query): string {
    const url = new URL(this.baseURL + path);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
    return url.toString();
  }
}

function shouldRetry(err: TikiAPIError): boolean {
  if (err.code === "aborted" || err.code === "missing_api_key") return false;
  if (err.status === undefined) return true; // network error or timeout
  if (err.status === 408 || err.status === 429 || err.status >= 500) return err.retryable;
  return false;
}

function retryDelay(attempt: number, retryAfter?: number): number {
  if (retryAfter !== undefined && retryAfter >= 0) return Math.min(retryAfter, 60) * 1000;
  const base = Math.min(500 * 2 ** attempt, 8000);
  return base * (0.75 + Math.random() * 0.25);
}

async function readBody(res: Response, as: "auto" | "bytes" | "stream"): Promise<unknown> {
  if (as === "bytes") return new Uint8Array(await res.arrayBuffer());
  const type = res.headers.get("content-type") ?? "";
  const text = await res.text();
  if (/\bjson\b/i.test(type) || (!type && /^\s*[[{]/.test(text))) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  return text;
}

function networkError(cause: unknown, userSignal: AbortSignal | undefined, timedOut: boolean, timeoutMs: number): TikiAPIError {
  if (cause instanceof TikiAPIError) return cause;
  if (userSignal?.aborted) return new TikiAPIError({ code: "aborted", message: "The request was aborted.", cause });
  if (timedOut) return new TikiAPIError({ code: "request_timeout", message: `No answer within ${timeoutMs} ms.`, retryable: true, cause });
  const detail = cause instanceof Error ? cause.message : String(cause);
  return new TikiAPIError({ code: "connection_error", message: `Could not reach TikiAPI: ${detail}`, retryable: true, cause });
}

/** An AbortController that fires on the caller's signal or after timeoutMs. Node 18 has no AbortSignal.any. */
function linkedAbort(userSignal: AbortSignal | undefined, timeoutMs: number) {
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort(userSignal?.reason);
  if (userSignal?.aborted) controller.abort(userSignal.reason);
  else userSignal?.addEventListener("abort", onAbort, { once: true });
  const timer =
    timeoutMs > 0 && Number.isFinite(timeoutMs)
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : undefined;
  return {
    signal: controller.signal,
    controller,
    timedOut: () => timedOut,
    clear: () => {
      if (timer !== undefined) clearTimeout(timer);
    },
  };
}

/** Waits ms milliseconds; rejects with an "aborted" TikiAPIError when the signal fires. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new TikiAPIError({ code: "aborted", message: "The request was aborted." }));
    const onAbort = () => {
      clearTimeout(timer);
      reject(new TikiAPIError({ code: "aborted", message: "The request was aborted." }));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function idempotencyKey(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  // Node 18 without the global Web Crypto: random enough for a one-off request key.
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${hex(4)}-${hex(12)}`;
}

function readEnv(name: string): string | undefined {
  const p = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  const v = p?.env?.[name];
  return v && v.trim() ? v.trim() : undefined;
}
