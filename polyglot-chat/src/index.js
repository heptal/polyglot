import { MODELS, FAMILY_LABELS, getModel } from "./models.js";
import {
  computeNeurons,
  estimateNeurons,
  DAILY_NEURON_LIMIT,
} from "./neuron-rates.js";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

const todayKey = () => new Date().toISOString().slice(0, 10);

function nextUtcMidnight() {
  const d = new Date();
  d.setUTCHours(24, 0, 0, 0);
  return d.toISOString();
}

/* ------------------------------------------------------------------ usage */

async function readUsage(env) {
  const key = `usage/${todayKey()}.json`;
  const obj = await env.HISTORY.get(key);
  const data = obj
    ? await obj.json()
    : { date: todayKey(), neurons: 0, calls: 0, byModel: {} };
  const neurons = Math.round(data.neurons * 100) / 100;
  return {
    ...data,
    neurons,
    limit: DAILY_NEURON_LIMIT,
    remaining: Math.max(0, Math.round((DAILY_NEURON_LIMIT - neurons) * 100) / 100),
    pct: Math.min(100, (neurons / DAILY_NEURON_LIMIT) * 100),
    resetsAt: nextUtcMidnight(),
    source: "app-attributed",
  };
}

async function recordUsage(env, modelId, neurons, estimated = false) {
  if (!neurons || neurons <= 0) return;
  const key = `usage/${todayKey()}.json`;
  const obj = await env.HISTORY.get(key);
  const data = obj
    ? await obj.json()
    : { date: todayKey(), neurons: 0, calls: 0, byModel: {} };
  data.neurons = Math.round((data.neurons + neurons) * 100) / 100;
  data.calls += 1;
  data.byModel[modelId] = Math.round(((data.byModel[modelId] || 0) + neurons) * 100) / 100;
  if (estimated) data.estimatedCalls = (data.estimatedCalls || 0) + 1;
  await env.HISTORY.put(key, JSON.stringify(data), {
    customMetadata: { date: data.date },
  });
}

/* --------------------------------------------------------------- helpers */

function dataUrlToBytes(dataUrl) {
  const comma = dataUrl.indexOf(",");
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/* ------------------------------------------------------------ inference */

async function runChat(env, ctx, model, messages, images, stream) {
  const msgs = messages.map((m) => {
    if (m.role === "user" && images.length) {
      return {
        role: "user",
        content: [
          { type: "text", text: m.content || "" },
          ...images.map((i) => ({ type: "image_url", image_url: { url: i.dataUrl } })),
        ],
      };
    }
    return { role: m.role, content: m.content };
  });

  const promptChars = msgs.reduce(
    (n, m) => n + (typeof m.content === "string" ? m.content.length : 0),
    0,
  );

  if (stream) {
    const aiStream = await env.AI.run(model.id, { messages: msgs, stream: true });
    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    const reader = aiStream.getReader();
    const dec = new TextDecoder();
    let outChars = 0;

    (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          outChars += dec.decode(value, { stream: true }).length;
          await writer.write(value);
        }
      } catch (err) {
        await writer.abort(err);
      } finally {
        try {
          await writer.close();
        } catch {}
        const est = estimateNeurons(model.id, promptChars, outChars);
        if (est) ctx.waitUntil(recordUsage(env, model.id, est, true));
      }
    })();

    return new Response(readable, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        "x-accel-buffering": "no",
      },
    });
  }

  const r = await env.AI.run(model.id, { messages: msgs });
  const neurons = computeNeurons(model.id, r.usage);
  if (neurons) ctx.waitUntil(recordUsage(env, model.id, neurons));
  return json({ kind: "text", text: r.response ?? r.result?.response ?? "", usage: r.usage, neurons });
}

async function runDecision(env, ctx, model, decision, images) {
  const selector = model.id.split("/").pop();
  const payload = {
    model: selector,
    state: decision.state,
    questions: decision.questions,
  };
  if (images.length) payload.images = images.map((i) => i.dataUrl);

  const r = await env.AI.run(model.id, payload);
  const neurons = computeNeurons(model.id, r.usage);
  if (neurons) ctx.waitUntil(recordUsage(env, model.id, neurons));
  return json({ kind: "decision", answers: r.answers, usage: r.usage, neurons });
}

async function runAsr(env, ctx, model, audio) {
  if (!audio.length) return json({ error: "This model needs an audio attachment." }, 400);
  const bytes = dataUrlToBytes(audio[0].dataUrl);
  const r = await env.AI.run(model.id, { audio: Array.from(bytes) });
  const neurons = computeNeurons(model.id, r.usage);
  if (neurons) ctx.waitUntil(recordUsage(env, model.id, neurons));
  return json({ kind: "text", text: r.text ?? r.response ?? "", usage: r.usage, neurons });
}

async function runTts(env, ctx, model, text) {
  const r = await env.AI.run(model.id, { text });
  const neurons = computeNeurons(model.id, { characters: text.length });
  if (neurons) ctx.waitUntil(recordUsage(env, model.id, neurons));

  if (r instanceof ReadableStream) {
    return new Response(r, { headers: { "content-type": "audio/mpeg" } });
  }
  if (r?.audio) {
    const bytes = dataUrlToBytes(r.audio);
    return new Response(bytes, { headers: { "content-type": "audio/mpeg" } });
  }
  return json({ kind: "audio", audio: r?.audio ?? null, neurons });
}

async function runImage(env, ctx, model, prompt) {
  const r = await env.AI.run(model.id, { prompt });
  const b64 = r.image ?? r.result?.image;
  const neurons = computeNeurons(model.id, { tiles: 1, steps: 4 });
  if (neurons) ctx.waitUntil(recordUsage(env, model.id, neurons));
  return json({
    kind: "image",
    image: b64 ? `data:image/png;base64,${b64}` : null,
    neurons,
  });
}

async function runVqa(env, ctx, model, prompt, images) {
  if (!images.length) return json({ error: "This model needs an image attachment." }, 400);
  const bytes = dataUrlToBytes(images[0].dataUrl);
  const r = await env.AI.run(model.id, { image: Array.from(bytes), prompt });
  const neurons = computeNeurons(model.id, r.usage);
  if (neurons) ctx.waitUntil(recordUsage(env, model.id, neurons));
  return json({ kind: "text", text: r.response ?? r.description ?? "", usage: r.usage, neurons });
}

async function runEmbed(env, ctx, model, text) {
  const r = await env.AI.run(model.id, { text: [text] });
  const neurons = computeNeurons(model.id, r.usage);
  if (neurons) ctx.waitUntil(recordUsage(env, model.id, neurons));
  const vec = r.data?.[0] ?? r.result?.data?.[0] ?? [];
  return json({
    kind: "vector",
    dimensions: vec.length,
    preview: vec.slice(0, 8),
    usage: r.usage,
    neurons,
  });
}

async function runClassify(env, ctx, model, text) {
  const r = await env.AI.run(model.id, { text });
  const neurons = computeNeurons(model.id, r.usage);
  if (neurons) ctx.waitUntil(recordUsage(env, model.id, neurons));
  return json({ kind: "json", data: r, usage: r.usage, neurons });
}

async function runTranslate(env, ctx, model, text, options) {
  const r = await env.AI.run(model.id, {
    text,
    source_lang: options.source_lang || "en",
    target_lang: options.target_lang || "es",
  });
  const neurons = computeNeurons(model.id, r.usage);
  if (neurons) ctx.waitUntil(recordUsage(env, model.id, neurons));
  return json({
    kind: "text",
    text: r.translated_text ?? r.response ?? "",
    usage: r.usage,
    neurons,
  });
}

async function runVad(env, ctx, model, audio) {
  if (!audio.length) return json({ error: "This model needs an audio attachment." }, 400);
  const bytes = dataUrlToBytes(audio[0].dataUrl);
  const r = await env.AI.run(model.id, { audio: Array.from(bytes) });
  const neurons = computeNeurons(model.id, r.usage);
  if (neurons) ctx.waitUntil(recordUsage(env, model.id, neurons));
  return json({ kind: "json", data: r, usage: r.usage, neurons });
}

async function handleChat(request, env, ctx) {
  const body = await request.json();
  const { modelId, messages = [], attachments = [], decision, options = {}, stream = false } = body;

  const model = getModel(modelId);
  if (!model) return json({ error: `Unknown model: ${modelId}` }, 400);

  const images = attachments.filter((a) => a.kind === "image");
  const audio = attachments.filter((a) => a.kind === "audio");

  // Server-side enforcement of the same rule the composer shows in the UI.
  if (images.length && !model.input.image) {
    return json({ error: `${model.label} does not accept image input.` }, 400);
  }
  if (audio.length && !model.input.audio) {
    return json({ error: `${model.label} does not accept audio input.` }, 400);
  }

  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  const text = lastUser?.content ?? "";

  switch (model.family) {
    case "chat":
    case "vision":
      return runChat(env, ctx, model, messages, images, stream);
    case "decision":
      return runDecision(env, ctx, model, decision || { state: text, questions: {} }, images);
    case "asr":
      return runAsr(env, ctx, model, audio);
    case "tts":
      return runTts(env, ctx, model, text);
    case "image":
      return runImage(env, ctx, model, text);
    case "vqa":
      return runVqa(env, ctx, model, text, images);
    case "embed":
      return runEmbed(env, ctx, model, text);
    case "classify":
      return runClassify(env, ctx, model, text);
    case "translate":
      return runTranslate(env, ctx, model, text, options);
    case "vad":
      return runVad(env, ctx, model, audio);
    default:
      return json({ error: `Unsupported family: ${model.family}` }, 400);
  }
}

/* ---------------------------------------------------------- conversations */

async function listConversations(env) {
  const out = [];
  let cursor;
  for (;;) {
    const page = await env.HISTORY.list({
      prefix: "conversations/",
      cursor,
      limit: 100,
      include: ["customMetadata"],
    });
    for (const o of page.objects) {
      out.push({
        id: o.key.replace("conversations/", "").replace(/\.jsonl$/, ""),
        title: o.customMetadata?.title || "Untitled",
        updated: o.customMetadata?.updated || o.uploaded?.toISOString?.() || null,
        count: Number(o.customMetadata?.count || 0),
        size: o.size,
      });
    }
    if (!page.truncated) break;
    cursor = page.cursor;
  }
  out.sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
  return json({ conversations: out });
}

async function getConversation(env, id) {
  const obj = await env.HISTORY.get(`conversations/${id}.jsonl`);
  if (!obj) return json({ error: "not found" }, 404);
  const text = await obj.text();
  const messages = text
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  return json({ id, messages });
}

async function putConversation(request, env, id) {
  const { messages = [] } = await request.json();
  const jsonl = messages.map((m) => JSON.stringify(m)).join("\n") + "\n";
  const firstUser = messages.find((m) => m.role === "user");
  const title = (firstUser?.content || "Untitled").slice(0, 80);
  await env.HISTORY.put(`conversations/${id}.jsonl`, jsonl, {
    customMetadata: {
      title,
      updated: new Date().toISOString(),
      count: String(messages.length),
    },
  });
  return json({ ok: true, id, count: messages.length });
}

async function deleteConversation(env, id) {
  await env.HISTORY.delete(`conversations/${id}.jsonl`);
  return json({ ok: true });
}

/* ------------------------------------------------------------------ router */

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (!path.startsWith("/api/")) return env.ASSETS.fetch(request);

    try {
      if (path === "/api/models" && request.method === "GET") {
        return json({ models: MODELS, families: FAMILY_LABELS });
      }
      if (path === "/api/usage" && request.method === "GET") {
        return json(await readUsage(env));
      }
      if (path === "/api/chat" && request.method === "POST") {
        return await handleChat(request, env, ctx);
      }
      if (path === "/api/conversations" && request.method === "GET") {
        return await listConversations(env);
      }

      const m = path.match(/^\/api\/conversations\/([A-Za-z0-9._-]+)$/);
      if (m) {
        if (request.method === "GET") return await getConversation(env, m[1]);
        if (request.method === "PUT") return await putConversation(request, env, m[1]);
        if (request.method === "DELETE") return await deleteConversation(env, m[1]);
      }

      return json({ error: "Not found" }, 404);
    } catch (err) {
      const message = err?.message || String(err);
      const status = /out of capacity|3040|429/i.test(message) ? 429 : 500;
      return json({ error: message }, status);
    }
  },
};
