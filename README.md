<p align="center"><a href="https://tikiapi.com"><img src="https://raw.githubusercontent.com/tikiapi/tikiapi-js/main/.github/assets/banner-light.webp" alt="TikiAPI for JavaScript: cheaper video generation API" width="100%"></a></p>

# TikiAPI for JavaScript and TypeScript

Cheaper video generation API: Seedance, Kling, Wan, Gemini Omni and more.

The official client for [TikiAPI](https://tikiapi.com): video, images, music, speech and chat in one API, pay per use.
Typed from the [OpenAPI document](https://api.tikiapi.com/openapi.json), no runtime dependencies, ESM and CommonJS.
Runs on Node 18+, Bun, Deno and edge runtimes (anything with `fetch`).

[![npm](https://img.shields.io/npm/v/tikiapi)](https://www.npmjs.com/package/tikiapi)
[![CI](https://github.com/tikiapi/tikiapi-js/actions/workflows/ci.yml/badge.svg)](https://github.com/tikiapi/tikiapi-js/actions/workflows/ci.yml)

## Install

```sh
npm install tikiapi
```

Get a key in your [dashboard](https://tikiapi.com/dashboard). A test key (`tk_test_…`) returns sample results and is never charged, so you
can build your integration before you pay for anything.

```sh
export TIKIAPI_API_KEY=tk_live_...
```

## Quick start: a video

```ts
import TikiAPI from "tikiapi";

const client = new TikiAPI(); // reads TIKIAPI_API_KEY

const video = await client.generations.createAndWait({
  model: "seedance-2.6",
  prompt: "A golden retriever surfing a wave at sunset, slow motion",
  duration: 5,
  aspect_ratio: "9:16",
});
console.log(video.outputs[0]?.url); // links are temporary: download the file
```

`createAndWait` places the order and checks it every 3 seconds until it is ready. A failed order throws a
`TikiAPIError` and costs nothing.

Model ids and prices change: read them from `client.models.list()` or [tikiapi.com/models](https://tikiapi.com/models).

## More video

Kling from a first frame (your own picture, uploaded first):

```ts
const photo = await client.uploads.create("./portrait.jpg"); // a path, a Blob or a Buffer
const clip = await client.generations.createAndWait({
  model: "kling-4.5",
  prompt: "She turns to the camera and smiles",
  images: [photo.id],
  image_mode: "first_frame",
  duration: 5,
});
```

Wan with reference images, followed as it runs:

```ts
const clip = await client.generations.createAndWait(
  { model: "wan-3.0", prompt: "The product spins on a marble table", images: ["https://example.com/bottle.png"], duration: 5 },
  { onProgress: (g) => console.log(g.status), timeout: 20 * 60_000 },
);
```

See the price first. Nothing is made or charged:

```ts
const { price, can_order_now } = await client.generations.estimate({ model: "seedance-2.6", duration: 10, resolution: "1080p" });
```

## An image

```ts
const image = await client.generations.createAndWait({
  model: "nano-banana-3",
  prompt: "A neon tiki bar on a beach at night, poster style",
  aspect_ratio: "1:1",
  resolution: "2K",
});
console.log(image.outputs[0]?.url);
```

## Chat

OpenAI's format, on any text model in the catalog:

```ts
const reply = await client.chat.completions.create({
  model: "claude-sonnet-5.6",
  messages: [{ role: "user", content: "Write a 10-word hook for a surfing video." }],
});
console.log(reply.choices[0]?.message.content);

const stream = await client.chat.completions.create({ model: "claude-sonnet-5.6", messages: [{ role: "user", content: "Hi" }], stream: true });
for await (const chunk of stream) process.stdout.write(chunk.choices[0]?.delta.content ?? "");
```

## All resources

| Call | What it does |
|---|---|
| `client.models.list()` | Models, limits and live prices (works without a key; with one, the prices are yours) |
| `client.generations.create(req, { wait?, idempotencyKey? })` | Order a video, an image, music or a sound effect; answers at once with an id |
| `client.generations.createAndWait(req, { pollInterval?, timeout?, onProgress? })` | Order and wait for the result |
| `client.generations.wait(idOrGeneration, opts?)` | Wait for an order you already placed |
| `client.generations.estimate(req)` | The price of an order before you place it |
| `client.generations.batch({ orders })` | Up to 100 orders in one call |
| `client.generations.get(id)` / `.list({ limit?, before?, end_user? })` / `.iterate()` / `.cancel(id)` | Your orders |
| `client.uploads.create(file)` | Upload a file (path, Blob or bytes); use its `id` or `url` in `images`, `videos`, `audios` |
| `client.chat.completions.create(req)` | Chat; `stream: true` gives an async iterable of chunks |
| `client.audio.speech.create(req)` / `.createAudio(req)` | Text to speech: a link to the MP3, or the MP3 bytes |
| `client.audio.transcriptions.create({ model, url } \| { model, file })` | Speech to text; `text`, `srt` and `vtt` come back as strings |
| `client.characters.create/list/get/delete` | Save a person to keep the same face in every order (`character_id`) |
| `client.edits.create/list/get/cancel`, `client.edits.editAndWait(req)` | Cut, join, reframe or caption your clips |
| `client.account.get()` | Balance and how many orders may run at once |
| `client.usage.get({ from?, to?, group_by? })` | What your live keys ran and paid for |
| `client.status.get()` | Whether each group of models works right now |

Every request and answer is typed. The types are exported too: `Generation`, `GenerationRequest`, `Model`, `Account` and
the rest, plus the raw `paths` and `components` from the OpenAPI document.

Every call takes a last `options` argument: `{ signal, timeout, maxRetries, headers }`.

## Errors

Every failure is a `TikiAPIError`:

```ts
import TikiAPI, { TikiAPIError } from "tikiapi";

try {
  await client.generations.create({ model: "seedance-2.6", prompt: "…" });
} catch (err) {
  if (err instanceof TikiAPIError) {
    console.log(err.status, err.code, err.message, err.requestId); // e.g. 402 insufficient_balance
  }
}
```

`err.code` is the API's [error code](https://tikiapi.com/docs/errors); `err.hint`, `err.path` and `err.retryable` say what
to do about it. Errors that happen before an answer use the client's own codes: `connection_error`, `request_timeout`,
`aborted`, `missing_api_key`, and `wait_timeout` when `createAndWait` runs out of time (the order keeps running; its last
state is in `err.job`).

Safe calls are retried twice with backoff on network errors, 429 and 5xx (respecting `Retry-After`): reads, estimates,
cancels, and orders, which always carry an `Idempotency-Key` so a retry never orders or charges twice. Chat, speech,
transcription, uploads and new characters are not retried. Change it with `new TikiAPI({ maxRetries })`.

## Configuration

```ts
const client = new TikiAPI({
  apiKey: "tk_live_...", // default: TIKIAPI_API_KEY
  baseURL: "https://api.tikiapi.com", // default: TIKIAPI_BASE_URL or this
  timeout: 600_000, // ms per request
  maxRetries: 2,
  fetch: customFetch, // optional
});
```

Keep your key on your server: anyone who sees it can spend your balance.

## Links

- Docs: [tikiapi.com/docs](https://tikiapi.com/docs)
- MCP server for Claude, Cursor and other agents: [tikiapi.com/mcp](https://tikiapi.com/mcp)
- Models and prices: [tikiapi.com/models](https://tikiapi.com/models)
- OpenAPI: [api.tikiapi.com/openapi.json](https://api.tikiapi.com/openapi.json)

## License

MIT
