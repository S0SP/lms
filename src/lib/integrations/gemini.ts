/**
 * Google Gemini & Vertex AI client for AI progress-report synthesis,
 * Zoom transcript analysis, and session AI generation.
 *
 * Supports:
 *  1. Google Cloud Vertex AI (ADC / service account via `google-auth-library`
 *     when `GOOGLE_CLOUD_PROJECT` is configured).
 *  2. Google AI Studio / Gemini API (`GEMINI_API_KEY`).
 *
 * Defaults to `config.gemini.model` (`gemini-3.6-flash`).
 * Never fabricates fallback scores or reports on failure.
 */

import { GoogleAuth } from 'google-auth-library';
import type { z } from 'zod';
import { config } from '@/config/unifiedConfig';

let vertexAuth: GoogleAuth | null = null;

function getVertexAuth(): GoogleAuth {
  if (!vertexAuth) {
    vertexAuth = new GoogleAuth({
      scopes: ['https://www.googleapis.com/auth/cloud-platform'],
    });
  }
  return vertexAuth;
}

export function isGeminiEnabled(): boolean {
  return config.gemini.enabled;
}

export type GeminiGenerateOptions<TSchema extends z.ZodType> = {
  system: string;
  prompt: string;
  schema: TSchema;
  temperature?: number;
  maxOutputTokens?: number;
};

export type GeminiGenerateResult<T> =
  | {
      ok: true;
      data: T;
      engine: 'gemini';
      provider?: 'gemini' | 'vertex';
      usage?: { promptTokens?: number; candidatesTokens?: number };
    }
  | { ok: false; reason: 'not_configured' | 'error'; message: string; raw?: unknown };

export type GeminiTextOptions = {
  system: string;
  prompt: string;
  temperature?: number;
  maxOutputTokens?: number;
  responseMimeType?: string;
};

export type GeminiTextResult =
  | {
      ok: true;
      text: string;
      engine: 'gemini' | 'vertex';
      usage?: { promptTokens?: number; candidatesTokens?: number };
    }
  | { ok: false; reason: 'not_configured' | 'error'; message: string; raw?: unknown };

/**
 * Strips VTT timestamps and webvtt headers to produce clean dialogue text.
 */
export function cleanVttTranscript(rawVtt: string): string {
  if (!rawVtt) return '';
  return rawVtt
    .replace(/^WEBVTT.*$/gm, '')
    .replace(/NOTE.*$/gm, '')
    .replace(/^\d+$/gm, '')
    .replace(/\d{2}:\d{2}:\d{2}\.\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}\.\d{3}.*$/gm, '')
    .replace(/\d{2}:\d{2}\.\d{3}\s*-->\s*\d{2}:\d{2}\.\d{3}.*$/gm, '')
    .replace(/<[^>]+>/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}

function buildVertexEndpoint(project: string, location: string, model: string): string {
  const host =
    location === 'global' ? 'aiplatform.googleapis.com' : `${location}-aiplatform.googleapis.com`;
  return `https://${host}/v1/projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(location)}/publishers/google/models/${encodeURIComponent(model)}:generateContent`;
}

/**
 * Calls Vertex AI (preferred when configured) or Gemini API to generate text/JSON.
 */
export async function generateWithGemini(opts: GeminiTextOptions): Promise<GeminiTextResult> {
  if (!config.gemini.enabled) {
    return {
      ok: false,
      reason: 'not_configured',
      message: 'Neither Vertex AI (GOOGLE_CLOUD_PROJECT) nor GEMINI_API_KEY is configured.',
    };
  }

  const model = config.gemini.model || 'gemini-3.6-flash';
  const useVertex = config.gemini.useVertex && Boolean(config.gemini.vertexProject);
  const engine: 'gemini' | 'vertex' = useVertex ? 'vertex' : 'gemini';

  const requestBody = {
    contents: [
      {
        role: 'user',
        parts: [{ text: `${opts.system}\n\nUser Data & Instructions:\n${opts.prompt}` }],
      },
    ],
    generationConfig: {
      ...(opts.responseMimeType ? { responseMimeType: opts.responseMimeType } : {}),
      temperature: opts.temperature ?? 0.2,
      maxOutputTokens: opts.maxOutputTokens ?? 4096,
    },
  };

  try {
    let url: string;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };

    if (useVertex) {
      const project = config.gemini.vertexProject!;
      const location = config.gemini.vertexLocation || 'global';
      const client = await getVertexAuth().getClient();
      const tokenResponse = await client.getAccessToken();
      if (!tokenResponse?.token) {
        return {
          ok: false,
          reason: 'error',
          message: 'Failed to obtain Google Cloud ADC access token for Vertex AI.',
        };
      }
      url = buildVertexEndpoint(project, location, model);
      headers.Authorization = `Bearer ${tokenResponse.token}`;
    } else {
      const apiKey = config.gemini.apiKey;
      if (!apiKey) {
        return {
          ok: false,
          reason: 'not_configured',
          message: 'GEMINI_API_KEY is not configured.',
        };
      }
      url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    }

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(requestBody),
    });

    if (!res.ok) {
      const errText = await res.text();
      console.error(`[${engine}] API error status=${res.status}:`, errText);
      return {
        ok: false,
        reason: 'error',
        message: `${engine === 'vertex' ? 'Vertex AI' : 'Gemini'} API error (${res.status}): ${errText.slice(0, 300)}`,
        raw: errText,
      };
    }

    const json = await res.json();
    const candidate = json.candidates?.[0];
    const textOutput = candidate?.content?.parts?.[0]?.text;

    if (!textOutput || typeof textOutput !== 'string') {
      return {
        ok: false,
        reason: 'error',
        message: `${engine === 'vertex' ? 'Vertex AI' : 'Gemini'} returned an empty response.`,
        raw: json,
      };
    }

    return {
      ok: true,
      text: textOutput,
      engine,
      usage: {
        promptTokens: json.usageMetadata?.promptTokenCount,
        candidatesTokens: json.usageMetadata?.candidatesTokenCount,
      },
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'AI request failed';
    console.error(`[${engine}] Request exception:`, err);
    return {
      ok: false,
      reason: 'error',
      message,
      raw: err,
    };
  }
}

/**
 * Calls Vertex AI / Gemini with schema-constrained JSON output.
 */
export async function generateStructuredWithGemini<TSchema extends z.ZodType>(
  opts: GeminiGenerateOptions<TSchema>,
): Promise<GeminiGenerateResult<z.infer<TSchema>>> {
  const result = await generateWithGemini({
    system: opts.system,
    prompt: opts.prompt,
    temperature: opts.temperature ?? 0.2,
    maxOutputTokens: opts.maxOutputTokens ?? 4096,
    responseMimeType: 'application/json',
  });

  if (!result.ok) {
    return result;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(result.text);
  } catch {
    try {
      const cleaned = result.text.replace(/```json\s*/i, '').replace(/```\s*$/i, '').trim();
      parsedJson = JSON.parse(cleaned);
    } catch (parseErr: unknown) {
      return {
        ok: false,
        reason: 'error',
        message: parseErr instanceof Error ? `Invalid JSON from model: ${parseErr.message}` : 'Invalid JSON from model',
        raw: result.text,
      };
    }
  }

  const validation = opts.schema.safeParse(parsedJson);
  if (!validation.success) {
    console.warn('[Gemini] Schema validation failed on model output:', validation.error);
    return {
      ok: false,
      reason: 'error',
      message: `Model output failed schema validation: ${validation.error.message}`,
      raw: parsedJson,
    };
  }

  return {
    ok: true,
    data: validation.data,
    engine: 'gemini',
    provider: result.engine,
    usage: result.usage,
  };
}
