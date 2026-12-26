import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const [restaurants, dishes, intents] = await Promise.all([
  readFile(new URL("../restaurants.json", import.meta.url), "utf8").then(JSON.parse),
  readFile(new URL("../dishes.json", import.meta.url), "utf8").then(JSON.parse),
  readFile(new URL("../intents.json", import.meta.url), "utf8").then(JSON.parse),
]);

test("root catalog has the complete, uniquely identified dataset with valid references", () => {
  assert.equal(restaurants.length, 120);
  assert.equal(dishes.length, 3000);
  assert.equal(intents.length, 40);
  assert.equal(new Set(intents.map((intent) => intent.id)).size, intents.length);
  assert.ok(intents.every((intent) => intent.profile && intent.text && intent.expect));

  const restaurantIds = restaurants.map((restaurant) => restaurant.id).sort();
  const restaurantIdSet = new Set(restaurantIds);
  const dishIds = dishes.map((dish) => dish.id).sort();
  assert.equal(new Set(restaurantIds).size, restaurants.length);
  assert.equal(new Set(dishIds).size, dishes.length);
  assert.deepEqual(restaurantIds, Array.from({ length: 120 }, (_, index) => `R${String(index + 1).padStart(3, "0")}`));
  assert.deepEqual(dishIds, Array.from({ length: 3000 }, (_, index) => `D${String(index + 1).padStart(4, "0")}`));

  for (const dish of dishes) {
    assert.ok(restaurantIdSet.has(dish.restaurant_id), `Dish ${dish.id} references unknown restaurant ${dish.restaurant_id}`);
  }
});
