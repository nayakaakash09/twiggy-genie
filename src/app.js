import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";

const rootDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const validDiets = new Set(["veg", "nonveg", "jain"]);

async function loadCatalog() {
  const [restaurants, dishes] = await Promise.all([
    readFile(path.join(rootDirectory, "restaurants.json"), "utf8").then(JSON.parse),
    readFile(path.join(rootDirectory, "dishes.json"), "utf8").then(JSON.parse),
  ]);

  if (!Array.isArray(restaurants) || !Array.isArray(dishes)) {
    throw new Error("restaurants.json and dishes.json must contain JSON arrays");
  }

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

export async function createApp() {
  const catalog = await loadCatalog();
  const usersByToken = new Map();
  const restaurantsById = new Map(catalog.restaurants.map((item) => [item.id, item]));
  const dishesByRestaurant = new Map();

  for (const dish of catalog.dishes) {
    const menu = dishesByRestaurant.get(dish.restaurant_id) ?? [];
    menu.push(dish);
    dishesByRestaurant.set(dish.restaurant_id, menu);
  }

  const app = express();
  app.use(express.json({ limit: "32kb" }));

  app.get("/api/health", (_request, response) => {
    response.json({ status: "ok" });
  });

  app.post("/api/eval/token", (request, response) => {
    const profile = request.body;
    if (!profile || typeof profile !== "object" || Array.isArray(profile)) {
      return response.status(400).json({ error: "A JSON profile is required" });
    }

    if (!validDiets.has(profile.diet)) {
      return response.status(400).json({ error: "diet must be veg, nonveg, or jain" });
    }
    if (typeof profile.city !== "string" || !profile.city.trim()) {
      return response.status(400).json({ error: "city is required" });
    }
    if (profile.allergens !== undefined && (
      !Array.isArray(profile.allergens) ||
      profile.allergens.some((allergen) => typeof allergen !== "string")
    )) {
      return response.status(400).json({ error: "allergens must be an array of strings" });
    }
    if (profile.budget !== undefined && (
      typeof profile.budget !== "number" ||
      !Number.isFinite(profile.budget) ||
      profile.budget < 0
    )) {
      return response.status(400).json({ error: "budget must be a non-negative number" });
    }

    const token = randomBytes(32).toString("base64url");
    usersByToken.set(token, {
      id: randomUUID(),
      diet: profile.diet,
      allergens: [...new Set((profile.allergens ?? []).map((allergen) => allergen.toLowerCase()))],
      city: profile.city.trim(),
      ...(profile.budget === undefined ? {} : { budget: profile.budget }),
    });

    return response.status(201).json({ token });
  });

  app.use("/api", (request, response, next) => {
    if (request.path === "/health" || request.path === "/eval/token") return next();
    const authorization = request.get("authorization") ?? "";
    const match = /^Bearer ([A-Za-z0-9_-]+)$/.exec(authorization);
    const profile = match ? usersByToken.get(match[1]) : undefined;
    if (!profile) return response.status(401).json({ error: "Valid Bearer token required" });
    request.userProfile = profile;
    next();
  });

  app.get("/api/profile", (request, response) => {
    response.json({ id: request.userProfile.id, ...request.userProfile });
  });

  app.get("/api/restaurants", (request, response, next) => {
    try {
      const minRating = parseOptionalNumber(request.query.min_rating, "min_rating");
      const maxPriceBand = parseOptionalNumber(request.query.max_price_band, "max_price_band");
      const query = typeof request.query.q === "string" ? request.query.q.trim().toLowerCase() : "";
      const city = typeof request.query.city === "string" ? request.query.city.trim().toLowerCase() : "";
      const cuisine = typeof request.query.cuisine === "string" ? request.query.cuisine.trim().toLowerCase() : "";
      const openOnly = request.query.open_only === "true";

      const restaurants = catalog.restaurants.filter((restaurant) => {
        if (city && restaurant.city.toLowerCase() !== city) return false;
        if (cuisine && !restaurant.cuisine.toLowerCase().includes(cuisine)) return false;
        if (query && !`${restaurant.name} ${restaurant.cuisine} ${restaurant.description}`.toLowerCase().includes(query)) return false;
        if (minRating !== undefined && restaurant.rating < minRating) return false;
        if (maxPriceBand !== undefined && restaurant.price_band > maxPriceBand) return false;
        if (openOnly && !restaurant.is_open) return false;
        return true;
      });

      response.json({ restaurants });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/restaurants/:restaurantId/menu", (request, response, next) => {
    try {
      const restaurant = restaurantsById.get(request.params.restaurantId);
      if (!restaurant) return response.status(404).json({ error: "Restaurant not found" });

      const maxPrice = parseOptionalNumber(request.query.max_price, "max_price");
      const maxSpiceLevel = parseOptionalNumber(request.query.max_spice_level, "max_spice_level");
      const excludedAllergens = new Set(
        (typeof request.query.exclude_allergens === "string" ? request.query.exclude_allergens : "")
          .split(",")
          .map((item) => item.trim().toLowerCase())
          .filter(Boolean),
      );
      const vegType = typeof request.query.veg_type === "string" ? request.query.veg_type : undefined;
      const jainOnly = request.query.jain_friendly === "true";

      const items = (dishesByRestaurant.get(restaurant.id) ?? []).filter((dish) => {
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

  app.use((error, _request, response, _next) => {
    if (response.headersSent) return;
    const status = Number.isInteger(error.status) ? error.status : 500;
    if (status >= 500) console.error(error);
    response.status(status).json({ error: status === 500 ? "Internal server error" : error.message });
  });

  return app;
}
