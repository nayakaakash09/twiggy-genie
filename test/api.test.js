import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../src/app.js";

let server;
let baseUrl;

before(async () => {
  const app = await createApp();
  server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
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

  const crossUser = await postJson("/api/orders", tokenB, {
    confirmationId: preview.body.confirmationId,
  });
  assert.equal(crossUser.response.status, 403);

  const order = await postJson("/api/orders", tokenA, {
    confirmationId: preview.body.confirmationId,
  });
  assert.equal(order.response.status, 201);
  assert.equal(order.body.status, "PLACED");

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
    const order = await client.callTool({
      name: "place_order",
      arguments: { confirmation_id: preview.structuredContent.data.confirmationId },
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
