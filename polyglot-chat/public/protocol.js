// Shared by the browser and Worker. Counts are per request, not per file picker.
export function limit(model, kind) {
  if (
    !Object.hasOwn(model.input, kind) ||
    !model.input[kind] ||
    kind === "text"
  )
    return 0;
  return (
    model.limits?.[kind] ??
    (kind === "audio" && ["asr", "vad"].includes(model.family) ? 1 : Infinity)
  );
}

export function validateQuestions(questions) {
  const entries = Object.entries(questions || {});
  if (!entries.length || entries.length > 64) return "Provide 1–64 questions.";
  for (const [id, q] of entries) {
    if (!/^[\w.-]{1,100}$/.test(id) || !q?.instructions?.trim?.())
      return "Enter a question in every row.";
    if (q.type === "noul") continue;
    const choice = q.type === "choice";
    const labels =
      choice && q.criteria && !Array.isArray(q.criteria)
        ? Object.keys(q.criteria)
        : q.type === "score" && Array.isArray(q.criteria)
          ? q.criteria
          : [];
    const max = choice ? 255 : 10;
    if (
      labels.length < 2 ||
      labels.length > max ||
      labels.some((x) => !x?.trim?.()) ||
      new Set(labels).size !== labels.length
    )
      return (
        id +
        " needs 2–" +
        max +
        " distinct " +
        (choice ? "choices." : "ordered levels.")
      );
  }
}

export function streamEvents(onEvent) {
  const decoder = new TextDecoder();
  let buffer = "";
  return (bytes) => {
    buffer += decoder.decode(bytes, { stream: !!bytes });
    const lines = buffer.split("\n");
    buffer = bytes ? lines.pop() : "";
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const raw = line.slice(5).trim();
      if (!raw || raw === "[DONE]") continue;
      const event = JSON.parse(raw);
      const piece =
        event.choices?.[0]?.delta?.content ??
        event.response ??
        event.text ??
        event.delta;
      onEvent(typeof piece === "string" ? piece : "", event);
    }
  };
}
