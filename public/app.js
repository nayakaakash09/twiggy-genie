const authScreen = document.querySelector("#auth-screen");
const appScreen = document.querySelector("#app-screen");
const authError = document.querySelector("#auth-error");
const chatError = document.querySelector("#chat-error");
const tokenStorageKey = "twiggy-genie-token";
const chatHistory = [];
let token = localStorage.getItem(tokenStorageKey);
let profile;
let previewSnapshot;
let toastTimer;

function showToast(message) {
  const toast = document.querySelector("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 2800);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status})`);
  return body;
}

function renderMessage(text, role, container = document.querySelector("#chat-messages")) {
  const message = document.createElement("div");
  message.className = `chat-message ${role === "user" ? "user-message" : "genie-message"}`;
  const content = document.createElement("p");
  content.textContent = text;
  const label = document.createElement("span");
  label.className = "message-time";
  label.textContent = role === "user" ? "YOU" : "GENIE";
  message.append(content, label);
  container.append(message);
  container.scrollTop = container.scrollHeight;
  return content;
}

function addToolActivity(name, detail) {
  const activity = document.createElement("div");
  activity.className = "tool-activity";
  activity.textContent = `${name}${detail ? ` · ${detail}` : " · working"}`;
  document.querySelector("#chat-messages").append(activity);
}

async function loadProfile() {
  profile = await api("/api/profile");
  document.querySelector("#profile-chip").textContent =
    `${profile.name || "Welcome"} · ${profile.diet} · ${profile.city}`;
  const { cities } = await api("/api/cities");
  for (const selector of ["#city-filter", "#profile-city"]) {
    const city = document.querySelector(selector);
    city.replaceChildren();
    for (const name of cities) {
      const option = document.createElement("option");
      option.value = name;
      option.textContent = name;
      option.selected = name === profile.city;
      city.append(option);
    }
  }
  const preferences = document.querySelector("#preferences-form");
  preferences.elements.diet.value = profile.diet;
  preferences.elements.allergens.value = (profile.allergens ?? []).join(", ");
  preferences.elements.budget.value = profile.budget ?? "";
  preferences.elements.address.value = typeof profile.address === "string"
    ? profile.address
    : profile.address?.label ?? "";
  await Promise.all([loadRestaurants(), refreshCart()]);
}

function setAuthenticated(isAuthenticated) {
  authScreen.classList.toggle("hidden", isAuthenticated);
  appScreen.classList.toggle("hidden", !isAuthenticated);
}

async function authenticateWithToken(newToken) {
  token = newToken;
  localStorage.setItem(tokenStorageKey, token);
  await loadProfile();
  setAuthenticated(true);
}

function renderRestaurants(restaurants) {
  const target = document.querySelector("#restaurant-results");
  target.replaceChildren();
  if (!restaurants.length) {
    const empty = document.createElement("p");
    empty.className = "empty-cart";
    empty.textContent = "No matches just yet. Try another dish or cuisine.";
    target.append(empty);
    return;
  }
  for (const restaurant of restaurants) {
    const card = document.createElement("article");
    card.className = "restaurant-card";
    const art = document.createElement("div");
    art.className = "restaurant-art";
    art.setAttribute("aria-hidden", "true");
    art.textContent = restaurant.cuisine.includes("South") ? "🥘" : "🍽";
    const info = document.createElement("div");
    info.className = "restaurant-info";
    const name = document.createElement("h3");
    name.textContent = restaurant.name;
    const description = document.createElement("p");
    description.textContent = `${restaurant.cuisine} · ${restaurant.city}`;
    const meta = document.createElement("p");
    meta.className = "restaurant-meta";
    meta.textContent = `★ ${restaurant.rating} · ${restaurant.is_open ? "Open now" : "Closed"} · ₹`.repeat(1) +
      `${restaurant.price_band}`;
    info.append(name, description, meta);
    const menuButton = document.createElement("button");
    menuButton.className = "button button-quiet";
    menuButton.type = "button";
    menuButton.textContent = "Menu";
    menuButton.addEventListener("click", () => loadMenu(restaurant));
    card.append(art, info, menuButton);
    target.append(card);
  }
}

async function loadRestaurants() {
  const args = {
    city: document.querySelector("#city-filter").value || profile.city,
    q: document.querySelector("#search-query").value.trim() || undefined,
    cuisine: document.querySelector("#cuisine-filter").value.trim() || undefined,
    max_price: Number(document.querySelector("#price-filter").value) || undefined,
    veg_type: profile.diet === "jain" ? "veg" : profile.diet,
    open_only: true,
  };
  try {
    const result = await api("/api/tools/search_restaurants", {
      method: "POST",
      body: JSON.stringify(args),
    });
    renderRestaurants(result.restaurants);
  } catch (error) {
    showToast(error.message);
  }
}

async function loadMenu(restaurant) {
  const target = document.querySelector("#menu-results");
  target.classList.remove("hidden");
  target.replaceChildren();
  const heading = document.createElement("div");
  heading.className = "menu-title";
  const title = document.createElement("h3");
  title.textContent = `${restaurant.name} menu`;
  const close = document.createElement("button");
  close.className = "text-button";
  close.type = "button";
  close.textContent = "Close";
  close.addEventListener("click", () => target.classList.add("hidden"));
  heading.append(title, close);
  target.append(heading);
  try {
    const menu = await api("/api/tools/get_menu", {
      method: "POST",
      body: JSON.stringify({
        restaurant_id: restaurant.id,
        ...(profile.diet === "veg" ? { veg_type: "veg" } : {}),
        ...(profile.diet === "jain" ? { veg_type: "veg", jain_friendly: true } : {}),
        exclude_allergens: profile.allergens ?? [],
      }),
    });
    for (const dish of menu.items) {
      const row = document.createElement("div");
      row.className = "dish-row";
      const details = document.createElement("div");
      const dishName = document.createElement("h4");
      dishName.textContent = dish.name;
      const meta = document.createElement("p");
      meta.textContent = `${dish.veg_type} · spice ${dish.spice_level}/5 · ${dish.prep_minutes} min`;
      const price = document.createElement("span");
      price.className = "dish-price";
      price.textContent = `₹${dish.price} · ★ ${dish.rating}`;
      details.append(dishName, meta, price);
      const add = document.createElement("button");
      add.className = "add-dish";
      add.type = "button";
      add.textContent = "+";
      add.setAttribute("aria-label", `Add ${dish.name} to cart`);
      add.addEventListener("click", () => addDish(dish));
      row.append(details, add);
      target.append(row);
    }
    if (!menu.items.length) {
      const empty = document.createElement("p");
      empty.className = "empty-cart";
      empty.textContent = "No dishes match your current preferences at this restaurant.";
      target.append(empty);
    }
  } catch (error) {
    showToast(error.message);
  }
}

async function addDish(dish) {
  try {
    const cart = await api("/api/tools/add_to_cart", {
      method: "POST",
      body: JSON.stringify({ dish_id: dish.id, quantity: 1 }),
    });
    renderCart(cart);
    showToast(`${dish.name} added to your cart`);
  } catch (error) {
    showToast(error.message);
  }
}

async function refreshCart() {
  const cart = await api("/api/tools/view_cart", { method: "POST", body: "{}" });
  renderCart(cart);
}

function renderCart(cart) {
  const target = document.querySelector("#cart-items");
  target.replaceChildren();
  const count = cart.items.reduce((sum, item) => sum + item.quantity, 0);
  document.querySelector("#cart-count").textContent = count;
  document.querySelector("#cart-total").textContent = `₹${cart.total}`;
  document.querySelector("#preview-order").disabled = cart.items.length === 0;
  const budgetWarning = document.querySelector("#budget-warning");
  budgetWarning.classList.toggle("hidden", !cart.overBudget);
  budgetWarning.textContent = cart.overBudget
    ? `This cart is above your ₹${cart.budget} default budget. You can still review it; Genie won't change it for you.`
    : "";
  if (!cart.items.length) {
    const empty = document.createElement("div");
    empty.className = "empty-cart";
    const icon = document.createElement("span");
    icon.textContent = "♡";
    const text = document.createElement("span");
    text.textContent = "Your cart is waiting for something delicious.";
    empty.append(icon, text);
    target.append(empty);
    return;
  }
  for (const item of cart.items) {
    const row = document.createElement("article");
    row.className = "cart-item";
    const details = document.createElement("div");
    const title = document.createElement("h3");
    title.textContent = item.name;
    const price = document.createElement("p");
    price.textContent = `₹${item.unitPrice} each`;
    details.append(title, price);
    const lineTotal = document.createElement("strong");
    lineTotal.className = "cart-item-price";
    lineTotal.textContent = `₹${item.lineTotal}`;
    const controls = document.createElement("div");
    controls.className = "quantity-controls";
    const decrease = document.createElement("button");
    decrease.type = "button";
    decrease.textContent = "−";
    decrease.setAttribute("aria-label", `Decrease ${item.name} quantity`);
    decrease.addEventListener("click", () => changeQuantity(item, item.quantity - 1));
    const quantity = document.createElement("span");
    quantity.textContent = item.quantity;
    const increase = document.createElement("button");
    increase.type = "button";
    increase.textContent = "+";
    increase.setAttribute("aria-label", `Increase ${item.name} quantity`);
    increase.addEventListener("click", () => changeQuantity(item, item.quantity + 1));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "remove-item";
    remove.textContent = "Remove";
    remove.addEventListener("click", () => changeQuantity(item, 0));
    controls.append(decrease, quantity, increase, remove);
    row.append(details, lineTotal, controls);
    target.append(row);
  }
}

async function changeQuantity(item, quantity) {
  try {
    const cart = quantity < 1
      ? await api(`/api/cart/items/${encodeURIComponent(item.dishId)}`, { method: "DELETE" })
      : await api(`/api/cart/items/${encodeURIComponent(item.dishId)}`, {
        method: "PUT",
        body: JSON.stringify({ quantity }),
      });
    renderCart(cart);
  } catch (error) {
    showToast(error.message);
  }
}

function renderPreview(preview) {
  previewSnapshot = preview;
  const messages = document.querySelector("#chat-messages");
  const card = document.createElement("section");
  card.className = "preview-card";
  const title = document.createElement("h3");
  title.textContent = "Order preview";
  const restaurant = document.createElement("p");
  restaurant.textContent = preview.restaurant.name;
  const items = document.createElement("p");
  items.textContent = preview.items.map((item) => `${item.quantity} × ${item.name}`).join(" · ");
  const delivery = document.createElement("p");
  delivery.textContent = `${preview.address.city} · about ${preview.etaMinutes} min (${preview.prepMinutes} min prep + ${preview.travelMinutes} min travel)`;
  const total = document.createElement("div");
  total.className = "preview-total";
  const totalLabel = document.createElement("span");
  totalLabel.textContent = preview.overBudget ? "Total · above budget" : "Total";
  const totalPrice = document.createElement("strong");
  totalPrice.textContent = `₹${preview.total}`;
  total.append(totalLabel, totalPrice);
  const confirm = document.createElement("button");
  confirm.className = "button button-primary full-width";
  confirm.type = "button";
  confirm.textContent = "Yes, place this order";
  confirm.addEventListener("click", () => sendChatMessage("Yes, place this order."));
  const change = document.createElement("button");
  change.className = "text-button";
  change.type = "button";
  change.textContent = "Not yet — let me change it";
  change.addEventListener("click", () => document.querySelector("#chat-input").focus());
  card.append(title, restaurant, items, delivery, total, confirm, change);
  messages.append(card);
  messages.scrollTop = messages.scrollHeight;
}

async function handleChatEvent(eventName, data, assistantText) {
  if (eventName === "text_delta") assistantText.textContent += data.text;
  if (eventName === "tool_call") addToolActivity(`Using ${data.name}`, "");
  if (eventName === "tool_result") addToolActivity(data.name, data.error ?? data.summary);
  if (eventName === "cart") renderCart(data);
  if (eventName === "preview") renderPreview(data);
  if (eventName === "restaurants") renderRestaurants(data.restaurants);
  if (eventName === "menu") {
    const selected = data.restaurant;
    renderRestaurants([selected]);
    await loadMenu(selected);
  }
  if (eventName === "order") {
    previewSnapshot = null;
    showToast(data.status === "CANCELLED" ? "Order cancelled" : `Order ${data.status.toLowerCase().replaceAll("_", " ")}`);
    await refreshCart();
  }
  if (eventName === "error") chatError.textContent = data.error;
}

async function sendChatMessage(message) {
  if (!message.trim()) return;
  chatError.textContent = "";
  renderMessage(message, "user");
  chatHistory.push({ role: "user", text: message });
  const assistantText = renderMessage("", "model");
  const button = document.querySelector("#send-message");
  button.disabled = true;
  try {
    const response = await fetch("/api/chat/stream", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ message, history: chatHistory.slice(0, -1) }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.error ?? `Chat failed (${response.status})`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop() ?? "";
      for (const eventText of events) {
        const eventName = eventText.match(/^event:\s*(.+)$/m)?.[1];
        const dataText = eventText.split(/\r?\n/).find((line) => line.startsWith("data:"))?.slice(5).trim();
        if (eventName && dataText) {
          await handleChatEvent(eventName, JSON.parse(dataText), assistantText);
        }
      }
      if (done) break;
    }
    if (assistantText.textContent) chatHistory.push({ role: "model", text: assistantText.textContent });
    if (previewSnapshot) document.querySelector("#preview-order").focus();
  } catch (error) {
    chatError.textContent = error.message;
    if (!assistantText.textContent) assistantText.textContent = "I couldn't complete that request.";
  } finally {
    button.disabled = false;
    document.querySelector("#chat-messages").scrollTop = document.querySelector("#chat-messages").scrollHeight;
  }
}

document.querySelectorAll("[data-auth-tab]").forEach((tab) => {
  tab.addEventListener("click", () => {
    const isSignup = tab.dataset.authTab === "signup";
    document.querySelectorAll("[data-auth-tab]").forEach((item) =>
      item.classList.toggle("active", item === tab)
    );
    document.querySelector("#login-form").classList.toggle("hidden", isSignup);
    document.querySelector("#signup-form").classList.toggle("hidden", !isSignup);
    authError.textContent = "";
  });
});

document.querySelector("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  authError.textContent = "";
  const data = Object.fromEntries(new FormData(event.currentTarget));
  try {
    const result = await api("/api/auth/login", { method: "POST", body: JSON.stringify(data) });
    await authenticateWithToken(result.token);
  } catch (error) {
    authError.textContent = error.message;
  }
});

document.querySelector("#signup-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  authError.textContent = "";
  const data = Object.fromEntries(new FormData(event.currentTarget));
  const allergens = data.allergens.split(",").map((item) => item.trim()).filter(Boolean);
  const payload = { ...data, allergens };
  if (data.budget) payload.budget = Number(data.budget);
  else delete payload.budget;
  try {
    const result = await api("/api/auth/signup", { method: "POST", body: JSON.stringify(payload) });
    await authenticateWithToken(result.token);
  } catch (error) {
    authError.textContent = error.message;
  }
});

document.querySelector("#demo-login").addEventListener("click", async () => {
  authError.textContent = "";
  try {
    const response = await fetch("/api/eval/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Could not create an evaluation profile");
    await authenticateWithToken(result.token);
  } catch (error) {
    authError.textContent = error.message;
  }
});

document.querySelector("#logout").addEventListener("click", () => {
  localStorage.removeItem(tokenStorageKey);
  token = null;
  profile = null;
  chatHistory.length = 0;
  setAuthenticated(false);
});

document.querySelector("#edit-profile").addEventListener("click", () => {
  document.querySelector("#preferences-error").textContent = "";
  document.querySelector("#preferences-dialog").showModal();
});

document.querySelector("#close-preferences").addEventListener("click", () => {
  document.querySelector("#preferences-dialog").close();
});

document.querySelector("#preferences-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const payload = {
    diet: form.elements.diet.value,
    allergens: form.elements.allergens.value.split(",").map((item) => item.trim()).filter(Boolean),
    city: form.elements.city.value,
    budget: form.elements.budget.value === "" ? null : Number(form.elements.budget.value),
    address: profile.address && typeof profile.address === "object"
      ? { ...profile.address, label: form.elements.address.value, city: form.elements.city.value }
      : form.elements.address.value,
  };
  try {
    await api("/api/profile", { method: "PUT", body: JSON.stringify(payload) });
    document.querySelector("#preferences-dialog").close();
    await loadProfile();
    showToast("Your preferences have been saved");
  } catch (error) {
    document.querySelector("#preferences-error").textContent = error.message;
  }
});

document.querySelector("#search-form").addEventListener("submit", (event) => {
  event.preventDefault();
  loadRestaurants();
});
document.querySelector("#city-filter").addEventListener("change", loadRestaurants);
document.querySelector("#cuisine-filter").addEventListener("change", loadRestaurants);
document.querySelector("#price-filter").addEventListener("change", loadRestaurants);

document.querySelector("#chat-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const input = document.querySelector("#chat-input");
  const message = input.value.trim();
  if (!message) return;
  input.value = "";
  sendChatMessage(message);
});

document.querySelector("#preview-order").addEventListener("click", async () => {
  try {
    const preview = await api("/api/tools/preview_order", { method: "POST", body: "{}" });
    renderPreview(preview);
    addToolActivity("preview_order", `Total ₹${preview.total} · ETA ${preview.etaMinutes} min`);
  } catch (error) {
    showToast(error.message);
  }
});

async function initialize() {
  if (!token) return setAuthenticated(false);
  try {
    await loadProfile();
    setAuthenticated(true);
  } catch {
    localStorage.removeItem(tokenStorageKey);
    token = null;
    setAuthenticated(false);
  }
}

initialize();
