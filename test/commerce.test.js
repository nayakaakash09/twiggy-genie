import assert from "node:assert/strict";
import { test } from "node:test";
import { Commerce } from "../src/commerce.js";

const restaurants = [
  {
    id: "R001",
    name: "Open Kitchen",
    city: "Bengaluru",
    lat: 12.97,
    lng: 77.59,
    is_open: true,
  },
  {
    id: "R002",
    name: "Closed Kitchen",
    city: "Bengaluru",
    lat: 12.98,
    lng: 77.6,
    is_open: false,
  },
];

const dishes = [
  {
    id: "D0001",
    restaurant_id: "R001",
    name: "Veg Bowl",
    veg_type: "veg",
    jain_friendly: true,
    spice_level: 1,
    allergens: [],
    price: 100,
    prep_minutes: 10,
    rating: 4.5,
  },
  {
    id: "D0002",
    restaurant_id: "R002",
    name: "Closed Kitchen Dish",
    veg_type: "veg",
    jain_friendly: true,
    spice_level: 1,
    allergens: [],
    price: 100,
    prep_minutes: 10,
    rating: 4.5,
  },
];

function createCommerce(options = {}) {
  return new Commerce({ restaurants, dishes, ...options });
}

function createUser(id = "user-1") {
  return { id, diet: "veg", allergens: [], city: "Bengaluru" };
}

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

test("closed restaurants cannot pass order preview", () => {
  const commerce = createCommerce();
  const user = createUser();
  commerce.addToCart(user, "D0002", 1);
  assert.throws(() => commerce.previewOrder(user), /Restaurant is closed/);
});

test("confirmation expires and changes to cart invalidate a prior preview", async () => {
  const shortLivedCommerce = createCommerce({ confirmationTtlMs: 2 });
  const user = createUser();
  shortLivedCommerce.addToCart(user, "D0001", 1);
  const expiringPreview = shortLivedCommerce.previewOrder(user);
  await wait(5);
  assert.throws(
    () => shortLivedCommerce.placeOrder(user, expiringPreview.confirmationId),
    /expired/,
  );

  const commerce = createCommerce();
  commerce.addToCart(user, "D0001", 1);
  const preview = commerce.previewOrder(user);
  commerce.addToCart(user, "D0001", 1);
  assert.throws(
    () => commerce.placeOrder(user, preview.confirmationId),
    /Cart or delivery address changed/,
  );
});

test("order tracking advances through every required lifecycle status", async () => {
  const commerce = createCommerce({ orderStageIntervalMs: 100 });
  const user = createUser();
  commerce.addToCart(user, "D0001", 1);
  const preview = commerce.previewOrder(user);
  const order = commerce.placeOrder(user, preview.confirmationId);
  const expectedStatuses = [
    "ACCEPTED",
    "PREPARING",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
  ];

  for (const status of expectedStatuses) {
    await wait(105);
    assert.equal(commerce.getOrder(user, order.id).status, status);
  }
});

test("orders can be cancelled while still placed", () => {
  const commerce = createCommerce();
  const user = createUser();
  commerce.addToCart(user, "D0001", 1);
  const preview = commerce.previewOrder(user);
  const order = commerce.placeOrder(user, preview.confirmationId);
  assert.equal(commerce.cancelOrder(user, order.id).status, "CANCELLED");
});
