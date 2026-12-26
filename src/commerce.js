import { createHash, randomBytes, randomUUID } from "node:crypto";
import { dishMatchesProfile } from "./preferences.js";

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
      budget: cart.budget,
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
  constructor({
    database,
    restaurants,
    dishes,
    orderStageIntervalMs = 30_000,
    confirmationTtlMs = 5 * 60_000,
  }) {
    if (!database) throw new Error("Commerce requires a connected MongoDB database");
    this.database = database;
    this.carts = database.collection("carts");
    this.confirmations = database.collection("confirmations");
    this.orders = database.collection("orders");
    this.restaurantsById = new Map(restaurants.map((restaurant) => [restaurant.id, restaurant]));
    this.dishesById = new Map(dishes.map((dish) => [dish.id, dish]));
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

  async getCartItems(userId) {
    const cart = await this.carts.findOne({ userId });
    return new Map((cart?.items ?? []).map(({ dishId, quantity }) => [dishId, quantity]));
  }

  async saveCart(userId, items) {
    const entries = [...items].map(([dishId, quantity]) => ({ dishId, quantity }));
    if (entries.length === 0) {
      await this.carts.deleteOne({ userId });
    } else {
      await this.carts.updateOne(
        { userId },
        { $set: { items: entries, updatedAt: new Date() } },
        { upsert: true },
      );
    }
    await this.confirmations.updateMany(
      { userId, used: false },
      { $unset: { approvalId: "", approvedAt: "" } },
    );
  }

  async viewCart(user) {
    const cartItems = await this.getCartItems(user.id);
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

  async addToCart(user, dishId, quantity = 1) {
    if (typeof dishId !== "string" || !this.dishesById.has(dishId)) {
      throw httpError(404, "Dish not found");
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      throw httpError(400, "quantity must be an integer between 1 and 99");
    }
    const dish = this.dishesById.get(dishId);
    if (!dishMatchesProfile(dish, user)) {
      throw httpError(409, "Dish does not match the current dietary or allergen profile");
    }
    const cart = await this.getCartItems(user.id);
    const restaurantId = [...cart.keys()].map((id) => this.dishesById.get(id).restaurant_id)[0];
    if (restaurantId && restaurantId !== dish.restaurant_id) {
      throw httpError(409, "A cart can contain dishes from one restaurant at a time");
    }

    const nextQuantity = (cart.get(dishId) ?? 0) + quantity;
    if (nextQuantity > 99) throw httpError(400, "A dish quantity cannot exceed 99");
    cart.set(dishId, nextQuantity);
    await this.saveCart(user.id, cart);
    return this.viewCart(user);
  }

  async updateCartItem(user, dishId, quantity) {
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      throw httpError(400, "quantity must be an integer between 1 and 99");
    }
    const cart = await this.getCartItems(user.id);
    if (!cart.has(dishId)) throw httpError(404, "Cart item not found");
    cart.set(dishId, quantity);
    await this.saveCart(user.id, cart);
    return this.viewCart(user);
  }

  async removeCartItem(user, dishId) {
    const cart = await this.getCartItems(user.id);
    if (!cart.delete(dishId)) throw httpError(404, "Cart item not found");
    await this.saveCart(user.id, cart);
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

  async previewOrder(user) {
    const cart = await this.viewCart(user);
    if (cart.items.length === 0) throw httpError(400, "Cannot preview an empty cart");
    if (cart.items.some((item) => !dishMatchesProfile(this.dishesById.get(item.dishId), user))) {
      throw httpError(409, "Cart no longer matches the current dietary or allergen profile");
    }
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
    const now = new Date();
    const confirmationId = randomBytes(32).toString("base64url");
    await this.confirmations.insertOne({
      _id: confirmationId,
      userId: user.id,
      fingerprint: getCartFingerprint({ ...cart, address }),
      createdAt: now,
      expiresAt: new Date(now.getTime() + this.confirmationTtlMs),
      used: false,
      preview,
    });

    return {
      ...preview,
      confirmationId,
      expiresAt: new Date(now.getTime() + this.confirmationTtlMs).toISOString(),
    };
  }

  async getLatestConfirmation(user) {
    const confirmation = await this.confirmations.findOne(
      { userId: user.id, used: false, expiresAt: { $gt: new Date() } },
      { sort: { createdAt: -1 } },
    );
    if (!confirmation) return null;
    return {
      confirmationId: confirmation._id,
      expiresAt: confirmation.expiresAt.toISOString(),
      total: confirmation.preview.total,
      budget: confirmation.preview.budget,
      overBudget: confirmation.preview.overBudget,
    };
  }

  async approveOrder(user, confirmationId, { budgetAccepted = false } = {}) {
    if (typeof confirmationId !== "string") {
      throw httpError(400, "confirmationId is required");
    }
    const confirmation = await this.confirmations.findOne({
      _id: confirmationId,
      userId: user.id,
      used: false,
      expiresAt: { $gt: new Date() },
    });
    if (!confirmation) throw httpError(400, "Invalid or expired order preview");

    const cart = await this.viewCart(user);
    if (!cart.items.length) throw httpError(400, "Cannot approve an empty cart");
    if (cart.overBudget && budgetAccepted !== true) {
      throw httpError(400, "Order exceeds the budget; explicit budget acceptance is required");
    }
    const address = this.resolveDeliveryAddress(user, cart.restaurant);
    if (getCartFingerprint({ ...cart, address }) !== confirmation.fingerprint) {
      throw httpError(409, "Cart or delivery address changed; preview the order again");
    }

    const approvalId = randomBytes(32).toString("base64url");
    const result = await this.confirmations.updateOne(
      { _id: confirmationId, userId: user.id, used: false, expiresAt: { $gt: new Date() } },
      { $set: { approvalId, approvedAt: new Date(), budgetAccepted: cart.overBudget } },
    );
    if (result.modifiedCount !== 1) throw httpError(409, "Order preview is no longer available");
    return { confirmationId, approvalId };
  }

  async placeOrder(user, confirmationId, approvalId) {
    if (typeof confirmationId !== "string" || typeof approvalId !== "string") {
      throw httpError(400, "A valid confirmationId and approvalId are required");
    }
    const confirmation = await this.confirmations.findOne({ _id: confirmationId });
    if (!confirmation || confirmation.used || confirmation.expiresAt <= new Date()) {
      throw httpError(400, "Invalid or expired order preview");
    }
    if (confirmation.userId !== user.id) throw httpError(403, "Confirmation belongs to another user");
    if (confirmation.approvalId !== approvalId) {
      throw httpError(400, "Valid explicit approval is required for this order preview");
    }
    if (confirmation.preview.overBudget && confirmation.budgetAccepted !== true) {
      throw httpError(400, "Order exceeds the budget; explicit budget acceptance is required");
    }

    const cart = await this.viewCart(user);
    if (cart.items.length === 0) throw httpError(400, "Cannot place an order from an empty cart");
    if (cart.items.some((item) => !dishMatchesProfile(this.dishesById.get(item.dishId), user))) {
      throw httpError(409, "Cart no longer matches the current dietary or allergen profile");
    }
    if (!cart.restaurant.is_open) throw httpError(409, "Restaurant is closed and cannot accept orders");
    const address = this.resolveDeliveryAddress(user, cart.restaurant);
    if (getCartFingerprint({ ...cart, address }) !== confirmation.fingerprint) {
      throw httpError(409, "Cart or delivery address changed; preview the order again");
    }

    const used = await this.confirmations.updateOne(
      {
        _id: confirmationId,
        userId: user.id,
        used: false,
        expiresAt: { $gt: new Date() },
        approvalId,
      },
      { $set: { used: true, usedAt: new Date() } },
    );
    if (used.modifiedCount !== 1) throw httpError(400, "Order approval was already used");

    const now = new Date();
    const order = {
      id: randomUUID(),
      userId: user.id,
      restaurant: cart.restaurant,
      items: cart.items.map((item) => ({ ...item })),
      subtotal: cart.total,
      total: cart.total,
      overBudget: confirmation.preview.overBudget,
      address: confirmation.preview.address,
      etaMinutes: confirmation.preview.etaMinutes,
      status: ORDER_STATUSES[0],
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    await this.orders.insertOne({ _id: order.id, ...order, createdAt: now });
    await this.carts.deleteOne({ userId: user.id });
    return order;
  }

  async getOrder(user, orderId) {
    const order = await this.orders.findOne({ _id: orderId, userId: user.id });
    if (!order) throw httpError(404, "Order not found");
    const elapsed = Date.now() - Date.parse(order.createdAt);
    const statusIndex = Math.min(
      ORDER_STATUSES.length - 1,
      Math.floor(elapsed / this.orderStageIntervalMs),
    );
    const nextStatus = order.status !== "CANCELLED" && ORDER_STATUSES.indexOf(order.status) < statusIndex
      ? ORDER_STATUSES[statusIndex]
      : order.status;
    if (nextStatus !== order.status) {
      order.status = nextStatus;
      order.updatedAt = new Date().toISOString();
      await this.orders.updateOne(
        { _id: orderId, userId: user.id },
        { $set: { status: order.status, updatedAt: order.updatedAt } },
      );
    }
    return { ...order, _id: undefined, createdAt: new Date(order.createdAt).toISOString() };
  }

  async cancelOrder(user, orderId) {
    const order = await this.getOrder(user, orderId);
    if (!["PLACED", "ACCEPTED"].includes(order.status)) {
      throw httpError(409, `Order cannot be cancelled while ${order.status}`);
    }
    const updatedAt = new Date().toISOString();
    const result = await this.orders.updateOne(
      { _id: orderId, userId: user.id, status: { $in: ["PLACED", "ACCEPTED"] } },
      { $set: { status: "CANCELLED", updatedAt } },
    );
    if (result.modifiedCount !== 1) throw httpError(409, "Order status changed; it can no longer be cancelled");
    return { ...order, status: "CANCELLED", updatedAt };
  }
}

export const orderStatuses = ORDER_STATUSES;
