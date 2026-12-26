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
          (filters.max_price === undefined || dish.price <= filters.max_price)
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
    place_order: (user, { confirmation_id }) => commerce.placeOrder(user, confirmation_id),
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
  const outputSchema = { data: z.record(z.string(), z.unknown()) };

  const register = (name, description, inputSchema, handler) => {
    server.registerTool(
      name,
      { description, inputSchema, outputSchema },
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
    max_price: z.number().nonnegative().optional(),
    veg_type: z.enum(["veg", "egg", "nonveg"]).optional(),
    open_only: z.boolean().optional(),
  }, handlers.search_restaurants);

  register("get_menu", "Get a restaurant menu with optional diet, allergen, spice, and price filters.", {
    restaurant_id: z.string(),
    max_price: z.number().nonnegative().optional(),
    max_spice_level: z.number().min(0).max(5).optional(),
    veg_type: z.enum(["veg", "egg", "nonveg"]).optional(),
    jain_friendly: z.boolean().optional(),
    exclude_allergens: z.array(z.string()).optional(),
  }, handlers.get_menu);

  register("add_to_cart", "Add a dish and quantity to the authenticated user's cart.", {
    dish_id: z.string(),
    quantity: z.number().int().min(1).max(99).optional(),
  }, handlers.add_to_cart);

  register("view_cart", "View the authenticated user's cart and server-calculated total.", {}, handlers.view_cart);
  register("preview_order", "Validate the current cart and create an expiring confirmation ID.", {}, handlers.preview_order);
  register("place_order", "Place an order using its valid, unused preview confirmation ID.", {
    confirmation_id: z.string(),
  }, handlers.place_order);
  register("track_order", "Get the current status for an order owned by the authenticated user.", {
    order_id: z.string(),
  }, handlers.track_order);
  register("cancel_order", "Cancel an eligible order owned by the authenticated user.", {
    order_id: z.string(),
  }, handlers.cancel_order);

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