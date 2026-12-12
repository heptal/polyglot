/* Polyglot — multi-model, multi-modal chat over Workers AI. */

const $ = (id) => document.getElementById(id);

const el = {
  modelSelect: $("model-select"),
  modelBadge: $("model-badge"),
  modelNote: $("model-note"),
  messages: $("messages"),
  input: $("input"),
  send: $("send"),
  mic: $("mic"),
  plus: $("plus"),
  plusMenu: $("plus-menu"),
  completions: $("completions"),
  attachTray: $("attach-tray"),
  caution: $("caution"),
  decisionPanel: $("decision-panel"),
  questionList: $("question-list"),
  addQuestion: $("add-question"),
  fileImage: $("file-image"),
  fileAudio: $("file-audio"),
  convList: $("conv-list"),
  newChat: $("new-chat"),
  meterValue: $("meter-value"),
  meterFill: $("meter-fill"),
  meterSub: $("meter-sub"),
  inputModeHint: $("input-mode-hint"),
};

const state = {
  models: [],
  families: {},
  modelId: null,
  attachments: [],
  messages: [],
  conversationId: null,
  busy: false,
  system: "",
  questions: [],
  comp: { open: false, items: [], sel: 0, start: 0 },
  recorder: null,
  chunks: [],
};

/* ------------------------------------------------------------- utilities */

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

const model = () => state.models.find((m) => m.id === state.modelId) || null;

function fmt(n) {
  if (n == null) return "—";
  return n >= 1000
    ? n.toLocaleString(undefined, { maximumFractionDigits: 0 })
    : String(Math.round(n * 100) / 100);
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]),
  );
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

/* ------------------------------------------------------ capability rules */

function compatFor(m, kind) {
  if (!m) return { ok: false, reason: "No model selected." };
  if (kind === "image" && !m.input.image) {
    return { ok: false, reason: m.label + " is text-only — it can't read images." };
  }
  if (kind === "audio" && !m.input.audio) {
    return { ok: false, reason: m.label + " doesn't accept audio input." };
  }
  return { ok: true, reason: "" };
}

function recomputeCompatibility() {
  const m = model();
  for (const a of state.attachments) {
    const c = compatFor(m, a.kind);
    a.disabled = !c.ok;
    a.reason = c.reason;
  }
  renderAttachments();
  renderCaution();
  renderInputMode();
}

function renderInputMode() {
  const m = model();
  if (!m) return;
  const ins = [];
  if (m.input.text) ins.push("text");
  if (m.input.image) ins.push("image");
  if (m.input.audio) ins.push("audio");
  el.inputModeHint.textContent = (ins.join(" + ") || "no input") + " → " + m.output;
}

/* -------------------------------------------------------------- models */

function renderModelSelect() {
  const groups = {};
  for (const m of state.models) (groups[m.family] ||= []).push(m);

  el.modelSelect.innerHTML = "";
  for (const [fam, list] of Object.entries(groups)) {
    const og = document.createElement("optgroup");
    og.label = state.families[fam] || fam;
    for (const m of list) {
      const o = document.createElement("option");
      o.value = m.id;
      o.textContent = m.label;
      og.appendChild(o);
    }
    el.modelSelect.appendChild(og);
  }
  el.modelSelect.value = state.modelId;
}

function selectModel(id) {
  state.modelId = id;
  el.modelSelect.value = id;
  const m = model();
  el.modelBadge.textContent = m ? state.families[m.family] || m.family : "";
  el.modelBadge.className = "badge" + (m && m.family === "decision" ? "" : " muted");
  el.modelNote.textContent = m ? m.note : "";

  el.mic.hidden = !(m && m.input.audio);
  el.decisionPanel.hidden = !(m && m.family === "decision");
  if (m && m.family === "decision" && state.questions.length === 0) addQuestion("choice");

  recomputeCompatibility();
  try {
    localStorage.setItem("polyglot.model", id);
  } catch {}
}

/* --------------------------------------------------------- attachments */

async function addFiles(files, kind) {
  for (const f of files) {
    const dataUrl = await readFileAsDataUrl(f);
    state.attachments.push({
      id: uid(),
      kind,
      name: f.name || (kind === "audio" ? "recording.webm" : "image"),
      dataUrl,
      size: f.size,
      disabled: false,
      reason: "",
    });
  }
  recomputeCompatibility();
}

function renderAttachments() {
  el.attachTray.hidden = state.attachments.length === 0;
  el.attachTray.innerHTML = "";

  for (const a of state.attachments) {
    const chip = document.createElement("div");
    chip.className = "chip" + (a.disabled ? " disabled" : "");
    chip.title = a.disabled ? a.reason : a.name;

    const thumb =
      a.kind === "image"
        ? '<img src="' + a.dataUrl + '" alt="" />'
        : '<span class="comp-icon">◍</span>';

    chip.innerHTML =
      thumb +
      '<span class="chip-name">' + esc(a.name) + "</span>" +
      '<button class="chip-x" title="Remove">✕</button>' +
      (a.disabled ? '<span class="chip-reason">' + esc(a.reason) + "</span>" : "");

    chip.querySelector(".chip-x").addEventListener("click", () => {
      state.attachments = state.attachments.filter((x) => x.id !== a.id);
      recomputeCompatibility();
    });
    el.attachTray.appendChild(chip);
  }
}

function renderCaution() {
  const bad = state.attachments.filter((a) => a.disabled);
  if (bad.length === 0) {
    el.caution.hidden = true;
    el.caution.innerHTML = "";
    return;
  }
  const m = model();
  const kinds = [...new Set(bad.map((a) => a.kind))];
  const what = kinds
    .map((k) => {
      const n = bad.filter((a) => a.kind === k).length;
      return n + " " + k + (n > 1 ? "s" : "");
    })
    .join(" and ");

  el.caution.hidden = false;
  el.caution.innerHTML =
    '<span class="caution-icon">⚠</span>' +
    "<span>" + what + " kept but disabled — <b>" + esc(m ? m.label : "this model") +
    "</b> can't accept " + kinds.join(" or ") + " input. Switch back to a capable model and " +
    (bad.length > 1 ? "they" : "it") + " will re-enable automatically.</span>";
}

/* ------------------------------------------------------- decision panel */

function addQuestion(type) {
  type = type || "choice";
  state.questions.push({
    id: "q" + (state.questions.length + 1),
    type,
    instructions: "",
    criteria: type === "choice" ? "yes, no" : type === "score" ? "low, medium, high" : "",
  });
  renderQuestions();
}

function renderQuestions() {
  el.questionList.innerHTML = "";
  state.questions.forEach((q, i) => {
    const row = document.createElement("div");
    row.className = "q-row";

    const sel = document.createElement("select");
    for (const t of ["noul", "choice", "score"]) {
      const o = document.createElement("option");
      o.value = t;
      o.textContent = t === "noul" ? "noul (yes/no)" : t;
      if (t === q.type) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener("change", () => {
      state.questions[i].type = sel.value;
      renderQuestions();
    });

    const ins = document.createElement("input");
    ins.placeholder = "What should the model decide?";
    ins.value = q.instructions;
    ins.addEventListener("input", () => {
      state.questions[i].instructions = ins.value;
    });

    const del = document.createElement("button");
    del.className = "q-del";
    del.textContent = "✕";
    del.title = "Remove";
    del.addEventListener("click", () => {
      state.questions.splice(i, 1);
      renderQuestions();
    });

    const hint = document.createElement("div");
    hint.className = "q-hint";
    hint.textContent =
      q.type === "noul"
        ? "Returns P(yes). No criteria needed."
        : q.type === "choice"
          ? "Options, comma-separated (2–255)."
          : "Ordered levels, lowest first (2–10).";

    row.append(sel, ins, del, hint);

    if (q.type !== "noul") {
      const crit = document.createElement("input");
      crit.placeholder = q.type === "choice" ? "option A, option B, option C" : "bad, ok, good";
      crit.value = q.criteria;
      crit.style.gridColumn = "2 / 3";
      crit.addEventListener("input", () => {
        state.questions[i].criteria = crit.value;
      });
      row.insertBefore(crit, hint);
    }

    el.questionList.appendChild(row);
  });
}

function buildQuestionsPayload() {
  const out = {};
  for (const q of state.questions) {
    if (!q.instructions.trim()) continue;
    if (q.type === "noul") {
      out[q.id] = { type: "noul", instructions: q.instructions.trim() };
    } else if (q.type === "choice") {
      const opts = q.criteria.split(",").map((s) => s.trim()).filter(Boolean);
      if (opts.length < 2) continue;
      out[q.id] = {
        type: "choice",
        instructions: q.instructions.trim(),
        criteria: Object.fromEntries(opts.map((o) => [o, null])),
      };
    } else {
      const levels = q.criteria.split(",").map((s) => s.trim()).filter(Boolean);
      if (levels.length < 2) continue;
      out[q.id] = { type: "score", instructions: q.instructions.trim(), criteria: levels };
    }
  }
  return out;
}

/* ------------------------------------------------------------ completions */

const COMMANDS = [
  { cmd: "/model", title: "Switch model", desc: "Pick any Workers AI model on your account", run: () => el.modelSelect.focus() },
  { cmd: "/decision", title: "Decision mode", desc: "Jump to a Clef decision model", run: () => { const m = state.models.find((x) => x.family === "decision"); if (m) selectModel(m.id); } },
  { cmd: "/attach", title: "Attach a file", desc: "Image or audio, subject to model capability", run: () => el.fileImage.click() },
  { cmd: "/new", title: "New conversation", desc: "Start a fresh thread", run: () => newChat() },
  { cmd: "/clear", title: "Clear input", desc: "Remove text and attachments", run: () => resetInput() },
  { cmd: "/usage", title: "Neuron usage", desc: "Today's burn, broken down by model", run: () => showUsage() },
  { cmd: "/export", title: "Export", desc: "Download this conversation as JSONL", run: () => exportConversation() },
  { cmd: "/system", title: "System prompt", desc: "Set the system message for this thread", run: () => setSystem() },
  { cmd: "/help", title: "Help", desc: "Commands, mentions and shortcuts", run: () => showHelp() },
];

function mentionItems() {
  const items = [
    { cmd: "@image", title: "Attach image", desc: "Only enabled for vision-capable models", tag: "attach", run: () => el.fileImage.click() },
    { cmd: "@audio", title: "Attach audio", desc: "Only enabled for audio-capable models", tag: "attach", run: () => el.fileAudio.click() },
  ];
  for (const m of state.models) {
    items.push({
      cmd: "@" + m.id.split("/").pop(),
      title: m.label,
      desc: m.note,
      tag: state.families[m.family] || m.family,
      run: () => selectModel(m.id),
    });
  }
  return items;
}

function detectTrigger() {
  const caret = el.input.selectionStart ?? el.input.value.length;
  const before = el.input.value.slice(0, caret);
  const m = before.match(/(^|\s)([/@])([A-Za-z0-9._:-]*)$/);
  if (!m) return null;
  return { trigger: m[2], query: m[3].toLowerCase(), start: caret - m[3].length - 1 };
}

function openCompletions(t) {
  const pool = t.trigger === "/" ? COMMANDS : mentionItems();
  const items = pool.filter(
    (i) =>
      !t.query ||
      i.cmd.toLowerCase().includes(t.query) ||
      i.title.toLowerCase().includes(t.query),
  );
  state.comp = { open: true, items, sel: 0, start: t.start };
  renderCompletions();
}

function closeCompletions() {
  state.comp.open = false;
  el.completions.hidden = true;
  el.completions.innerHTML = "";
}

function renderCompletions() {
  if (!state.comp.open) return;
  const { items, sel } = state.comp;
  el.completions.hidden = false;

  if (items.length === 0) {
    el.completions.innerHTML = '<div class="comp-empty">No matches</div>';
    return;
  }

  el.completions.innerHTML = items
    .map(
      (i, idx) =>
        '<button class="comp-item' + (idx === sel ? " sel" : "") + '" data-i="' + idx + '">' +
        '<span class="comp-icon">' + (i.cmd.charAt(0) === "/" ? "/" : "@") + "</span>" +
        '<span class="comp-body">' +
        '<span class="comp-title"><code>' + esc(i.cmd) + "</code> " + esc(i.title) + "</span>" +
        '<span class="comp-desc">' + esc(i.desc || "") + "</span>" +
        "</span>" +
        (i.tag ? '<span class="comp-tag">' + esc(i.tag) + "</span>" : "") +
        "</button>",
    )
    .join("");

  el.completions.querySelectorAll(".comp-item").forEach((b) => {
    b.addEventListener("mousedown", (e) => {
      e.preventDefault();
      acceptCompletion(Number(b.dataset.i));
    });
  });

  const selNode = el.completions.querySelector(".comp-item.sel");
  if (selNode) selNode.scrollIntoView({ block: "nearest" });
}

function acceptCompletion(idx) {
  const item = state.comp.items[idx];
  if (!item) return;
  const caret = el.input.selectionStart ?? el.input.value.length;
  el.input.value = el.input.value.slice(0, state.comp.start) + el.input.value.slice(caret);
  closeCompletions();
  el.input.focus();
  item.run();
}

/* --------------------------------------------------------------- messages */

function addMessage(msg) {
  state.messages.push(msg);
  const node = renderMessage(msg);
  el.messages.scrollTop = el.messages.scrollHeight;
  return node;
}

function renderMessage(msg) {
  const wrap = document.createElement("div");
  wrap.className = "msg " + msg.role;
  const role = msg.role === "user" ? "You" : msg.role === "system" ? "Sys" : "AI";
  wrap.innerHTML = '<div class="msg-role">' + role + '</div><div class="msg-body"></div>';
  const body = wrap.querySelector(".msg-body");

  const imgs = (msg.attachments || []).filter((a) => a.kind === "image");
  if (imgs.length) {
    const box = document.createElement("div");
    box.className = "msg-imgs";
    for (const a of imgs) {
      const img = document.createElement("img");
      img.src = a.dataUrl;
      img.alt = a.name || "image";
      box.appendChild(img);
    }
    body.appendChild(box);
  }

  const p = document.createElement("div");
  p.className = "msg-text";
  p.textContent = msg.content || "";
  body.appendChild(p);

  if (msg.kind === "decision" && msg.answers) body.appendChild(renderAnswers(msg.answers));

  if (msg.kind === "image" && msg.image) {
    const img = document.createElement("img");
    img.className = "gen";
    img.src = msg.image;
    body.appendChild(img);
  }

  if (msg.kind === "audio" && msg.audio) {
    const a = document.createElement("audio");
    a.controls = true;
    a.src = msg.audio;
    body.appendChild(a);
  }

  if (msg.kind === "vector") {
    p.textContent =
      msg.dimensions + "-dimensional vector" +
      String.fromCharCode(10) +
      "[" + (msg.preview || []).map((n) => n.toFixed(4)).join(", ") + ", …]";
  }

  if (msg.kind === "json" && msg.data) {
    p.textContent = JSON.stringify(msg.data, null, 2);
  }

  if (msg.meta && msg.meta.length) {
    const meta = document.createElement("div");
    meta.className = "msg-meta";
    meta.innerHTML = msg.meta.map((x) => "<span>" + esc(x) + "</span>").join("");
    body.appendChild(meta);
  }

  el.messages.appendChild(wrap);
  return wrap;
}

function barRow(label, p, top) {
  return (
    '<div class="bar-row"><div>' +
    '<div class="bar-label">' + esc(String(label)) + "</div>" +
    '<div class="bar-track"><div class="bar-fill' + (top ? " top" : "") +
    '" style="width:' + (p * 100).toFixed(1) + '%"></div></div>' +
    "</div>" +
    '<div class="bar-val">' + (p * 100).toFixed(1) + "%</div></div>"
  );
}

function renderAnswers(answers) {
  const box = document.createElement("div");
  box.className = "answers";

  for (const id of Object.keys(answers)) {
    const a = answers[id];
    const card = document.createElement("div");
    card.className = "answer";

    let rows = "";
    if (a.type === "noul") {
      rows = barRow("yes", a.noul, a.noul >= 0.5);
    } else if (a.type === "choice") {
      const entries = Object.entries(a.probabilities || {}).sort((x, y) => y[1] - x[1]);
      rows = entries.map(([k, v]) => barRow(k, v, k === a.choice)).join("");
    } else if (a.type === "score") {
      const entries = Object.entries(a.probabilities || {}).sort(
        (x, y) => Number(x[0]) - Number(y[0]),
      );
      rows = entries
        .map(([k, v]) => barRow((a.legend && a.legend[k]) || "level " + k, v, false))
        .join("");
    }

    const headline =
      a.type === "noul"
        ? (a.noul * 100).toFixed(1) + "% yes"
        : a.type === "choice"
          ? a.choice
          : a.score.toFixed(2);

    card.innerHTML =
      '<div class="answer-head"><b>' + esc(id) + " → " + esc(String(headline)) + "</b>" +
      '<span class="conf">conf ' + (a.confidence * 100).toFixed(0) + "%</span></div>" +
      rows;
    box.appendChild(card);
  }
  return box;
}

/* __PART3__ */

const API = { chat: "/api/chat", usage: "/api/usage", convs: "/api/conversations" };

function buildApiMessages(last) {
  const out = [];
  if (state.system.trim()) out.push({ role: "system", content: state.system.trim() });
  for (const m of state.messages) {
    if (m.role === "system") continue;
    if (m === last) break;
    if (m.kind && m.kind !== "text") continue;
    if (!m.content) continue;
    out.push({ role: m.role, content: m.content });
  }
  out.push({ role: "user", content: last.content });
  return out;
}

async function send() {
  if (state.busy) return;
  const m = model();
  if (!m) return;

  const text = el.input.value.trim();
  const usable = state.attachments.filter((a) => !a.disabled);
  if (!text && usable.length === 0) return;

  const isDecision = m.family === "decision";
  const questions = isDecision ? buildQuestionsPayload() : null;
  if (isDecision && Object.keys(questions || {}).length === 0) {
    showError("Add at least one decision question with instructions before sending.");
    return;
  }

  const userMsg = {
    role: "user",
    content: text,
    attachments: usable.map((a) => ({ kind: a.kind, name: a.name, dataUrl: a.dataUrl })),
  };
  addMessage(userMsg);

  const payload = {
    modelId: m.id,
    messages: buildApiMessages(userMsg),
    attachments: usable.map((a) => ({ kind: a.kind, dataUrl: a.dataUrl })),
    stream: m.family === "chat" || m.family === "vision",
    options: {},
  };
  if (isDecision) payload.decision = { state: text, questions };

  resetInput();
  setBusy(true);
  await dispatch(payload, m);
}

async function dispatch(payload, m) {
  const holder = addMessage({ role: "assistant", content: "", meta: ["thinking…"] });
  const body = holder.querySelector(".msg-body");
  const textEl = body.querySelector(".msg-text");
  const metaEl = body.querySelector(".msg-meta");
  const assistant = state.messages[state.messages.length - 1];

  try {
    const res = await fetch(API.chat, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "HTTP " + res.status }));
      throw new Error(err.error || "HTTP " + res.status);
    }

    const ctype = res.headers.get("content-type") || "";

    if (ctype.indexOf("text/event-stream") >= 0) {
      await consumeStream(res, textEl);
      assistant.content = textEl.textContent;
      assistant.kind = "text";
      assistant.meta = [m.label, "streamed · usage estimated"];
      metaEl.innerHTML = assistant.meta.map((x) => "<span>" + esc(x) + "</span>").join("");
    } else if (ctype.indexOf("audio/") === 0) {
      const blob = await res.blob();
      assistant.kind = "audio";
      assistant.audio = URL.createObjectURL(blob);
      assistant.content = "";
      assistant.meta = [m.label, "audio out"];
      body.replaceWith(renderMessage(assistant).querySelector(".msg-body"));
    } else {
      const data = await res.json();
      assistant.kind = data.kind || "text";
      assistant.content = data.text || "";
      assistant.answers = data.answers;
      assistant.image = data.image;
      assistant.dimensions = data.dimensions;
      assistant.preview = data.preview;
      assistant.data = data.data;
      assistant.meta = [m.label];
      if (data.neurons != null) assistant.meta.push("~" + fmt(data.neurons) + " neurons");
      if (data.usage) {
        const u = data.usage;
        const parts = [];
        if (u.input_tokens != null) parts.push(u.input_tokens + " in");
        if (u.output_tokens != null) parts.push(u.output_tokens + " out");
        if (parts.length) assistant.meta.push(parts.join(" / ") + " tokens");
      }
      body.replaceWith(renderMessage(assistant).querySelector(".msg-body"));
    }
  } catch (err) {
    holder.remove();
    state.messages.pop();
    showError(String(err.message || err));
  } finally {
    setBusy(false);
    await saveConversation();
    await refreshUsage();
  }
}

/* __FN_resetInput__ */
/* __FN_refreshUsage__ */
/* __FN_showUsage__ */
/* __FN_saveConversation__ */
/* __FN_newChat__ */
/* __FN_loadConversation__ */
/* __FN_renderConvList__ */
/* __FN_exportConversation__ */
/* __FN_setSystem__ */
/* __FN_showHelp__ */
/* __FN_wirePlusMenu__ */
/* __FN_wireMic__ */
/* __FN_init__ */



// streaming
async function consumeStream(res, textEl) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let out = "";
  const push = (line) => {
    const t = line.trim();
    if (!t.startsWith("data:")) return;
    const raw = t.slice(5).trim();
    /* __NEXT_D__ */
  };
}
// streaming
function setBusy(v) {
  state.busy = v;
  el.send.disabled = v;
  el.input.disabled = v;
}

function showError(msg) {
  const box = document.createElement("div");
  box.className = "error-box";
  box.textContent = msg;
  el.messages.appendChild(box);
  el.messages.scrollTop = el.messages.scrollHeight;
}
