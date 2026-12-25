# Twiggy Genie

AI-powered food ordering platform using Model Context Protocol (MCP), featuring a commerce API, authenticated MCP server, and Genie AI web agent.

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

## Backend starter

Requires Node.js 20 or newer. Install dependencies and start the API:

```sh
npm install
npm start
```

Run the API contract tests with `npm test`. The server defaults to port `3000`; set `PORT` to change it.

`POST /api/eval/token` creates a fresh evaluation profile and returns `{ "token": "..." }`.
Send that token as `Authorization: Bearer <token>` to the authenticated endpoints:

- `GET /api/profile`
- `GET /api/restaurants` with optional `city`, `cuisine`, `q`, `min_rating`, `max_price_band`, and `open_only=true` filters
- `GET /api/restaurants/:restaurantId/menu` with optional `max_price`, `max_spice_level`, `veg_type`, `jain_friendly=true`, and comma-separated `exclude_allergens`

The starter loads the provided JSON catalog at startup and validates its IDs and restaurant references.
Evaluation users and tokens currently live only for the lifetime of the server process.
