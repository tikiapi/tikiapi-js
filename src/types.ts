// Friendly names for the shapes in the OpenAPI document (src/generated/openapi.ts).
import type { components, operations } from "./generated/openapi.js";

type Schemas = components["schemas"];

export type GenerationRequest = Schemas["GenerationRequest"];
export type EstimateRequest = Schemas["EstimateRequest"];
export type BatchRequest = Schemas["BatchRequest"];
export type ChatRequest = Schemas["ChatRequest"];
export type SpeechRequest = Schemas["SpeechRequest"];
export type TranscriptionRequest = Schemas["TranscriptionRequest"];
export type CharacterRequest = Schemas["CharacterRequest"];
export type EditRequest = Schemas["EditRequest"];

export type ModelList = Schemas["ModelList"];
export type Model = ModelList["data"][number];
export type Generation = Schemas["Generation"];
export type GenerationList = Schemas["GenerationList"];
export type GenerationStatus = Generation["status"];
export type GenerationOutput = Generation["outputs"][number];
export type Estimate = Schemas["Estimate"];
export type BatchResult = Schemas["BatchResult"];
export type Upload = Schemas["Upload"];
export type Speech = Schemas["Speech"];
export type Character = Schemas["Character"];
export type CharacterList = Schemas["CharacterList"];
export type Deleted = Schemas["Deleted"];
export type Edit = Schemas["Edit"];
export type EditList = Schemas["EditList"];
export type Account = Schemas["Account"];
export type Usage = Schemas["Usage"];
export type Status = Schemas["Status"];
export type ErrorBody = Schemas["Error"];

export type GenerationListParams = NonNullable<operations["listGenerations"]["parameters"]["query"]>;
export type UsageParams = NonNullable<operations["getUsage"]["parameters"]["query"]>;

/** GET /v1/edits pages like GET /v1/generations. */
export interface EditListParams {
  limit?: number;
  before?: string;
}

/** An OpenAI-shaped chat completion. Other fields the model returns are kept. */
export interface ChatCompletion {
  id: string;
  object: "chat.completion";
  created: number;
  model: string;
  choices: Array<{
    index: number;
    message: { role: string; content: string | null; [key: string]: unknown };
    finish_reason: string | null;
    [key: string]: unknown;
  }>;
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number; [key: string]: unknown };
  [key: string]: unknown;
}

/** One chunk of a streamed chat completion (stream: true). */
export interface ChatCompletionChunk {
  id: string;
  object: "chat.completion.chunk";
  created: number;
  model: string;
  choices: Array<{
    index: number;
    delta: { role?: string; content?: string | null; [key: string]: unknown };
    finish_reason: string | null;
    [key: string]: unknown;
  }>;
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number; [key: string]: unknown } | null;
  [key: string]: unknown;
}

/** A transcript in json or verbose_json. With text, srt or vtt the answer is a plain string. */
export interface Transcription {
  text: string;
  [key: string]: unknown;
}
