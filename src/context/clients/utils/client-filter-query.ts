import { ClientFilters } from "../interfaces/clients.interface";

function addFilter(field: string, value: any, target: any) {
  if (typeof value === "string" && value.trim() !== "") {
    target.$or.push({ [field]: { $regex: value, $options: "i" } });
  } else if (value) {
    target.$or.push({ [field]: value });
  }
}

/**
 * Mongo query for the client list filters. Shared by the clients list, the CSV
 * export and the notification campaigns, so "overdue" or "without plan" means
 * the same set of clients everywhere.
 */
export function buildClientFilterQuery(clientFilters: ClientFilters): any {
  const { name, email, CI, role, withoutPlan, disabled, overdue } = clientFilters;
  const filters: any = { $or: [] };

  if (role) {
    filters.role = role;
  }

  if (name || email || CI) {
    filters.$or = [];

    addFilter("userInfo.name", name, filters);
    addFilter("email", email, filters);
    addFilter("userInfo.CI", CI, filters);
  }

  if (withoutPlan) {
    filters.planId = { $in: [undefined, undefined, ""] }; // null, undefined o vacío
  }

  if (disabled !== undefined) {
    filters.disabled = disabled;
  }

  if (overdue) {
    filters.availableDays = { $lte: 0 };
    filters.disabled = false; // Solo clientes habilitados cuando se busca por atrasados
  }

  if (filters.$or && filters.$or.length === 0) {
    delete filters.$or;
  }

  return filters;
}
