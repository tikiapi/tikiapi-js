import { APIClient, type ClientOptions } from "./core.js";
import {
  AccountResource,
  Audio,
  Characters,
  Chat,
  Edits,
  Generations,
  Models,
  StatusResource,
  Uploads,
  UsageResource,
} from "./resources.js";

/**
 * The TikiAPI client.
 *
 * ```ts
 * import TikiAPI from "tikiapi";
 * const client = new TikiAPI(); // reads TIKIAPI_API_KEY
 * const video = await client.generations.createAndWait({ model: "seedance-2.6", prompt: "…", duration: 5 });
 * console.log(video.outputs[0]?.url);
 * ```
 */
export class TikiAPI extends APIClient {
  readonly models = new Models(this);
  readonly generations = new Generations(this);
  readonly uploads = new Uploads(this);
  readonly chat = new Chat(this);
  readonly audio = new Audio(this);
  readonly characters = new Characters(this);
  readonly edits = new Edits(this);
  readonly account = new AccountResource(this);
  readonly usage = new UsageResource(this);
  readonly status = new StatusResource(this);

  constructor(options: ClientOptions = {}) {
    super(options);
  }
}

export default TikiAPI;

export { DEFAULT_BASE_URL, VERSION, isFinalStatus } from "./core.js";
export type { ClientOptions, OrderOptions, RequestOptions, WaitHeaderOptions } from "./core.js";
export { TikiAPIError } from "./error.js";
export { Stream } from "./streaming.js";
export type { Uploadable } from "./files.js";
export type {
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionCreateParamsStreaming,
  PollOptions,
  TranscriptionCreateParams,
} from "./resources.js";
export type * from "./types.js";
export type { components, operations, paths } from "./generated/openapi.js";
