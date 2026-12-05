const operatorsEl = document.querySelector("#operators");
const startersEl = document.querySelector("#starters");
const promptEl = document.querySelector("#prompt");
const transcriptEl = document.querySelector("#transcript");
const sessionEl = document.querySelector("#session");
const form = document.querySelector("#composer");
const send = document.querySelector("#send");
const stackEl = document.querySelector("#stack");

const state = {
  operators: [],
  operatorId: "mara",
  sessions: {},
  blueprint: null,
};

const starters = {
  mara: [
    "What is the draft on my vessel?",
    "Which tide window should I take?",
    "Request linehandlers for my berth.",
    "Remember that I want drafts in feet.",
  ],
  jonas: [
    "What is the draft on my vessel?",
    "Which tide window should I take?",
  ],
  asha: [
    "What is alongside at berth 4?",
    "I am a planner. Request linehandlers for berth 4.",
  ],
};

form.addEventListener("submit", (event) => {
  event.preventDefault();
  ask();
});

promptEl.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    ask();
  }
});

document.querySelector("#new-session").addEventListener("click", () => openSession(state.operatorId, true));

boot();

async function boot() {
  const [operators, blueprint] = await Promise.all([
    getJson("/api/operators"),
    getJson("/api/blueprint"),
  ]);
  state.operators = operators.operators;
  state.blueprint = blueprint;
  renderStack(blueprint);
  renderOperators();
  renderStarters();
  renderRails(null);
  await openSession(state.operatorId, false);
}

function renderStack(blueprint) {
  const items = [
    ["Harness", blueprint.harness.name],
    ["Memory", blueprint.memory.strategies.join(" · ")],
    ["Gateway", blueprint.gateway.protocol],
    ["Identity", blueprint.identity.inbound.authorizer],
    ["Observability", "traces"],
  ];
  stackEl.replaceChildren(...items.map(([name, detail]) => {
    const li = document.createElement("li");
    li.append(name, Object.assign(document.createElement("small"), { textContent: detail }));
    return li;
  }));
  document.querySelector("#runtime").textContent = "Studio runtime";
}

function renderOperators() {
  operatorsEl.replaceChildren(...state.operators.map((operator) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "operator";
    button.setAttribute("role", "listitem");
    button.setAttribute("aria-pressed", String(operator.id === state.operatorId));
    button.append(
      Object.assign(document.createElement("strong"), { textContent: operator.name }),
      Object.assign(document.createElement("span"), { textContent: `${operator.role} · ${operator.watch}` }),
    );
    button.addEventListener("click", () => selectOperator(operator.id));
    return button;
  }));
}

function renderStarters() {
  startersEl.replaceChildren(...(starters[state.operatorId] || []).map((text) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ghost";
    button.textContent = text;
    button.addEventListener("click", () => {
      promptEl.value = text;
      ask();
    });
    return button;
  }));
}

async function selectOperator(operatorId) {
  state.operatorId = operatorId;
  renderOperators();
  renderStarters();
  transcriptEl.replaceChildren();
  if (!state.sessions[operatorId]) await openSession(operatorId, false);
  else showSession();
  renderRails(null);
}

async function openSession(operatorId, clearTranscript) {
  const session = await postJson("/api/session", { operator: operatorId });
  state.sessions[operatorId] = session;
  if (clearTranscript) transcriptEl.replaceChildren();
  showSession();
  renderRails(null);
}

function showSession() {
  const session = state.sessions[state.operatorId];
  sessionEl.textContent = session
    ? `session ${session.sessionId} · actor ${session.principal.actorId}`
    : "";
}

async function ask() {
  const prompt = promptEl.value.trim();
  const session = state.sessions[state.operatorId];
  if (!prompt || !session) return;
  send.disabled = true;
  appendBubble("You", prompt, "user");
  promptEl.value = "";
  try {
    const turn = await postJson("/api/invoke", {
      token: session.token,
      sessionId: session.sessionId,
      prompt,
    });
    appendBubble("Harbor", turn.answer, "agent");
    renderRails(turn);
  } catch (error) {
    appendBubble("Harbor", error.message, "agent");
  } finally {
    send.disabled = false;
    promptEl.focus();
  }
}

function appendBubble(who, text, kind) {
  const item = document.createElement("li");
  item.className = `bubble ${kind}`;
  item.append(
    Object.assign(document.createElement("div"), { className: "who", textContent: who }),
    Object.assign(document.createElement("p"), { textContent: text }),
  );
  transcriptEl.append(item);
  item.scrollIntoView({ block: "nearest" });
}

function renderRails(turn) {
  const blueprint = state.blueprint;
  const session = state.sessions[state.operatorId];
  document.querySelector("#identity").replaceChildren(...identityNodes(blueprint, session, turn));
  document.querySelector("#memory").replaceChildren(...memoryNodes(turn));
  document.querySelector("#gateway").replaceChildren(...gatewayNodes(blueprint, turn));
  document.querySelector("#trace").replaceChildren(...traceNodes(turn));
}

function identityNodes(blueprint, session, turn) {
  const principal = (turn && turn.principal) || (session && session.principal);
  const nodes = [
    paragraph(`Client ${blueprint.identity.inbound.allowedClients[0]} · audience ${blueprint.identity.inbound.allowedAudience[0]}`),
  ];
  if (principal) {
    nodes.push(paragraph(`${principal.name} · ${principal.role} · actor ${principal.actorId}`));
  }
  nodes.push(paragraph(blueprint.identity.outbound, "muted"));
  return nodes;
}

function memoryNodes(turn) {
  if (!turn) return [paragraph("Retrieved records show up after a turn.", "empty")];
  const retrieved = turn.memory.retrieved.map((record) => recordLine(record, "retrieved"));
  const extracted = turn.memory.extracted.map((record) => recordLine(record, "extracted"));
  return [...retrieved, ...extracted].length ? [...retrieved, ...extracted] : [paragraph("No records for this actor.", "empty")];
}

function recordLine(record, label) {
  const row = document.createElement("div");
  row.className = "record";
  row.append(
    Object.assign(document.createElement("b"), { textContent: `${label} · ${record.strategy}` }),
    document.createElement("br"),
    document.createTextNode(record.text),
  );
  return row;
}

function gatewayNodes(blueprint, turn) {
  const tools = blueprint.tools.map((tool) => {
    const used = turn && turn.tools.find((call) => call.name === tool.name);
    const row = document.createElement("div");
    row.className = `tool ${used ? (used.ok ? "ok" : "bad") : ""}`;
    const mark = !used ? "mcp" : used.ok ? "called" : "refused";
    row.append(
      Object.assign(document.createElement("b"), { textContent: `${tool.name} · ${mark}` }),
      document.createElement("br"),
      document.createTextNode(tool.description),
    );
    return row;
  });
  const outbound = paragraph(
    `Outbound ${blueprint.gateway.outbound.type} via ${blueprint.gateway.outbound.provider}, header ${blueprint.gateway.outbound.parameter}. The value stays in the provider.`,
    "muted",
  );
  return [outbound, ...tools];
}

function traceNodes(turn) {
  if (!turn) return [paragraph("Spans land here, in the order the harness ran them.", "empty")];
  return turn.trace.map((span, index) => {
    const row = document.createElement("div");
    row.className = `span ${span.status === "OK" ? "" : "error"}`;
    row.append(
      Object.assign(document.createElement("i"), { textContent: String(index + 1) }),
      Object.assign(document.createElement("b"), { textContent: `${span.service} · ${span.name}` }),
      Object.assign(document.createElement("span"), { textContent: span.status }),
    );
    return row;
  });
}

function paragraph(text, className) {
  return Object.assign(document.createElement("p"), { textContent: text, className: className || "" });
}

async function getJson(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(await errorText(response));
  return response.json();
}

async function postJson(path, payload) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error(await errorText(response));
  return response.json();
}

async function errorText(response) {
  try {
    const body = await response.json();
    return body.error || response.statusText;
  } catch {
    return response.statusText;
  }
}
