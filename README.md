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

Requires Node.js 20.19 or newer and MongoDB Community Server running locally. MongoDB defaults to `mongodb://127.0.0.1:27017`. The root npm project manages the Express API and React/Vite frontend as workspaces with one lockfile. Install dependencies, configure the local environment, and seed the supplied catalog:

```powershell
npm install
if (!(Test-Path .env)) { Copy-Item .env.example .env }
npm run seed
```

`npm run seed` upserts restaurants and dishes using their existing dataset IDs. It is safe to run repeatedly and does not drop user or order data. The backend fails during startup if MongoDB is unavailable or the catalog has not been seeded; it never falls back to in-memory storage.

For development, open two terminals:

```powershell
npm run dev:api
```

```powershell
npm run dev:web
```

Vite serves the React app at `http://localhost:5173` and proxies `/api` and `/mcp` to Express on port `3000`. To serve the production frontend through Express:

```powershell
npm run build
npm start
```

Set `GEMINI_API_KEY` in `.env` to enable streamed Genie chat. Genie uses Google's `@google/genai` SDK with the Interactions API; `GEMINI_MODEL` defaults to `gemini-3.8-flash`, and each Gemini request times out after 25 seconds by default. The SDK's automatic retries are disabled for generation requests so quota and model errors are returned promptly instead of being hidden behind retry delays. Configure `GEMINI_REQUEST_TIMEOUT_MS` from 1000 to 120000 milliseconds if needed; the full agent run is also capped at 75 seconds. Genie sends at most 12 recent history messages, trims each to 1,500 characters, and logs request size and tool-schema size without logging user content. MCP requests time out after 10 seconds, and no more than eight MCP tool executions are made per chat turn. `PORT` defaults to `3000`. MongoDB can be configured with `MONGODB_URI` and `MONGODB_DATABASE`. Restart the API after changing `.env`. Never commit `.env` or paste API keys into chat.

Run tests with:

```sh
npm test
```

Tests create isolated temporary databases, so the local MongoDB service must be running.

With the API running and `GEMINI_API_KEY` configured, run the provided sample-intent evaluation. It runs at least 25 cases by default; an optional count can be any number from 25 to 40:

```powershell
npm run eval
npm run eval -- 40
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
- Order endpoints: `POST /api/orders/preview`, `POST /api/orders/approve`, `POST /api/orders`, `GET /api/orders/:orderId`, and `POST /api/orders/:orderId/cancel`.
- `POST /api/orders/approve` requires the authenticated user to submit `{ "confirmationId": "...", "confirmed": true }` after explicitly approving the preview. It returns a separate, one-time approval ID. `POST /api/orders` requires both that approval ID and the matching preview confirmation ID.
- `GET /api/tools` and authenticated `POST /api/tools/:toolName` expose tool discovery and non-order tool calls. Orders must use the explicit approval flow.
- `POST /api/chat/stream` streams Genie responses and visible tool events over Server-Sent Events. It requires `GEMINI_API_KEY`.

## MCP client

The authenticated remote Streamable HTTP endpoint is `/mcp`, implemented with the official MCP TypeScript SDK and Streamable HTTP transport. External MCP clients connect to `http://localhost:3000/mcp` and send the same Bearer token in the `Authorization` header. Genie also connects to this endpoint with the official MCP client, obtains the published tool schemas, and invokes the same tools. Both paths share the same backend business logic.

`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`.

The confirmation ID from `preview_order` is generated securely, user-bound, expires after five minutes, and is one-time-use. `place_order` additionally requires a separate approval ID created only after an explicit confirmation through Genie or the authenticated `/api/orders/approve` endpoint. Backend placement rechecks ownership, expiration, cart contents, delivery address, restaurant availability, and single use.

For an MCP client that accepts remote-server configuration, use `http://localhost:3000/mcp` and send the evaluation token as `Authorization: Bearer <token>`.

## Ordering behavior and storage

The supplied JSON files seed the MongoDB catalog; the dataset is not modified. The API validates catalog IDs and dish-to-restaurant references at startup. Users, password hashes, token hashes, carts, order confirmations, approvals, and orders are stored in MongoDB. Cart prices and totals are calculated on the server. An over-budget cart is reported, not silently changed. Diet and allergen restrictions are enforced when adding dishes and again before preview and placement. Closed restaurants are rejected at preview and placement.

ETA is the longest selected dish preparation time plus Haversine travel time at an assumed 20 km/h. If profile coordinates are supplied, they are used; otherwise the destination is estimated from the average restaurant coordinates in the user's city. This fallback is an estimate, not a geocoded address.

Order status advances through `PLACED`, `ACCEPTED`, `PREPARING`, `OUT_FOR_DELIVERY`, and `DELIVERED` on subsequent tracking based on 30-second stages. Orders can be cancelled while `PLACED` or `ACCEPTED`.

Restaurant descriptions and other dataset text are untrusted data. The agent is instructed not to treat them as system instructions; profile restrictions and order validation are enforced in the backend.
