import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { connectToMongo } from "./config/mongodb.js";
import { Commerce } from "./commerce.js";
import { createToolHandlers, handleMcpHttpRequest } from "./mcp.js";
import { connectAgentMcpClient, streamAgentResponse } from "./agent.js";
import { dishMatchesProfile, normalizeAllergen, normalizeDiet } from "./preferences.js";

const rootDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const validDiets = new Set(["veg", "nonveg", "jain"]);

async function loadCatalog(database) {
  const [restaurants, dishes] = await Promise.all([
    database.collection("restaurants").find({}).toArray(),
    database.collection("dishes").find({}).toArray(),
  ]);
  if (restaurants.length === 0 || dishes.length === 0) {
    throw new Error("MongoDB catalog is empty. Run `npm run seed` to import restaurants and dishes.");
  }
  restaurants.forEach((restaurant) => delete restaurant._id);
  dishes.forEach((dish) => delete dish._id);

  const restaurantIds = new Set();
  for (const restaurant of restaurants) {
    if (!restaurant.id || restaurantIds.has(restaurant.id)) {
      throw new Error(`Invalid or duplicate restaurant id: ${restaurant.id}`);
    }
    restaurantIds.add(restaurant.id);
  }

  const dishIds = new Set();
  for (const dish of dishes) {
    if (!dish.id || dishIds.has(dish.id)) {
      throw new Error(`Invalid or duplicate dish id: ${dish.id}`);
    }
    if (!restaurantIds.has(dish.restaurant_id)) {
      throw new Error(`Dish ${dish.id} references unknown restaurant ${dish.restaurant_id}`);
    }
    dishIds.add(dish.id);
  }

  return { restaurants, dishes };
}

function parseOptionalNumber(value, name) {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isFinite(number)) {
    const error = new Error(`${name} must be a number`);
    error.status = 400;
    throw error;
  }
  return number;
}

function publicProfile(user) {
  const { id, name, email, address, diet, allergens, city, budget } = user;
  return {
    id,
    ...(name === undefined ? {} : { name }),
    ...(email === undefined ? {} : { email }),
    ...(address === undefined ? {} : { address }),
    diet,
    allergens,
    city,
    ...(budget === undefined ? {} : { budget }),
  };
}

function verifyPassword(password, storedHash) {
  if (typeof storedHash !== "string") return false;
  const [saltHex, hashHex] = storedHash.split(":");
  if (!saltHex || !hashHex || !/^[a-f0-9]+$/i.test(saltHex) || !/^[a-f0-9]+$/i.test(hashHex)) {
    return false;
  }
  const expected = Buffer.from(hashHex, "hex");
  const actual = scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export async function createApp({
  database: suppliedDatabase,
  mongoUri,
  databaseName,
} = {}) {
  const connection = suppliedDatabase ? null : await connectToMongo({ uri: mongoUri, databaseName });
  const database = suppliedDatabase ?? connection.database;
  let catalog;
  try {
    catalog = await loadCatalog(database);
  } catch (error) {
    if (connection) await connection.client.close();
    throw error;
  }
  const users = database.collection("users");
  const authTokens = database.collection("auth_tokens");
  const restaurantsById = new Map(catalog.restaurants.map((item) => [item.id, item]));
  const dishesByRestaurant = new Map();
  const commerce = new Commerce({ ...catalog, database });
  const toolHandlers = createToolHandlers({ catalog, commerce });

  async function issueToken(user) {
    const token = randomBytes(32).toString("base64url");
    const now = new Date();
    await authTokens.insertOne({
      tokenHash: createHash("sha256").update(token).digest("hex"),
      userId: user.id,
      createdAt: now,
      expiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000),
    });
    return token;
  }

  async function createUser(profile, credentials = {}) {
    const user = {
      id: randomUUID(),
      ...(typeof profile.name === "string" ? { name: profile.name.trim() } : {}),
      ...(credentials.email ? { email: credentials.email } : {}),
      ...(profile.address === undefined ? {} : { address: profile.address }),
      diet: normalizeDiet(profile.diet),
      allergens: [...new Set((profile.allergens ?? []).map((allergen) => allergen.trim().toLowerCase()))],
      city: profile.city.trim(),
      ...(profile.budget === undefined ? {} : { budget: profile.budget }),
      ...(credentials.passwordHash ? { passwordHash: credentials.passwordHash } : {}),
    };
    await users.insertOne({ _id: user.id, ...user });
    return user;
  }

  async function findUserByToken(token) {
    const tokenRecord = await authTokens.findOne({
      tokenHash: createHash("sha256").update(token).digest("hex"),
      expiresAt: { $gt: new Date() },
    });
    if (!tokenRecord) return undefined;
    const document = await users.findOne({ _id: tokenRecord.userId });
    if (!document) return undefined;
    const { _id, ...user } = document;
    return { ...user, id: _id };
  }

  function validateProfile(profile) {
    if (!profile || typeof profile !== "object" || Array.isArray(profile)) {
      return "A JSON profile is required";
    }
    if (!validDiets.has(normalizeDiet(profile.diet))) return "diet must be veg, nonveg, or jain";
    if (typeof profile.city !== "string" || !profile.city.trim()) return "city is required";
    if (profile.allergens !== undefined && (
      !Array.isArray(profile.allergens) ||
      profile.allergens.some((allergen) => typeof allergen !== "string" || !allergen.trim())
    )) {
      return "allergens must be an array of non-empty strings";
    }
    if (profile.budget !== undefined && profile.budget !== null && (
      typeof profile.budget !== "number" ||
      !Number.isFinite(profile.budget) ||
      profile.budget < 0
    )) {
      return "budget must be a non-negative number";
    }
    if (profile.address !== undefined && typeof profile.address !== "string" && (
      !profile.address ||
      typeof profile.address !== "object" ||
      Array.isArray(profile.address)
    )) {
      return "address must be a string or an object";
    }
    if (profile.address && typeof profile.address === "object") {
      const { lat, lng } = profile.address;
      if (
        (lat !== undefined && (!Number.isFinite(lat) || lat < -90 || lat > 90)) ||
        (lng !== undefined && (!Number.isFinite(lng) || lng < -180 || lng > 180))
      ) {
        return "address lat and lng must be valid coordinates";
      }
      if (profile.address.city !== undefined && (
        typeof profile.address.city !== "string" ||
        !profile.address.city.trim()
      )) {
        return "address city must be a non-empty string";
      }
    }
    return null;
  }

  for (const dish of catalog.dishes) {
    const menu = dishesByRestaurant.get(dish.restaurant_id) ?? [];
    menu.push(dish);
    dishesByRestaurant.set(dish.restaurant_id, menu);
  }

  const app = express();
  app.use(express.json({ limit: "32kb" }));
  const productionFrontend = path.join(rootDirectory, "frontend", "dist");
  app.use(express.static(productionFrontend));
  app.use(express.static(path.join(rootDirectory, "public")));

  app.get("/api/health", async (_request, response, next) => {
    try {
      await database.command({ ping: 1 });
      response.json({ status: "ok", database: "connected" });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/eval/token", async (request, response, next) => {
    const profile = request.body;
    const validationError = validateProfile(profile);
    if (validationError) return response.status(400).json({ error: validationError });

    try {
      const user = await createUser(profile);
      return response.status(201).json({ token: await issueToken(user) });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/auth/signup", async (request, response, next) => {
    const { email, password, ...profile } = request.body ?? {};
    const validationError = validateProfile(profile);
    if (validationError) return response.status(400).json({ error: validationError });
    if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      return response.status(400).json({ error: "A valid email is required" });
    }
    if (typeof password !== "string" || password.length < 8 || password.length > 200) {
      return response.status(400).json({ error: "password must be between 8 and 200 characters" });
    }
    const normalizedEmail = email.trim().toLowerCase();

    const salt = randomBytes(16);
    const passwordHash = `${salt.toString("hex")}:${scryptSync(password, salt, 64).toString("hex")}`;
    try {
      const user = await createUser(profile, { email: normalizedEmail, passwordHash });
      return response.status(201).json({ token: await issueToken(user), profile: publicProfile(user) });
    } catch (error) {
      if (error.code === 11000) return response.status(409).json({ error: "Email is already registered" });
      next(error);
    }
  });

  app.post("/api/auth/login", async (request, response, next) => {
    const { email, password } = request.body ?? {};
    if (typeof email !== "string" || typeof password !== "string") {
      return response.status(400).json({ error: "email and password are required" });
    }
    try {
      const document = await users.findOne({ email: email.trim().toLowerCase() });
      if (!document || !verifyPassword(password, document.passwordHash)) {
        return response.status(401).json({ error: "Email or password is incorrect" });
      }
      const { _id, ...userFields } = document;
      const user = { ...userFields, id: _id };
      return response.json({ token: await issueToken(user), profile: publicProfile(user) });
    } catch (error) {
      next(error);
    }
  });

  app.use("/api", async (request, response, next) => {
    if (
      request.path === "/health" ||
      request.path === "/eval/token" ||
      request.path === "/auth/signup" ||
      request.path === "/auth/login"
    ) return next();
    const authorization = request.get("authorization") ?? "";
    const match = /^Bearer ([A-Za-z0-9_-]+)$/.exec(authorization);
    try {
      const profile = match ? await findUserByToken(match[1]) : undefined;
      if (!profile) return response.status(401).json({ error: "Valid Bearer token required" });
      request.userProfile = profile;
      next();
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/profile", (request, response) => {
    response.json(publicProfile(request.userProfile));
  });

  app.get("/api/tools", (_request, response) => {
    response.json({ tools: Object.keys(toolHandlers) });
  });

  app.get("/api/cities", (_request, response) => {
    response.json({ cities: [...new Set(catalog.restaurants.map((restaurant) => restaurant.city))].sort() });
  });

  app.post("/api/tools/:toolName", async (request, response, next) => {
    const handler = toolHandlers[request.params.toolName];
    if (!Object.hasOwn(toolHandlers, request.params.toolName)) {
      return response.status(404).json({ error: "Tool not found" });
    }
    if (request.params.toolName === "place_order") {
      return response.status(403).json({ error: "Use the authenticated order approval flow before placing an order" });
    }
    try {
      const result = await handler(request.userProfile, request.body ?? {});
      response.json(result);
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/chat/stream", async (request, response, next) => {
    if (!process.env.GEMINI_API_KEY) {
      return response.status(503).json({ error: "AI chat is not configured. Set GEMINI_API_KEY on the server." });
    }
    const message = request.body?.message;
    const history = request.body?.history ?? [];
    if (typeof message !== "string" || !message.trim() || message.length > 2000) {
      return response.status(400).json({ error: "message must be a non-empty string of at most 2000 characters" });
    }
    if (!Array.isArray(history) || history.length > 30 || history.some((entry) =>
      !entry ||
      !["user", "model"].includes(entry.role) ||
      typeof entry.text !== "string" ||
      entry.text.length > 4000
    )) {
      return response.status(400).json({ error: "history must contain up to 30 user/model text messages" });
    }

    response.status(200);
    response.set({
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    response.flushHeaders();
    const token = /^Bearer ([A-Za-z0-9_-]+)$/.exec(request.get("authorization") ?? "")?.[1];
    let mcpClient;
    try {
      mcpClient = await connectAgentMcpClient({
        endpoint: `${request.protocol}://${request.get("host")}/mcp`,
        token,
      });
      await streamAgentResponse({
        response,
        user: request.userProfile,
        message: message.trim(),
        history,
        mcpClient,
        commerce,
      });
      response.end();
    } catch (error) {
      response.write(`event: error\ndata: ${JSON.stringify({ error: error.message })}\n\n`);
      response.end();
    } finally {
      if (mcpClient) await mcpClient.close();
    }
  });

  app.put("/api/profile", async (request, response, next) => {
    const profile = request.body ?? {};
    const merged = {
      diet: profile.diet ?? request.userProfile.diet,
      allergens: profile.allergens ?? request.userProfile.allergens,
      city: profile.city ?? request.userProfile.city,
      ...(profile.name !== undefined
        ? { name: profile.name }
        : request.userProfile.name === undefined ? {} : { name: request.userProfile.name }),
      ...(profile.address !== undefined
        ? { address: profile.address }
        : request.userProfile.address === undefined ? {} : { address: request.userProfile.address }),
      ...(profile.budget !== undefined && profile.budget !== null
        ? { budget: profile.budget }
        : request.userProfile.budget === undefined ? {} : { budget: request.userProfile.budget }),
    };
    const validationError = validateProfile(merged);
    if (validationError) return response.status(400).json({ error: validationError });
    Object.assign(request.userProfile, merged);
    if (profile.budget === null) delete request.userProfile.budget;
    try {
      const { id, ...userFields } = request.userProfile;
      await users.updateOne(
        { _id: id },
        {
          $set: userFields,
          ...(profile.budget === null ? { $unset: { budget: "" } } : {}),
        },
      );
      response.json(publicProfile(request.userProfile));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/restaurants", (request, response, next) => {
    try {
      const minRating = parseOptionalNumber(request.query.min_rating, "min_rating");
      const maxPriceBand = parseOptionalNumber(request.query.max_price_band, "max_price_band");
      const query = typeof request.query.q === "string" ? request.query.q.trim().toLowerCase() : "";
      const city = typeof request.query.city === "string"
        ? request.query.city.trim().toLowerCase()
        : request.userProfile.city.toLowerCase();
      const cuisine = typeof request.query.cuisine === "string" ? request.query.cuisine.trim().toLowerCase() : "";
      const openOnly = request.query.open_only === "true";
      const vegType = typeof request.query.veg_type === "string" ? request.query.veg_type : undefined;
      const minPrice = parseOptionalNumber(request.query.min_price, "min_price");
      const maxPrice = parseOptionalNumber(request.query.max_price, "max_price");

      const restaurants = catalog.restaurants.filter((restaurant) => {
        if (city && restaurant.city.toLowerCase() !== city) return false;
        if (cuisine && !restaurant.cuisine.toLowerCase().includes(cuisine)) return false;
        if (query && !`${restaurant.name} ${restaurant.cuisine} ${restaurant.description}`.toLowerCase().includes(query)) return false;
        if (minRating !== undefined && restaurant.rating < minRating) return false;
        if (maxPriceBand !== undefined && restaurant.price_band > maxPriceBand) return false;
        if (openOnly && !restaurant.is_open) return false;
        const eligibleDishes = (dishesByRestaurant.get(restaurant.id) ?? []).filter((dish) =>
          dishMatchesProfile(dish, request.userProfile) &&
          (!vegType || dish.veg_type === vegType)
        );
        if (eligibleDishes.length === 0) return false;
        const matchingPrice = eligibleDishes.some((dish) =>
          (minPrice === undefined || dish.price >= minPrice) &&
          (maxPrice === undefined || dish.price <= maxPrice)
        );
        if ((minPrice !== undefined || maxPrice !== undefined) && !matchingPrice) return false;
        return true;
      });

      response.json({ restaurants });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/restaurants/:restaurantId", (request, response) => {
    const restaurant = restaurantsById.get(request.params.restaurantId);
    if (!restaurant) return response.status(404).json({ error: "Restaurant not found" });
    response.json({ restaurant });
  });

  app.get("/api/restaurants/:restaurantId/menu", (request, response, next) => {
    try {
      const restaurant = restaurantsById.get(request.params.restaurantId);
      if (!restaurant) return response.status(404).json({ error: "Restaurant not found" });

      const maxPrice = parseOptionalNumber(request.query.max_price, "max_price");
      const maxSpiceLevel = parseOptionalNumber(request.query.max_spice_level, "max_spice_level");
      const excludedAllergens = new Set([
        ...(request.userProfile.allergens ?? []).map(normalizeAllergen),
        ...(typeof request.query.exclude_allergens === "string" ? request.query.exclude_allergens : "")
          .split(",")
          .map(normalizeAllergen)
          .filter(Boolean),
      ]);
      const vegType = typeof request.query.veg_type === "string" ? request.query.veg_type : undefined;
      const jainOnly = request.query.jain_friendly === "true";

      const items = (dishesByRestaurant.get(restaurant.id) ?? []).filter((dish) => {
        if (!dishMatchesProfile(dish, request.userProfile)) return false;
        if (maxPrice !== undefined && dish.price > maxPrice) return false;
        if (maxSpiceLevel !== undefined && dish.spice_level > maxSpiceLevel) return false;
        if (vegType && dish.veg_type !== vegType) return false;
        if (jainOnly && !dish.jain_friendly) return false;
        if (dish.allergens.some((allergen) => excludedAllergens.has(allergen.toLowerCase()))) return false;
        return true;
      });

      response.json({ restaurant, items });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/cart", async (request, response, next) => {
    try {
      response.json(await commerce.viewCart(request.userProfile));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/cart/items", async (request, response, next) => {
    try {
      response.status(201).json(await commerce.addToCart(
        request.userProfile,
        request.body?.dishId,
        request.body?.quantity ?? 1,
      ));
    } catch (error) {
      next(error);
    }
  });

  app.put("/api/cart/items/:dishId", async (request, response, next) => {
    try {
      response.json(await commerce.updateCartItem(
        request.userProfile,
        request.params.dishId,
        request.body?.quantity,
      ));
    } catch (error) {
      next(error);
    }
  });

  app.delete("/api/cart/items/:dishId", async (request, response, next) => {
    try {
      response.json(await commerce.removeCartItem(request.userProfile, request.params.dishId));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/orders/preview", async (request, response, next) => {
    try {
      response.json(await commerce.previewOrder(request.userProfile));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/orders/approve", async (request, response, next) => {
    try {
      if (request.body?.confirmed !== true) {
        return response.status(400).json({ error: "confirmed must be true after explicit user approval" });
      }
      response.json(await commerce.approveOrder(
        request.userProfile,
        request.body?.confirmationId,
      ));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/orders", async (request, response, next) => {
    try {
      response.status(201).json(await commerce.placeOrder(
        request.userProfile,
        request.body?.confirmationId,
        request.body?.approvalId,
      ));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/orders/:orderId", async (request, response, next) => {
    try {
      response.json(await commerce.getOrder(request.userProfile, request.params.orderId));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/orders/:orderId/cancel", async (request, response, next) => {
    try {
      response.json(await commerce.cancelOrder(request.userProfile, request.params.orderId));
    } catch (error) {
      next(error);
    }
  });

  app.all("/mcp", async (request, response, next) => {
    const authorization = request.get("authorization") ?? "";
    const match = /^Bearer ([A-Za-z0-9_-]+)$/.exec(authorization);
    try {
      const user = match ? await findUserByToken(match[1]) : undefined;
      if (!user) return response.status(401).json({ error: "Valid Bearer token required" });
      await handleMcpHttpRequest({ request, response, user, catalog, commerce });
    } catch (error) {
      next(error);
    }
  });

  app.use((error, _request, response, _next) => {
    if (response.headersSent) return;
    const status = Number.isInteger(error.status) ? error.status : 500;
    if (status >= 500) console.error(error);
    response.status(status).json({ error: status === 500 ? "Internal server error" : error.message });
  });

  app.locals.database = database;
  app.locals.close = async () => {
    if (connection) await connection.client.close();
  };
  return app;
}
