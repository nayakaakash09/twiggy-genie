const allergenAliases = new Map([
  ["peanuts", "peanut"],
  ["tree nuts", "tree_nut"],
  ["tree-nuts", "tree_nut"],
  ["tree_nuts", "tree_nut"],
  ["soybeans", "soy"],
  ["milk", "dairy"],
]);

export function normalizeDiet(diet) {
  const value = typeof diet === "string" ? diet.trim().toLowerCase() : "";
  if (value === "vegetarian") return "veg";
  if (value === "non-veg" || value === "non_veg") return "nonveg";
  return value;
}

export function normalizeAllergen(allergen) {
  const value = allergen.trim().toLowerCase();
  return allergenAliases.get(value) ?? value;
}

export function dishMatchesProfile(dish, user) {
  if (user.diet === "veg" && dish.veg_type !== "veg") return false;
  if (user.diet === "jain" && (dish.veg_type !== "veg" || !dish.jain_friendly)) return false;
  const avoidedAllergens = new Set((user.allergens ?? []).map(normalizeAllergen));
  return !dish.allergens.some((allergen) => avoidedAllergens.has(normalizeAllergen(allergen)));
}
