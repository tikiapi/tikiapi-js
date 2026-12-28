import {
  type APIClient,
  type OrderOptions,
  type RequestOptions,
  type WaitHeaderOptions,
  idempotencyKey,
  isFinalStatus,
  sleep,
} from "./core.js";
import { TikiAPIError } from "./error.js";
import { type Uploadable, toBlob } from "./files.js";
import type { Stream } from "./streaming.js";
import type {
  Account,
  BatchRequest,
  BatchResult,
  Character,
  CharacterList,
  CharacterRequest,
  ChatCompletion,
  ChatCompletionChunk,
  ChatRequest,
  Deleted,
  Edit,
  EditList,
  EditListParams,
  EditRequest,
  Estimate,
  EstimateRequest,
  Generation,
  GenerationList,
  GenerationListParams,
  GenerationRequest,
  ModelList,
  Speech,
  SpeechRequest,
  Status,
  Transcription,
  TranscriptionRequest,
  Upload,
  Usage,
  UsageParams,
} from "./types.js";

const enc = encodeURIComponent;

function preferWait(opts: WaitHeaderOptions | undefined): RequestOptions | undefined {
  if (!opts?.wait) return opts;
  const wait = Math.max(1, Math.min(60, Math.round(opts.wait)));
  return { ...opts, headers: { Prefer: `wait=${wait}`, ...opts.headers } };
}

/** Options of createAndWait / editAndWait / wait. */
export interface PollOptions<T> {
  /** Milliseconds between checks. Default 3000. */
  pollInterval?: number;
  /** Milliseconds to wait in all before giving up with a `wait_timeout` error. Default 1 800 000 (30 minutes). The order keeps running. */
  timeout?: number;
  /** Called with every state seen, the final one included. */
  onProgress?: (job: T) => void | Promise<void>;
  /** Default true: a failed or canceled order throws a TikiAPIError (its `job` is the order). false: it is returned. */
  throwOnFailure?: boolean;
  signal?: AbortSignal;
  /** Timeout of each HTTP request, in milliseconds. */
  requestTimeout?: number;
}

async function poll<T extends { id: string; status: string; error?: unknown }>(
  kind: "generation" | "edit",
  first: T,
  get: (id: string, opts: RequestOptions) => Promise<T>,
  opts: PollOptions<T> = {},
): Promise<T> {
  const interval = Math.max(opts.pollInterval ?? 3000, 0);
  const timeout = opts.timeout ?? 30 * 60_000;
  const deadline = Date.now() + timeout;
  let job = first;
  for (;;) {
    await opts.onProgress?.(job);
    if (isFinalStatus(job.status)) break;
    if (Date.now() + interval > deadline) {
      throw new TikiAPIError({
        code: "wait_timeout",
        message: `The ${kind} ${job.id} is still ${job.status} after ${Math.round(timeout / 1000)} s. It keeps running: check it later by its id.`,
        job,
      });
    }
    await sleep(interval, opts.signal);
    job = await get(job.id, { signal: opts.signal, timeout: opts.requestTimeout });
  }
  if (job.status !== "succeeded" && opts.throwOnFailure !== false) {
    const err = job.error && typeof job.error === "object" ? (job.error as { code?: unknown; message?: unknown }) : undefined;
    throw new TikiAPIError({
      code: typeof err?.code === "string" ? err.code : job.status,
      message: typeof err?.message === "string" ? err.message : `The ${kind} ${job.id} ended ${job.status}.`,
      job,
    });
  }
  return job;
}

class Resource {
  constructor(protected readonly client: APIClient) {}
}

export class Models extends Resource {
  /** The catalog: models, limits and live prices. Open without a key; with one, the prices are your own. */
  list(options?: RequestOptions): Promise<ModelList> {
    return this.client.request({ method: "GET", path: "/v1/models", auth: "optional", retry: true, options });
  }
}

export class Generations extends Resource {
  /** Orders a video, an image, music or a sound effect. Answers at once with an id (or, with `wait`, when ready). */
  create(body: GenerationRequest, options?: WaitHeaderOptions): Promise<Generation> {
    return this.client.request({
      method: "POST",
      path: "/v1/generations",
      body,
      retry: true,
      idempotencyKey: options?.idempotencyKey ?? idempotencyKey(),
      options: preferWait(options),
    });
  }

  /** The price of an order before you place it. Nothing is made or charged. */
  estimate(body: EstimateRequest, options?: RequestOptions): Promise<Estimate> {
    return this.client.request({ method: "POST", path: "/v1/generations/estimate", body, retry: true, options });
  }

  /** Up to 100 orders in one call; one answer per order, in the order sent. */
  batch(body: BatchRequest, options?: OrderOptions): Promise<BatchResult> {
    return this.client.request({
      method: "POST",
      path: "/v1/generations/batch",
      body,
      retry: true,
      idempotencyKey: options?.idempotencyKey ?? idempotencyKey(),
      options,
    });
  }

  /** One order and its result. */
  get(id: string, options?: RequestOptions): Promise<Generation> {
    return this.client.request({ method: "GET", path: `/v1/generations/${enc(id)}`, retry: true, options });
  }

  /** A page of your orders, newest first. Pass `next` from a page as `before` to get the following one. */
  list(params?: GenerationListParams, options?: RequestOptions): Promise<GenerationList> {
    return this.client.request({ method: "GET", path: "/v1/generations", query: { ...params }, retry: true, options });
  }

  /** Every order, newest first, page after page. */
  async *iterate(params?: GenerationListParams, options?: RequestOptions): AsyncGenerator<Generation> {
    let before = params?.before;
    for (;;) {
      const page = await this.list({ ...params, before }, options);
      yield* page.data;
      if (!page.next) return;
      before = page.next;
    }
  }

  /** Cancels an order that is still queued. */
  cancel(id: string, options?: RequestOptions): Promise<Generation> {
    return this.client.request({ method: "POST", path: `/v1/generations/${enc(id)}/cancel`, retry: true, options });
  }

  /** Polls an order until it succeeds, fails or is canceled. */
  async wait(idOrGeneration: string | Generation, options?: PollOptions<Generation>): Promise<Generation> {
    const first =
      typeof idOrGeneration === "string"
        ? await this.get(idOrGeneration, { signal: options?.signal, timeout: options?.requestTimeout })
        : idOrGeneration;
    return poll("generation", first, (id, o) => this.get(id, o), options);
  }

  /** Places an order and polls it until it is finished. */
  async createAndWait(body: GenerationRequest, options?: PollOptions<Generation> & { idempotencyKey?: string }): Promise<Generation> {
    const created = await this.create(body, {
      signal: options?.signal,
      timeout: options?.requestTimeout,
      idempotencyKey: options?.idempotencyKey,
    });
    return this.wait(created, options);
  }
}

export class Uploads extends Resource {
  /**
   * Uploads your own file to use in an order (images, videos, audios, character photos). The link works for 48 hours.
   * `file`: a Blob/File, bytes, or a path on disk (Node, Bun, Deno).
   */
  async create(file: Uploadable, options?: RequestOptions & { contentType?: string; filename?: string }): Promise<Upload> {
    const { blob } = await toBlob(file, options?.filename, options?.contentType);
    return this.client.request({
      method: "POST",
      path: "/v1/uploads",
      rawBody: blob,
      contentType: blob.type || "application/octet-stream",
      options,
    });
  }
}

export interface ChatCompletionCreateParamsNonStreaming extends ChatRequest {
  stream?: false;
}
export interface ChatCompletionCreateParamsStreaming extends ChatRequest {
  stream: true;
}

class Completions extends Resource {
  /** OpenAI's chat format. With `stream: true` the answer is an async iterable of chunks. */
  create(body: ChatCompletionCreateParamsStreaming, options?: RequestOptions): Promise<Stream<ChatCompletionChunk>>;
  create(body: ChatCompletionCreateParamsNonStreaming, options?: RequestOptions): Promise<ChatCompletion>;
  create(body: ChatRequest, options?: RequestOptions): Promise<ChatCompletion | Stream<ChatCompletionChunk>>;
  create(body: ChatRequest, options?: RequestOptions): Promise<ChatCompletion | Stream<ChatCompletionChunk>> {
    const stream = body.stream === true;
    return this.client.request({
      method: "POST",
      path: "/v1/chat/completions",
      body,
      accept: stream ? "text/event-stream" : "application/json",
      as: stream ? "stream" : "auto",
      options,
    });
  }
}

export class Chat extends Resource {
  readonly completions = new Completions(this.client);
}

class Speeches extends Resource {
  /** Reads a text aloud; answers with a link to the MP3. */
  create(body: SpeechRequest, options?: RequestOptions): Promise<Speech> {
    return this.client.request({ method: "POST", path: "/v1/audio/speech", body, options });
  }

  /** Reads a text aloud; answers with the MP3 bytes themselves. */
  createAudio(body: SpeechRequest, options?: RequestOptions): Promise<Uint8Array> {
    return this.client.request({ method: "POST", path: "/v1/audio/speech", body, accept: "audio/mpeg", as: "bytes", options });
  }
}

/** A transcription request: a link in `url`, or the recording itself in `file`. */
export type TranscriptionCreateParams = TranscriptionRequest & {
  /** The recording: a Blob/File, bytes, or a path on disk. Sent as multipart/form-data. */
  file?: Uploadable;
  /** The file's name when `file` is bytes; its extension tells the type. */
  filename?: string;
};

class Transcriptions extends Resource {
  /** Writes down what is said in a recording. text, srt and vtt answer with a string; json and verbose_json with an object. */
  create(body: TranscriptionCreateParams & { response_format: "text" | "srt" | "vtt" }, options?: RequestOptions): Promise<string>;
  create(body: TranscriptionCreateParams, options?: RequestOptions): Promise<Transcription>;
  async create(body: TranscriptionCreateParams, options?: RequestOptions): Promise<Transcription | string> {
    const { file, filename, ...fields } = body;
    if (file === undefined) {
      return this.client.request({ method: "POST", path: "/v1/audio/transcriptions", body: fields, options });
    }
    const { blob, filename: name } = await toBlob(file, filename);
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined || value === null) continue;
      if (Array.isArray(value)) for (const v of value) form.append(`${key}[]`, String(v));
      else form.append(key, String(value));
    }
    form.append("file", blob, name);
    return this.client.request({ method: "POST", path: "/v1/audio/transcriptions", rawBody: form, options });
  }
}

export class Audio extends Resource {
  readonly speech = new Speeches(this.client);
  readonly transcriptions = new Transcriptions(this.client);
}

export class Characters extends Resource {
  /** Saves a person to keep the same in every order. Images: https links or upload ids. */
  create(body: CharacterRequest, options?: RequestOptions): Promise<Character> {
    return this.client.request({ method: "POST", path: "/v1/characters", body, options });
  }

  /** All your saved characters. */
  list(options?: RequestOptions): Promise<CharacterList> {
    return this.client.request({ method: "GET", path: "/v1/characters", retry: true, options });
  }

  get(id: string, options?: RequestOptions): Promise<Character> {
    return this.client.request({ method: "GET", path: `/v1/characters/${enc(id)}`, retry: true, options });
  }

  delete(id: string, options?: RequestOptions): Promise<Deleted> {
    return this.client.request({ method: "DELETE", path: `/v1/characters/${enc(id)}`, retry: true, options });
  }
}

export class Edits extends Resource {
  /** Cuts, joins, reframes or captions your clips. Answers at once with an id (or, with `wait`, when ready). */
  create(body: EditRequest, options?: WaitHeaderOptions): Promise<Edit> {
    return this.client.request({
      method: "POST",
      path: "/v1/edits",
      body,
      retry: true,
      idempotencyKey: options?.idempotencyKey ?? idempotencyKey(),
      options: preferWait(options),
    });
  }

  /** Your edits, newest first. */
  list(params?: EditListParams, options?: RequestOptions): Promise<EditList> {
    return this.client.request({ method: "GET", path: "/v1/edits", query: { ...params }, retry: true, options });
  }

  /** One edit and its result. */
  get(id: string, options?: RequestOptions): Promise<Edit> {
    return this.client.request({ method: "GET", path: `/v1/edits/${enc(id)}`, retry: true, options });
  }

  /** Cancels an edit that is still queued. */
  cancel(id: string, options?: RequestOptions): Promise<Edit> {
    return this.client.request({ method: "POST", path: `/v1/edits/${enc(id)}/cancel`, retry: true, options });
  }

  /** Polls an edit until it succeeds, fails or is canceled. */
  async wait(idOrEdit: string | Edit, options?: PollOptions<Edit>): Promise<Edit> {
    const first = typeof idOrEdit === "string" ? await this.get(idOrEdit, { signal: options?.signal, timeout: options?.requestTimeout }) : idOrEdit;
    return poll("edit", first, (id, o) => this.get(id, o), options);
  }

  /** Places an edit and polls it until it is finished. */
  async editAndWait(body: EditRequest, options?: PollOptions<Edit> & { idempotencyKey?: string }): Promise<Edit> {
    const created = await this.create(body, {
      signal: options?.signal,
      timeout: options?.requestTimeout,
      idempotencyKey: options?.idempotencyKey,
    });
    return this.wait(created, options);
  }

  /** The same as editAndWait. */
  createAndWait(body: EditRequest, options?: PollOptions<Edit> & { idempotencyKey?: string }): Promise<Edit> {
    return this.editAndWait(body, options);
  }
}

export class AccountResource extends Resource {
  /** Your balance and how many orders may run at once. */
  get(options?: RequestOptions): Promise<Account> {
    return this.client.request({ method: "GET", path: "/v1/account", retry: true, options });
  }
}

export class UsageResource extends Resource {
  /** What your live keys ran and paid for. */
  get(params?: UsageParams, options?: RequestOptions): Promise<Usage> {
    return this.client.request({ method: "GET", path: "/v1/usage", query: { ...params }, retry: true, options });
  }
}

export class StatusResource extends Resource {
  /** Whether each group of models works right now. Open without a key. */
  get(options?: RequestOptions): Promise<Status> {
    return this.client.request({ method: "GET", path: "/v1/status", auth: "optional", retry: true, options });
  }
}
