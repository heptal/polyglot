import { catalog, FAMILY_LABELS } from "./models.js";
import { DAILY_NEURON_LIMIT } from "./neuron-rates.js";
import { infer } from "./inference.js";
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
    remaining: Math.max(
      0,
      Math.round((DAILY_NEURON_LIMIT - neurons) * 100) / 100,
    ),
    pct: Math.min(100, (neurons / DAILY_NEURON_LIMIT) * 100),
    resetsAt: nextUtcMidnight(),
    source: "app-attributed",
  };
}

async function recordUsage(env, modelId, neurons, estimated = false) {
  neurons ??= 0;
  const key = `usage/${todayKey()}.json`;
  const obj = await env.HISTORY.get(key);
  const data = obj
    ? await obj.json()
    : { date: todayKey(), neurons: 0, calls: 0, byModel: {} };
  data.neurons = Math.round((data.neurons + neurons) * 100) / 100;
  data.calls += 1;
  data.byModel[modelId] =
    Math.round(((data.byModel[modelId] || 0) + neurons) * 100) / 100;
  if (estimated) data.estimatedCalls = (data.estimatedCalls || 0) + 1;
  await env.HISTORY.put(key, JSON.stringify(data), {
    customMetadata: { date: data.date },
  });
}

async function handleChat(request, env) {
  const body = await request.json();
  const model = (await catalog(env.AI)).models.find(
    (m) => m.id === body.modelId,
  );
  if (!model) return json({ error: "Select an available model." }, 400);
  return infer(env.AI, model, body, (neurons, estimated) =>
    recordUsage(env, model.id, neurons, estimated).catch((e) =>
      console.warn("Usage unavailable", e.message),
    ),
  );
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
        updated:
          o.customMetadata?.updated || o.uploaded?.toISOString?.() || null,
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
  return json({ id, messages, etag: obj.etag });
}

async function putConversation(request, env, id) {
  const { messages, etag } = await request.json();
  if (
    !Array.isArray(messages) ||
    !messages.every(
      (m) =>
        ["user", "assistant", "system"].includes(m?.role) &&
        typeof m.content === "string",
    )
  )
    return json({ error: "Invalid messages." }, 400);
  const jsonl = messages.map((m) => JSON.stringify(m)).join("\n") + "\n";
  const firstUser = messages.find((m) => m.role === "user");
  const title = (
    firstUser?.content ||
    firstUser?.attachments?.[0]?.name ||
    "Untitled"
  ).slice(0, 80);
  const saved = await env.HISTORY.put(`conversations/${id}.jsonl`, jsonl, {
    onlyIf: etag ? { etagMatches: etag } : { etagDoesNotMatch: "*" },
    customMetadata: {
      title,
      updated: new Date().toISOString(),
      count: String(messages.length),
    },
  });
  if (!saved) return json({ error: "Conversation changed elsewhere." }, 409);
  return json({ ok: true, id, count: messages.length, etag: saved.etag });
}

async function deleteConversation(env, id) {
  await env.HISTORY.delete(`conversations/${id}.jsonl`);
  return json({ ok: true });
}

/* ------------------------------------------------------------------ router */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (
      env.CHAT_PASSWORD &&
      request.headers.get("Authorization") !==
        "Basic " +
          new TextEncoder().encode("polyglot:" + env.CHAT_PASSWORD).toBase64()
    )
      return new Response("Sign in to Polyglot", {
        status: 401,
        headers: {
          "WWW-Authenticate": 'Basic realm="Polyglot", charset="UTF-8"',
        },
      });
    if (
      request.method !== "GET" &&
      request.headers.has("origin") &&
      request.headers.get("origin") !== url.origin
    )
      return json({ error: "Cross-origin request." }, 403);
    if (!path.startsWith("/api/")) return env.ASSETS.fetch(request);

    try {
      if (path === "/api/models" && request.method === "GET") {
        return json({ ...(await catalog(env.AI)), families: FAMILY_LABELS });
      }
      if (path === "/api/usage" && request.method === "GET") {
        return json(await readUsage(env));
      }
      if (path === "/api/chat" && request.method === "POST") {
        return await handleChat(request, env);
      }
      if (path === "/api/conversations" && request.method === "GET") {
        return await listConversations(env);
      }

      const m = path.match(/^\/api\/conversations\/([A-Za-z0-9._-]+)$/);
      if (m) {
        if (request.method === "GET") return await getConversation(env, m[1]);
        if (request.method === "PUT")
          return await putConversation(request, env, m[1]);
        if (request.method === "DELETE")
          return await deleteConversation(env, m[1]);
      }

      return json({ error: "Not found" }, 404);
    } catch (err) {
      const message = err?.message || String(err);
      const status =
        err.status ||
        (err instanceof SyntaxError
          ? 400
          : /out of capacity|3040|429/i.test(message)
            ? 429
            : 500);
      return json({ error: message }, status);
    }
  },
};
