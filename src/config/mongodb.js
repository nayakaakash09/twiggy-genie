import { MongoClient } from "mongodb";

function safeMongoTarget(uri) {
  try {
    const parsed = new URL(uri);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return "the configured MongoDB server";
  }
}

export async function connectToMongo({
  uri = process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27017",
  databaseName = process.env.MONGODB_DATABASE ?? "twiggy_genie",
} = {}) {
  let client;
  try {
    client = new MongoClient(uri, {
      serverSelectionTimeoutMS: 5000,
    });
    await client.connect();
    const database = client.db(databaseName);
    await database.command({ ping: 1 });
    await ensureIndexes(database);
    return { client, database };
  } catch (error) {
    const target = safeMongoTarget(uri);
    const detail = error.message
      .replaceAll(uri, target)
      .replace(/mongodb(?:\+srv)?:\/\/[^\s)"']+/gi, target);
    const message = `Could not connect to MongoDB at ${target}: ${detail}`;
    if (client) {
      try {
        await client.close();
      } catch (closeError) {
        throw new AggregateError(
          [new Error(message), closeError],
          `${message}; closing the failed client also failed`,
        );
      }
    }
    throw new Error(message);
  }
}

export async function ensureIndexes(database) {
  await Promise.all([
    database.collection("users").createIndex({ email: 1 }, {
      unique: true,
      partialFilterExpression: { email: { $type: "string" } },
    }),
    database.collection("auth_tokens").createIndex({ tokenHash: 1 }, { unique: true }),
    database.collection("auth_tokens").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    database.collection("carts").createIndex({ userId: 1 }, { unique: true }),
    database.collection("confirmations").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    database.collection("orders").createIndex({ userId: 1, createdAt: -1 }),
  ]);
}
