/**
 * OpenAI image call for concept renderings.
 *
 * Uses the Images API directly (no SDK): `images/edits` when reference images
 * are attached (the site plan, and an earlier render to keep views of the same
 * house consistent), `images/generations` otherwise. JPEG output keeps each
 * image to a few hundred KB.
 *
 * Checked against the API reference on 2026-12-01: JSON bodies take
 * `images: [{ image_url }]` with https or base64 data URLs, up to 16 images.
 */

export const DEFAULT_IMAGE_MODEL = "gpt-image-2.6-flare";
export const DEFAULT_IMAGE_QUALITY = "medium";
export const DEFAULT_IMAGE_SIZE = "1536x1024";
/** The docs say complex prompts can take up to two minutes. */
const REQUEST_TIMEOUT_MS = 210_000;

/** $ per million tokens (GPT Image 2.5/2.6 list prices). */
const PRICE = { imageOut: 30, imageIn: 8, textIn: 5 };

export function imageModel(): string {
  return process.env.OPENAI_IMAGE_MODEL || DEFAULT_IMAGE_MODEL;
}

export function imageQuality(): string {
  return process.env.OPENAI_IMAGE_QUALITY || DEFAULT_IMAGE_QUALITY;
}

export function renderingEnabled(): boolean {
  return Boolean(process.env.OPENAI_API_KEY);
}

export class RenderError extends Error {
  constructor(
    message: string,
    readonly code: "no_api_key" | "moderation_blocked" | "timeout" | "api_error" | "empty",
    readonly status?: number,
  ) {
    super(message);
    this.name = "RenderError";
  }
}

export interface GeneratedImage {
  b64: string;
  mime: string;
  model: string;
  quality: string;
  size: string;
  costUsd: number | null;
}

interface ImagesResponse {
  data?: Array<{ b64_json?: string }>;
  output_format?: string;
  quality?: string;
  size?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    input_tokens_details?: { image_tokens?: number; text_tokens?: number };
  };
  error?: { message?: string; code?: string; type?: string };
}

export function estimateImageCostUsd(usage: ImagesResponse["usage"]): number | null {
  if (!usage) return null;
  const imgIn = usage.input_tokens_details?.image_tokens ?? 0;
  const textIn = usage.input_tokens_details?.text_tokens ?? Math.max(0, (usage.input_tokens ?? 0) - imgIn);
  const usd = ((usage.output_tokens ?? 0) * PRICE.imageOut + imgIn * PRICE.imageIn + textIn * PRICE.textIn) / 1_000_000;
  return Math.round(usd * 1000) / 1000;
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

/**
 * Generate one image. `references` are data URLs (or https URLs) of images the
 * model should look at — layout plan first, earlier render second.
 */
export async function generateImage(
  args: { prompt: string; references?: string[]; size?: string; model?: string; quality?: string },
  opts: { fetchImpl?: FetchLike; apiKey?: string; timeoutMs?: number } = {},
): Promise<GeneratedImage> {
  const apiKey = opts.apiKey ?? process.env.OPENAI_API_KEY;
  if (!apiKey) throw new RenderError("OPENAI_API_KEY is not set", "no_api_key");
  const model = args.model ?? imageModel();
  const quality = args.quality ?? imageQuality();
  const size = args.size ?? DEFAULT_IMAGE_SIZE;
  const refs = (args.references ?? []).filter(Boolean).slice(0, 16);

  const body: Record<string, unknown> = {
    model,
    prompt: args.prompt.slice(0, 32_000),
    size,
    quality,
    n: 1,
    output_format: "jpeg",
    output_compression: 88,
  };
  if (refs.length) body.images = refs.map((image_url) => ({ image_url }));
  const url = `https://api.openai.com/v1/images/${refs.length ? "edits" : "generations"}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? REQUEST_TIMEOUT_MS);
  const doFetch: FetchLike = opts.fetchImpl ?? ((u, init) => fetch(u, init));
  let res: Awaited<ReturnType<FetchLike>>;
  let data: ImagesResponse;
  try {
    res = await doFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    data = (await res.json().catch(() => ({}))) as ImagesResponse;
  } catch (e) {
    if (controller.signal.aborted) throw new RenderError("The image took too long to generate", "timeout");
    throw new RenderError(`Image request failed: ${(e as Error).message}`, "api_error");
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok || data.error) {
    const code = data.error?.code === "moderation_blocked" ? "moderation_blocked" : "api_error";
    const msg =
      code === "moderation_blocked"
        ? "The image service declined this request. Change the notes or style and try again."
        : `Image service error (${res.status}): ${data.error?.message ?? "unknown"}`;
    throw new RenderError(msg, code, res.status);
  }
  const b64 = data.data?.[0]?.b64_json;
  if (!b64) throw new RenderError("The image service returned no image", "empty", res.status);

  return {
    b64,
    mime: `image/${data.output_format === "png" ? "png" : data.output_format === "webp" ? "webp" : "jpeg"}`,
    model,
    quality: data.quality ?? quality,
    size: data.size ?? size,
    costUsd: estimateImageCostUsd(data.usage),
  };
}
