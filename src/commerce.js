import { createHash, randomUUID } from "node:crypto";

const ORDER_STATUSES = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
];

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function getCartFingerprint(cart) {
  return createHash("sha256")
    .update(JSON.stringify({
      restaurantId: cart.restaurant.id,
      items: cart.items.map(({ dishId, quantity, unitPrice }) => ({ dishId, quantity, unitPrice })),
      total: cart.total,
      address: cart.address,
    }))
    .digest("hex");
}

function haversineDistanceKm(from, to) {
  const radians = (degrees) => degrees * Math.PI / 180;
  const latDistance = radians(to.lat - from.lat);
  const lngDistance = radians(to.lng - from.lng);
  const value = Math.sin(latDistance / 2) ** 2 +
    Math.cos(radians(from.lat)) * Math.cos(radians(to.lat)) *
    Math.sin(lngDistance / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

export class Commerce {
  constructor({ restaurants, dishes, orderStageIntervalMs = 30_000, confirmationTtlMs = 5 * 60_000 }) {
    this.restaurantsById = new Map(restaurants.map((restaurant) => [restaurant.id, restaurant]));
    this.dishesById = new Map(dishes.map((dish) => [dish.id, dish]));
    this.cartsByUser = new Map();
    this.ordersById = new Map();
    this.confirmationsById = new Map();
    this.orderStageIntervalMs = orderStageIntervalMs;
    this.confirmationTtlMs = confirmationTtlMs;
    this.cityCenters = new Map();

    for (const restaurant of restaurants) {
      const center = this.cityCenters.get(restaurant.city) ?? { lat: 0, lng: 0, count: 0 };
      center.lat += restaurant.lat;
      center.lng += restaurant.lng;
      center.count += 1;
      this.cityCenters.set(restaurant.city, center);
    }

    for (const center of this.cityCenters.values()) {
      center.lat /= center.count;
      center.lng /= center.count;
      delete center.count;
    }
  }

  getCartItems(userId) {
    if (!this.cartsByUser.has(userId)) this.cartsByUser.set(userId, new Map());
    return this.cartsByUser.get(userId);
  }

  viewCart(user) {
    const cartItems = this.getCartItems(user.id);
    const items = [...cartItems.entries()].map(([dishId, quantity]) => {
      const dish = this.dishesById.get(dishId);
      return {
        dishId,
        name: dish.name,
        restaurantId: dish.restaurant_id,
        quantity,
        unitPrice: dish.price,
        lineTotal: dish.price * quantity,
        vegType: dish.veg_type,
        jainFriendly: dish.jain_friendly,
        spiceLevel: dish.spice_level,
        allergens: dish.allergens,
      };
    });
    const total = items.reduce((sum, item) => sum + item.lineTotal, 0);
    const restaurantId = items[0]?.restaurantId;

    return {
      userId: user.id,
      restaurant: restaurantId ? this.restaurantsById.get(restaurantId) : null,
      items,
      total,
      budget: user.budget ?? null,
      overBudget: user.budget !== undefined && total > user.budget,
    };
  }

  addToCart(user, dishId, quantity = 1) {
    if (typeof dishId !== "string" || !this.dishesById.has(dishId)) {
      throw httpError(404, "Dish not found");
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      throw httpError(400, "quantity must be an integer between 1 and 99");
    }
    const dish = this.dishesById.get(dishId);
    const cart = this.getCartItems(user.id);
    const restaurantId = [...cart.keys()].map((id) => this.dishesById.get(id).restaurant_id)[0];
    if (restaurantId && restaurantId !== dish.restaurant_id) {
      throw httpError(409, "A cart can contain dishes from one restaurant at a time");
    }

    const nextQuantity = (cart.get(dishId) ?? 0) + quantity;
    if (nextQuantity > 99) throw httpError(400, "A dish quantity cannot exceed 99");
    cart.set(dishId, nextQuantity);
    return this.viewCart(user);
  }

  updateCartItem(user, dishId, quantity) {
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      throw httpError(400, "quantity must be an integer between 1 and 99");
    }
    const cart = this.getCartItems(user.id);
    if (!cart.has(dishId)) throw httpError(404, "Cart item not found");
    cart.set(dishId, quantity);
    return this.viewCart(user);
  }

  removeCartItem(user, dishId) {
    const cart = this.getCartItems(user.id);
    if (!cart.delete(dishId)) throw httpError(404, "Cart item not found");
    return this.viewCart(user);
  }

  resolveDeliveryAddress(user, restaurant) {
    const address = user.address && typeof user.address === "object" ? user.address : {};
    const city = address.city ?? user.city;
    const hasCoordinates = Number.isFinite(address.lat) && Number.isFinite(address.lng);
    const cityCenter = this.cityCenters.get(city);
    const destination = hasCoordinates ? { lat: address.lat, lng: address.lng } : cityCenter;
    if (!destination) throw httpError(400, "A delivery address or supported city is required");

    return {
      ...(typeof user.address === "string" ? { label: user.address } : {}),
      ...(typeof address.label === "string" ? { label: address.label } : {}),
      city,
      lat: destination.lat,
      lng: destination.lng,
      locationSource: hasCoordinates ? "profile_address" : "city_center_estimate",
      distanceKm: Number(haversineDistanceKm(restaurant, destination).toFixed(2)),
    };
  }

  previewOrder(user) {
    const cart = this.viewCart(user);
    if (cart.items.length === 0) throw httpError(400, "Cannot preview an empty cart");
    if (!cart.restaurant.is_open) throw httpError(409, "Restaurant is closed and cannot accept orders");

    const address = this.resolveDeliveryAddress(user, cart.restaurant);
    const prepMinutes = Math.max(...cart.items.map((item) =>
      this.dishesById.get(item.dishId).prep_minutes
    ));
    const travelMinutes = Math.ceil(address.distanceKm / 20 * 60);
    const preview = {
      userId: user.id,
      restaurant: cart.restaurant,
      items: cart.items,
      subtotal: cart.total,
      total: cart.total,
      budget: cart.budget,
      overBudget: cart.overBudget,
      address,
      etaMinutes: prepMinutes + travelMinutes,
      prepMinutes,
      travelMinutes,
    };
    const now = Date.now();
    for (const [id, confirmation] of this.confirmationsById) {
      if (confirmation.used || confirmation.expiresAt <= now) this.confirmationsById.delete(id);
    }
    const confirmationId = randomUUID();

    this.confirmationsById.set(confirmationId, {
      userId: user.id,
      fingerprint: getCartFingerprint({ ...cart, address }),
      expiresAt: now + this.confirmationTtlMs,
      used: false,
      preview,
    });

    return {
      ...preview,
      confirmationId,
      expiresAt: new Date(now + this.confirmationTtlMs).toISOString(),
    };
  }

  placeOrder(user, confirmationId) {
    if (typeof confirmationId !== "string") throw httpError(400, "confirmationId is required");
    const confirmation = this.confirmationsById.get(confirmationId);
    if (!confirmation || confirmation.used) throw httpError(400, "Invalid or already used confirmation");
    if (confirmation.userId !== user.id) throw httpError(403, "Confirmation belongs to another user");
    if (confirmation.expiresAt <= Date.now()) {
      this.confirmationsById.delete(confirmationId);
      throw httpError(400, "Confirmation has expired; preview the order again");
    }

    const cart = this.viewCart(user);
    if (cart.items.length === 0) throw httpError(400, "Cannot place an order from an empty cart");
    if (!cart.restaurant.is_open) throw httpError(409, "Restaurant is closed and cannot accept orders");
    const address = this.resolveDeliveryAddress(user, cart.restaurant);
    if (getCartFingerprint({ ...cart, address }) !== confirmation.fingerprint) {
      throw httpError(409, "Cart or delivery address changed; preview the order again");
    }

    confirmation.used = true;
    const order = {
      id: randomUUID(),
      userId: user.id,
      restaurant: cart.restaurant,
      items: cart.items.map((item) => ({ ...item })),
      subtotal: cart.total,
      total: cart.total,
      address: confirmation.preview.address,
      etaMinutes: confirmation.preview.etaMinutes,
      status: ORDER_STATUSES[0],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.ordersById.set(order.id, order);
    this.getCartItems(user.id).clear();
    return order;
  }

  getOrder(user, orderId) {
    const order = this.ordersById.get(orderId);
    if (!order || order.userId !== user.id) throw httpError(404, "Order not found");
    const elapsed = Date.now() - Date.parse(order.createdAt);
    const statusIndex = Math.min(
      ORDER_STATUSES.length - 1,
      Math.floor(elapsed / this.orderStageIntervalMs),
    );
    if (order.status !== "CANCELLED" && ORDER_STATUSES.indexOf(order.status) < statusIndex) {
      order.status = ORDER_STATUSES[statusIndex];
      order.updatedAt = new Date().toISOString();
    }
    return { ...order };
  }

  cancelOrder(user, orderId) {
    const order = this.getOrder(user, orderId);
    if (!["PLACED", "ACCEPTED"].includes(order.status)) {
      throw httpError(409, `Order cannot be cancelled while ${order.status}`);
    }
    const storedOrder = this.ordersById.get(orderId);
    storedOrder.status = "CANCELLED";
    storedOrder.updatedAt = new Date().toISOString();
    return { ...storedOrder };
  }
}

export const orderStatuses = ORDER_STATUSES;