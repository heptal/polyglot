// Neuron rates, derived from the Workers AI pricing page (2026-12-12).
//
// Workers AI bills $0.011 per 1,000 Neurons, so:
//     neurons = USD / 0.000011
// Every rate below is that conversion applied to the published per-unit price,
// which is why e.g. clef-omni ($0.15 / M input tokens) lands on 13,636 neurons
// per M tokens and whisper-large-v3-turbo lands on 46.63 neurons per audio minute.
//
// null means the catalog did not publish a price for that model, so the app
// records the call but cannot attribute neurons to it.

export const USD_PER_NEURON = 0.000011;
export const DAILY_NEURON_LIMIT = 10000;

export const NEURON_RATES = {
  // ---- per M tokens (input / output)
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast": { perMIn: 26636, perMOut: 204818 },
  "@cf/openai/gpt-oss-120b": { perMIn: 31818, perMOut: 68182 },
  "@cf/openai/gpt-oss-20b": { perMIn: 18182, perMOut: 27273 },
  "@cf/zai-org/glm-4.7-flash": { perMIn: 5500, perMOut: 36364 },
  "@cf/qwen/qwen2.5-coder-32b-instruct": { perMIn: 60000, perMOut: 90909 },
  "@cf/meta/llama-guard-3-8b": { perMIn: 44000, perMOut: 2727 },
  "@cf/meta/llama-3.2-11b-vision-instruct": { perMIn: 4409, perMOut: 61455 },
  "@cf/meta/llama-4-scout-17b-16e-instruct": { perMIn: 24545, perMOut: 77273 },
  "@cf/mistralai/mistral-small-3.1-24b-instruct": { perMIn: 31909, perMOut: 50455 },
  "@cf/cloudflare/clairic": { perMIn: 9091, perMOut: 0 },
  "@cf/cloudflare/clairic-flash": { perMIn: 9091, perMOut: 0 },
  "@cf/cloudflare/clef-2": { perMIn: 21818, perMOut: 0 },
  "@cf/cloudflare/clef": { perMIn: 21818, perMOut: 0 },
  "@cf/cloudflare/clef-flash": { perMIn: 3455, perMOut: 0 },
  "@cf/cloudflare/clef-omni": { perMIn: 13636, perMOut: 0 },
  "@cf/moondream/moondream3.1-9B-A2B": { perMIn: 27273, perMOut: 90909 },
  "@cf/baai/bge-m3": { perMIn: 1073, perMOut: 0 },
  "@cf/baai/bge-base-en-v1.5": { perMIn: 6055, perMOut: 0 },
  "@cf/baai/bge-large-en-v1.5": { perMIn: 18545, perMOut: 0 },
  "@cf/qwen/qwen3-embedding-0.6b": { perMIn: 1073, perMOut: 0 },
  "@cf/huggingface/distilbert-sst-2-int8": { perMIn: 2391, perMOut: 0 },
  "@cf/meta/m2m100-1.2b": { perMIn: 31091, perMOut: 31091 },
  "@cf/ai4bharat/indictrans2-en-indic-1B": { perMIn: 31091, perMOut: 31091 },

  // ---- per audio minute
  "@cf/openai/whisper-large-v3-turbo": { perMinute: 46.63 },
  "@cf/deepgram/nova-3": { perMinute: 472.7 },
  "@cf/deepgram/flux": { perMinute: 700 },
  "@cf/pipecat-ai/smart-turn-v2": { perMinute: 30.7 },

  // ---- per 1k characters (TTS)
  "@cf/deepgram/aura-2-en": { perKChar: 2727 },
  "@cf/deepgram/aura-2-es": { perKChar: 2727 },
  "@cf/deepgram/aura-1": { perKChar: 1364 },

  // ---- per 512x512 tile + per step (image gen)
  "@cf/leonardo/lucid-origin": { perTile: 636, perStep: 12 },
  "@cf/leonardo/phoenix-1.0": { perTile: 530, perStep: 10 },

  // ---- no published price in the catalog snapshot
  "@cf/qwen/qwen3.8-27b": null,
  "@cf/google/gemma-4-26b-a4b-it": null,
  "@cf/ibm-granite/granite-4.0-h-micro": null,
  "@cf/utter-project/eurollm-9b-it": null,
  "@cf/swiss-ai/apertus-v1.5-8b": null,
  "@cf/openai/whisper": null,
  "@cf/black-forest-labs/flux-1-schnell": null,
  "@cf/black-forest-labs/flux-2-klein-4b": null,
  "@cf/black-forest-labs/flux-2-dev": null,
  "@cf/google/embeddinggemma-2": null,
  "@cf/baai/bge-reranker-base": null,
};

/**
 * Convert a Workers AI `usage` object into Neurons.
 * Returns null when the model has no published rate or usage is missing.
 */
export function computeNeurons(modelId, usage) {
  const r = NEURON_RATES[modelId];
  if (!r || !usage) return null;

  const inTok = usage.input_tokens ?? usage.prompt_tokens ?? 0;
  const outTok = usage.output_tokens ?? usage.completion_tokens ?? 0;
  if (r.perMIn != null && (inTok || outTok)) {
    return (inTok / 1e6) * r.perMIn + (outTok / 1e6) * (r.perMOut ?? 0);
  }
  if (r.perMinute != null && usage.audio_seconds != null) {
    return (usage.audio_seconds / 60) * r.perMinute;
  }
  if (r.perKChar != null && usage.characters != null) {
    return (usage.characters / 1000) * r.perKChar;
  }
  if (r.perTile != null && usage.tiles != null) {
    return usage.tiles * r.perTile + (usage.steps ?? 0) * r.perStep;
  }
  return null;
}

/**
 * Rough estimate for streamed responses, where Workers AI does not return usage.
 * ~4 characters per token is the usual English approximation.
 */
export function estimateNeurons(modelId, promptChars, completionChars) {
  const r = NEURON_RATES[modelId];
  if (!r || r.perMIn == null) return null;
  const inTok = promptChars / 4;
  const outTok = completionChars / 4;
  return (inTok / 1e6) * r.perMIn + (outTok / 1e6) * (r.perMOut ?? 0);
}
