/**
 * The studio's own client for a model server chosen by the user: any OpenAI-compatible
 * "chat completions" service (OpenRouter, OpenAI, Ollama, LM Studio and others) or an
 * Anthropic-compatible "messages" service. The model decides; this code only passes its tool calls
 * to the studio's MCP server and returns the results.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import path from 'node:path';
import { Agent, fetch } from 'undici';
import type { ApiFormat } from '../../shared/types';
import { newId, readJson, writeJson } from '../files';
import { clip, TOOL_TIMEOUT_SECONDS, type AgentAdapter, type Endpoint, type RunContext, type RunOutcome } from './types';

/** Slow local models can take many minutes to answer. The run's own time limit still applies. */
const patient = new Agent({ headersTimeout: 0, bodyTimeout: 0 });
const TOOL_TEXT_LIMIT = 40_000;
/** The same failing call this many times in a row means the model is stuck, not working. */
export const REPEATED_FAILURE_LIMIT = 15;
const IMAGES_KEPT = 6;
const HISTORY_LIMIT = 900_000;

export interface ToolSpec {
  name: string;
  description: string;
  schema: Record<string, unknown>;
}

interface Call {
  id: string;
  name: string;
  /** Null when the model sent arguments that are not valid JSON. */
  args: Record<string, unknown> | null;
}

interface Image {
  mimeType: string;
  data: string;
}

/** The conversation, independent of the service's wire format. */
export type Turn =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text: string; calls: Call[] }
  | { role: 'tools'; results: { id: string; name: string; text: string; isError: boolean; images: Image[] }[] };

export function apiUrl(baseUrl: string, format: ApiFormat, what: 'chat' | 'models'): string {
  const base = baseUrl.replace(/\/+$/, '');
  if (format === 'openai') return `${base}/${what === 'chat' ? 'chat/completions' : 'models'}`;
  const versioned = /\/v1$/.test(base) ? base : `${base}/v1`;
  return `${versioned}/${what === 'chat' ? 'messages' : 'models'}`;
}

export function apiHeaders(endpoint: Endpoint): Record<string, string> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (endpoint.format === 'anthropic') {
    headers['anthropic-version'] = '2023-06-01';
    if (endpoint.apiKey) headers['x-api-key'] = endpoint.apiKey;
    // Gateways that imitate Anthropic usually expect a bearer token instead.
    if (endpoint.apiKey && !new URL(endpoint.baseUrl).hostname.endsWith('anthropic.com')) {
      headers.authorization = `Bearer ${endpoint.apiKey}`;
    }
  } else if (endpoint.apiKey) {
    headers.authorization = `Bearer ${endpoint.apiKey}`;
  }
  return headers;
}

export function requestBody(
  format: ApiFormat,
  model: string,
  system: string,
  turns: Turn[],
  tools: ToolSpec[],
  vision: boolean,
): Record<string, unknown> {
  // Only the newest images are re-sent; older ones would fill the model's context.
  let budget = vision ? IMAGES_KEPT : 0;
  const keep = new Set<Image>();
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const turn = turns[i]!;
    if (turn.role !== 'tools') continue;
    for (const result of [...turn.results].reverse()) {
      for (const image of [...result.images].reverse()) if (budget-- > 0) keep.add(image);
    }
  }
  const missing = (images: Image[]) => {
    const dropped = images.filter((i) => !keep.has(i)).length;
    return dropped ? `\n[${dropped} image(s) not shown${vision ? ' (older)' : ': image viewing is off'}]` : '';
  };

  if (format === 'anthropic') {
    const messages = turns.map((turn) => {
      if (turn.role === 'user') return { role: 'user', content: turn.text };
      if (turn.role === 'assistant') {
        return {
          role: 'assistant',
          content: [
            ...(turn.text ? [{ type: 'text', text: turn.text }] : []),
            ...turn.calls.map((c) => ({ type: 'tool_use', id: c.id, name: c.name, input: c.args ?? {} })),
          ],
        };
      }
      return {
        role: 'user',
        content: turn.results.map((r) => ({
          type: 'tool_result',
          tool_use_id: r.id,
          is_error: r.isError,
          content: [
            { type: 'text', text: `${r.text}${missing(r.images)}` || '(empty)' },
            ...r.images
              .filter((i) => keep.has(i))
              .map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mimeType, data: i.data } })),
          ],
        })),
      };
    });
    return {
      model,
      max_tokens: 16_000,
      system,
      messages,
      tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema })),
    };
  }

  const messages: Record<string, unknown>[] = [{ role: 'system', content: system }];
  for (const turn of turns) {
    if (turn.role === 'user') messages.push({ role: 'user', content: turn.text });
    else if (turn.role === 'assistant') {
      messages.push({
        role: 'assistant',
        content: turn.text || null,
        ...(turn.calls.length && {
          tool_calls: turn.calls.map((c) => ({
            id: c.id,
            type: 'function',
            function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) },
          })),
        }),
      });
    } else {
      for (const result of turn.results) {
        messages.push({ role: 'tool', tool_call_id: result.id, content: `${result.text}${missing(result.images)}` || '(empty)' });
      }
      // This format only allows pictures in user messages, so they follow all the tool replies.
      const pictures = turn.results.flatMap((r) => r.images.filter((i) => keep.has(i)).map((image) => ({ name: r.name, image })));
      if (pictures.length) {
        messages.push({
          role: 'user',
          content: [
            { type: 'text', text: `Images returned by: ${[...new Set(pictures.map((p) => p.name))].join(', ')}` },
            ...pictures.map((p) => ({ type: 'image_url', image_url: { url: `data:${p.image.mimeType};base64,${p.image.data}` } })),
          ],
        });
      }
    }
  }
  return {
    model,
    messages,
    tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } })),
  };
}

export interface Reply {
  text: string;
  calls: Call[];
  truncated: boolean;
  inputTokens: number;
  outputTokens: number;
}

function parseArgs(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'object' && value !== null) return value as Record<string, unknown>;
  if (value === undefined || value === '') return {};
  try {
    const parsed: unknown = JSON.parse(String(value));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function parseReply(format: ApiFormat, body: any): Reply {
  if (format === 'anthropic') {
    if (!Array.isArray(body?.content)) throw new Error(`The server's reply has no content: ${clip(body, 600)}`);
    return {
      text: body.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n'),
      calls: body.content
        .filter((b: any) => b.type === 'tool_use')
        .map((b: any) => ({ id: String(b.id), name: String(b.name), args: parseArgs(b.input) })),
      truncated: body.stop_reason === 'max_tokens',
      inputTokens: body.usage?.input_tokens ?? 0,
      outputTokens: body.usage?.output_tokens ?? 0,
    };
  }
  const choice = body?.choices?.[0];
  if (!choice?.message) throw new Error(`The server's reply has no message: ${clip(body, 600)}`);
  const content = choice.message.content;
  return {
    text: Array.isArray(content) ? content.map((c: any) => c.text ?? '').join('') : (content ?? ''),
    calls: (choice.message.tool_calls ?? []).map((c: any) => ({
      id: String(c.id || newId('call')),
      name: String(c.function?.name),
      args: parseArgs(c.function?.arguments),
    })),
    truncated: choice.finish_reason === 'length',
    inputTokens: body.usage?.prompt_tokens ?? 0,
    outputTokens: body.usage?.completion_tokens ?? 0,
  };
}

/** Blanks old tool output when the conversation grows too large to send. */
export function trimHistory(turns: Turn[], limit = HISTORY_LIMIT): void {
  const size = () =>
    turns.reduce((n, t) => n + (t.role === 'tools' ? t.results.reduce((m, r) => m + r.text.length, 0) : t.text.length), 0);
  for (let i = 0; i < turns.length - 4 && size() > limit; i += 1) {
    const turn = turns[i]!;
    if (turn.role !== 'tools') continue;
    for (const result of turn.results) {
      result.text = '[older output removed to save space]';
      result.images = [];
    }
  }
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
  });

async function ask(context: RunContext, body: object, signal: AbortSignal): Promise<any> {
  const { endpoint } = context;
  const url = apiUrl(endpoint.baseUrl, endpoint.format, 'chat');
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(url, {
      method: 'POST',
      headers: apiHeaders(endpoint),
      body: JSON.stringify(body),
      signal,
      dispatcher: patient,
      // A redirect could carry the key to another server.
      redirect: 'error',
    }).catch((error: Error & { cause?: Error }) => {
      throw new Error(`Could not reach ${url}: ${error.cause?.message ?? error.message}`);
    });
    const text = await response.text();
    if (response.ok) {
      try {
        return JSON.parse(text);
      } catch {
        throw new Error(`${url} did not answer with JSON. Check the base URL. It said: ${clip(text, 300)}`);
      }
    }
    if ((response.status === 429 || response.status >= 500) && attempt < 3) {
      const wait = Math.min(Number(response.headers.get('retry-after')) || 2 ** attempt * 2, 60);
      context.emit({ kind: 'notice', text: `The model server answered ${response.status}. Trying again in ${wait} s.` });
      await sleep(wait * 1000, signal);
      if (!signal.aborted) continue;
    }
    const hint =
      response.status === 401 || response.status === 403
        ? ' Check the API key.'
        : response.status === 404
          ? ' Check the base URL (OpenAI-style addresses usually end in /v1) and the model name.'
          : '';
    const safe = endpoint.apiKey ? text.replaceAll(endpoint.apiKey, '[key]') : text;
    throw new ServiceError(response.status, `The model server answered ${response.status}.${hint} ${clip(safe, 600)}`);
  }
}

class ServiceError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export const customAdapter: AgentAdapter = {
  id: 'custom',
  async start(context) {
    const abort = new AbortController();
    const sessionId = context.resumeSessionId ?? newId('session');
    if (!/^session-[a-f0-9]{12}$/.test(sessionId)) throw new Error('That saved session cannot be resumed.');
    const sessionFile = path.join(context.cwd, 'state', 'sessions', `${sessionId}.json`);

    const conversation = async (): Promise<RunOutcome> => {
      if (!context.endpoint.baseUrl || !context.model) throw new Error('Set the base URL and model for the custom model in Settings.');
      const client = new Client({ name: 'the-game-gem-custom-model', version: '0.1.0' });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(context.mcp.url), {
          requestInit: { headers: { Authorization: `Bearer ${context.mcp.token}` } },
        }),
      );
      try {
        const tools: ToolSpec[] = (await client.listTools()).tools.map((t) => {
          const { $schema: _ignored, ...schema } = t.inputSchema as Record<string, unknown>;
          return { name: t.name, description: t.description ?? '', schema };
        });
        const turns: Turn[] = context.resumeSessionId ? await readJson<Turn[]>(sessionFile, []) : [];
        turns.push({ role: 'user', text: context.prompt });
        context.emit({ kind: 'session', sessionId });
        const system = `${context.instructions}\n\nYou can act only through the provided tools. When your work is finished, reply with a short summary and no tool call.`;
        let vision = context.settings.custom.vision;
        let input = 0;
        let output = 0;
        const usage = () => `${input} input / ${output} output tokens`;

        let repeated = '';
        let repeats = 0;
        while (!abort.signal.aborted) {
          trimHistory(turns);
          const send = () => requestBody(context.endpoint.format, context.model, system, turns, tools, vision);
          let raw: unknown;
          try {
            raw = await ask(context, send(), abort.signal);
          } catch (error) {
            const refusedImages =
              vision && error instanceof ServiceError && error.status >= 400 && error.status < 500 && /image|vision|multimodal/i.test(error.message);
            if (!refusedImages) throw error;
            vision = false;
            context.emit({ kind: 'notice', text: 'This model does not accept images, so it will work without seeing renders. Visual quality cannot be judged.' });
            raw = await ask(context, send(), abort.signal);
          }
          const reply = parseReply(context.endpoint.format, raw);
          input += reply.inputTokens;
          output += reply.outputTokens;
          turns.push({ role: 'assistant', text: reply.text, calls: reply.calls });
          if (reply.text.trim()) context.emit({ kind: 'message', text: reply.text });

          if (!reply.calls.length) {
            await writeJson(sessionFile, turns);
            const ok = !reply.truncated && Boolean(reply.text.trim());
            context.emit({ kind: 'result', ok, text: reply.text, usage: usage() });
            return {
              ok,
              error: ok ? '' : reply.truncated ? 'The reply was cut off at the model’s length limit.' : 'The model sent an empty reply.',
            };
          }

          const results: Extract<Turn, { role: 'tools' }>['results'] = [];
          for (const call of reply.calls) {
            context.emit({ kind: 'tool_start', callId: call.id, name: call.name, input: clip(call.args ?? 'invalid arguments') });
            let text = '';
            let isError = false;
            const images: Image[] = [];
            if (abort.signal.aborted) {
              [text, isError] = ['Stopped by the user.', true];
            } else if (!call.args) {
              [text, isError] = ['The arguments were not a valid JSON object. Send them again.', true];
            } else {
              try {
                const reply = await client.callTool({ name: call.name, arguments: call.args }, undefined, {
                  signal: abort.signal,
                  timeout: TOOL_TIMEOUT_SECONDS * 1000,
                });
                for (const part of reply.content as { type: string; text?: string; data?: string; mimeType?: string }[]) {
                  if (part.type === 'text') text += `${text && '\n'}${part.text}`;
                  else if (part.type === 'image') images.push({ mimeType: part.mimeType!, data: part.data! });
                }
                isError = reply.isError === true;
              } catch (error) {
                [text, isError] = [(error as Error).message, true];
              }
            }
            if (text.length > TOOL_TEXT_LIMIT) text = `${text.slice(0, TOOL_TEXT_LIMIT)}\n[shortened]`;
            results.push({ id: call.id, name: call.name, text, isError, images });
            context.emit({ kind: 'tool_end', callId: call.id, name: call.name, output: clip(text), isError });
          }
          turns.push({ role: 'tools', results });
          // Saved after every step, so a stopped run can be resumed.
          await writeJson(sessionFile, turns);
          const signature = results.every((r) => r.isError) ? JSON.stringify(reply.calls.map((c) => [c.name, c.args])) : '';
          repeats = signature && signature === repeated ? repeats + 1 : 0;
          repeated = signature;
          if (repeats >= REPEATED_FAILURE_LIMIT) {
            context.emit({ kind: 'result', ok: false, text: '', usage: usage() });
            return { ok: false, error: `The model repeated the same failing action ${REPEATED_FAILURE_LIMIT} times, so the run was ended.` };
          }
        }
        return { ok: false, error: 'Stopped.' };
      } finally {
        await client.close().catch(() => undefined);
      }
    };

    const done = conversation().catch((error: Error): RunOutcome => ({ ok: false, error: abort.signal.aborted ? 'Stopped.' : error.message }));
    return {
      done,
      async stop() {
        abort.abort();
        await done;
      },
    };
  },
};

/** Model names offered by the server, for choosing in Settings. */
export async function listModels(endpoint: Endpoint): Promise<string[]> {
  if (!endpoint.baseUrl) throw new Error('Enter the base URL and save first.');
  const url = apiUrl(endpoint.baseUrl, endpoint.format, 'models');
  const response = await fetch(url, {
    headers: apiHeaders(endpoint),
    signal: AbortSignal.timeout(30_000),
    redirect: 'error',
  }).catch((error: Error & { cause?: Error }) => {
    throw new Error(`Could not reach ${url}: ${error.cause?.message ?? error.message}`);
  });
  if (!response.ok) {
    throw new Error(`${url} answered ${response.status}.${response.status === 401 ? ' Check the API key.' : ' Check the base URL, or type the model name yourself.'}`);
  }
  const body = (await response.json()) as { data?: { id?: unknown }[]; models?: { name?: unknown; id?: unknown }[] };
  const names = (body.data ?? body.models ?? [])
    .map((m: { id?: unknown; name?: unknown }) => m.id ?? m.name)
    .filter((n): n is string => typeof n === 'string');
  if (!names.length) throw new Error('The server listed no models. Type the model name yourself.');
  return names.sort().slice(0, 2000);
}
