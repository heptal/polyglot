import { limit, validateQuestions, streamEvents } from "../public/protocol.js";
import { computeNeurons, estimateNeurons } from "./neuron-rates.js";

function requireInput(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { status: 400 });
}

function validateFile(file) {
  const prefix = {
    image: "image/(png|jpeg|webp)",
    audio: "audio/[\\w.+-]+",
    video: "video/[\\w.+-]+",
    document: "application/pdf",
  }[file?.kind];
  requireInput(
    typeof prefix === "string" &&
      typeof file.dataUrl === "string" &&
      new RegExp(
        "^data:" + prefix + "(;codecs=[^;,]+)?;base64,[a-zA-Z0-9+/]+=*$",
      ).test(file.dataUrl),
    "Expected an embedded image, audio, video or PDF.",
  );
}
function bytes(url) {
  return Uint8Array.fromBase64(url.split(",")[1]);
}
function mediaMessage(content, attachments) {
  const parts = content ? [{ type: "text", text: content }] : [];
  for (const { kind, dataUrl } of attachments) {
    if (kind === "audio")
      parts.push({
        type: "input_audio",
        input_audio: { format: "wav", data: dataUrl.split(",")[1] },
      });
    else parts.push({ type: kind + "_url", [kind + "_url"]: { url: dataUrl } });
  }
  return { role: "user", content: parts };
}

function chatMessages(messages, model, attachments) {
  return messages.map(({ role, content, images = [] }, index) => {
    requireInput(
      ["system", "user", "assistant"].includes(role) &&
        typeof content === "string" &&
        Array.isArray(images),
      "Invalid chat turn.",
    );
    const files = index === messages.length - 1 ? attachments : images;
    if (files.length) {
      requireInput(
        model.input.image &&
          role === "user" &&
          files.every((f) => f.kind === "image"),
        "Images require a vision model and a user turn.",
      );
      files.forEach(validateFile);
      return mediaMessage(content, files);
    }
    return { role, content };
  });
}

async function imagePayload(model, prompt, images) {
  if (!model.id.includes("/flux-2-")) return { prompt };
  const form = new FormData();
  form.set("prompt", prompt);
  images.forEach((url, i) =>
    form.set(
      "input_image_" + i,
      new Blob([bytes(url)], { type: url.slice(5, url.indexOf(";")) }),
    ),
  );
  const response = new Response(form);
  return {
    multipart: {
      body: response.body,
      contentType: response.headers.get("Content-Type"),
    },
  };
}

// Flux takes raw 16 kHz PCM via WebSocket. The browser normalizes the clip to WAV.
async function transcribeFlux(ai, id, url) {
  requireInput(
    url.startsWith("data:audio/wav;"),
    "Flux requires normalized WAV audio.",
  );
  const pcm = bytes(url).subarray(44);
  const { webSocket: socket } = await ai.run(
    id,
    { encoding: "linear16", sample_rate: "16000" },
    { websocket: true },
  );
  if (!socket) throw new Error("Flux did not open an audio connection.");
  socket.accept();
  const turns = new Map();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.close();
      reject(new Error("Flux timed out."));
    }, 60000);
    socket.addEventListener("message", ({ data }) => {
      try {
        const event = JSON.parse(data);
        if (event.type === "Error")
          throw new Error(event.description || "Flux transcription failed.");
        if (event.transcript) turns.set(event.turn_index, event.transcript);
      } catch (e) {
        clearTimeout(timeout);
        socket.close();
        reject(e);
      }
    });
    socket.addEventListener("close", () => {
      clearTimeout(timeout);
      resolve({
        text: [...turns.values()].join(" "),
        usage: { audio_seconds: pcm.length / 32000 },
      });
    });
    socket.addEventListener("error", () => {
      clearTimeout(timeout);
      reject(new Error("Flux connection failed."));
    });
    for (let i = 0; i < pcm.length; i += 2560)
      socket.send(pcm.slice(i, i + 2560));
    socket.send(JSON.stringify({ type: "CloseStream" }));
  });
}

export async function infer(ai, model, body, record) {
  const { id, family } = model;
  const { messages = [], attachments = [], options = {}, decision } = body;
  requireInput(
    Array.isArray(messages) &&
      Array.isArray(attachments) &&
      options &&
      typeof options === "object",
    "Invalid request.",
  );
  const text = messages.at(-1)?.content ?? "";
  requireInput(
    typeof text === "string" && (!text || model.input.text),
    "This model does not accept a text prompt.",
  );
  const media = { image: [], audio: [], video: [], document: [] };
  for (const file of attachments) {
    validateFile(file);
    requireInput(
      media[file.kind].length < limit(model, file.kind),
      "Unsupported or excess " + file.kind + " attachment.",
    );
    media[file.kind].push(file.dataUrl);
  }
  const { image: images, audio, video: videos, document: documents } = media;
  requireInput(
    text.trim() || attachments.length || decision?.state,
    "Provide input for this model.",
  );
  const selector = id.split("/").pop();
  let payload, result;
  switch (family) {
    case "vision":
    case "chat":
      requireInput(
        messages.at(-1)?.role === "user",
        "End with a user message.",
      );
      payload = {
        messages: chatMessages(messages, model, attachments),
        stream: body.stream === true,
      };
      break;
    case "extract":
    case "decision": {
      payload = { model: selector, state: text };
      if (family === "decision") {
        const error = validateQuestions(decision?.questions);
        requireInput(!error, error);
        payload.questions = decision.questions;
        payload.state = decision.state ?? text;
      } else {
        requireInput(
          options.fields && Object.keys(options.fields).length,
          "Provide extraction fields.",
        );
        payload.fields = options.fields;
      }
      if (images.length) payload.images = images;
      if (audio.length) payload.audio = audio;
      if (videos.length) payload.videos = videos;
      if (documents.length) payload.documents = documents;
      break;
    }
    case "asr":
    case "vad": {
      requireInput(audio.length, "Attach or record audio.");
      const url = audio[0];
      if (selector === "flux") result = await transcribeFlux(ai, id, url);
      else if (selector === "nova-3")
        payload = {
          audio: {
            body: new Response(bytes(url)).body,
            contentType: url.slice(5, url.indexOf(";")),
          },
        };
      else if (selector === "whisper")
        payload = { audio: Array.from(bytes(url)) };
      else payload = { audio: url.split(",")[1] };
      break;
    }
    case "image":
      requireInput(text.trim(), "Enter an image prompt.");
      payload = await imagePayload(model, text, images);
      break;
    case "identify":
      requireInput(images.length, "Attach an image.");
      payload = { image: Array.from(bytes(images[0])) };
      break;
    case "vqa":
      requireInput(images.length, "Attach an image.");
      payload = {
        image: images[0],
        task: "query",
        question: text || "What is in this image?",
      };
      break;
    case "embed":
      payload =
        selector === "embeddinggemma-2"
          ? { messages: [[mediaMessage(text, attachments)]] }
          : { text: [text] };
      break;
    case "rerank":
      requireInput(
        Array.isArray(options.documents) && options.documents.length,
        "Add documents to rank.",
      );
      payload = {
        query: text,
        contexts: options.documents.map((text) => ({ text })),
      };
      break;
    case "translate":
      payload = selector.startsWith("indictrans")
        ? { text, target_language: options.target_lang || "hin_Deva" }
        : {
            text,
            source_lang: options.source_lang || "english",
            target_lang: options.target_lang || "spanish",
          };
      break;
    case "tts":
    case "classify":
      payload = { text };
      break;
    case "custom":
      payload = JSON.parse(text);
      break;
    default:
      requireInput(false, "Unknown task.");
  }
  const raw = result ?? (await ai.run(id, payload));
  if (raw instanceof ReadableStream && payload.stream) {
    let count = 0,
      usage;
    const feed = streamEvents((piece, event) => {
      count += piece.length;
      usage = event.usage ?? usage;
    });
    const stream = raw.pipeThrough(
      new TransformStream({
        transform(chunk, controller) {
          feed(chunk);
          controller.enqueue(chunk);
        },
        async flush() {
          feed();
          const measured = usage?.neurons ?? computeNeurons(id, usage);
          await record(
            measured ??
              estimateNeurons(
                id,
                messages.reduce((n, m) => n + m.content.length, 0),
                count,
              ),
            measured == null,
          );
        },
      }),
    );
    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
      },
    });
  }
  const r = raw.result ?? raw;
  const usage =
    r.usage ?? (family === "tts" ? { characters: text.length } : undefined);
  const neurons =
    usage?.neurons ?? r.meta?.neurons ?? computeNeurons(id, usage);
  await record(neurons);
  const respond = (data) => Response.json({ ...data, neurons, usage });
  if (
    family === "tts" ||
    (raw instanceof ReadableStream && family === "image")
  ) {
    const data = raw instanceof ReadableStream ? raw : bytes(r.audio);
    return new Response(data, {
      headers: {
        "content-type": family === "tts" ? "audio/mpeg" : "image/png",
      },
    });
  }
  if (family === "decision" && r.answers)
    return respond({ kind: "decision", answers: r.answers });
  if (family === "image" && r.image)
    return respond({
      kind: "image",
      image: r.image.startsWith("data:")
        ? r.image
        : "data:image/" +
          (r.image.startsWith("iVBOR") ? "png" : "jpeg") +
          ";base64," +
          r.image,
    });
  if (family === "embed") {
    const vector = r.data?.[0]?.embedding ?? r.data?.[0];
    if (Array.isArray(vector))
      return respond({
        kind: "vector",
        dimensions: vector.length,
        preview: vector.slice(0, 8),
        vector,
      });
  }
  const answer =
    r.choices?.[0]?.message?.content ??
    r.response ??
    r.text ??
    r.answer ??
    r.translated_text ??
    r.translations?.[0] ??
    r.results?.channels?.[0]?.alternatives?.[0]?.transcript;
  if (model.output === "text" && typeof answer === "string")
    return respond({ kind: "text", text: answer || "No speech detected." });
  return respond({ kind: "json", data: r });
}
