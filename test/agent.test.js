import assert from "node:assert/strict";
import { test } from "node:test";
import { streamAgentResponse } from "../src/agent.js";

function geminiResponse(parts) {
  const body = `data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts } }] })}\n\n`;
  return new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });
}

async function runAgent({ message, toolHandler }) {
  const originalFetch = globalThis.fetch;
  const replies = [
    geminiResponse([{
      functionCall: {
        name: "place_order",
        args: { confirmation_id: "confirmation-1" },
      },
    }]),
    geminiResponse([{ text: "I need your confirmation before placing that order." }]),
  ];
  const events = [];
  globalThis.fetch = async () => replies.shift();
  try {
    await streamAgentResponse({
      response: { write: (event) => events.push(event) },
      user: { id: "user-1", diet: "veg", allergens: [], city: "Bengaluru" },
      message,
      history: [],
      toolHandlers: {
        place_order: toolHandler,
        view_cart: async () => ({ items: [], total: 0 }),
      },
      pendingConfirmations: new Map([[
        "user-1",
        { confirmationId: "confirmation-1", createdAt: Date.now() },
      ]]),
      apiKey: "test-key",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
  return events.join("");
}

test("agent blocks place_order unless the current user message explicitly confirms", async () => {
  let placed = false;
  const events = await runAgent({
    message: "Put it in my cart, please",
    toolHandler: async () => {
      placed = true;
      return { id: "order-1", status: "PLACED" };
    },
  });

  assert.equal(placed, false);
  assert.match(events, /explicitly confirm/);
});

test("agent can place the latest preview only after an affirmative message", async () => {
  let placed = false;
  const events = await runAgent({
    message: "Yes, place this order.",
    toolHandler: async (_user, args) => {
      placed = args.confirmation_id === "confirmation-1";
      return { id: "order-1", status: "PLACED" };
    },
  });

  assert.equal(placed, true);
  assert.match(events, /Order order-1 is PLACED/);
});
