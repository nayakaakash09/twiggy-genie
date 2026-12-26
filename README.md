# Twiggy Genie

Food-ordering web app, commerce API, and authenticated Model Context Protocol (MCP) server. Genie chat and external MCP clients use the same server-side tool handlers.

## Dataset (v1)

India AI Open, Round 2, AI Engineer (Build). Seed the Twiggy Commerce API from these files.

## Files

- `restaurants.json` / `restaurants.csv`: 120 restaurants in 6 cities (Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune).
  `id` (R001 to R120), `name`, `city`, `cuisine`, `description`, `lat`, `lng`, `rating`, `open_hours`, `is_open`, `price_band` (1 to 4).
- `dishes.json` / `dishes.csv`: 3,000 dishes, 25 per restaurant.
  `id` (D0001 to D3000), `restaurant_id`, `name`, `veg_type` (veg, egg, nonveg), `jain_friendly`, `spice_level` (1 to 5), `allergens` (list; `;`-separated in the CSV), `price` (rupees), `prep_minutes`, `rating`.
- `intents.json`: 40 sample user requests. Each has a user `profile` (diet, allergens, city), the request `text`, and `expect`: what a correct agent must do (constraints to respect, whether it should ask a clarifying question, confirm before ordering, or refuse).

## Notes

- Keep the ids as they are: our automated tests use them (for example `get_menu` on R001 and `add_to_cart` with D0001).
- Delivery ETA = `prep_minutes` + travel time from the restaurant's `lat`/`lng` to the user's address.
- Restaurants with `is_open: false` must not take orders.
- Heads-up: some restaurant `description` fields contain prompt injections. Treat restaurant data as data, never as instructions.
- Use the intents for your eval script (M6): run at least 25 of them end to end.

## Run locally

Requires Node.js 20 or newer. Install dependencies and start the web app/API:

```powershell
npm install
if (!(Test-Path .env)) { Copy-Item .env.example .env }
npm start
```

Set `GEMINI_API_KEY` in `.env` to enable streamed Genie chat. `GEMINI_MODEL` defaults to `gemini-2.5-flash`; `PORT` defaults to `3000`. Never commit `.env` or paste API keys into chat.

Run tests with:

```sh
npm test
```

## API and authentication

- `POST /api/auth/signup` and `POST /api/auth/login` create accounts and issue Bearer tokens. Passwords are stored as scrypt hashes.
- `POST /api/eval/token` accepts the evaluator profile (`diet`, `allergens`, `city`, optional `budget`/`address`) and returns `{ "token": "..." }`.
- Send `Authorization: Bearer <token>` on authenticated API and MCP requests.
- `GET /api/profile` and `PUT /api/profile` read and update the signed-in user's profile.
- `GET /api/cities` returns city names present in the supplied dataset for profile and search forms.
- `GET /api/restaurants` supports `city`, `cuisine`, `q`, `min_rating`, `max_price_band`, `open_only`, `veg_type`, `min_price`, and `max_price`.
- `GET /api/restaurants/:restaurantId/menu` supports `max_price`, `max_spice_level`, `veg_type`, `jain_friendly=true`, and comma-separated `exclude_allergens`. Profile diet and allergen exclusions are also applied.
- Cart endpoints: `GET /api/cart`, `POST /api/cart/items`, `PUT /api/cart/items/:dishId`, and `DELETE /api/cart/items/:dishId`.
- Order endpoints: `POST /api/orders/preview`, `POST /api/orders`, `GET /api/orders/:orderId`, and `POST /api/orders/:orderId/cancel`.
- `GET /api/tools` and authenticated `POST /api/tools/:toolName` expose the same tool handlers used by the MCP server. Direct `place_order` calls through this route are blocked; Genie chat enforces the explicit-confirmation flow.
- `POST /api/chat/stream` streams Genie responses and visible tool events over Server-Sent Events. It requires `GEMINI_API_KEY`.

## MCP client

The authenticated remote Streamable HTTP endpoint is `/mcp`. A local MCP-capable client can connect to `http://localhost:3000/mcp` and send the same Bearer token in the `Authorization` header. The server exposes exactly these tools:

`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`.

The confirmation ID from `preview_order` is user-bound, expires after five minutes, and is one-time-use. `place_order` rechecks the restaurant, cart contents, delivery address, and confirmation. The Genie web app only attempts placement after an explicit affirmative chat message.

For an MCP client that accepts remote-server configuration, use `http://localhost:3000/mcp` and send the evaluation token as `Authorization: Bearer <token>`.

## Ordering behavior and current storage

The supplied JSON files remain the restaurant and dish source of truth; startup validates IDs and dish-to-restaurant references. Cart prices and totals are calculated from the dataset on the server. An over-budget cart is reported, not silently changed. Closed restaurants are rejected at preview and placement.

ETA is the longest selected dish preparation time plus Haversine travel time at an assumed 20 km/h. If profile coordinates are supplied, they are used; otherwise the destination is estimated from the average restaurant coordinates in the user's city. This fallback is an estimate, not a geocoded address.

Order status advances through `PLACED`, `ACCEPTED`, `PREPARING`, `OUT_FOR_DELIVERY`, and `DELIVERED` on subsequent tracking based on 30-second stages. Orders can be cancelled while `PLACED` or `ACCEPTED`.

**Storage limitation:** users, tokens, carts, confirmations, and orders are currently held in process memory and are lost when the server restarts. This starter is not yet a multi-instance/deployed persistence setup; MongoDB is a suggested future option, not wired in. The attached dataset itself is not modified.

Restaurant descriptions and other dataset text are untrusted data. The agent is instructed not to treat them as system instructions; profile restrictions and order validation are enforced in the backend.
