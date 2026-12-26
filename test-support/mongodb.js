import "dotenv/config";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { MongoClient } from "mongodb";
import { ensureIndexes } from "../src/config/mongodb.js";
import { createApp } from "../src/app.js";

const rootDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export async function createTestDatabase({ seedCatalog = false } = {}) {
  const client = new MongoClient(process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27017");
  await client.connect();
  const database = client.db(`twiggy_test_${randomUUID().replaceAll("-", "")}`);
  await ensureIndexes(database);

  if (seedCatalog) {
    const [restaurants, dishes] = await Promise.all([
      readFile(path.join(rootDirectory, "restaurants.json"), "utf8").then(JSON.parse),
      readFile(path.join(rootDirectory, "dishes.json"), "utf8").then(JSON.parse),
    ]);
    await Promise.all([
      database.collection("restaurants").insertMany(
        restaurants.map((restaurant) => ({ _id: restaurant.id, ...restaurant })),
      ),
      database.collection("dishes").insertMany(
        dishes.map((dish) => ({ _id: dish.id, ...dish })),
      ),
    ]);
  }

  return {
    database,
    async close() {
      await database.dropDatabase();
      await client.close();
    },
  };
}

export async function createTestApp() {
  const fixture = await createTestDatabase({ seedCatalog: true });
  try {
    const app = await createApp({ database: fixture.database });
    return { app, close: fixture.close };
  } catch (error) {
    await fixture.close();
    throw error;
  }
}
