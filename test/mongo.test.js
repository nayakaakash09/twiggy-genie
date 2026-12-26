import assert from "node:assert/strict";
import { test } from "node:test";
import { connectToMongo } from "../src/config/mongodb.js";

test("MongoDB connection failures are reported instead of falling back to memory", async () => {
  await assert.rejects(
    connectToMongo({
      uri: "mongodb://127.0.0.1:1",
      databaseName: "twiggy_unavailable_test",
    }),
    /Could not connect to MongoDB at mongodb:\/\/127\.0\.0\.1:1/,
  );
});
