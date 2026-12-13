import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { infer } from "../src/inference.js";
import { MODELS, catalog } from "../src/models.js";
import { streamEvents, validateQuestions } from "../public/protocol.js";

const model = (name) => MODELS.find((m) => m.id.endsWith("/" + name));
const user = (content) => ({ role: "user", content });
const image = { kind: "image", dataUrl: "data:image/png;base64,YQ==" };
const audio = { kind: "audio", dataUrl: "data:audio/wav;base64,Yg==" };
const choice = {
  type: "choice",
  instructions: "Which?",
  criteria: { red: null, blue: null },
};

async function capture(name, body) {
  let input;
  await infer(
    {
      run: (_, data) => {
        input = data;
        return {};
      },
    },
    model(name),
    body,
    () => {},
  );
  return input;
}

test("catalog pages use account membership, keep known models and map new vision models", async () => {
  const pages = [
    [{ name: model("clef-2").id }],
    [
      {
        name: "@cf/example/test",
        tags: ["vision"],
        task: { name: "Text Generation" },
      },
    ],
    [],
  ];
  const ai = { models: ({ page }) => pages[page - 1] };
  const { models, source } = await catalog(ai);
  assert.equal(source, "account");
  assert.deepEqual(
    models.map((m) => m.family),
    ["decision", "vision"],
  );
  assert.equal(new Set(MODELS.map((m) => m.id)).size, MODELS.length);
});

test("vision retains the image belonging to each specific turn", async () => {
  const next = { ...image, dataUrl: "data:image/png;base64,Yw==" };
  const input = await capture("gemma-4-26b-a4b-it", {
    messages: [{ ...user("one"), images: [image] }, user("two"), user("three")],
    attachments: [next],
  });
  assert.equal(input.messages[0].content[1].image_url.url, image.dataUrl);
  assert.equal(input.messages[1].content, "two");
  assert.equal(input.messages[2].content[1].image_url.url, next.dataUrl);
});

test("reject mismatched and excess attachments before invoking AI", async () => {
  for (const [name, attachments] of [
    ["whisper", [audio, audio]],
    ["gpt-oss-20b", [image]],
    ["clef-2", [audio]],
    ["resnet-50", [{ kind: "image", dataUrl: "https://example.org/" }]],
  ]) {
    await assert.rejects(capture(name, { attachments }), { status: 400 });
  }
});

test("Clef validates all questions and sends Omni media in the correct fields", async () => {
  const questions = {
    q1: choice,
    q2: { type: "noul", instructions: "Ready?" },
    q3: {
      type: "score",
      criteria: ["low", "high"],
      instructions: "How strong?",
    },
  };
  assert.equal(validateQuestions(questions), undefined);
  assert.ok(
    validateQuestions({ ...questions, q4: { ...choice, instructions: "" } }),
  );
  assert.ok(
    validateQuestions({ q: { ...questions.q3, criteria: ["high", "high"] } }),
  );
  const payload = await capture("clef-omni", {
    decision: { questions, state: "sample" },
    attachments: [image, audio],
  });
  assert.deepEqual(payload, {
    model: "clef-omni",
    questions,
    state: "sample",
    images: [image.dataUrl],
    audio: [audio.dataUrl],
  });
});

test("audio adapters use bytes, base64 or a typed stream as required", async () => {
  const body = { attachments: [audio] };
  assert.deepEqual((await capture("whisper", body)).audio, [98]);
  assert.equal((await capture("whisper-large-v3-turbo", body)).audio, "Yg==");
  const nova = (await capture("nova-3", body)).audio;
  assert.equal(nova.contentType, "audio/wav");
  assert.equal(await new Response(nova.body).text(), "b");
});

test("FLUX.2 sends multipart reference images", async () => {
  const { multipart } = await capture("flux-2-dev", {
    messages: [user("test")],
    attachments: [image],
  });
  const form = await new Response(multipart.body, {
    headers: { "Content-Type": multipart.contentType },
  }).formData();
  assert.equal(form.get("prompt"), "test");
  assert.equal(await form.get("input_image_0").text(), "a");
});

test("stream decoder handles split UTF-8, both response formats and a final unterminated line", () => {
  let out = "";
  const feed = streamEvents((s) => (out += s));
  for (const byte of new TextEncoder().encode(
    'data: {"response":"☕"}\r\n\ndata: {"choices":[{"delta":{"content":"!"}}]}',
  ))
    feed(Uint8Array.of(byte));
  feed();
  assert.equal(out, "☕!");
});

test("stream accounting prefers reported neurons over wire length", async () => {
  const stream =
    'data: {"response":"ok","usage":{"neurons":1.25}}\n\ndata: [DONE]\n';
  let usage;
  const res = await infer(
    { run: () => new Response(stream).body },
    model("gpt-oss-20b"),
    { messages: [user("test")], stream: true },
    (n) => (usage = n),
  );
  assert.equal(await res.text(), stream);
  assert.equal(usage, 1.25);
});

test("configured password gates both app and API", async () => {
  const env = {
    CHAT_PASSWORD: "secret",
    ASSETS: { fetch: () => new Response("app") },
  };
  for (const path of ["/", "/api/conversations"])
    assert.equal(
      (await worker.fetch(new Request("https://example.org" + path), env))
        .status,
      401,
    );
  const request = new Request("https://example.org/", {
    headers: { authorization: "Basic " + btoa("polyglot:secret") },
  });
  assert.equal(await (await worker.fetch(request, env)).text(), "app");
});
