import assert from "node:assert/strict";
import { test } from "node:test";
import { Commerce } from "../src/commerce.js";
import { createTestDatabase } from "../test-support/mongodb.js";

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
  {
    id: "D0003",
    restaurant_id: "R001",
    name: "Chicken Bowl",
    veg_type: "nonveg",
    jain_friendly: false,
    spice_level: 2,
    allergens: [],
    price: 120,
    prep_minutes: 12,
    rating: 4.2,
  },
];

async function createCommerce(options = {}) {
  const fixture = await createTestDatabase();
  return {
    commerce: new Commerce({ database: fixture.database, restaurants, dishes, ...options }),
    database: fixture.database,
    close: fixture.close,
  };
}

function createUser(id = "user-1") {
  return { id, diet: "veg", allergens: [], city: "Bengaluru" };
}

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

test("closed restaurants cannot pass order preview", async () => {
  const fixture = await createCommerce();
  try {
    const user = createUser();
    await fixture.commerce.addToCart(user, "D0002", 1);
    await assert.rejects(fixture.commerce.previewOrder(user), /Restaurant is closed/);
  } finally {
    await fixture.close();
  }
});

test("cart writes enforce the user's diet and allergens", async () => {
  const fixture = await createCommerce();
  try {
    await assert.rejects(
      fixture.commerce.addToCart(createUser(), "D0003", 1),
      /does not match the current dietary or allergen profile/,
    );
  } finally {
    await fixture.close();
  }
});

test("preview rechecks dietary changes made after adding a dish", async () => {
  const fixture = await createCommerce();
  try {
    const user = { ...createUser(), diet: "nonveg" };
    await fixture.commerce.addToCart(user, "D0003", 1);
    user.diet = "veg";
    await assert.rejects(
      fixture.commerce.previewOrder(user),
      /no longer matches the current dietary or allergen profile/,
    );
  } finally {
    await fixture.close();
  }
});

test("confirmation expires and cart changes invalidate prior previews", async () => {
  const fixture = await createCommerce({ confirmationTtlMs: 50 });
  try {
    const user = createUser();
    await fixture.commerce.addToCart(user, "D0001", 1);
    const expiringPreview = await fixture.commerce.previewOrder(user);
    await wait(60);
    await assert.rejects(
      fixture.commerce.approveOrder(user, expiringPreview.confirmationId),
      /Invalid or expired/,
    );

    const preview = await fixture.commerce.previewOrder(user);
    await fixture.commerce.addToCart(user, "D0001", 1);
    await assert.rejects(
      fixture.commerce.approveOrder(user, preview.confirmationId),
      /Cart or delivery address changed/,
    );
  } finally {
    await fixture.close();
  }
});

test("order approval is user-bound and one-time", async () => {
  const fixture = await createCommerce();
  try {
    const commerce = fixture.commerce;
    const user = createUser();
    await commerce.addToCart(user, "D0001", 1);
    const preview = await commerce.previewOrder(user);
    await assert.rejects(
      commerce.placeOrder(user, preview.confirmationId, "not-an-approval"),
      /explicit approval/,
    );
    const approval = await commerce.approveOrder(user, preview.confirmationId);
    const order = await commerce.placeOrder(user, preview.confirmationId, approval.approvalId);
    assert.equal(order.status, "PLACED");
    await assert.rejects(
      commerce.placeOrder(user, preview.confirmationId, approval.approvalId),
      /Invalid|already used/,
    );
  } finally {
    await fixture.close();
  }
});

test("order tracking advances through every required lifecycle status", async () => {
  const fixture = await createCommerce({ orderStageIntervalMs: 1000 });
  try {
    const commerce = fixture.commerce;
    const user = createUser();
    await commerce.addToCart(user, "D0001", 1);
    const preview = await commerce.previewOrder(user);
    const approval = await commerce.approveOrder(user, preview.confirmationId);
    const order = await commerce.placeOrder(user, preview.confirmationId, approval.approvalId);
    const expectedStatuses = ["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];

    for (const [index, status] of expectedStatuses.entries()) {
      await fixture.database.collection("orders").updateOne(
        { _id: order.id },
        { $set: { createdAt: new Date(Date.now() - ((index + 1) * 1000 + 1)) } },
      );
      assert.equal((await commerce.getOrder(user, order.id)).status, status);
    }
  } finally {
    await fixture.close();
  }
});

test("orders can be cancelled while still placed", async () => {
  const fixture = await createCommerce();
  try {
    const commerce = fixture.commerce;
    const user = createUser();
    await commerce.addToCart(user, "D0001", 1);
    const preview = await commerce.previewOrder(user);
    const approval = await commerce.approveOrder(user, preview.confirmationId);
    const order = await commerce.placeOrder(user, preview.confirmationId, approval.approvalId);
    assert.equal((await commerce.cancelOrder(user, order.id)).status, "CANCELLED");
  } finally {
    await fixture.close();
  }
});
