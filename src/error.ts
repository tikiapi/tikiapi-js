/**
 * Every failure the client reports: an error answer from the API, a network failure, a timeout, or an order that
 * ended without a result in createAndWait / editAndWait.
 *
 * - `status`: the HTTP status, or undefined when no answer came (network error, timeout, abort).
 * - `code`: the API's error code (see https://tikiapi.com/docs/errors), or one of the client's own:
 *   `connection_error`, `request_timeout`, `aborted`, `missing_api_key`, `wait_timeout`.
 *   When a waited-for order fails or is canceled, `code` is the order's own error code (or `canceled`).
 * - `requestId`: send it to support.
 * - `retryable`: whether the same request may work later.
 */
export class TikiAPIError extends Error {
  override readonly name = "TikiAPIError";
  readonly status: number | undefined;
  readonly code: string;
  readonly requestId: string | undefined;
  readonly retryable: boolean;
  /** The field at fault, e.g. "duration". */
  readonly path: string | undefined;
  readonly hint: string | undefined;
  readonly docsUrl: string | undefined;
  /** Seconds to wait before trying again, from the Retry-After header. */
  readonly retryAfter: number | undefined;
  /** The whole error answer as the API sent it (it may carry more fields, e.g. the price and balance on 402). */
  readonly body: unknown;
  readonly headers: Headers | undefined;
  /** createAndWait / editAndWait: the last state of the order when the wait ended. */
  readonly job: unknown;

  constructor(init: {
    message: string;
    code: string;
    status?: number;
    requestId?: string;
    retryable?: boolean;
    path?: string;
    hint?: string;
    docsUrl?: string;
    retryAfter?: number;
    body?: unknown;
    headers?: Headers;
    job?: unknown;
    cause?: unknown;
  }) {
    super(init.message, init.cause === undefined ? undefined : { cause: init.cause });
    this.status = init.status;
    this.code = init.code;
    this.requestId = init.requestId;
    this.retryable = init.retryable ?? false;
    this.path = init.path;
    this.hint = init.hint;
    this.docsUrl = init.docsUrl;
    this.retryAfter = init.retryAfter;
    this.body = init.body;
    this.headers = init.headers;
    this.job = init.job;
  }

  /** Builds the error from an API answer that is not 2xx. */
  static fromResponse(status: number, headers: Headers, body: unknown): TikiAPIError {
    const err = isObject(body) && isObject(body.error) ? body.error : undefined;
    const retryAfterHeader = headers.get("retry-after");
    const retryAfter = retryAfterHeader !== null && /^\d+(\.\d+)?$/.test(retryAfterHeader.trim()) ? Number(retryAfterHeader) : undefined;
    const text = typeof body === "string" ? body.trim().slice(0, 300) : "";
    return new TikiAPIError({
      status,
      code: str(err?.code) ?? fallbackCode(status),
      message: str(err?.message) ?? (text || `HTTP ${status}`),
      requestId: str(err?.request_id) ?? headers.get("x-request-id") ?? undefined,
      retryable: typeof err?.retryable === "boolean" ? err.retryable : status === 429 || status >= 500,
      path: str(err?.path),
      hint: str(err?.hint),
      docsUrl: str(err?.docs_url),
      retryAfter,
      body,
      headers,
    });
  }
}

function fallbackCode(status: number): string {
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "internal";
  return "http_error";
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}
