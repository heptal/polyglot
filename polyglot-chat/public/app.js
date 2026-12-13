import { limit, validateQuestions, streamEvents } from "./protocol.js";
import { normalizeAudio } from "./audio.js";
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
  etag: null,
  reading: false,
  recording: false,
};

/* ------------------------------------------------------------- utilities */

const uid = () =>
  Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

const model = () => state.models.find((m) => m.id === state.modelId) || null;

function fmt(n) {
  if (n == null) return "—";
  return n >= 1000
    ? n.toLocaleString(undefined, { maximumFractionDigits: 0 })
    : String(Math.round(n * 100) / 100);
}

function esc(s) {
  return String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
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

const kinds = ["image", "audio", "video", "document"];
const isChat = (m) => ["chat", "vision"].includes(m.family);
const locked = () => state.busy || state.recording || state.reading;
function recomputeCompatibility() {
  const m = model();
  if (!m) return;
  const seen = {};
  const reasons = new Set();
  for (const a of state.attachments) {
    const max = limit(m, a.kind);
    seen[a.kind] = (seen[a.kind] || 0) + 1;
    a.disabled = seen[a.kind] > max;
    a.reason = !max
      ? m.label + " doesn’t accept " + a.kind + " input."
      : a.disabled
        ? "Limit of " + max + " " + a.kind + " file(s) per request."
        : "";
    if (a.disabled) reasons.add(a.reason);
  }
  if (!m.input.text && el.input.value) reasons.add(m.label + " ignores text.");
  if (
    m.family !== "decision" &&
    state.questions.some((q) => q.instructions.trim())
  )
    reasons.add("Decision questions need a decision model.");
  if (state.system && !isChat(m))
    reasons.add("System prompts apply only to chat.");
  renderAttachments();
  el.caution.hidden = !reasons.size;
  el.caution.textContent =
    [...reasons].join(" ") + " Inactive inputs stay in your draft.";
  el.inputModeHint.textContent =
    Object.keys(m.input)
      .filter((k) => m.input[k])
      .join(" + ") +
    " → " +
    m.output;
  for (const k of kinds)
    document.querySelector('[data-act="' + k + '"]').disabled = !m.input[k];
  updateControls();
}
const prompts = {
  chat: ["What’s on your mind?", "Message the model…"],
  vision: [
    "What would you like to explore?",
    "Ask a question or add an image…",
  ],
  decision: ["What should we decide?", "Describe the situation to evaluate…"],
  extract: ["What should I extract?", "Paste text or attach images or a PDF…"],
  image: ["What should we create?", "Describe an image…"],
  asr: ["Transcribe audio", "Record or attach audio using +"],
  vad: ["Check for the end of a turn", "Record or attach audio using +"],
  identify: ["Identify an image", "Attach an image using +"],
  vqa: ["Ask about an image", "Attach an image and ask a question…"],
  rerank: ["Rank documents", "Enter a search query…"],
  translate: ["Translate text", "Enter the text to translate…"],
  tts: ["Turn text into speech", "Enter the words to speak…"],
  embed: ["Create an embedding", "Enter content to embed…"],
  classify: ["Classify text", "Enter text to classify…"],
  custom: ["Run a model", "Enter the model input as JSON…"],
};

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
  el.modelBadge.className =
    "badge" + (m && m.family === "decision" ? "" : " muted");
  el.modelNote.textContent = m ? m.note : "";

  closeCompletions();
  const [title, hint] = prompts[m.family];
  $("welcome-title").textContent = title;
  $("welcome-tip").textContent = hint;
  el.input.placeholder = hint;
  el.mic.hidden = !m.input.audio;
  const parked =
    m.family !== "decision" &&
    state.questions.some((q) => q.instructions.trim());
  el.decisionPanel.hidden = m.family !== "decision" && !parked;
  el.decisionPanel.inert = parked;
  el.decisionPanel.classList.toggle("parked", parked);
  if (m.family === "decision" && !state.questions.length) addQuestion("choice");
  $("languages").hidden = m.family !== "translate";
  $("rank").hidden = m.family !== "rerank";
  $("extract").hidden = m.family !== "extract";
  $("options").hidden = !["translate", "rerank", "extract"].includes(m.family);
  if (m.family === "translate") {
    const indic = m.id.includes("indictrans");
    $("source").disabled = indic;
    $("source").value = indic ? "english" : state.source || "english";
    $("target").value = indic
      ? state.indic || "hin_Deva"
      : state.target || "spanish";
  }
  $("starters").replaceChildren();
  for (const [family, name] of [
    ["vision", "Analyze an image"],
    ["decision", "Make a decision"],
    ["asr", "Transcribe audio"],
    ["image", "Create an image"],
  ]) {
    const next = state.models.find((x) => x.family === family);
    if (!next || m.family === family) continue;
    const btn = document.createElement("button");
    btn.textContent = name;
    btn.onclick = () => {
      if (!locked()) selectModel(next.id);
    };
    $("starters").append(btn);
  }
  recomputeCompatibility();
  try {
    localStorage.setItem("polyglot.model", id);
  } catch {}
}

/* --------------------------------------------------------- attachments */

async function addFiles(files, kind) {
  if (!files.length || locked()) return;
  state.reading = true;
  updateControls();
  try {
    for (const f of files) {
      if (f.size > 16 * 1024 * 1024 || !f.size)
        throw new Error("Choose a nonempty file up to 16 MiB.");
      if (
        kind === "document"
          ? f.type !== "application/pdf"
          : !f.type.startsWith(kind + "/")
      )
        throw new Error("Choose a " + kind + " file.");
      state.attachments.push({
        id: uid(),
        kind,
        name: f.name,
        dataUrl: await readFileAsDataUrl(f),
      });
    }
  } catch (e) {
    showError(e.message || "Unable to read file.");
  } finally {
    state.reading = false;
    recomputeCompatibility();
  }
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
        ? '<img src="' + esc(a.dataUrl) + '" alt="" />'
        : '<span class="comp-icon">◍</span>';

    chip.innerHTML =
      thumb +
      '<span class="chip-name">' +
      esc(a.name) +
      "</span>" +
      '<button class="chip-x" title="Remove">✕</button>';

    chip.querySelector(".chip-x").disabled = !!locked();
    chip.querySelector(".chip-x").addEventListener("click", () => {
      state.attachments = state.attachments.filter((x) => x.id !== a.id);
      recomputeCompatibility();
    });
    el.attachTray.appendChild(chip);
  }
}

/* ------------------------------------------------------- decision panel */

function addQuestion(type) {
  type = type || "choice";
  if (state.questions.length >= 64)
    return showError("Clef accepts up to 64 questions.");
  state.questions.push({
    type,
    instructions: "",
    criteria:
      type === "choice"
        ? "yes, no"
        : type === "score"
          ? "low, medium, high"
          : "",
  });
  renderQuestions();
}

function renderQuestions() {
  el.questionList.innerHTML = "";
  state.questions.forEach((q, i) => {
    const row = document.createElement("div");
    row.className = "q-row";

    const sel = document.createElement("select");
    sel.setAttribute("aria-label", "Question type");
    for (const t of ["noul", "choice", "score"]) {
      const o = document.createElement("option");
      o.value = t;
      o.textContent = t === "noul" ? "Yes / no" : t;
      if (t === q.type) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener("change", () => {
      state.questions[i].type = sel.value;
      renderQuestions();
    });

    const ins = document.createElement("input");
    ins.setAttribute("aria-label", "Question " + (i + 1));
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
      crit.setAttribute("aria-label", "Answer options");
      crit.placeholder =
        q.type === "choice" ? "option A, option B, option C" : "bad, ok, good";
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
  state.questions.forEach((q, i) => {
    const row = { type: q.type, instructions: q.instructions.trim() };
    const opts = q.criteria
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
    if (q.type === "choice") {
      if (new Set(opts).size !== opts.length)
        throw new Error("Remove duplicate choices.");
      row.criteria = Object.fromEntries(opts.map((x) => [x, null]));
    }
    if (q.type === "score") row.criteria = opts;
    out["q" + (i + 1)] = row;
  });
  const error = validateQuestions(out);
  if (error) throw new Error(error);
  return out;
}

/* ------------------------------------------------------------ completions */

const COMMANDS = [
  {
    cmd: "/model",
    title: "Switch model",
    desc: "Pick any Workers AI model on your account",
    run: () => el.modelSelect.focus(),
  },
  {
    cmd: "/decision",
    title: "Decision mode",
    desc: "Jump to a Clef decision model",
    run: () => {
      const m = state.models.find((x) => x.family === "decision");
      if (m) selectModel(m.id);
    },
  },
  {
    cmd: "/attach",
    title: "Attach a file",
    desc: "Image or audio, subject to model capability",
    run: () => el.plus.click(),
  },
  {
    cmd: "/new",
    title: "New conversation",
    desc: "Start a fresh thread",
    run: () => newChat(),
  },
  {
    cmd: "/clear",
    title: "Clear input",
    desc: "Remove text and attachments",
    run: () => resetInput(),
  },
  {
    cmd: "/usage",
    title: "Neuron usage",
    desc: "Today's burn, broken down by model",
    run: () => showUsage(),
  },
  {
    cmd: "/export",
    title: "Export",
    desc: "Download this conversation as JSONL",
    run: () => exportConversation(),
  },
  {
    cmd: "/system",
    title: "System prompt",
    desc: "Set the system message for this thread",
    run: () => setSystem(),
  },
  {
    cmd: "/help",
    title: "Help",
    desc: "Commands, mentions and shortcuts",
    run: () => showHelp(),
  },
];

function mentionItems() {
  const items = [
    {
      cmd: "@image",
      title: "Attach image",
      desc: "Only enabled for vision-capable models",
      tag: "attach",
      run: () => el.fileImage.click(),
    },
    {
      cmd: "@audio",
      title: "Attach audio",
      desc: "Only enabled for audio-capable models",
      tag: "attach",
      run: () => el.fileAudio.click(),
    },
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
  return items.filter(
    (i) => i.tag !== "attach" || model().input[i.cmd.slice(1)],
  );
}

function detectTrigger() {
  const caret = el.input.selectionStart ?? el.input.value.length;
  const before = el.input.value.slice(0, caret);
  const m = before.match(/(^|\s)([/@])([A-Za-z0-9._:-]*)$/);
  if (!m) return null;
  return {
    trigger: m[2],
    query: m[3].toLowerCase(),
    start: caret - m[3].length - 1,
  };
}

function openCompletions(t) {
  const pool = t.trigger === "/" ? COMMANDS : mentionItems();
  const items = pool.filter(
    (i) =>
      !t.query ||
      i.cmd.toLowerCase().includes(t.query) ||
      i.title.toLowerCase().includes(t.query),
  );
  if (!items.length) return closeCompletions();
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
        '<button class="comp-item' +
        (idx === sel ? " sel" : "") +
        '" data-i="' +
        idx +
        '">' +
        '<span class="comp-icon">' +
        (i.cmd.charAt(0) === "/" ? "/" : "@") +
        "</span>" +
        '<span class="comp-body">' +
        '<span class="comp-title"><code>' +
        esc(i.cmd) +
        "</code> " +
        esc(i.title) +
        "</span>" +
        '<span class="comp-desc">' +
        esc(i.desc || "") +
        "</span>" +
        "</span>" +
        (i.tag ? '<span class="comp-tag">' + esc(i.tag) + "</span>" : "") +
        "</button>",
    )
    .join("");

  el.completions.querySelectorAll(".comp-item").forEach((b) => {
    b.addEventListener("click", (e) => {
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
  el.input.value =
    el.input.value.slice(0, state.comp.start) + el.input.value.slice(caret);
  closeCompletions();
  resize();
  el.input.focus();
  item.run();
}

/* --------------------------------------------------------------- messages */

function renderMessage(msg) {
  $("welcome").hidden = true;
  const wrap = document.createElement("div");
  wrap.className = "msg " + msg.role;
  const role =
    msg.role === "user" ? "You" : msg.role === "system" ? "Sys" : "AI";
  wrap.innerHTML =
    '<div class="msg-role">' + role + '</div><div class="msg-body"></div>';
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

  for (const a of msg.attachments || []) {
    if (a.kind === "image") continue;
    const media = document.createElement(
      a.kind === "document" ? "a" : a.kind === "video" ? "video" : "audio",
    );
    if (a.kind === "document") {
      media.download = a.name;
      media.href = a.dataUrl;
      media.textContent = a.name;
    } else {
      media.controls = true;
      media.src = a.dataUrl;
    }
    body.append(media);
  }
  const p = document.createElement("div");
  p.className = "msg-text";
  p.textContent = msg.content || "";
  body.appendChild(p);

  if (msg.questions) {
    for (const [id, q] of Object.entries(msg.questions)) {
      const label = document.createElement("div");
      label.className = "question";
      label.textContent =
        id +
        " · " +
        q.instructions +
        " (" +
        (q.type === "noul"
          ? "yes / no"
          : (Array.isArray(q.criteria)
              ? q.criteria
              : Object.keys(q.criteria)
            ).join(", ")) +
        ")";
      body.append(label);
    }
  }
  if (msg.options && Object.keys(msg.options).length) {
    const detail = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "Request settings";
    detail.append(summary, JSON.stringify(msg.options, null, 2));
    body.append(detail);
  }
  if (msg.kind === "decision" && msg.answers)
    body.appendChild(renderAnswers(msg.answers));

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
      msg.dimensions +
      "-dimensional vector" +
      String.fromCharCode(10) +
      "[" +
      (msg.preview || []).map((n) => n.toFixed(4)).join(", ") +
      ", …]";
  }

  if (msg.kind === "json" && msg.data) {
    p.textContent = JSON.stringify(msg.data, null, 2);
  }

  if (msg.meta && msg.meta.length) {
    const meta = document.createElement("div");
    meta.className = "msg-meta";
    meta.innerHTML = msg.meta
      .map((x) => "<span>" + esc(x) + "</span>")
      .join("");
    body.appendChild(meta);
  }

  el.messages.appendChild(wrap);
  return wrap;
}

function barRow(label, p, top) {
  return (
    '<div class="bar-row"><div>' +
    '<div class="bar-label">' +
    esc(String(label)) +
    "</div>" +
    '<div class="bar-track"><div class="bar-fill' +
    (top ? " top" : "") +
    '" style="width:' +
    (p * 100).toFixed(1) +
    '%"></div></div>' +
    "</div>" +
    '<div class="bar-val">' +
    (p * 100).toFixed(1) +
    "%</div></div>"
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
      const entries = Object.entries(a.probabilities || {}).sort(
        (x, y) => y[1] - x[1],
      );
      rows = entries.map(([k, v]) => barRow(k, v, k === a.choice)).join("");
    } else if (a.type === "score") {
      const entries = Object.entries(a.probabilities || {}).sort(
        (x, y) => Number(x[0]) - Number(y[0]),
      );
      rows = entries
        .map(([k, v]) =>
          barRow((a.legend && a.legend[k]) || "level " + k, v, false),
        )
        .join("");
    }

    const headline =
      a.type === "noul"
        ? (a.noul * 100).toFixed(1) + "% yes"
        : a.type === "choice"
          ? a.choice
          : Number(a.score).toFixed(2);

    card.innerHTML =
      '<div class="answer-head"><b>' +
      esc(id) +
      " → " +
      esc(String(headline)) +
      "</b>" +
      (a.confidence == null
        ? ""
        : '<span class="conf">confidence ' +
          (a.confidence * 100).toFixed(0) +
          "%</span>") +
      "</div>" +
      rows;
    box.appendChild(card);
  }
  return box;
}

async function refreshUsage() {
  try {
    const r = await fetch("/api/usage");
    if (!r.ok) return;
    const u = await r.json();
    state.usage = u;
    const pct = Math.max(0, Math.min(100, Number(u.pct) || 0));
    el.meterFill.style.width = pct + "%";
    el.meterValue.textContent =
      Number(u.neurons).toLocaleString() +
      " / " +
      Number(u.limit).toLocaleString();
    const reset = new Date(u.resetsAt);
    el.meterSub.textContent =
      "resets " + String(reset.getUTCHours()).padStart(2, "0") + ":00 UTC";
    el.meterFill.classList.toggle("warn", pct >= 80);
    el.meterFill.classList.toggle("danger", pct >= 95);
  } catch {
    /* offline — leave the meter as-is */
  }
}

function updateControls() {
  const m = model();
  const lock = !!locked();
  el.input.disabled = lock || !m?.input.text;
  el.modelSelect.disabled =
    el.newChat.disabled =
    el.plus.disabled =
    $("system").disabled =
      lock;
  el.mic.disabled = lock && !state.recorder;
  for (const node of document.querySelectorAll(
    "#decision-panel button,#decision-panel input,#decision-panel select,#options textarea,#target,.chip-x,.conv button",
  ))
    node.disabled = lock;
  $("source").disabled = lock || !!m?.id.includes("indictrans");
  $("system").classList.toggle("active", !!state.system);
  el.send.disabled =
    lock ||
    !m ||
    (!(m.input.text && el.input.value.trim()) &&
      !state.attachments.some((a) => !a.disabled));
  el.send.textContent = state.busy ? "…" : "↑";
}

function showError(message) {
  $("welcome").hidden = true;
  const box = document.createElement("div");
  box.className = "error-box";
  box.setAttribute("role", "alert");
  box.textContent = message;
  el.messages.append(box);
  scrollEnd();
}
function scrollEnd() {
  el.messages.scrollTop = el.messages.scrollHeight;
}
function resize() {
  el.input.style.height = "auto";
  el.input.style.height = el.input.scrollHeight + "px";
  updateControls();
}

function requestOptions(m) {
  switch (m.family) {
    case "rerank": {
      const documents = $("docs")
        .value.split("\n")
        .map((x) => x.trim())
        .filter(Boolean);
      if (!documents.length)
        throw new Error("Enter at least one document to rank.");
      return { documents };
    }
    case "translate":
      return {
        source_lang: $("source").value.trim(),
        target_lang: $("target").value.trim(),
      };
    case "extract": {
      let fields;
      try {
        fields = JSON.parse($("fields").value);
      } catch {
        throw new Error("Check the JSON in your extraction fields.");
      }
      if (
        !fields ||
        Array.isArray(fields) ||
        typeof fields !== "object" ||
        !Object.keys(fields).length
      )
        throw new Error("Provide at least one named extraction field.");
      return { fields };
    }
    default:
      return {};
  }
}

function buildApiMessages(m, current) {
  const messages = [];
  if (isChat(m)) {
    if (state.system) messages.push({ role: "system", content: state.system });
    for (const turn of state.messages) {
      if (turn.role === "system" || (turn.kind && turn.kind !== "text"))
        continue;
      const images =
        m.input.image && turn.role === "user"
          ? (turn.attachments || []).filter((a) => a.kind === "image")
          : [];
      if (turn.content || images.length)
        messages.push({ role: turn.role, content: turn.content, images });
    }
  }
  messages.push({ role: "user", content: current.content });
  return messages;
}

async function reply(payload, holder) {
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok)
    throw new Error(
      (await res.json().catch(() => ({}))).error || "HTTP " + res.status,
    );
  const type = res.headers.get("content-type") || "";
  if (type.startsWith("text/event-stream")) {
    const node = holder.querySelector(".msg-text");
    let usage;
    const feed = streamEvents((piece, event) => {
      if (event.error) throw new Error(event.error.message || event.error);
      usage = event.usage ?? usage;
      const follow =
        el.messages.scrollHeight -
          el.messages.clientHeight -
          el.messages.scrollTop <
        80;
      node.textContent += piece;
      if (follow) scrollEnd();
    });
    const reader = res.body.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      feed(value);
      if (done) break;
    }
    if (!node.textContent)
      throw new Error("The model returned an empty stream.");
    return {
      kind: "text",
      text: node.textContent,
      usage,
      neurons: usage?.neurons,
    };
  }
  if (/^(audio|image)\//.test(type)) {
    const kind = type.split("/")[0];
    return { kind, [kind]: await readFileAsDataUrl(await res.blob()) };
  }
  return res.json();
}

async function send() {
  if (locked() || el.send.disabled) return;
  const m = model();
  closeCompletions();
  state.busy = true;
  updateControls();
  let userNode, holder;
  try {
    const content = m.input.text ? el.input.value.trim() : "";
    const attachments = state.attachments
      .filter((a) => !a.disabled)
      .map(({ kind, name, dataUrl }) => ({ kind, name, dataUrl }));
    if (["vqa", "identify"].includes(m.family) && !attachments.length)
      throw new Error("Attach an image first.");
    if (m.family === "image" && !content)
      throw new Error("Describe the image you want.");
    const questions =
      m.family === "decision" ? buildQuestionsPayload() : undefined;
    const options = requestOptions(m);
    const user = {
      role: "user",
      content,
      modelId: m.id,
      attachments,
      questions,
      options,
    };
    const payload = {
      modelId: m.id,
      messages: buildApiMessages(m, user),
      attachments,
      options,
      stream: isChat(m),
    };
    if (questions) payload.decision = { state: content, questions };
    userNode = renderMessage(user);
    holder = renderMessage({
      role: "assistant",
      meta: [m.label + " · Working…"],
    });
    scrollEnd();
    if (m.id.endsWith("/flux") || m.family === "embed" || m.family === "vad") {
      payload.attachments = await Promise.all(
        attachments.map(async (a) =>
          a.kind === "audio"
            ? {
                ...a,
                dataUrl: await readFileAsDataUrl(
                  await normalizeAudio(a.dataUrl),
                ),
              }
            : a,
        ),
      );
    }
    const { text = "", ...data } = await reply(payload, holder);
    const meta = [m.label];
    if (data.neurons != null) meta.push("≈ " + fmt(data.neurons) + " neurons");
    if (data.usage?.total_tokens)
      meta.push(fmt(data.usage.total_tokens) + " tokens");
    const assistant = {
      ...data,
      role: "assistant",
      modelId: m.id,
      content: text,
      meta,
    };
    holder.remove();
    renderMessage(assistant);
    state.messages.push(user, assistant);
    if (m.input.text) el.input.value = "";
    state.attachments = state.attachments.filter((a) => a.disabled);
    resize();
    scrollEnd();
    await saveConversation();
    refreshUsage();
  } catch (error) {
    holder?.remove();
    userNode?.remove();
    showError(error.message || "Request failed. Your draft is still here.");
  } finally {
    state.busy = false;
    recomputeCompatibility();
    if (!matchMedia("(pointer: coarse)").matches) el.input.focus();
  }
}

function transcript() {
  return state.system
    ? [{ role: "system", content: state.system }, ...state.messages]
    : state.messages;
}
async function historyRequest(path = "", init) {
  const response = await fetch("/api/conversations" + path, init);
  if (response.status === 409)
    throw new Error(
      "This chat changed elsewhere. Export a copy before reopening it.",
    );
  if (!response.ok)
    throw new Error("History request failed (" + response.status + ").");
  return response.json();
}
async function saveConversation() {
  if (!state.messages.length) return;
  state.conversationId ||= crypto.randomUUID();
  try {
    const saved = await historyRequest("/" + state.conversationId, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: transcript(), etag: state.etag }),
    });
    state.etag = saved.etag;
    state.unsaved = false;
    await renderConvList();
  } catch (e) {
    state.unsaved = true;
    showError(
      e.message.includes("changed elsewhere")
        ? e.message
        : "Couldn’t save this chat to R2. Export a copy from the + menu before leaving.",
    );
  }
}
function resetInput() {
  el.input.value = "";
  state.attachments = [];
  closeCompletions();
  recomputeCompatibility();
  resize();
}
function drawer(open) {
  document.body.classList.toggle("drawer", open);
  $("history").setAttribute("aria-expanded", String(open));
  $("scrim").hidden = !open || !matchMedia("(max-width: 820px)").matches;
  document.querySelector("main").inert =
    open && matchMedia("(max-width: 820px)").matches;
  if (open) el.newChat.focus();
}
function changeThread(id, messages, etag = null) {
  state.etag = etag;
  drawer(false);
  state.conversationId = id;
  state.unsaved = false;
  state.system = messages.find((x) => x.role === "system")?.content || "";
  state.messages = messages.filter(
    (x) => x.role !== "system" && ["assistant", "user"].includes(x.role),
  );
  state.questions = [];
  $("docs").value = "";
  $("fields").value = $("fields").defaultValue;
  el.messages.replaceChildren();
  $("welcome").hidden = !!state.messages.length;
  resetInput();
  const last = state.messages.findLast((x) => x.role === "user");
  if (last?.questions)
    state.questions = Object.values(last.questions).map((q) => ({
      ...q,
      criteria: (Array.isArray(q.criteria)
        ? q.criteria
        : Object.keys(q.criteria || {})
      ).join(", "),
    }));
  renderQuestions();
  if (last?.options?.documents)
    $("docs").value = last.options.documents.join("\n");
  if (last?.options?.fields)
    $("fields").value = JSON.stringify(last.options.fields);
  selectModel(
    state.models.some((m) => m.id === last?.modelId)
      ? last.modelId
      : state.modelId,
  );
  if (last?.options?.target_lang) {
    $("source").value = last.options.source_lang;
    $("target").value = last.options.target_lang;
  }
  state.messages.forEach(renderMessage);
  scrollEnd();
  renderConvList();
}
function canLeave() {
  return (
    !locked() && (!state.unsaved || confirm("Leave this unsaved conversation?"))
  );
}
function newChat() {
  if (canLeave()) changeThread(null, []);
}
async function loadConversation(id) {
  if (!canLeave()) return;
  state.busy = true;
  updateControls();
  try {
    const data = await historyRequest("/" + id);
    changeThread(id, data.messages, data.etag);
  } catch (e) {
    drawer(false);
    showError(e.message);
  } finally {
    state.busy = false;
    updateControls();
  }
}
let listVersion = 0;
async function renderConvList() {
  const version = ++listVersion;
  try {
    const { conversations } = await historyRequest();
    if (version !== listVersion) return;
    el.convList.replaceChildren();
    if (!conversations.length) el.convList.textContent = "No saved chats yet";
    for (const c of conversations) {
      const row = document.createElement("div");
      row.className = "conv" + (c.id === state.conversationId ? " active" : "");
      const open = document.createElement("button");
      open.className = "conv-title";
      open.textContent = open.title = c.title;
      open.onclick = () => loadConversation(c.id);
      const del = document.createElement("button");
      del.className = "conv-del";
      del.textContent = "×";
      del.setAttribute("aria-label", "Delete " + c.title);
      del.onclick = async () => {
        if (locked() || !confirm("Delete “" + c.title + "” from history?"))
          return;
        state.busy = true;
        updateControls();
        try {
          await historyRequest("/" + c.id, { method: "DELETE" });
          if (c.id === state.conversationId) changeThread(null, []);
          else await renderConvList();
        } catch (e) {
          drawer(false);
          showError(e.message);
        } finally {
          state.busy = false;
          updateControls();
        }
      };
      row.append(open, del);
      el.convList.append(row);
    }
    updateControls();
  } catch {
    if (version === listVersion)
      el.convList.textContent = "History unavailable. Check the R2 binding.";
  }
}
function exportConversation() {
  if (!state.messages.length)
    return showError("Send a message before exporting.");
  const blob = new Blob(
    [
      transcript()
        .map((m) => JSON.stringify(m))
        .join("\n") + "\n",
    ],
    { type: "application/x-ndjson" },
  );
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "polyglot-" + state.conversationId + ".jsonl";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function setSystem() {
  const value = prompt(
    "System prompt for chat models in this conversation",
    state.system,
  );
  if (value === null) return;
  state.system = value.trim();
  state.busy = true;
  recomputeCompatibility();
  await saveConversation();
  state.busy = false;
  updateControls();
}
async function showUsage() {
  await refreshUsage();
  const u = state.usage;
  if (!u) return showError("Usage is unavailable.");
  alert(
    [
      "Estimated app usage today · " + u.calls + " calls",
      fmt(u.neurons) + " / " + fmt(u.limit) + " neurons",
      "Models without known rates may count as zero.",
      "",
      ...Object.entries(u.byModel)
        .sort((a, b) => b[1] - a[1])
        .map(([id, n]) => id + " · " + fmt(n)),
    ].join("\n"),
  );
}
function showHelp() {
  alert(
    "Enter sends. Shift+Enter adds a line. Type @ to switch models. Inactive attachments stay in the composer.\n\n" +
      COMMANDS.map((x) => x.cmd + "  " + x.title).join("\n"),
  );
}
async function mic() {
  if (state.recorder) {
    state.recorder.stop();
    return;
  }
  let stream;
  state.recording = true;
  updateControls();
  const finish = () => {
    stream?.getTracks().forEach((t) => t.stop());
    state.recording = false;
    state.recorder = null;
    el.mic.classList.remove("recording");
    el.mic.title = "Record audio";
    el.mic.setAttribute("aria-label", el.mic.title);
    el.mic.textContent = "●";
    updateControls();
  };
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const recorder = new MediaRecorder(stream);
    const chunks = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    recorder.onstop = () => {
      finish();
      const type = recorder.mimeType.split(";")[0] || "audio/webm";
      addFiles(
        [new File(chunks, "recording." + type.split("/")[1], { type })],
        "audio",
      );
    };
    recorder.onerror = () => {
      finish();
      showError("Recording failed.");
    };
    recorder.start();
    state.recorder = recorder;
    el.mic.classList.add("recording");
    el.mic.textContent = "■";
    el.mic.title = "Stop recording";
    el.mic.setAttribute("aria-label", el.mic.title);
    updateControls();
  } catch {
    finish();
    showError(
      "Microphone unavailable. Check permission or attach an audio file.",
    );
  }
}

function menu(open) {
  el.plusMenu.hidden = !open;
  el.plus.setAttribute("aria-expanded", String(open));
}
// Safari can pan the visual viewport while focusing a field. Never cache a
// pixel height for ordinary browsing or rotation: CSS owns that layout.
function trackKeyboard() {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const shell = document.querySelector(".shell");
  let frame;
  function fit() {
    frame = 0;
    const editing = document.activeElement?.matches("textarea, input:not([type=file])");
    // Leave pinch zoom to the browser. Safari page zoom can have scale != 1.
    const fullWidth = Math.abs(viewport.width - document.documentElement.clientWidth) < 2;
    if (editing && fullWidth && viewport.height > 0) {
      shell.style.setProperty("--keyboard-height", viewport.height + "px");
      shell.style.setProperty("--viewport-top", Math.max(0, viewport.offsetTop) + "px");
    } else {
      shell.style.removeProperty("--keyboard-height");
      shell.style.removeProperty("--viewport-top");
    }
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(fit);
  }
  viewport.addEventListener("resize", schedule);
  viewport.addEventListener("scroll", schedule);
  window.addEventListener("resize", schedule);
  window.addEventListener("pageshow", schedule);
  document.addEventListener("focusin", schedule);
  document.addEventListener("focusout", schedule);
  window.addEventListener("orientationchange", () => {
    schedule();
    // iOS sometimes publishes its final dimensions after rotation finishes.
    setTimeout(schedule, 400);
  });
}
function wire() {
  trackKeyboard();
  el.newChat.onclick = newChat;
  $("history").onclick = () => drawer(true);
  $("scrim").onclick = $("close").onclick = () => drawer(false);
  matchMedia("(max-width: 820px)").onchange = () => drawer(false);
  $("system").onclick = setSystem;
  el.mic.onclick = mic;
  el.modelSelect.onchange = () => selectModel(el.modelSelect.value);
  el.send.onclick = send;
  el.addQuestion.onclick = () => addQuestion("choice");
  $("target").oninput = (e) =>
    (state[model().id.includes("indictrans") ? "indic" : "target"] =
      e.target.value);
  $("source").oninput = (e) => (state.source = e.target.value);
  for (const k of kinds) {
    const picker = $("file-" + k);
    picker.onchange = () => {
      addFiles([...picker.files], k);
      picker.value = "";
    };
  }
  el.plus.onclick = () => {
    closeCompletions();
    menu(el.plusMenu.hidden);
  };
  el.plusMenu.onclick = (e) => {
    const act = e.target.closest("button")?.dataset.act;
    if (!act) return;
    menu(false);
    if (kinds.includes(act)) $("file-" + act).click();
    else if (act === "reset") resetInput();
    else if (act === "history") {
      renderConvList();
      drawer(true);
    } else COMMANDS.find((x) => x.cmd === "/" + act)?.run();
  };
  document.addEventListener("click", (e) => {
    if (!el.plusMenu.contains(e.target) && e.target !== el.plus) menu(false);
    if (!el.completions.contains(e.target) && e.target !== el.input)
      closeCompletions();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeCompletions();
      menu(false);
      drawer(false);
    }
  });
  el.input.oninput = () => {
    resize();
    const t = detectTrigger();
    if (t) openCompletions(t);
    else closeCompletions();
  };
  el.input.onkeydown = (e) => {
    if (e.isComposing || e.shiftKey) return;
    const c = state.comp;
    if (c.open && ["ArrowUp", "ArrowDown"].includes(e.key)) {
      e.preventDefault();
      c.sel =
        (c.sel + (e.key === "ArrowUp" ? -1 : 1) + c.items.length) %
        c.items.length;
      renderCompletions();
    } else if (c.open && ["Enter", "Tab"].includes(e.key)) {
      e.preventDefault();
      acceptCompletion(c.sel);
      resize();
    } else if (e.key === "Enter") {
      e.preventDefault();
      send();
    }
  };
}
async function init() {
  try {
    const res = await fetch("/api/models");
    const data = await res.json();
    if (!data.models?.length)
      throw new Error(data.error || "No models available.");
    state.models = data.models;
    state.families = data.families;
    let saved;
    try {
      saved = localStorage.getItem("polyglot.model");
    } catch {}
    wire();
    renderModelSelect();
    selectModel(
      state.models.some((m) => m.id === saved) ? saved : state.models[0].id,
    );
    if (data.source === "fallback")
      $("model-select").title =
        "Using bundled catalog. Account discovery unavailable.";
    refreshUsage();
    renderConvList();
  } catch (e) {
    showError("Couldn’t load models. " + e.message);
  }
}
init();
