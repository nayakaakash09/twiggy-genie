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

if (!Array.isArray(restaurants) || !Array.isArray(dishes)) {
  throw new Error("restaurants.json and dishes.json must contain JSON arrays");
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
  console.log(
    `Seeded ${restaurantResult.upsertedCount} new restaurants and ${dishResult.upsertedCount} new dishes; existing IDs were updated.`,
  );
} finally {
  await client.close();
}
