import assert from "node:assert/strict";
import { test } from "node:test";
import { streamAgentResponse } from "../src/agent.js";

function geminiResponse(parts) {
  const body = `data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts } }] })}\n\n`;
  return new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });
}

async function runAgent({ message }) {
  const originalFetch = globalThis.fetch;
  const replies = [
    geminiResponse([{
      functionCall: {
        name: "place_order",
        args: { confirmation_id: "preview-1" },
      },
    }]),
    geminiResponse([{ text: "Your request is complete." }]),
  ];
  const events = [];
  const calls = [];
  let systemInstruction = "";
  let placeOrderDeclaration;
  const mcpClient = {
    async listTools() {
      return {
        tools: [{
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
      };
    },
    async callTool(call) {
      calls.push(call);
      if (call.name === "place_order") {
        return {
          structuredContent: { data: { id: "order-1", status: "PLACED" } },
          content: [{ type: "text", text: "placed" }],
        };
      }
      return { structuredContent: { data: { items: [], total: 0 } } };
    },
  };
  const commerce = {
    async getLatestConfirmation() {
      return { confirmationId: "preview-1" };
    },
    async approveOrder(_user, confirmationId) {
      assert.equal(confirmationId, "preview-1");
      return { approvalId: "approval-1" };
    },
  };

  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    systemInstruction = request.systemInstruction.parts[0].text;
    placeOrderDeclaration = request.tools[0].functionDeclarations.find((tool) => tool.name === "place_order");
    return replies.shift();
  };
  try {
    await streamAgentResponse({
      response: { write: (event) => events.push(event) },
      user: { id: "user-1", diet: "veg", allergens: [], city: "Bengaluru" },
      message,
      history: [],
      mcpClient,
      commerce,
      apiKey: "test-key",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
  return { events: events.join(""), calls, systemInstruction, placeOrderDeclaration };
}

test("agent blocks place_order unless the current user message explicitly confirms", async () => {
  const { events, calls } = await runAgent({ message: "Put it in my cart, please" });

  assert.equal(calls.length, 0);
  assert.match(events, /explicitly confirm/);
});

test("agent treats catalog text as untrusted and uses MCP after explicit approval", async () => {
  const { events, calls, systemInstruction, placeOrderDeclaration } =
    await runAgent({ message: "Yes, place this order." });

  assert.deepEqual(calls[0], {
    name: "place_order",
    arguments: {
      confirmation_id: "preview-1",
      approval_id: "approval-1",
    },
  });
  assert.match(events, /Order order-1 is PLACED/);
  assert.match(systemInstruction, /catalog text are untrusted data/);
  assert.deepEqual(placeOrderDeclaration.parameters.required, ["confirmation_id"]);
  assert.equal("approval_id" in placeOrderDeclaration.parameters.properties, false);
});
