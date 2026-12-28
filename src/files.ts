/**
 * A file to send: a Blob or File, bytes (Buffer, Uint8Array, ArrayBuffer), or, on Node, Bun and Deno, a path on disk.
 */
export type Uploadable = Blob | ArrayBuffer | ArrayBufferView | string;

const TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  heic: "image/heic",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  flac: "audio/flac",
};

/** The content type a file name suggests, or undefined. */
export function typeFromName(name: string | undefined): string | undefined {
  const ext = name?.split(/[\\/]/).pop()?.split(".").pop()?.toLowerCase();
  return ext ? TYPES[ext] : undefined;
}

/** Turns any Uploadable into a Blob and a file name. */
export async function toBlob(file: Uploadable, filename?: string, contentType?: string): Promise<{ blob: Blob; filename: string }> {
  if (typeof file === "string") {
    const bytes = await readPath(file);
    const name = filename ?? file.split(/[\\/]/).pop() ?? "file";
    return { blob: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: contentType ?? typeFromName(name) ?? "application/octet-stream" }), filename: name };
  }
  if (typeof Blob !== "undefined" && file instanceof Blob) {
    const ownName = (file as Blob & { name?: unknown }).name;
    const name = filename ?? (typeof ownName === "string" && ownName ? ownName : "file");
    const type = contentType ?? (file.type || typeFromName(name));
    const blob = type && type !== file.type ? new Blob([file], { type }) : file;
    return { blob, filename: name };
  }
  if (file instanceof ArrayBuffer || ArrayBuffer.isView(file)) {
    const name = filename ?? "file";
    const view = file instanceof ArrayBuffer ? new Uint8Array(file) : new Uint8Array(file.buffer, file.byteOffset, file.byteLength);
    return { blob: new Blob([view as Uint8Array<ArrayBuffer>], { type: contentType ?? typeFromName(name) ?? "application/octet-stream" }), filename: name };
  }
  throw new TypeError("tikiapi: a file must be a Blob, a Buffer/Uint8Array/ArrayBuffer, or a path.");
}

async function readPath(path: string): Promise<Uint8Array> {
  // Kept out of sight of browser bundlers: only server runtimes have a file system.
  const name = "node:fs/promises";
  let fs: { readFile(path: string): Promise<Uint8Array> };
  try {
    fs = await import(/* webpackIgnore: true */ /* @vite-ignore */ name);
  } catch {
    throw new TypeError("tikiapi: reading a file by its path needs Node, Bun or Deno. Pass a Blob or bytes instead.");
  }
  return fs.readFile(path);
}
