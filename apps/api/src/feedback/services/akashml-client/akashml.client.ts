import type { HttpClient } from "@akashnetwork/http-sdk";
import { z } from "@hono/zod-openapi";
import { isAxiosError } from "axios";
import { handleWhen, IterableBackoff, retry, type RetryPolicy } from "cockatiel";
import { randomUUID } from "node:crypto";
import { addAbortSignal, Readable } from "node:stream";
import { inject, singleton } from "tsyringe";

import { type CreateLogger, LOGGER_FACTORY } from "@src/core";
import { AKASHML_HTTP_CLIENT } from "@src/feedback/providers/akashml-http-client.provider";
import { FEEDBACK_CONFIG, type FeedbackConfig } from "@src/feedback/providers/config.provider";

export const AKASHML_RETRY_DELAYS_MS = [500, 2000];
export const MAX_STREAM_LINE_LENGTH = 1_048_576;

const RETRYABLE_STATUSES = new Set([408, 409, 425, 429, 500, 502, 503, 504, 529]);
const MAX_ERROR_MESSAGE_LENGTH = 200;
const MAX_ERROR_BODY_BYTES = 4_096;
const STREAM_DATA_PREFIX = "data:";
const STREAM_DONE = "[DONE]";

export interface ChatToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ChatTool {
  type: "function";
  function: { name: string; description?: string; parameters: Record<string, unknown> };
}

export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ChatToolCall[] }
  | { role: "tool"; content: string; tool_call_id: string };

export interface ChatCompletionRequest {
  model: string;
  messages: ChatMessage[];
  tools?: ChatTool[];
  tool_choice?: "auto" | "none" | "required" | { type: "function"; function: { name: string } };
  response_format?: { type: "json_object" } | { type: "json_schema"; json_schema: { name: string; strict: boolean; schema: Record<string, unknown> } };
  temperature?: number;
  max_completion_tokens?: number;
  reasoning_effort?: "low" | "medium" | "high";
}

export interface ChatCompletion {
  content: string | null;
  toolCalls: ChatToolCall[];
  finishReason: string | null;
  usage: { promptTokens: number; completionTokens: number } | null;
}

export interface JsonOutputSchema<T> {
  name: string;
  jsonSchema: Record<string, unknown>;
  parser: z.ZodType<T, unknown>;
}

export type JsonCompletionRequest<T> = Omit<ChatCompletionRequest, "response_format" | "tools" | "tool_choice"> & { schema: JsonOutputSchema<T> };

export interface ChatCompletionOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface StreamChatCompletionOptions extends ChatCompletionOptions {
  onContentDelta: (text: string) => Promise<void>;
}

/** Counts every chunk, reasoning included, so a stopped stream still shows how far the model got. */
interface StreamProgress {
  startedAt: number;
  firstChunkAt: number | null;
  chunkCount: number;
}

function timingOf({ startedAt, firstChunkAt }: StreamProgress) {
  return { durationMs: Date.now() - startedAt, firstChunkMs: firstChunkAt === null ? null : firstChunkAt - startedAt };
}

export class AkashMlUnavailableError extends Error {
  name = "AkashMlUnavailableError";

  constructor() {
    super("AkashML is not configured");
  }
}

export class AkashMlRequestError extends Error {
  name = "AkashMlRequestError";

  constructor(
    message: string,
    readonly status: number | undefined
  ) {
    super(message);
  }

  get isRetryable(): boolean {
    return this.status === undefined || RETRYABLE_STATUSES.has(this.status);
  }
}

export class AkashMlOutputError extends Error {
  name = "AkashMlOutputError";
}

const toolCallSchema = z.object({
  id: z.string().nullish(),
  type: z.literal("function"),
  function: z.object({ name: z.string(), arguments: z.string() })
});

const usageSchema = z.object({ prompt_tokens: z.number(), completion_tokens: z.number() });

const chatCompletionResponseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullish(),
          tool_calls: z.array(toolCallSchema).nullish()
        }),
        finish_reason: z.string().nullish()
      })
    )
    .min(1),
  usage: usageSchema.nullish()
});

const toolCallDeltaSchema = z.object({
  index: z.number(),
  id: z.string().nullish(),
  function: z.object({ name: z.string().nullish(), arguments: z.string().nullish() }).nullish()
});

/** Reasoning models also stream `reasoning` or `reasoning_content` deltas; the schema leaves them out so they never reach the answer. */
const chatCompletionChunkSchema = z.object({
  choices: z
    .array(
      z.object({
        delta: z.object({ content: z.string().nullish(), tool_calls: z.array(toolCallDeltaSchema).nullish() }).nullish(),
        finish_reason: z.string().nullish()
      })
    )
    .nullish(),
  usage: usageSchema.nullish(),
  error: z.object({ message: z.string().nullish() }).nullish()
});

type ChatCompletionChunk = z.infer<typeof chatCompletionChunkSchema>;

function toUsage(usage: z.infer<typeof usageSchema> | null | undefined): ChatCompletion["usage"] {
  return usage ? { promptTokens: usage.prompt_tokens, completionTokens: usage.completion_tokens } : null;
}

/** Error messages carry the provider's answer only, because the request config holds the API key and must stay out of logs and job records. */
function toRequestError(error: unknown): AkashMlRequestError {
  if (!isAxiosError(error)) return new AkashMlRequestError(`AkashML request failed: ${String(error)}`, undefined);
  if (!error.response) return new AkashMlRequestError(`AkashML request failed: ${error.code}`, undefined);

  const { status, data } = error.response;
  const apiMessage = typeof data?.error?.message === "string" ? data.error.message.slice(0, MAX_ERROR_MESSAGE_LENGTH) : "";

  return new AkashMlRequestError(`AkashML answered ${status}${apiMessage && `: ${apiMessage}`}`, status);
}

/** Axios stops watching the signal once it rejects, so a stalled error body would outlive the turn unless the signal is tied to it here. */
async function toOpenStreamError(error: unknown, signal: AbortSignal | undefined): Promise<AkashMlRequestError> {
  if (isAxiosError(error) && error.response?.data instanceof Readable) {
    if (signal) addAbortSignal(signal, error.response.data);
    error.response.data = await readJsonErrorBody(error.response.data);
  }

  return toRequestError(error);
}

async function readJsonErrorBody(body: Readable): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;

  try {
    for await (const chunk of body) {
      chunks.push(Buffer.from(chunk));
      size += chunk.length;
      if (size >= MAX_ERROR_BODY_BYTES) break;
    }

    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return undefined;
  }
}

function streamFailureCodeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : String(error);
}

async function* readStreamPayloads(body: Readable): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffered = "";

  try {
    for await (const chunk of body) {
      buffered += decoder.decode(chunk, { stream: true });
      const lines = buffered.split("\n");
      buffered = lines.pop() ?? "";
      if (buffered.length > MAX_STREAM_LINE_LENGTH) throw Object.assign(new Error("Stream line too long"), { code: "ERR_STREAM_LINE_TOO_LONG" });
      yield* payloadsOf(lines);
    }
  } catch (error) {
    throw new AkashMlRequestError(`AkashML stream failed: ${streamFailureCodeOf(error)}`, undefined);
  }

  yield* payloadsOf([buffered + decoder.decode()]);
}

function* payloadsOf(lines: string[]): Generator<string> {
  for (const line of lines) {
    if (line.startsWith(STREAM_DATA_PREFIX)) yield line.slice(STREAM_DATA_PREFIX.length).trim();
  }
}

function parseChunk(payload: string): ChatCompletionChunk {
  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch {
    throw new AkashMlOutputError("AkashML streamed malformed JSON");
  }

  const parsed = chatCompletionChunkSchema.safeParse(json);
  if (!parsed.success) throw new AkashMlOutputError("AkashML streamed an unexpected chunk shape");
  if (parsed.data.error) {
    throw new AkashMlRequestError(`AkashML stream failed: ${parsed.data.error.message?.slice(0, MAX_ERROR_MESSAGE_LENGTH) ?? "unknown error"}`, undefined);
  }

  return parsed.data;
}

/** Some models leave a tool call's id out, and AkashML refuses the next round when a tool result names no call. */
function withToolCallId(call: Omit<ChatToolCall, "id"> & { id?: string | null }): ChatToolCall {
  return { ...call, id: call.id || `call_${randomUUID()}` };
}

function addToolCallDelta(toolCalls: Map<number, ChatToolCall>, delta: z.infer<typeof toolCallDeltaSchema>): void {
  const call = toolCalls.get(delta.index) ?? { id: "", type: "function", function: { name: "", arguments: "" } };
  if (delta.id) call.id = delta.id;
  if (delta.function?.name) call.function.name = delta.function.name;
  call.function.arguments += delta.function?.arguments ?? "";
  toolCalls.set(delta.index, call);
}

/** Tool calls arrive as fragments keyed by `index`, and usage arrives on a last chunk without choices. */
async function readChatCompletionStream(
  body: Readable,
  onContentDelta: StreamChatCompletionOptions["onContentDelta"],
  progress: StreamProgress
): Promise<ChatCompletion> {
  const content: string[] = [];
  const toolCalls = new Map<number, ChatToolCall>();
  let finishReason: string | null = null;
  let usage: ChatCompletion["usage"] = null;
  let isDone = false;

  for await (const payload of readStreamPayloads(body)) {
    if (payload === STREAM_DONE) {
      isDone = true;
      break;
    }

    progress.firstChunkAt ??= Date.now();
    progress.chunkCount++;
    const chunk = parseChunk(payload);
    usage = toUsage(chunk.usage) ?? usage;
    const choice = chunk.choices?.[0];
    finishReason = choice?.finish_reason ?? finishReason;
    choice?.delta?.tool_calls?.forEach(delta => addToolCallDelta(toolCalls, delta));

    const text = choice?.delta?.content;
    if (text) {
      content.push(text);
      await onContentDelta(text);
    }
  }

  if (!isDone && !finishReason) throw new AkashMlRequestError("AkashML stream ended before the completion did", undefined);

  return {
    content: content.join("") || null,
    toolCalls: [...toolCalls.entries()].sort(([a], [b]) => a - b).map(([, call]) => withToolCallId(call)),
    finishReason,
    usage
  };
}

/** Tolerates text around the object, since some models wrap structured output in prose or reasoning. */
export function parseJsonOutput<T>(content: string | null, parser: z.ZodType<T, unknown>): T {
  const start = content?.indexOf("{") ?? -1;
  const end = content?.lastIndexOf("}") ?? -1;
  if (!content || start === -1 || end < start) throw new AkashMlOutputError("AkashML answered without a JSON object");

  let json: unknown;
  try {
    json = JSON.parse(content.slice(start, end + 1));
  } catch {
    throw new AkashMlOutputError("AkashML answered with malformed JSON");
  }

  const result = parser.safeParse(json);
  if (!result.success) {
    throw new AkashMlOutputError(`AkashML answered outside the schema: ${result.error.issues.map(issue => issue.path.join(".") || "(root)").join(", ")}`);
  }

  return result.data;
}

/** OpenAI compatible chat completions on AkashML; callers check `isAvailable` and degrade when no API key is configured. */
@singleton()
export class AkashMlClient {
  readonly #logger: ReturnType<CreateLogger>;
  readonly #retryPolicy: RetryPolicy;

  constructor(
    @inject(AKASHML_HTTP_CLIENT) private readonly httpClient: HttpClient,
    @inject(FEEDBACK_CONFIG) private readonly config: FeedbackConfig,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: AkashMlClient.name });
    this.#retryPolicy = retry(
      handleWhen(error => error instanceof AkashMlRequestError && error.isRetryable),
      { maxAttempts: AKASHML_RETRY_DELAYS_MS.length, backoff: new IterableBackoff(AKASHML_RETRY_DELAYS_MS) }
    );
  }

  isAvailable(): boolean {
    return !!this.config.AKASHML_API_KEY;
  }

  async createChatCompletion(request: ChatCompletionRequest, options: ChatCompletionOptions = {}): Promise<ChatCompletion> {
    if (!this.isAvailable()) throw new AkashMlUnavailableError();

    const data = await this.#retryPolicy.execute(() => this.#post(request, options), options.signal);
    const parsed = chatCompletionResponseSchema.safeParse(data);
    if (!parsed.success) throw new AkashMlOutputError("AkashML answered with an unexpected completion shape");

    const [choice] = parsed.data.choices;
    const usage = parsed.data.usage ? { promptTokens: parsed.data.usage.prompt_tokens, completionTokens: parsed.data.usage.completion_tokens } : null;
    this.#logger.info({ event: "AKASHML_COMPLETION", model: request.model, finishReason: choice.finish_reason ?? null, usage });

    return {
      content: choice.message.content ?? null,
      toolCalls: choice.message.tool_calls?.map(withToolCallId) ?? [],
      finishReason: choice.finish_reason ?? null,
      usage
    };
  }

  /** Retries only the request that opens the stream, since text already handed to `onContentDelta` cannot be taken back. */
  async streamChatCompletion(request: ChatCompletionRequest, { onContentDelta, ...options }: StreamChatCompletionOptions): Promise<ChatCompletion> {
    if (!this.isAvailable()) throw new AkashMlUnavailableError();

    const progress: StreamProgress = { startedAt: Date.now(), firstChunkAt: null, chunkCount: 0 };

    try {
      const completion = await this.#streamCompletion(request, options, onContentDelta, progress);
      this.#logger.info({
        event: "AKASHML_COMPLETION",
        model: request.model,
        finishReason: completion.finishReason,
        usage: completion.usage,
        ...timingOf(progress)
      });

      return completion;
    } catch (error) {
      this.#logger.info({
        event: "AKASHML_COMPLETION_STOPPED",
        model: request.model,
        aborted: options.signal?.aborted ?? false,
        streamedChunks: progress.chunkCount,
        ...timingOf(progress)
      });
      throw error;
    }
  }

  async completeJson<T>({ schema, ...request }: JsonCompletionRequest<T>, options?: ChatCompletionOptions): Promise<T> {
    const { content } = await this.createChatCompletion(
      { ...request, response_format: { type: "json_schema", json_schema: { name: schema.name, strict: true, schema: schema.jsonSchema } } },
      options
    );

    return parseJsonOutput(content, schema.parser);
  }

  async #streamCompletion(
    request: ChatCompletionRequest,
    options: ChatCompletionOptions,
    onContentDelta: StreamChatCompletionOptions["onContentDelta"],
    progress: StreamProgress
  ): Promise<ChatCompletion> {
    const body = await this.#retryPolicy.execute(() => this.#openStream(request, options), options.signal);
    const destroyOnAbort = () => body.destroy(options.signal?.reason);
    options.signal?.addEventListener("abort", destroyOnAbort, { once: true });

    try {
      return await readChatCompletionStream(body, onContentDelta, progress);
    } finally {
      options.signal?.removeEventListener("abort", destroyOnAbort);
    }
  }

  async #post(request: ChatCompletionRequest, { timeoutMs, signal }: ChatCompletionOptions): Promise<unknown> {
    try {
      const response = await this.httpClient.post("/chat/completions", request, { timeout: timeoutMs, signal });

      return response.data;
    } catch (error) {
      throw toRequestError(error);
    }
  }

  async #openStream(request: ChatCompletionRequest, { timeoutMs, signal }: ChatCompletionOptions): Promise<Readable> {
    try {
      const response = await this.httpClient.post<Readable>(
        "/chat/completions",
        { ...request, stream: true, stream_options: { include_usage: true } },
        { timeout: timeoutMs, signal, responseType: "stream", headers: { Accept: "text/event-stream" } }
      );

      return response.data;
    } catch (error) {
      throw await toOpenStreamError(error, signal);
    }
  }
}
