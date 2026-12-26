import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { dishMatchesProfile, normalizeAllergen } from "./preferences.js";

function createToolResult(value) {
  return {
    content: [{ type: "text", text: JSON.stringify(value) }],
    structuredContent: { data: value },
  };
}

function createToolError(error) {
  return {
    isError: true,
    content: [{ type: "text", text: error.message }],
  };
}

export function createToolHandlers({ catalog, commerce }) {
  const dishesByRestaurant = new Map();
  for (const dish of catalog.dishes) {
    const dishes = dishesByRestaurant.get(dish.restaurant_id) ?? [];
    dishes.push(dish);
    dishesByRestaurant.set(dish.restaurant_id, dishes);
  }

  return {
    search_restaurants: (user, filters = {}) => {
      const query = filters.q?.trim().toLowerCase() ?? "";
      const city = (filters.city ?? user.city)?.trim().toLowerCase();
      const cuisine = filters.cuisine?.trim().toLowerCase();
      const excludedAllergens = new Set((filters.exclude_allergens ?? []).map(normalizeAllergen));
      const restaurants = catalog.restaurants.filter((restaurant) => {
        if (city && restaurant.city.toLowerCase() !== city) return false;
        if (cuisine && !restaurant.cuisine.toLowerCase().includes(cuisine)) return false;
        if (query && !`${restaurant.name} ${restaurant.cuisine} ${restaurant.description}`.toLowerCase().includes(query)) return false;
        if (filters.min_rating !== undefined && restaurant.rating < filters.min_rating) return false;
        if (filters.max_price_band !== undefined && restaurant.price_band > filters.max_price_band) return false;
        if (filters.open_only && !restaurant.is_open) return false;
        const eligibleDishes = (dishesByRestaurant.get(restaurant.id) ?? []).filter((dish) =>
          dishMatchesProfile(dish, user) &&
          (!filters.veg_type || dish.veg_type === filters.veg_type) &&
          (!filters.jain_friendly || dish.jain_friendly) &&
          (filters.max_spice_level === undefined || dish.spice_level <= filters.max_spice_level) &&
          (filters.min_price === undefined || dish.price >= filters.min_price) &&
          (filters.max_price === undefined || dish.price <= filters.max_price) &&
          !dish.allergens.some((allergen) => excludedAllergens.has(normalizeAllergen(allergen)))
        );
        return eligibleDishes.length > 0;
      });
      return { restaurants };
    },
    get_menu: (user, { restaurant_id, max_price, max_spice_level, veg_type, jain_friendly, exclude_allergens = [] }) => {
      const restaurant = catalog.restaurants.find((item) => item.id === restaurant_id);
      if (!restaurant) {
        const error = new Error("Restaurant not found");
        error.status = 404;
        throw error;
      }
      const excludedAllergens = new Set(exclude_allergens.map(normalizeAllergen));
      const items = (dishesByRestaurant.get(restaurant_id) ?? []).filter((dish) =>
        dishMatchesProfile(dish, user) &&
        (max_price === undefined || dish.price <= max_price) &&
        (max_spice_level === undefined || dish.spice_level <= max_spice_level) &&
        (!veg_type || dish.veg_type === veg_type) &&
        (!jain_friendly || dish.jain_friendly) &&
        !dish.allergens.some((allergen) => excludedAllergens.has(normalizeAllergen(allergen)))
      );
      return { restaurant, items };
    },
    add_to_cart: (user, { dish_id, quantity = 1 }) => commerce.addToCart(user, dish_id, quantity),
    view_cart: (user) => commerce.viewCart(user),
    preview_order: (user) => commerce.previewOrder(user),
    place_order: (user, { confirmation_id, approval_id }) =>
      commerce.placeOrder(user, confirmation_id, approval_id),
    track_order: (user, { order_id }) => commerce.getOrder(user, order_id),
    cancel_order: (user, { order_id }) => commerce.cancelOrder(user, order_id),
  };
}

export function createTwiggyMcpServer({ user, catalog, commerce }) {
  const server = new McpServer({
    name: "twiggy-genie",
    version: "1.0.0",
  });
  const handlers = createToolHandlers({ catalog, commerce });
  const restaurantSchema = z.object({
    id: z.string(),
    name: z.string(),
    city: z.string(),
    cuisine: z.string(),
    description: z.string(),
    lat: z.number(),
    lng: z.number(),
    rating: z.number(),
    open_hours: z.string(),
    is_open: z.boolean(),
    price_band: z.number(),
  });
  const dishSchema = z.object({
    id: z.string(),
    restaurant_id: z.string(),
    name: z.string(),
    veg_type: z.enum(["veg", "egg", "nonveg"]),
    jain_friendly: z.boolean(),
    spice_level: z.number(),
    allergens: z.array(z.string()),
    price: z.number(),
    prep_minutes: z.number(),
    rating: z.number(),
  });
  const cartItemSchema = z.object({
    dishId: z.string(),
    name: z.string(),
    restaurantId: z.string(),
    quantity: z.number(),
    unitPrice: z.number(),
    lineTotal: z.number(),
    vegType: z.enum(["veg", "egg", "nonveg"]),
    jainFriendly: z.boolean(),
    spiceLevel: z.number(),
    allergens: z.array(z.string()),
  });
  const addressSchema = z.object({
    label: z.string().optional(),
    city: z.string(),
    lat: z.number(),
    lng: z.number(),
    locationSource: z.enum(["profile_address", "city_center_estimate"]),
    distanceKm: z.number(),
  });
  const orderSchema = z.object({
    id: z.string(),
    userId: z.string(),
    restaurant: restaurantSchema,
    items: z.array(cartItemSchema),
    subtotal: z.number(),
    total: z.number(),
    overBudget: z.boolean().optional(),
    address: addressSchema,
    etaMinutes: z.number(),
    status: z.enum(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"]),
    createdAt: z.string(),
    updatedAt: z.string(),
  });
  const cartSchema = z.object({
    userId: z.string(),
    restaurant: restaurantSchema.nullable(),
    items: z.array(cartItemSchema),
    total: z.number(),
    budget: z.number().nullable(),
    overBudget: z.boolean(),
  });

  const register = (name, description, inputSchema, resultSchema, handler) => {
    server.registerTool(
      name,
      { description, inputSchema, outputSchema: { data: resultSchema } },
      async (arguments_) => {
        try {
          return createToolResult(await handler(user, arguments_ ?? {}));
        } catch (error) {
          return createToolError(error);
        }
      },
    );
  };

  register("search_restaurants", "Search restaurants by location, cuisine, rating, price, availability, and vegetarian menu options.", {
    q: z.string().optional(),
    city: z.string().optional(),
    cuisine: z.string().optional(),
    min_rating: z.number().min(0).max(5).optional(),
    max_price_band: z.number().int().min(1).max(4).optional(),
    min_price: z.number().nonnegative().optional(),
    max_price: z.number().nonnegative().optional(),
    veg_type: z.enum(["veg", "egg", "nonveg"]).optional(),
    jain_friendly: z.boolean().optional(),
    max_spice_level: z.number().min(0).max(5).optional(),
    exclude_allergens: z.array(z.string()).optional(),
    open_only: z.boolean().optional(),
  }, z.object({ restaurants: z.array(restaurantSchema) }), handlers.search_restaurants);

  register("get_menu", "Get a restaurant menu with optional diet, allergen, spice, and price filters.", {
    restaurant_id: z.string(),
    max_price: z.number().nonnegative().optional(),
    max_spice_level: z.number().min(0).max(5).optional(),
    veg_type: z.enum(["veg", "egg", "nonveg"]).optional(),
    jain_friendly: z.boolean().optional(),
    exclude_allergens: z.array(z.string()).optional(),
  }, z.object({ restaurant: restaurantSchema, items: z.array(dishSchema) }), handlers.get_menu);

  register("add_to_cart", "Add a dish and quantity to the authenticated user's cart.", {
    dish_id: z.string(),
    quantity: z.number().int().min(1).max(99).optional(),
  }, cartSchema, handlers.add_to_cart);

  register("view_cart", "View the authenticated user's cart and server-calculated total.", {}, cartSchema, handlers.view_cart);
  register("preview_order", "Validate the current cart and create an expiring confirmation ID.", {}, z.object({
    userId: z.string(),
    restaurant: restaurantSchema,
    items: z.array(cartItemSchema),
    subtotal: z.number(),
    total: z.number(),
    budget: z.number().nullable(),
    overBudget: z.boolean(),
    address: addressSchema,
    etaMinutes: z.number(),
    prepMinutes: z.number(),
    travelMinutes: z.number(),
    confirmationId: z.string(),
    expiresAt: z.string(),
  }), handlers.preview_order);
  register("place_order", "Place an order using its valid preview confirmation ID and separate explicit user approval.", {
    confirmation_id: z.string(),
    approval_id: z.string(),
  }, orderSchema, handlers.place_order);
  register("track_order", "Get the current status for an order owned by the authenticated user.", {
    order_id: z.string(),
  }, orderSchema, handlers.track_order);
  register("cancel_order", "Cancel an eligible order owned by the authenticated user.", {
    order_id: z.string(),
  }, orderSchema, handlers.cancel_order);

  return server;
}

export async function handleMcpHttpRequest({ request, response, user, catalog, commerce }) {
  const server = createTwiggyMcpServer({ user, catalog, commerce });
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(request, response, request.body);
  } finally {
    await server.close();
  }
}