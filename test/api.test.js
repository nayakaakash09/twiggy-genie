import assert from "node:assert/strict";
import { after, before, test } from "node:test";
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
