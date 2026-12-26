import "dotenv/config";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { connectToMongo } from "../src/config/mongodb.js";

const rootDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [restaurants, dishes] = await Promise.all([
  readFile(path.join(rootDirectory, "restaurants.json"), "utf8").then(JSON.parse),
  readFile(path.join(rootDirectory, "dishes.json"), "utf8").then(JSON.parse),
]);
const expectedRestaurantCount = 120;
const expectedDishCount = 3000;

if (!Array.isArray(restaurants) || !Array.isArray(dishes)) {
  throw new Error("restaurants.json and dishes.json must contain JSON arrays");
}
if (restaurants.length !== expectedRestaurantCount || dishes.length !== expectedDishCount) {
  throw new Error(
    `Expected ${expectedRestaurantCount} restaurants and ${expectedDishCount} dishes; found ${restaurants.length} and ${dishes.length}.`,
  );
}
const restaurantIds = new Set(restaurants.map(({ id }) => id));
if (restaurantIds.size !== restaurants.length || restaurants.some(({ id }) => !id)) {
  throw new Error("Restaurant dataset contains missing or duplicate IDs");
}
const dishIds = new Set(dishes.map(({ id }) => id));
if (dishIds.size !== dishes.length || dishes.some(({ id, restaurant_id }) =>
  !id || !restaurantIds.has(restaurant_id)
)) {
  throw new Error("Dish dataset contains missing/duplicate IDs or references an unknown restaurant");
}

const { client, database } = await connectToMongo();
try {
  const [restaurantResult, dishResult] = await Promise.all([
    database.collection("restaurants").bulkWrite(
      restaurants.map((restaurant) => ({
        updateOne: {
          filter: { _id: restaurant.id },
          update: { $set: restaurant },
          upsert: true,
        },
      })),
      { ordered: true },
    ),
    database.collection("dishes").bulkWrite(
      dishes.map((dish) => ({
        updateOne: {
          filter: { _id: dish.id },
          update: { $set: dish },
          upsert: true,
        },
      })),
      { ordered: true },
    ),
  ]);
  const [restaurantCount, dishCount, storedRestaurantIds, storedDishIds] = await Promise.all([
    database.collection("restaurants").countDocuments(),
    database.collection("dishes").countDocuments(),
    database.collection("restaurants").distinct("id"),
    database.collection("dishes").distinct("id"),
  ]);
  const invalidDishReferences = await database.collection("dishes").countDocuments({
    restaurant_id: { $nin: storedRestaurantIds },
  });
  if (
    restaurantCount !== expectedRestaurantCount ||
    dishCount !== expectedDishCount ||
    storedRestaurantIds.length !== restaurantCount ||
    storedDishIds.length !== dishCount ||
    invalidDishReferences !== 0
  ) {
    throw new Error(
      `Seed verification failed: ${restaurantCount} restaurants, ${dishCount} dishes, ${invalidDishReferences} invalid dish references.`,
    );
  }
  console.log(
    `Verified catalog: ${restaurantCount} restaurants and ${dishCount} dishes (${restaurantResult.upsertedCount} and ${dishResult.upsertedCount} newly inserted); all dish references are valid.`,
  );
} finally {
  await client.close();
}
