import { useCallback, useEffect, useMemo, useState } from "react";

const api = async (path, token, options = {}) => {
  const response = await fetch(path, {
    ...options,
    headers: {
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });
  const body = response.status === 204 ? null : await response.json();
  if (!response.ok) throw new Error(body?.error ?? `Request failed (${response.status})`);
  return body;
};

const json = (value) => JSON.stringify(value);
const splitAllergens = (value) => value.split(",").map((item) => item.trim()).filter(Boolean);
const addressText = (address) => typeof address === "string" ? address : address?.label ?? "";
const savedAddresses = (profile) => {
  if (Array.isArray(profile.addresses)) return profile.addresses;
  if (!profile.address) return [];
  const address = typeof profile.address === "object" ? profile.address : {};
  return [{
    id: profile.selectedAddressId ?? "legacy-address-1",
    label: addressText(profile.address),
    city: address.city ?? profile.city,
    ...(address.lat === undefined ? {} : { lat: address.lat }),
    ...(address.lng === undefined ? {} : { lng: address.lng }),
  }];
};

function AuthPanel({ onAuthenticated }) {
  const [mode, setMode] = useState("login");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setError("");
    setBusy(true);
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "");
    const password = String(form.get("password") ?? "");
    const profile = {
      name: String(form.get("name") ?? "").trim(),
      city: String(form.get("city") ?? "Bengaluru").trim(),
      diet: String(form.get("diet") ?? "veg"),
      allergens: splitAllergens(String(form.get("allergens") ?? "")),
      address: String(form.get("address") ?? "").trim(),
      ...(String(form.get("budget") ?? "") === ""
        ? {}
        : { budget: Number(form.get("budget")) }),
    };
    try {
      const result = mode === "login"
        ? await api("/api/auth/login", null, { method: "POST", body: json({ email, password }) })
        : await api("/api/auth/signup", null, {
          method: "POST",
          body: json({ ...profile, email, password }),
        });
      onAuthenticated(result.token);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function demoLogin() {
    setError("");
    setBusy(true);
    try {
      const { token } = await api("/api/eval/token", null, {
        method: "POST",
        body: json({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 }),
      });
      onAuthenticated(token);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-shell">
      <section className="auth-card shadow-sm">
        <div className="brand-symbol">t.</div>
        <p className="eyebrow">YOUR PERSONAL FOOD GENIE</p>
        <h1>A little craving.<br /><span>A lot of magic.</span></h1>
        <p className="text-secondary">Discover food that fits your taste and preferences.</p>
        <div className="nav nav-tabs auth-tabs">
          {["login", "signup"].map((tab) => (
            <button
              className={`nav-link ${mode === tab ? "active" : ""}`}
              key={tab}
              onClick={() => { setMode(tab); setError(""); }}
              type="button"
            >
              {tab === "login" ? "Log in" : "Create account"}
            </button>
          ))}
        </div>
        <form className="vstack gap-3" onSubmit={submit}>
          {mode === "signup" && (
            <>
              <label className="form-label">Your name<input className="form-control" name="name" required /></label>
              <div className="row g-2">
                <div className="col">
                  <label className="form-label">City<input className="form-control" name="city" defaultValue="Bengaluru" required /></label>
                </div>
                <div className="col">
                  <label className="form-label">Diet
                    <select className="form-select" name="diet" defaultValue="veg">
                      <option value="veg">Vegetarian</option><option value="nonveg">Non-vegetarian</option><option value="jain">Jain</option>
                    </select>
                  </label>
                </div>
              </div>
              <label className="form-label">Allergens<input className="form-control" name="allergens" placeholder="peanut, dairy" /></label>
              <div className="row g-2">
                <div className="col">
                  <label className="form-label">Default budget (₹)<input className="form-control" name="budget" type="number" min="0" /></label>
                </div>
                <div className="col">
                  <label className="form-label">Delivery address<input className="form-control" name="address" /></label>
                </div>
              </div>
            </>
          )}
          <label className="form-label">Email<input className="form-control" name="email" type="email" autoComplete="email" required /></label>
          <label className="form-label">Password<input className="form-control" name="password" type="password" minLength={mode === "signup" ? 8 : undefined} autoComplete={mode === "login" ? "current-password" : "new-password"} required /></label>
          {error && <div className="alert alert-danger py-2 mb-0" role="alert">{error}</div>}
          <button className="btn btn-genie btn-lg" disabled={busy} type="submit">
            {busy ? "Please wait…" : mode === "login" ? "Continue" : "Create account"}
          </button>
        </form>
        <button className="btn btn-light w-100 mt-2" disabled={busy} onClick={demoLogin} type="button">Try an evaluation profile</button>
        <p className="small text-secondary text-center mt-3 mb-0">Your food preferences stay private to your account.</p>
      </section>
    </main>
  );
}

function ProfileDialog({ profile, cities, onSave, onClose }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [addresses, setAddresses] = useState(() => savedAddresses(profile));
  const [selectedAddressId, setSelectedAddressId] = useState(() =>
    profile.selectedAddressId ?? savedAddresses(profile)[0]?.id ?? "",
  );

  function updateAddress(addressId, changes) {
    setAddresses((current) => current.map((address) =>
      address.id === addressId ? { ...address, ...changes } : address
    ));
  }

  function addAddress() {
    const address = { id: crypto.randomUUID(), label: "", city: profile.city };
    setAddresses((current) => [...current, address]);
    setSelectedAddressId(address.id);
  }

  function removeAddress(addressId) {
    const remaining = addresses.filter((address) => address.id !== addressId);
    setAddresses(remaining);
    if (selectedAddressId === addressId) setSelectedAddressId(remaining[0]?.id ?? "");
  }

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      const nextAddresses = addresses
        .filter((address) => address.label.trim() && address.city.trim())
        .map((address) => ({
          id: address.id,
          label: address.label.trim(),
          city: address.city.trim(),
          ...(address.lat === undefined ? {} : { lat: address.lat }),
          ...(address.lng === undefined ? {} : { lng: address.lng }),
        }));
      const nextSelectedAddressId = nextAddresses.some((address) => address.id === selectedAddressId)
        ? selectedAddressId
        : nextAddresses[0]?.id ?? null;
      await onSave({
        city: String(form.get("city")),
        diet: String(form.get("diet")),
        allergens: splitAllergens(String(form.get("allergens") ?? "")),
        budget: String(form.get("budget") ?? "") === "" ? null : Number(form.get("budget")),
        addresses: nextAddresses,
        selectedAddressId: nextSelectedAddressId,
      });
      onClose();
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="modal-backdrop-custom" role="presentation" onClick={onClose}>
      <div className="modal-dialog modal-dialog-centered" role="dialog" aria-modal="true" onClick={(event) => event.stopPropagation()}>
        <form className="modal-content p-3" onSubmit={submit}>
          <div className="modal-header border-0">
            <div><p className="eyebrow mb-1">YOUR PROFILE</p><h2 className="modal-title fs-5">Food preferences</h2></div>
            <button className="btn-close" onClick={onClose} type="button" aria-label="Close" />
          </div>
          <div className="modal-body vstack gap-3">
            <label className="form-label">City
              <select className="form-select" name="city" defaultValue={profile.city}>
                {[...new Set([profile.city, ...cities])].filter(Boolean).map((city) => <option key={city}>{city}</option>)}
              </select>
            </label>
            <label className="form-label">Diet
              <select className="form-select" name="diet" defaultValue={profile.diet}>
                <option value="veg">Vegetarian</option><option value="nonveg">Non-vegetarian</option><option value="jain">Jain</option>
              </select>
            </label>
            <label className="form-label">Allergens<input className="form-control" name="allergens" defaultValue={profile.allergens?.join(", ")} placeholder="peanut, dairy" /></label>
            <label className="form-label">Default budget (₹)<input className="form-control" name="budget" type="number" min="0" defaultValue={profile.budget ?? ""} /></label>
            <div className="vstack gap-2">
              <div className="d-flex align-items-center justify-content-between">
                <span className="form-label mb-0">Saved delivery addresses</span>
                <button className="btn btn-sm btn-outline-success" disabled={addresses.length >= 10} onClick={addAddress} type="button">Add address</button>
              </div>
              {addresses.map((address) => <div className="border rounded-3 p-2" key={address.id}>
                <div className="d-flex align-items-start gap-2">
                  <input
                    aria-label={`Use ${address.label || "this address"} for delivery`}
                    checked={selectedAddressId === address.id}
                    className="form-check-input mt-2"
                    name="selectedAddress"
                    onChange={() => setSelectedAddressId(address.id)}
                    type="radio"
                  />
                  <div className="flex-grow-1 vstack gap-2">
                    <input
                      aria-label="Address label"
                      className="form-control form-control-sm"
                      onChange={(event) => updateAddress(address.id, { label: event.target.value })}
                      placeholder="Home, office..."
                      value={address.label}
                    />
                    <select
                      aria-label="Address city"
                      className="form-select form-select-sm"
                      onChange={(event) => updateAddress(address.id, { city: event.target.value })}
                      value={address.city}
                    >
                      {[...new Set([address.city, profile.city, ...cities])].filter(Boolean).map((city) =>
                        <option key={city}>{city}</option>
                      )}
                    </select>
                  </div>
                  <button
                    aria-label={`Remove ${address.label || "saved address"}`}
                    className="btn btn-sm btn-light"
                    onClick={() => removeAddress(address.id)}
                    type="button"
                  >×</button>
                </div>
              </div>)}
              {addresses.length === 0 && <p className="small text-secondary mb-0">Add an address to use it for delivery. Without one, Genie estimates from your city.</p>}
            </div>
            {error && <div className="alert alert-danger py-2 mb-0" role="alert">{error}</div>}
          </div>
          <div className="modal-footer border-0"><button className="btn btn-genie" disabled={busy} type="submit">Save preferences</button></div>
        </form>
      </div>
    </div>
  );
}

function App() {
  const [token, setToken] = useState(() => localStorage.getItem("twiggy-token"));
  const [profile, setProfile] = useState(null);
  const [cities, setCities] = useState([]);
  const [restaurants, setRestaurants] = useState([]);
  const [selectedRestaurant, setSelectedRestaurant] = useState(null);
  const [menu, setMenu] = useState([]);
  const [cart, setCart] = useState({ items: [], total: 0 });
  const [preview, setPreview] = useState(null);
  const [budgetAccepted, setBudgetAccepted] = useState(false);
  const [order, setOrder] = useState(null);
  const [messages, setMessages] = useState([
    { id: "welcome", role: "assistant", text: "Hi! Tell me what sounds good. I’ll keep your preferences in mind and show you the order before anything is placed." },
  ]);
  const [history, setHistory] = useState([]);
  const [filters, setFilters] = useState({
    q: "",
    cuisine: "",
    max_price: "",
    min_rating: "",
    open_only: false,
    city: "",
    veg_type: "",
    jain_friendly: false,
    max_spice_level: "",
    exclude_allergens: "",
  });
  const [chatInput, setChatInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [showProfile, setShowProfile] = useState(false);

  const request = useCallback((path, options = {}) => api(path, token, options), [token]);

  const refreshCart = useCallback(async () => {
    const data = await request("/api/cart");
    setCart(data);
  }, [request]);

  const loadRestaurants = useCallback(async (nextFilters = filters) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(nextFilters)) {
      if (value !== "" && value !== undefined) params.set(key, value);
    }
    if (!params.has("city") && profile?.city) params.set("city", profile.city);
    const data = await request(`/api/restaurants?${params}`);
    setRestaurants(data.restaurants);
  }, [filters, profile?.city, request]);

  useEffect(() => {
    if (!token) return;
    let active = true;
    Promise.all([
      request("/api/profile"),
      request("/api/cities"),
      request("/api/cart"),
    ]).then(([userProfile, cityResult, cartResult]) => {
      if (!active) return;
      setProfile(userProfile);
      setCities(cityResult.cities);
      setCart(cartResult);
      setFilters((current) => ({ ...current, city: userProfile.city }));
    }).catch((loadError) => {
      if (active) {
        localStorage.removeItem("twiggy-token");
        setToken(null);
        setError(loadError.message);
      }
    });
    return () => { active = false; };
  }, [token, request]);

  const profileAllergens = profile?.allergens?.join(",");
  useEffect(() => {
    if (!profile) return;
    const params = new URLSearchParams({ city: profile.city });
    request(`/api/restaurants?${params}`)
      .then((data) => setRestaurants(data.restaurants))
      .catch((loadError) => setError(loadError.message));
  }, [profile?.city, profile?.diet, profileAllergens, request]);

  useEffect(() => {
    if (!order) return undefined;
    const timer = window.setInterval(async () => {
      try {
        const latest = await request(`/api/orders/${order.id}`);
        setOrder(latest);
        if (latest.status === "DELIVERED" || latest.status === "CANCELLED") window.clearInterval(timer);
      } catch (loadError) {
        setError(loadError.message);
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [order?.id, request]);

  const cartCount = useMemo(() => cart.items.reduce((sum, item) => sum + item.quantity, 0), [cart.items]);

  function authenticate(nextToken) {
    localStorage.setItem("twiggy-token", nextToken);
    setToken(nextToken);
    setError("");
  }

  function logout() {
    localStorage.removeItem("twiggy-token");
    setToken(null);
    setProfile(null);
    setRestaurants([]);
    setMessages([{ id: "welcome", role: "assistant", text: "Hi! Tell me what sounds good." }]);
    setHistory([]);
  }

  async function openMenu(restaurant) {
    setError("");
    try {
      const params = new URLSearchParams();
      for (const key of ["max_price", "max_spice_level", "veg_type", "exclude_allergens"]) {
        if (filters[key]) params.set(key, filters[key]);
      }
      if (filters.jain_friendly) params.set("jain_friendly", "true");
      const suffix = params.size ? `?${params}` : "";
      const result = await request(`/api/restaurants/${restaurant.id}/menu${suffix}`);
      setSelectedRestaurant(result.restaurant);
      setMenu(result.items);
    } catch (loadError) {
      setError(loadError.message);
    }
  }

  async function addDish(dish) {
    try {
      setCart(await request("/api/cart/items", {
        method: "POST",
        body: json({ dishId: dish.id, quantity: 1 }),
      }));
      setPreview(null);
      setBudgetAccepted(false);
    } catch (cartError) {
      setError(cartError.message);
    }
  }

  async function changeQuantity(dishId, quantity) {
    try {
      const next = quantity < 1
        ? await request(`/api/cart/items/${dishId}`, { method: "DELETE" })
        : await request(`/api/cart/items/${dishId}`, { method: "PUT", body: json({ quantity }) });
      setCart(next);
      setPreview(null);
      setBudgetAccepted(false);
    } catch (cartError) {
      setError(cartError.message);
    }
  }

  async function updateProfile(changes) {
    const updated = await request("/api/profile", { method: "PUT", body: json(changes) });
    setProfile(updated);
    setFilters((current) => ({ ...current, city: updated.city }));
    setPreview(null);
    setBudgetAccepted(false);
  }

  async function reviewOrder() {
    setError("");
    try {
      setPreview(await request("/api/orders/preview", { method: "POST", body: "{}" }));
      setBudgetAccepted(false);
    } catch (previewError) {
      setError(previewError.message);
    }
  }

  async function confirmOrder() {
    if (!preview) return;
    if (preview.overBudget && !budgetAccepted) {
      setError("Please confirm that you accept the order total above your budget.");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const approval = await request("/api/orders/approve", {
        method: "POST",
        body: json({
          confirmationId: preview.confirmationId,
          confirmed: true,
          budgetAccepted: preview.overBudget && budgetAccepted,
        }),
      });
      const placed = await request("/api/orders", {
        method: "POST",
        body: json({ confirmationId: preview.confirmationId, approvalId: approval.approvalId }),
      });
      setOrder(placed);
      setPreview(null);
      setBudgetAccepted(false);
      setCart(await request("/api/cart"));
    } catch (orderError) {
      setError(orderError.message);
    } finally {
      setLoading(false);
    }
  }

  async function sendMessage(event) {
    event.preventDefault();
    const text = chatInput.trim();
    if (!text || loading) return;
    setChatInput("");
    setError("");
    setLoading(true);
    const userMessage = { id: crypto.randomUUID(), role: "user", text };
    const assistantMessage = {
      id: crypto.randomUUID(),
      role: "assistant",
      text: "",
      tools: [],
      progress: "Connecting to Genie…",
    };
    setMessages((current) => [...current, userMessage, assistantMessage]);
    let streamedText = "";
    let streamCompleted = false;
    let streamError = "";
    try {
      const response = await fetch("/api/chat/stream", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: json({ message: text, history }),
      });
      if (!response.ok) {
        const body = await response.json();
        throw new Error(body.error ?? `Chat failed (${response.status})`);
      }
      if (!response.body) throw new Error("Genie returned an empty response stream.");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      const handleEvent = (rawEvent) => {
        const lines = rawEvent.split(/\r?\n/);
        const name = lines.find((line) => line.startsWith("event:"))?.slice(6).trim();
        const dataLine = lines.find((line) => line.startsWith("data:"))?.slice(5).trim();
        if (!name || !dataLine) return;
        const data = JSON.parse(dataLine);
        if (name === "progress") {
          setMessages((current) => current.map((message) =>
            message.id === assistantMessage.id ? { ...message, progress: data.message } : message
          ));
        } else if (name === "text_delta") {
          streamedText += data.text;
          setMessages((current) => current.map((message) =>
            message.id === assistantMessage.id ? { ...message, text: streamedText } : message
          ));
        } else if (name === "tool_call") {
          setMessages((current) => current.map((message) => message.id === assistantMessage.id
            ? { ...message, tools: [...message.tools, { name: data.name, arguments: data.arguments, status: "running" }] }
            : message));
        } else if (name === "tool_result") {
          setMessages((current) => current.map((message) => {
            if (message.id !== assistantMessage.id) return message;
            const tools = [...message.tools];
            const index = tools.findLastIndex((tool) => tool.name === data.name && tool.status === "running");
            if (index >= 0) tools[index] = { ...tools[index], status: data.error ?? data.summary };
            return { ...message, tools };
          }));
        } else if (name === "cart") {
          setCart(data);
        } else if (name === "preview") {
          setPreview(data);
          setBudgetAccepted(false);
        } else if (name === "order") {
          setOrder(data);
          setPreview(null);
          setBudgetAccepted(false);
        } else if (name === "done") {
          streamCompleted = true;
          if (!streamedText && typeof data.text === "string") {
            streamedText = data.text;
            setMessages((current) => current.map((message) =>
              message.id === assistantMessage.id ? { ...message, text: streamedText } : message
            ));
          }
          setMessages((current) => current.map((message) =>
            message.id === assistantMessage.id ? { ...message, progress: "" } : message
          ));
        } else if (name === "error") {
          streamError = data.error || "Genie could not complete the request.";
          setError(streamError);
        }
      };
      while (true) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
        const events = buffer.split(/\r?\n\r?\n/);
        buffer = events.pop() ?? "";
        events.forEach(handleEvent);
        if (done) break;
      }
      if (buffer.trim()) handleEvent(buffer);
      if (streamError) {
        const failureText = streamedText
          ? `${streamedText}\n\nGenie couldn't finish: ${streamError}`
          : `Genie couldn't complete your request: ${streamError}`;
        setMessages((current) => current.map((message) =>
          message.id === assistantMessage.id
            ? { ...message, text: failureText, progress: "" }
            : message
        ));
      } else if (!streamCompleted) {
        const incompleteText = streamedText
          ? `${streamedText}\n\nThe response ended unexpectedly. Please check the result before continuing.`
          : "Genie’s response ended unexpectedly. Please try again.";
        setError("Genie’s response ended unexpectedly. Please try again.");
        setMessages((current) => current.map((message) =>
          message.id === assistantMessage.id
            ? { ...message, text: incompleteText, progress: "" }
            : message
        ));
      } else if (!streamedText.trim()) {
        const emptyText = "Genie completed the request but returned no answer. Please try again.";
        setError(emptyText);
        setMessages((current) => current.map((message) =>
          message.id === assistantMessage.id ? { ...message, text: emptyText, progress: "" } : message
        ));
      } else {
        setHistory((current) => [
          ...current,
          { role: "user", text },
          { role: "model", text: streamedText },
        ].slice(-12));
      }
    } catch (chatError) {
      setError(chatError.message);
      const failureText = streamedText
        ? `${streamedText}\n\nGenie couldn't finish: ${chatError.message}`
        : `Genie couldn't complete your request: ${chatError.message}`;
      setMessages((current) => current.map((message) =>
        message.id === assistantMessage.id
          ? { ...message, text: failureText, progress: "" }
          : message
      ));
    } finally {
      setMessages((current) => current.map((message) =>
        message.id === assistantMessage.id ? { ...message, progress: "" } : message
      ));
      setLoading(false);
      refreshCart().catch((cartError) => setError(cartError.message));
    }
  }

  if (!token || !profile) return <AuthPanel onAuthenticated={authenticate} />;

  return (
    <div className="app-shell">
      <header className="topbar navbar px-3 px-lg-4">
        <a className="navbar-brand d-flex align-items-center gap-2" href="/">
          <span className="brand-symbol brand-symbol-small">t.</span>
          <span>Twiggy <strong>Genie</strong></span>
        </a>
        <div className="d-flex align-items-center gap-2">
          <span className="profile-pill d-none d-md-inline">{profile.name || profile.city} · {profile.diet}</span>
          <button className="btn btn-sm btn-outline-success" onClick={() => setShowProfile(true)}>Preferences</button>
          <button className="btn btn-sm btn-light" onClick={logout}>Log out</button>
        </div>
      </header>
      {error && <div className="alert alert-danger mx-3 mx-lg-4 mt-3 mb-0 py-2" role="alert">{error}<button className="btn-close float-end" onClick={() => setError("")} aria-label="Dismiss" /></div>}
      <main className="workspace container-fluid">
        <section className="panel discovery-panel">
          <div className="panel-heading">
            <div><p className="eyebrow mb-1">GOOD FOOD, GOOD MOOD</p><h2>Find your next favourite</h2></div>
            <span className="sparkle">✳</span>
          </div>
          <form className="input-group my-3" onSubmit={(event) => { event.preventDefault(); loadRestaurants(filters).catch((e) => setError(e.message)); }}>
            <input aria-label="Search restaurants" className="form-control" placeholder="Try biryani, dosa, or Chinese…" value={filters.q} onChange={(event) => setFilters({ ...filters, q: event.target.value })} />
            <button className="btn btn-genie" type="submit">Search</button>
          </form>
          <div className="row g-2 mb-3">
            <div className="col-4"><label className="small-label">City<select className="form-select form-select-sm" value={filters.city} onChange={(event) => { const next = { ...filters, city: event.target.value }; setFilters(next); loadRestaurants(next).catch((e) => setError(e.message)); }}><option value="">Any city</option>{cities.map((city) => <option key={city}>{city}</option>)}</select></label></div>
            <div className="col-4"><label className="small-label">Cuisine<input className="form-control form-control-sm" placeholder="Any" value={filters.cuisine} onChange={(event) => setFilters({ ...filters, cuisine: event.target.value })} onBlur={() => loadRestaurants(filters).catch((e) => setError(e.message))} /></label></div>
            <div className="col-4"><label className="small-label">Max dish price<input className="form-control form-control-sm" type="number" min="0" placeholder="Any" value={filters.max_price} onChange={(event) => setFilters({ ...filters, max_price: event.target.value })} onBlur={() => loadRestaurants(filters).catch((e) => setError(e.message))} /></label></div>
          </div>
          <div className="d-flex align-items-center gap-3 mb-2 small">
            <label className="d-flex align-items-center gap-1">
              <input checked={filters.open_only} onChange={(event) => {
                const next = { ...filters, open_only: event.target.checked };
                setFilters(next);
                loadRestaurants(next).catch((e) => setError(e.message));
              }} type="checkbox" />
              Open now
            </label>
            <label className="d-flex align-items-center gap-2">
              Min rating
              <select className="form-select form-select-sm" value={filters.min_rating} onChange={(event) => {
                const next = { ...filters, min_rating: event.target.value };
                setFilters(next);
                loadRestaurants(next).catch((e) => setError(e.message));
              }}>
                <option value="">Any</option><option value="3">3+</option><option value="4">4+</option><option value="4.5">4.5+</option>
              </select>
            </label>
          </div>
          <div className="row g-2 mb-3">
            <div className="col-4">
              <label className="small-label">Dish type
                <select className="form-select form-select-sm" value={filters.veg_type} onChange={(event) => {
                  const next = { ...filters, veg_type: event.target.value };
                  setFilters(next);
                  loadRestaurants(next).catch((e) => setError(e.message));
                }}>
                  <option value="">Any</option><option value="veg">Vegetarian</option><option value="egg">Contains egg</option><option value="nonveg">Non-vegetarian</option>
                </select>
              </label>
            </div>
            <div className="col-4">
              <label className="small-label">Max spice
                <select className="form-select form-select-sm" value={filters.max_spice_level} onChange={(event) => {
                  const next = { ...filters, max_spice_level: event.target.value };
                  setFilters(next);
                  loadRestaurants(next).catch((e) => setError(e.message));
                }}>
                  <option value="">Any</option><option value="1">Mild</option><option value="2">2 or less</option><option value="3">3 or less</option><option value="4">4 or less</option><option value="5">Any level</option>
                </select>
              </label>
            </div>
            <div className="col-4 d-flex align-items-end">
              <label className="d-flex align-items-center gap-2 small mb-1">
                <input checked={filters.jain_friendly} onChange={(event) => {
                  const next = { ...filters, jain_friendly: event.target.checked };
                  setFilters(next);
                  loadRestaurants(next).catch((e) => setError(e.message));
                }} type="checkbox" />
                Jain-friendly
              </label>
            </div>
            <div className="col-12">
              <label className="small-label">Exclude allergens
                <input
                  aria-label="Exclude allergens"
                  className="form-control form-control-sm"
                  onBlur={() => loadRestaurants(filters).catch((e) => setError(e.message))}
                  onChange={(event) => setFilters({ ...filters, exclude_allergens: event.target.value })}
                  placeholder="peanut, dairy"
                  value={filters.exclude_allergens}
                />
              </label>
            </div>
          </div>
          {selectedRestaurant ? (
            <div className="results-scroll">
              <div className="menu-title"><button className="btn btn-sm btn-light" onClick={() => { setSelectedRestaurant(null); setMenu([]); }}>← Back</button><h3 className="mb-0">{selectedRestaurant.name}</h3></div>
              {menu.map((dish) => <article className="dish-row" key={dish.id}>
                <div><h4>{dish.name}</h4><p>₹{dish.price} · {dish.veg_type} · spice {dish.spice_level}/5 · {dish.prep_minutes} min{dish.jain_friendly ? " · Jain friendly" : ""}</p><p className="small text-secondary mb-0">Allergens: {dish.allergens.length ? dish.allergens.join(", ") : "none listed"}</p></div>
                <button className="btn btn-sm btn-outline-success" onClick={() => addDish(dish)} aria-label={`Add ${dish.name}`}>+ Add</button>
              </article>)}
              {menu.length === 0 && <p className="empty-state">No dishes match your dietary preferences.</p>}
            </div>
          ) : (
            <div className="results-scroll">
              {restaurants.map((restaurant) => <article className="restaurant-card" key={restaurant.id}>
                <div className="restaurant-art">🍲</div>
                <div className="restaurant-info"><h3>{restaurant.name}</h3><p>{restaurant.cuisine} · {restaurant.city}</p><p className="rating">★ {restaurant.rating} · Price band {restaurant.price_band} · {restaurant.is_open ? "Open now" : "Closed"} · {restaurant.open_hours}</p><p className="small text-secondary mb-0">{restaurant.description}</p></div>
                <button className="btn btn-sm btn-outline-success align-self-center" onClick={() => openMenu(restaurant)}>Menu</button>
              </article>)}
              {restaurants.length === 0 && <p className="empty-state">No restaurants found. Try another city or search.</p>}
            </div>
          )}
        </section>

        <section className="panel chat-panel">
          <div className="chat-heading">
            <div className="genie-avatar">✳</div><div><h2>Ask Genie</h2><p>Natural language, your preferences, and a preview before ordering.</p></div><span className="online-dot" />
          </div>
          <div className="chat-messages" aria-live="polite">
            {messages.map((message) => <div key={message.id} className={`chat-message ${message.role === "user" ? "user-message" : ""}`}>
              {message.text && <p>{message.text}</p>}
              {message.tools?.map((tool, index) => <div className="tool-activity" key={`${tool.name}-${index}`}>
                <span>Tool: <code>{tool.name}</code>{tool.arguments && <details><summary>Inputs</summary><pre>{JSON.stringify(tool.arguments, null, 2)}</pre></details>}</span>
                <span>{tool.status}</span>
              </div>)}
              {message.id === "welcome" && <span className="message-time">GENIE</span>}
            </div>)}
            {loading && <div className="typing-indicator" role="status">
              {messages.at(-1)?.progress || "Genie is thinking…"}
            </div>}
          </div>
          <form className="chat-composer" onSubmit={sendMessage}>
            <input className="form-control" aria-label="Message Genie" placeholder="Ask for a dish, make a change…" maxLength={2000} value={chatInput} onChange={(event) => setChatInput(event.target.value)} />
            <button className="btn btn-genie send-button" disabled={loading || !chatInput.trim()} aria-label="Send message">↑</button>
          </form>
          <p className="chat-note">Genie uses the authenticated MCP tools. Always review your order before confirming.</p>
        </section>

        <aside className="panel cart-panel">
          <div className="panel-heading">
            <div><p className="eyebrow mb-1">READY WHEN YOU ARE</p><h2>Your cart <span className="count-pill">{cartCount}</span></h2></div><span className="cart-icon">▱</span>
          </div>
          <div className="cart-items">
            {cart.items.length === 0 ? <div className="empty-state text-center py-5"><span className="empty-icon">🥡</span><p>Your cart is waiting for something delicious.</p></div> :
              cart.items.map((item) => <article className="cart-item" key={item.dishId}>
                <div><h3>{item.name}</h3><p>₹{item.unitPrice} each</p></div><strong>₹{item.lineTotal}</strong>
                <div className="quantity-controls"><button onClick={() => changeQuantity(item.dishId, item.quantity - 1)} aria-label={`Remove one ${item.name}`}>−</button><span>{item.quantity}</span><button onClick={() => changeQuantity(item.dishId, item.quantity + 1)} aria-label={`Add one ${item.name}`}>+</button><button className="remove-item" onClick={() => changeQuantity(item.dishId, 0)}>Remove</button></div>
              </article>)}
          </div>
          {cart.items.length > 0 && <div className="cart-footer">
            <div className="total-row"><span>Subtotal</span><strong>₹{cart.total}</strong></div>
            {cart.overBudget && <p className="budget-warning">This cart is over your ₹{cart.budget} budget.</p>}
            <button className="btn btn-genie w-100" disabled={!cart.items.length} onClick={reviewOrder}>Review order</button>
            {preview && <div className="preview-card">
              <h3>Order preview</h3><p>{preview.restaurant.name}</p><p>{preview.items.reduce((sum, item) => sum + item.quantity, 0)} items · ETA {preview.etaMinutes} min</p>
              <ul className="small ps-3 mb-2">{preview.items.map((item) =>
                <li key={item.dishId}>{item.quantity} × {item.name} — ₹{item.lineTotal}</li>
              )}</ul>
              <div className="preview-total"><span>Total</span><strong>₹{preview.total}</strong></div>
              <p className="small text-secondary">Delivery to {preview.address.label || preview.address.city}</p>
              {preview.overBudget && <div className="budget-warning">
                <p>This order exceeds your ₹{preview.budget} budget.</p>
                <label className="d-flex align-items-start gap-2">
                  <input checked={budgetAccepted} onChange={(event) => setBudgetAccepted(event.target.checked)} type="checkbox" />
                  I accept the ₹{preview.total} total above my budget.
                </label>
              </div>}
              <button className="btn btn-success btn-sm w-100 mt-2" disabled={loading || (preview.overBudget && !budgetAccepted)} onClick={confirmOrder}>{loading ? "Placing…" : "Confirm and place order"}</button>
              <button className="btn btn-link btn-sm w-100" onClick={() => { setPreview(null); setBudgetAccepted(false); }}>Keep editing</button>
            </div>}
            <p className="cart-footnote">No order is placed without your confirmation.</p>
          </div>}
          {order && <div className="order-status-card mt-3"><p className="eyebrow mb-1">ORDER TRACKING</p><strong>{order.status.replaceAll("_", " ")}</strong><p className="small mb-0">Order {order.id.slice(0, 8)} · ETA {order.etaMinutes} min</p></div>}
        </aside>
      </main>
      {showProfile && <ProfileDialog profile={profile} cities={cities} onSave={updateProfile} onClose={() => setShowProfile(false)} />}
    </div>
  );
}

export default App;
