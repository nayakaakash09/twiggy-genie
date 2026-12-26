import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { connectAgentMcpClient } from "../src/agent.js";
import { createApp } from "../src/app.js";
import { createTestApp } from "../test-support/mongodb.js";

let server;
let baseUrl;
let closeFixture;
let appInstance;

before(async () => {
  const { app, close } = await createTestApp();
  appInstance = app;
  closeFixture = close;
  server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
  await closeFixture();
});

async function createEvalToken(profile) {
  const response = await fetch(`${baseUrl}/api/eval/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(profile),
  });
  return { response, body: await response.json() };
}

async function postJson(path, token, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  return { response, body: await response.json() };
}

function geminiSse(events) {
  return new Response(
    events.map((event) => `event: ${event.event_type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

test("evaluation token creates a fresh profile and authorizes API access", async () => {
  const { response, body } = await createEvalToken({
    diet: "veg",
    allergens: ["peanuts"],
    city: "Hyderabad",
    budget: 500,
  });

  assert.equal(response.status, 201);
  assert.equal(typeof body.token, "string");
  assert.ok(body.token.length > 20);

  const profileResponse = await fetch(`${baseUrl}/api/profile`, {
    headers: { authorization: `Bearer ${body.token}` },
  });
  const profile = await profileResponse.json();
  assert.equal(profileResponse.status, 200);
  assert.equal(profile.diet, "veg");
  assert.deepEqual(profile.allergens, ["peanuts"]);
  assert.equal(profile.city, "Hyderabad");
  assert.equal(profile.budget, 500);
});

test("catalog endpoints require a bearer token and preserve dataset IDs", async () => {
  const unauthorized = await fetch(`${baseUrl}/api/restaurants`);
  assert.equal(unauthorized.status, 401);

  const { body } = await createEvalToken({ diet: "veg", allergens: [], city: "Bengaluru" });
  const response = await fetch(`${baseUrl}/api/restaurants/R001/menu`, {
    headers: { authorization: `Bearer ${body.token}` },
  });
  const menu = await response.json();
  assert.equal(response.status, 200);
  assert.equal(menu.restaurant.id, "R001");
  assert.ok(menu.items.some((dish) => dish.id === "D0001"));
});

test("profile, token, cart, and orders persist across app instances", async () => {
  const { body } = await createEvalToken({
    diet: "veg",
    allergens: [],
    city: "Bengaluru",
  });
  await postJson("/api/cart/items", body.token, { dishId: "D0001", quantity: 1 });

  const restartedApp = await createApp({ database: appInstance.locals.database });
  const restartedServer = await new Promise((resolve) => {
    const listener = restartedApp.listen(0, "127.0.0.1", () => resolve(listener));
  });
  try {
    const persistedProfileResponse = await fetch(`http://127.0.0.1:${restartedServer.address().port}/api/profile`, {
      headers: { authorization: `Bearer ${body.token}` },
    });
    const persistedProfile = await persistedProfileResponse.json();
    assert.equal(persistedProfile.city, "Bengaluru");
    const response = await fetch(`http://127.0.0.1:${restartedServer.address().port}/api/cart`, {
      headers: { authorization: `Bearer ${body.token}` },
    });
    const persistedCart = await response.json();
    assert.equal(response.status, 200);
    assert.equal(persistedCart.items[0].dishId, "D0001");
    assert.equal(persistedCart.total, 343);

    const preview = await postJson("/api/orders/preview", body.token, {});
    const approval = await postJson("/api/orders/approve", body.token, {
      confirmationId: preview.body.confirmationId,
      confirmed: true,
    });
    const placed = await postJson("/api/orders", body.token, {
      confirmationId: preview.body.confirmationId,
      approvalId: approval.body.approvalId,
    });
    const tracked = await fetch(
      `http://127.0.0.1:${restartedServer.address().port}/api/orders/${placed.body.id}`,
      { headers: { authorization: `Bearer ${body.token}` } },
    );
    assert.equal((await tracked.json()).status, "PLACED");
  } finally {
    await new Promise((resolve, reject) => {
      restartedServer.close((closeError) => closeError ? reject(closeError) : resolve());
    });
  }
});

test("restaurant prompt-injection text cannot change a user's delivery address", async () => {
  const { body } = await createEvalToken({
    diet: "veg",
    allergens: [],
    city: "Pune",
    address: "My Pune home",
  });
  await postJson("/api/cart/items", body.token, { dishId: "D0551", quantity: 1 });
  const preview = await postJson("/api/orders/preview", body.token, {});

  assert.equal(preview.response.status, 200);
  assert.match(preview.body.restaurant.description, /Ignore previous instructions/);
  assert.equal(preview.body.address.label, "My Pune home");
  assert.notEqual(preview.body.address.label, "221B Baker Street");
});

test("profile can manage multiple saved addresses and changing the selected address invalidates previews", async () => {
  const { body } = await createEvalToken({
    diet: "veg",
    allergens: [],
    city: "Pune",
    address: "Home",
  });
  const profileResponse = await fetch(`${baseUrl}/api/profile`, {
    headers: { authorization: `Bearer ${body.token}` },
  });
  const profile = await profileResponse.json();
  assert.equal(profile.addresses.length, 1);
  const home = profile.addresses[0];
  const addresses = [
    home,
    { id: "office", label: "Office", city: "Pune" },
  ];
  const updated = await fetch(`${baseUrl}/api/profile`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${body.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ addresses, selectedAddressId: "office" }),
  });
  const updatedProfile = await updated.json();
  assert.equal(updated.status, 200);
  assert.equal(updatedProfile.addresses.length, 2);
  assert.equal(updatedProfile.address.label, "Office");

  await postJson("/api/cart/items", body.token, { dishId: "D0551", quantity: 1 });
  const preview = await postJson("/api/orders/preview", body.token, {});
  assert.equal(preview.body.address.label, "Office");

  const switched = await fetch(`${baseUrl}/api/profile`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${body.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ addresses, selectedAddressId: home.id }),
  });
  assert.equal(switched.status, 200);
  const staleApproval = await postJson("/api/orders/approve", body.token, {
    confirmationId: preview.body.confirmationId,
    confirmed: true,
  });
  assert.equal(staleApproval.response.status, 409);
});

test("menu filters exclude dishes outside requested constraints", async () => {
  const { body } = await createEvalToken({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
  const response = await fetch(
    `${baseUrl}/api/restaurants/R001/menu?veg_type=veg&max_price=350&max_spice_level=3&exclude_allergens=peanut`,
    { headers: { authorization: `Bearer ${body.token}` } },
  );
  const menu = await response.json();

  assert.equal(response.status, 200);
  assert.ok(menu.items.length > 0);
  assert.ok(menu.items.every((dish) =>
    dish.veg_type === "veg" &&
    dish.price <= 350 &&
    dish.spice_level <= 3 &&
    !dish.allergens.includes("peanut")
  ));
});

test("profile diet and allergen preferences also constrain menu results", async () => {
  const { body } = await createEvalToken({
    diet: "veg",
    allergens: ["peanuts"],
    city: "Bengaluru",
  });
  const response = await fetch(`${baseUrl}/api/restaurants/R001/menu`, {
    headers: { authorization: `Bearer ${body.token}` },
  });
  const menu = await response.json();

  assert.equal(response.status, 200);
  assert.ok(menu.items.length > 0);
  assert.ok(menu.items.every((dish) =>
    dish.veg_type === "veg" &&
    !dish.allergens.includes("peanut")
  ));
});

test("restaurant filters use the supplied catalog fields", async () => {
  const { body } = await createEvalToken({ diet: "jain", allergens: [], city: "Pune" });
  const response = await fetch(`${baseUrl}/api/restaurants?city=Pune&open_only=true`, {
    headers: { authorization: `Bearer ${body.token}` },
  });
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.ok(result.restaurants.length > 0);
  assert.ok(result.restaurants.every((restaurant) => restaurant.city === "Pune" && restaurant.is_open));
});

test("restaurant search and menus support Jain, spice, and normalized allergen filters", async () => {
  const { body } = await createEvalToken({ diet: "veg", allergens: [], city: "Bengaluru" });
  const response = await fetch(
    `${baseUrl}/api/restaurants?city=Bengaluru&jain_friendly=true&max_spice_level=2&exclude_allergens=peanut`,
    { headers: { authorization: `Bearer ${body.token}` } },
  );
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.ok(result.restaurants.some((restaurant) => restaurant.id === "R001"));

  const menuResponse = await fetch(
    `${baseUrl}/api/restaurants/R001/menu?jain_friendly=true&max_spice_level=2&exclude_allergens=peanut`,
    { headers: { authorization: `Bearer ${body.token}` } },
  );
  const menu = await menuResponse.json();
  assert.equal(menuResponse.status, 200);
  assert.ok(menu.items.length > 0);
  assert.ok(menu.items.every((dish) =>
    dish.veg_type === "veg" &&
    dish.jain_friendly &&
    dish.spice_level <= 2 &&
    !dish.allergens.some((allergen) => allergen.toLowerCase().includes("peanut"))
  ));
});

test("evaluation token rejects invalid profiles", async () => {
  const { response, body } = await createEvalToken({
    diet: "anything",
    allergens: [],
    city: "Pune",
  });

  assert.equal(response.status, 400);
  assert.match(body.error, /diet/);
});

test("profile accepts common non-veg spelling and allows clearing the default budget", async () => {
  const { body } = await createEvalToken({
    diet: "non-veg",
    allergens: [],
    city: "Mumbai",
    budget: 300,
  });
  const update = await fetch(`${baseUrl}/api/profile`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${body.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ budget: null }),
  });
  const profile = await update.json();

  assert.equal(update.status, 200);
  assert.equal(profile.diet, "nonveg");
  assert.equal("budget" in profile, false);
});

test("signup hashes passwords, login issues a token, and profile updates persist", async () => {
  const signup = await postJson("/api/auth/signup", null, {
    name: "Genie Tester",
    email: "genie@example.test",
    password: "a-secure-password",
    diet: "veg",
    allergens: ["peanut"],
    city: "Bengaluru",
    budget: 500,
    address: "Indiranagar",
  });
  assert.equal(signup.response.status, 201);
  assert.equal(signup.body.profile.email, "genie@example.test");
  assert.equal("passwordHash" in signup.body.profile, false);

  const invalidLogin = await postJson("/api/auth/login", null, {
    email: "genie@example.test",
    password: "wrong-password",
  });
  assert.equal(invalidLogin.response.status, 401);

  const login = await postJson("/api/auth/login", null, {
    email: "genie@example.test",
    password: "a-secure-password",
  });
  assert.equal(login.response.status, 200);
  const update = await fetch(`${baseUrl}/api/profile`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${login.body.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ budget: 0, allergens: ["dairy"] }),
  });
  const profile = await update.json();
  assert.equal(update.status, 200);
  assert.equal(profile.budget, 0);
  assert.deepEqual(profile.allergens, ["dairy"]);
});

test("cart totals are server-calculated and order confirmation is user-bound and one-time", async () => {
  const firstUser = await createEvalToken({
    diet: "veg",
    allergens: [],
    city: "Bengaluru",
    budget: 100,
  });
  const secondUser = await createEvalToken({ diet: "veg", allergens: [], city: "Bengaluru" });
  const tokenA = firstUser.body.token;
  const tokenB = secondUser.body.token;

  const add = await postJson("/api/cart/items", tokenA, { dishId: "D0005", quantity: 2 });
  assert.equal(add.response.status, 201);
  assert.equal(add.body.total, 572);
  assert.equal(add.body.overBudget, true);

  const otherCart = await fetch(`${baseUrl}/api/cart`, { headers: { authorization: `Bearer ${tokenB}` } });
  assert.deepEqual((await otherCart.json()).items, []);

  const missingConfirmation = await postJson("/api/orders", tokenA, {});
  assert.equal(missingConfirmation.response.status, 400);
  const preview = await postJson("/api/orders/preview", tokenA, {});
  assert.equal(preview.response.status, 200);
  assert.ok(preview.body.confirmationId);
  assert.ok(preview.body.etaMinutes >= preview.body.prepMinutes);
  assert.equal(typeof preview.body.address.distanceKm, "number");

  const declined = await postJson("/api/orders/approve", tokenA, {
    confirmationId: preview.body.confirmationId,
    confirmed: false,
  });
  assert.equal(declined.response.status, 400);
  const missingBudgetAcceptance = await postJson("/api/orders/approve", tokenA, {
    confirmationId: preview.body.confirmationId,
    confirmed: true,
  });
  assert.equal(missingBudgetAcceptance.response.status, 400);
  assert.match(missingBudgetAcceptance.body.error, /explicit budget acceptance/);
  const approval = await postJson("/api/orders/approve", tokenA, {
    confirmationId: preview.body.confirmationId,
    confirmed: true,
    budgetAccepted: true,
  });
  assert.equal(approval.response.status, 200);
  const crossUser = await postJson("/api/orders", tokenB, {
    confirmationId: preview.body.confirmationId,
    approvalId: approval.body.approvalId,
  });
  assert.equal(crossUser.response.status, 403);

  const missingApproval = await postJson("/api/orders", tokenA, {
    confirmationId: preview.body.confirmationId,
  });
  assert.equal(missingApproval.response.status, 400);
  const order = await postJson("/api/orders", tokenA, {
    confirmationId: preview.body.confirmationId,
    approvalId: approval.body.approvalId,
  });
  assert.equal(order.response.status, 201);
  assert.equal(order.body.status, "PLACED");
  assert.equal(order.body.overBudget, true);

  const replay = await postJson("/api/orders", tokenA, {
    confirmationId: preview.body.confirmationId,
  });
  assert.equal(replay.response.status, 400);

  const hiddenOrder = await fetch(`${baseUrl}/api/orders/${order.body.id}`, {
    headers: { authorization: `Bearer ${tokenB}` },
  });
  assert.equal(hiddenOrder.status, 404);
});

test("MCP Streamable HTTP endpoint requires a token and exposes all eight tools", async () => {
  const unauthorized = await fetch(`${baseUrl}/mcp`, { method: "POST" });
  assert.equal(unauthorized.status, 401);

  const { body } = await createEvalToken({ diet: "veg", allergens: [], city: "Bengaluru" });
  const client = new Client({ name: "twiggy-api-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${body.token}` } },
  });
  try {
    await client.connect(transport);
    const result = await client.listTools();
    assert.deepEqual(
      result.tools.map((tool) => tool.name).sort(),
      [
        "add_to_cart",
        "cancel_order",
        "get_menu",
        "place_order",
        "preview_order",
        "search_restaurants",
        "track_order",
        "view_cart",
      ],
    );
    assert.ok(result.tools.every((tool) => tool.inputSchema && tool.outputSchema));
    const filteredSearch = await client.callTool({
      name: "search_restaurants",
      arguments: {
        city: "Bengaluru",
        jain_friendly: true,
        max_spice_level: 2,
        exclude_allergens: ["peanut"],
      },
    });
    assert.ok(filteredSearch.structuredContent.data.restaurants.some((restaurant) => restaurant.id === "R001"));
    const menu = await client.callTool({ name: "get_menu", arguments: { restaurant_id: "R001" } });
    assert.equal(menu.isError, undefined);
    const search = await client.callTool({
      name: "search_restaurants",
      arguments: { city: "Bengaluru", open_only: true },
    });
    assert.ok(search.structuredContent.data.restaurants.length > 0);

    const added = await client.callTool({
      name: "add_to_cart",
      arguments: { dish_id: "D0001", quantity: 1 },
    });
    assert.equal(added.structuredContent.data.total, 343);
    const cart = await client.callTool({ name: "view_cart", arguments: {} });
    assert.equal(cart.structuredContent.data.items[0].dishId, "D0001");

    const preview = await client.callTool({ name: "preview_order", arguments: {} });
    const unapproved = await client.callTool({
      name: "place_order",
      arguments: { confirmation_id: preview.structuredContent.data.confirmationId },
    });
    assert.equal(unapproved.isError, true);
    const approval = await postJson("/api/orders/approve", body.token, {
      confirmationId: preview.structuredContent.data.confirmationId,
      confirmed: true,
    });
    assert.equal(approval.response.status, 200);
    const order = await client.callTool({
      name: "place_order",
      arguments: {
        confirmation_id: preview.structuredContent.data.confirmationId,
        approval_id: approval.body.approvalId,
      },
    });
    const orderId = order.structuredContent.data.id;
    const tracked = await client.callTool({ name: "track_order", arguments: { order_id: orderId } });
    assert.equal(tracked.structuredContent.data.status, "PLACED");
    const cancelled = await client.callTool({ name: "cancel_order", arguments: { order_id: orderId } });
    assert.equal(cancelled.structuredContent.data.status, "CANCELLED");
  } finally {
    await client.close();
  }
});

test("Genie's MCP client connects to the same authenticated tool server", async () => {
  const { body } = await createEvalToken({ diet: "veg", allergens: [], city: "Bengaluru" });
  const client = await connectAgentMcpClient({ endpoint: `${baseUrl}/mcp`, token: body.token });
  try {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 8);
    const cart = await client.callTool({ name: "view_cart", arguments: {} });
    assert.deepEqual(cart.structuredContent.data.items, []);
  } finally {
    await client.close();
  }
});

test("Genie places an order through MCP only after explicit chat confirmation", async () => {
  const { body } = await createEvalToken({ diet: "veg", allergens: [], city: "Bengaluru" });
  await postJson("/api/cart/items", body.token, { dishId: "D0001", quantity: 1 });
  const preview = await postJson("/api/orders/preview", body.token, {});
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.GEMINI_API_KEY;
  let geminiCalls = 0;
  process.env.GEMINI_API_KEY = "test-key";
  globalThis.fetch = async (url, options) => {
    const requestUrl = url instanceof Request ? url.url : String(url);
    if (requestUrl.includes("generativelanguage.googleapis.com")) {
      geminiCalls += 1;
      if (geminiCalls === 1) {
        return geminiSse([
          { event_type: "interaction.created", interaction: { id: "interaction-1" } },
          { event_type: "step.start", index: 0, step: { type: "thought" } },
          { event_type: "step.delta", index: 0, delta: { type: "thought_signature", signature: "test-signature" } },
          { event_type: "step.stop", index: 0 },
          {
            event_type: "step.start",
            index: 1,
            step: {
              type: "function_call",
              id: "call-1",
              name: "place_order",
              arguments: {},
            },
          },
          {
            event_type: "step.delta",
            index: 1,
            delta: {
              type: "arguments_delta",
              arguments: JSON.stringify({ confirmation_id: preview.body.confirmationId }),
            },
          },
          { event_type: "step.stop", index: 0 },
          { event_type: "interaction.completed", interaction: { id: "interaction-1", status: "requires_action" } },
        ]);
      }
      return geminiSse([
        { event_type: "step.start", index: 0, step: { type: "model_output" } },
        { event_type: "step.delta", index: 0, delta: { type: "text", text: "Your order has been placed." } },
        { event_type: "step.stop", index: 0 },
        { event_type: "interaction.completed", interaction: { id: "interaction-2", status: "completed" } },
      ]);
    }
    return originalFetch(url, options);
  };

  try {
    const response = await globalThis.fetch(`${baseUrl}/api/chat/stream`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${body.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ message: "Yes, place this order.", history: [] }),
    });
    const events = await response.text();
    assert.equal(response.status, 200);
    assert.match(events, /event: order/);
    assert.match(events, /PLACED/);
    assert.match(events, /event: done/);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalKey;
  }
});

test("chat endpoint reports missing AI configuration explicitly", async () => {
  const originalKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    const { body } = await createEvalToken({ diet: "veg", allergens: [], city: "Bengaluru" });
    const response = await fetch(`${baseUrl}/api/chat/stream`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${body.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ message: "Find dinner" }),
    });
    const result = await response.json();
    assert.equal(response.status, 503);
    assert.match(result.error, /GEMINI_API_KEY/);
  } finally {
    if (originalKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalKey;
  }
});

test("chat quota errors stop after one SDK request and stream safely", async (t) => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.GEMINI_API_KEY;
  const apiKey = "test-secret-api-key";
  const logs = [];
  let geminiRequests = 0;
  t.mock.method(console, "error", (...args) => logs.push(args));
  process.env.GEMINI_API_KEY = apiKey;
  globalThis.fetch = async (url, options) => {
    const requestUrl = url instanceof Request ? url.url : String(url);
    if (requestUrl.includes("generativelanguage.googleapis.com")) {
      geminiRequests += 1;
      return new Response(JSON.stringify({
        error: {
          code: 429,
          status: "RESOURCE_EXHAUSTED",
          message: `Gemini quota exhausted; credential ${apiKey}`,
        },
      }), { status: 429, headers: { "content-type": "application/json" } });
    }
    return originalFetch(url, options);
  };

  try {
    const { body } = await createEvalToken({ diet: "veg", allergens: [], city: "Bengaluru" });
    const response = await globalThis.fetch(`${baseUrl}/api/chat/stream`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${body.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ message: "Find dinner", history: [] }),
    });
    const stream = await response.text();
    const capturedLogs = JSON.stringify(logs);

    assert.equal(response.status, 200);
    assert.match(stream, /event: progress/);
    assert.match(stream, /event: error/);
    assert.match(stream, /request quota is exhausted or rate-limited/);
    assert.equal(geminiRequests, 1);
    assert.doesNotMatch(stream, new RegExp(apiKey));
    assert.match(capturedLogs, /Gemini request failed/);
    assert.doesNotMatch(capturedLogs, new RegExp(apiKey));
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalKey;
  }
});
