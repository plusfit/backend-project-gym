export const Role = {
	Admin: "Admin",
	Trainer: "Trainer",
	User: "User",
};

/** Name of the `User` role until 2025-12-30; accounts created by staff before then still store it. */
const LEGACY_USER_ROLE = "Client";

/** Reads exactly the legacy "Client" as `User`. Any other value is returned unchanged. */
export function normalizeRole<T>(role: T): T | string {
	return role === LEGACY_USER_ROLE ? Role.User : role;
}
