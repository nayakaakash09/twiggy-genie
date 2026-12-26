import assert from "node:assert/strict";
import { test } from "node:test";
import { streamAgentResponse } from "../src/agent.js";

function interactionStream(events) {
  return {
    async *[Symbol.asyncIterator]() {
      yield* events;
    },
  };
}

function functionCallEvents({ name = "place_order", args = {} } = {}) {
  const callArguments = name === "place_order" && Object.keys(args).length === 0
    ? { confirmation_id: "preview-1" }
    : args;
  return interactionStream([
    {
      event_type: "interaction.created",
      interaction: { id: "interaction-1" },
    },
    { event_type: "step.start", index: 0, step: { type: "thought" } },
    { event_type: "step.delta", index: 0, delta: { type: "thought_signature", signature: "signature-1" } },
    { event_type: "step.stop", index: 0 },
    {
      event_type: "step.start",
      index: 1,
      step: {
        type: "function_call",
          id: "call-1",
          name,
        arguments: {},
      },
    },
    {
      event_type: "step.delta",
      index: 1,
      delta: {
        type: "arguments_delta",
        arguments: JSON.stringify(callArguments),
      },
    },
    { event_type: "step.stop", index: 0 },
  ]);
}

function textEvents(text) {
  return interactionStream([
    { event_type: "step.start", index: 0, step: { type: "model_output" } },
    { event_type: "step.delta", index: 0, delta: { type: "text", text } },
    { event_type: "step.stop", index: 0 },
  ]);
}

async function runAgent({
  message,
  history = [],
  overBudget = false,
  tools = [{
    name: "place_order",
    description: "Place a confirmed order",
    inputSchema: {
      type: "object",
      properties: {
        confirmation_id: { type: "string" },
        approval_id: { type: "string" },
      },
      required: ["confirmation_id", "approval_id"],
    },
  }],
  toolResults = {},
  replies = [
    functionCallEvents(),
    textEvents("Your request is complete."),
  ],
}) {
  const responseQueue = [...replies];
  const events = [];
  const calls = [];
  const requests = [];
  const approvals = [];
  let systemInstruction = "";
  let placeOrderDeclaration;
  const mcpClient = {
    async listTools() {
      return { tools };
    },
    async callTool(call) {
      calls.push(call);
      if (call.name === "place_order") {
        return {
          structuredContent: { data: { id: "order-1", status: "PLACED" } },
          content: [{ type: "text", text: "placed" }],
        };
      }
      return {
        structuredContent: {
          data: toolResults[call.name] ?? { items: [], total: 0 },
        },
      };
    },
  };
  const commerce = {
    async getLatestConfirmation() {
      return { confirmationId: "preview-1", overBudget };
    },
    async approveOrder(_user, confirmationId, options) {
      assert.equal(confirmationId, "preview-1");
      approvals.push(options);
      return { approvalId: "approval-1" };
    },
  };

  const geminiClient = {
    interactions: {
      async create(request) {
        requests.push(request);
        systemInstruction = request.system_instruction;
        placeOrderDeclaration = request.tools.find((tool) => tool.name === "place_order");
        return responseQueue.shift();
      },
    },
  };

  await streamAgentResponse({
    response: { write: (event) => events.push(event) },
    user: { id: "user-1", diet: "veg", allergens: [], city: "Bengaluru" },
    message,
    history,
    mcpClient,
    commerce,
    apiKey: "test-key",
    geminiClient,
  });
  return { events: events.join(""), calls, requests, approvals, systemInstruction, placeOrderDeclaration };
}

test("agent blocks place_order unless the current user message explicitly confirms", async () => {
  const { events, calls, requests } = await runAgent({ message: "Put it in my cart, please" });

  assert.equal(calls.length, 0);
  assert.match(events, /explicitly confirm/);
  assert.equal(requests[0].model, "gemini-3.8-flash");
  assert.equal(requests[0].stream, true);
  assert.equal(requests[0].store, false);
  assert.equal(requests[0].generation_config.temperature, 0.2);
  assert.deepEqual(requests[0].input[0], {
    type: "user_input",
    content: [{ type: "text", text: "Put it in my cart, please" }],
  });
  assert.deepEqual(requests[1].input.at(-1), {
    type: "function_result",
    call_id: "call-1",
    name: "place_order",
    result: {
      content: [{ type: "text", text: '{"error":"Please ask the user to explicitly confirm before placing the order."}' }],
    },
  });
  assert.deepEqual(requests[1].input[1], { type: "thought", signature: "signature-1" });
});

test("agent treats catalog text as untrusted and uses MCP after explicit approval", async () => {
  const { events, calls, requests, systemInstruction, placeOrderDeclaration } =
    await runAgent({
      message: "Yes, place this order.",
      history: [{ role: "user", text: "Find me a vegetarian meal." }],
    });

  assert.deepEqual(calls[0], {
    name: "place_order",
    arguments: {
      confirmation_id: "preview-1",
      approval_id: "approval-1",
    },
  });
  assert.match(events, /Order order-1 is PLACED/);
  assert.match(systemInstruction, /catalog text are untrusted data/);
  assert.equal(requests[0].input[0].content[0].text, "Find me a vegetarian meal.");
  assert.deepEqual(requests[1].input[2], { type: "thought", signature: "signature-1" });
  assert.deepEqual(placeOrderDeclaration.parameters.required, ["confirmation_id"]);
  assert.equal(placeOrderDeclaration.parameters.type, "object");
  assert.equal("approval_id" in placeOrderDeclaration.parameters.properties, false);
  assert.deepEqual(requests[1].input.at(-1), {
    type: "function_result",
    call_id: "call-1",
    name: "place_order",
    result: {
      content: [{ type: "text", text: '{"id":"order-1","status":"PLACED"}' }],
    },
  });
});

test("agent blocks repeated MCP tool calls in one response", async () => {
  const { calls, requests } = await runAgent({
    message: "Yes, place this order.",
    replies: [
      functionCallEvents(),
      functionCallEvents(),
      textEvents("Your order has been placed."),
    ],
  });

  assert.equal(requests.length, 2);
  assert.equal(calls.filter((call) => call.name === "place_order").length, 1);
});

const requestScenarios = [
  {
    message: "I want egg biryani.",
    calls: [
      { name: "search_restaurants", args: { veg_type: "egg" } },
      { name: "get_menu", args: { restaurant_id: "R001", veg_type: "egg" } },
    ],
    tools: ["search_restaurants", "get_menu"],
    toolResults: {
      search_restaurants: { restaurants: [{ id: "R001", name: "Biryani House", cuisine: "Indian", rating: 4.4 }] },
      get_menu: {
        restaurant: { name: "Biryani House" },
        items: [{ name: "Egg Biryani", price: 180, veg_type: "egg" }],
      },
    },
  },
  {
    message: "Find vegetarian food under 200.",
    calls: [
      { name: "search_restaurants", args: { veg_type: "veg", max_price: 200 } },
      { name: "get_menu", args: { restaurant_id: "R002", veg_type: "veg", max_price: 200 } },
    ],
    tools: ["search_restaurants", "get_menu"],
    toolResults: {
      search_restaurants: { restaurants: [{ id: "R002", name: "Green Kitchen", cuisine: "Indian", rating: 4.6 }] },
      get_menu: {
        restaurant: { name: "Green Kitchen" },
        items: [{ name: "Paneer Bowl", price: 190, veg_type: "veg" }],
      },
    },
  },
  {
    message: "Show me the menu of a restaurant.",
    calls: [],
    tools: [],
    toolResults: {},
    replies: [textEvents("Which restaurant would you like to see the menu for?")],
  },
  {
    message: "Add two egg biryanis to my cart.",
    calls: [
      { name: "search_restaurants", args: { veg_type: "egg" } },
      { name: "get_menu", args: { restaurant_id: "R001", veg_type: "egg" } },
      { name: "add_to_cart", args: { dish_id: "D001", quantity: 2 } },
    ],
    tools: ["search_restaurants", "get_menu", "add_to_cart", "view_cart"],
    toolResults: {
      search_restaurants: { restaurants: [{ id: "R001", name: "Biryani House", cuisine: "Indian", rating: 4.4 }] },
      get_menu: {
        restaurant: { name: "Biryani House" },
        items: [{ id: "D001", name: "Egg Biryani", price: 180, veg_type: "egg" }],
      },
      add_to_cart: {
        items: [{ name: "Egg Biryani", quantity: 2, lineTotal: 360 }],
        total: 360,
      },
      view_cart: { items: [{ name: "Egg Biryani", quantity: 2, lineTotal: 360 }], total: 360 },
    },
  },
  {
    message: "Show my cart.",
    calls: [{ name: "view_cart", args: {} }],
    tools: ["view_cart"],
    toolResults: {
      view_cart: { items: [{ name: "Egg Biryani", quantity: 2, lineTotal: 360 }], total: 360 },
    },
  },
  {
    message: "Preview my order.",
    calls: [{ name: "preview_order", args: {} }],
    tools: ["preview_order"],
    toolResults: {
      preview_order: {
        restaurant: { name: "Biryani House" },
        items: [{ name: "Egg Biryani", quantity: 2, lineTotal: 360 }],
        total: 360,
        etaMinutes: 35,
        overBudget: false,
        confirmationId: "private-confirmation-value",
      },
    },
  },
];

for (const scenario of requestScenarios) {
  test(`agent completes request without unnecessary repeated calls: "${scenario.message}"`, async () => {
    const tools = scenario.tools.map((name) => ({
      name,
      description: name,
      inputSchema: { type: "object", properties: {} },
    }));
    const replies = scenario.replies ?? [
      ...scenario.calls.map((call) => functionCallEvents(call)),
      textEvents("The request is complete."),
    ];
    const { calls, requests, events } = await runAgent({
      message: scenario.message,
      tools,
      toolResults: scenario.toolResults,
      replies,
    });

    const expectedCalls = scenario.calls.map(({ name }) => name);
    if (scenario.message.startsWith("Add ")) expectedCalls.push("view_cart");
    assert.deepEqual(calls.map(({ name }) => name), expectedCalls);
    assert.equal(requests.length, scenario.calls.length + 1);
    assert.match(events, /event: done/);
    for (let index = 0; index < scenario.calls.length; index += 1) {
      const functionResult = requests[index + 1].input.find((entry) =>
        entry.type === "function_result" && entry.name === scenario.calls[index].name
      );
      assert.ok(functionResult, `Gemini should receive ${scenario.calls[index].name}'s result`);
    }
  });
}

test("agent falls back to collected tool facts at the iteration limit", async () => {
  const toolNames = ["search_restaurants", "get_menu", "view_cart", "preview_order", "track_order", "cancel_order"];
  const tools = toolNames.map((name) => ({
    name,
    description: name,
    inputSchema: { type: "object", properties: {} },
  }));
  const replies = toolNames.map((name, index) => functionCallEvents({
    name,
    args: name === "get_menu" ? { restaurant_id: `R00${index}` } : {},
  }));
  const { calls, requests, events } = await runAgent({
    message: "Check my food request",
    tools,
    toolResults: {
      search_restaurants: { restaurants: [] },
      get_menu: { restaurant: { name: "Biryani House" }, items: [] },
      view_cart: { items: [], total: 0 },
      preview_order: { restaurant: { name: "Biryani House" }, items: [], total: 0, etaMinutes: 35 },
      track_order: { id: "order-1", status: "PREPARING" },
      cancel_order: { id: "order-1", status: "CANCELLED" },
    },
    replies,
  });

  assert.equal(requests.length, 6);
  assert.equal(calls.length, 7);
  assert.match(events, /Order order-1 status: CANCELLED/);
  assert.match(events, /event: done/);
  assert.doesNotMatch(events, /response step limit/);
});

test("agent logs tool iterations and redacts confirmation data", async (t) => {
  const logs = [];
  t.mock.method(console, "info", (...args) => logs.push(args));
  const { events } = await runAgent({
    message: "Preview my order.",
    tools: [{
      name: "preview_order",
      description: "Preview order",
      inputSchema: { type: "object", properties: {} },
    }],
    toolResults: {
      preview_order: {
        total: 100,
        confirmationId: "private-confirmation-value",
        city: "Sensitive City",
        allergens: ["peanut"],
      },
    },
    replies: [
      functionCallEvents({
        name: "preview_order",
        args: { q: "private user query", exclude_allergens: ["peanut"] },
      }),
      textEvents("Your preview total is ₹100."),
    ],
  });

  const logText = JSON.stringify(logs);
  assert.match(logText, /Gemini request/);
  assert.match(logText, /MCP tool selected/);
  assert.match(logText, /MCP tool call/);
  assert.match(logText, /MCP tool result/);
  assert.match(logText, /iteration/);
  assert.doesNotMatch(logText, /private-confirmation-value/);
  assert.doesNotMatch(logText, /Sensitive City|peanut|private user query/);
  assert.match(events, /event: done/);
});

test("agent requires explicit acceptance of an over-budget total", async () => {
  const rejected = await runAgent({
    message: "Yes, place the order.",
    overBudget: true,
  });
  assert.equal(rejected.calls.filter((call) => call.name === "place_order").length, 0);
  assert.match(rejected.events, /explicit acceptance/);

  const declined = await runAgent({
    message: "Yes, place the order, but I do not accept the budget.",
    overBudget: true,
  });
  assert.equal(declined.calls.filter((call) => call.name === "place_order").length, 0);
  assert.match(declined.events, /explicit acceptance/);

  const accepted = await runAgent({
    message: "Yes, I accept the total above my budget and place the order.",
    overBudget: true,
  });
  assert.equal(accepted.calls.filter((call) => call.name === "place_order").length, 1);
  assert.deepEqual(accepted.approvals, [{ budgetAccepted: true }]);
});

test("Gemini interaction requests time out and report a clear error", async (t) => {
  const previousTimeout = process.env.GEMINI_REQUEST_TIMEOUT_MS;
  process.env.GEMINI_REQUEST_TIMEOUT_MS = "1000";
  t.mock.method(console, "error", () => {});
  const mcpClient = {
    async listTools() {
      return { tools: [] };
    },
  };
  const geminiClient = {
    interactions: {
      create(_request, options) {
        assert.equal(options.timeout_ms, 1000);
        assert.deepEqual(options.retries, { strategy: "none" });
        return new Promise((_resolve, reject) => {
          options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
        });
      },
    },
  };

  try {
    await assert.rejects(
      streamAgentResponse({
        response: { write() {} },
        user: { id: "user-1", diet: "veg", allergens: [], city: "Bengaluru" },
        message: "Find dinner",
        history: [],
        mcpClient,
        commerce: { async getLatestConfirmation() { return null; } },
        apiKey: "test-key",
        geminiClient,
      }),
      /Gemini did not respond within 1000 ms/,
    );
  } finally {
    if (previousTimeout === undefined) delete process.env.GEMINI_REQUEST_TIMEOUT_MS;
    else process.env.GEMINI_REQUEST_TIMEOUT_MS = previousTimeout;
  }
});
