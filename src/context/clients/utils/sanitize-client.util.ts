const SENSITIVE_CLIENT_FIELDS = [
	"refreshToken",
	"password",
	"plainPassword",
] as const;

export function stripSensitiveClientFields<T>(doc: T): T {
	if (!doc || typeof doc !== "object") {
		return doc;
	}

	const raw =
		typeof (doc as { toObject?: () => Record<string, unknown> }).toObject ===
		"function"
			? (doc as { toObject: () => Record<string, unknown> }).toObject()
			: { ...(doc as Record<string, unknown>) };

	for (const field of SENSITIVE_CLIENT_FIELDS) {
		delete raw[field];
	}

	if (raw.userInfo && typeof raw.userInfo === "object") {
		const rawUserInfo =
			typeof (raw.userInfo as { toObject?: () => Record<string, unknown> })
				.toObject === "function"
				? (raw.userInfo as { toObject: () => Record<string, unknown> }).toObject()
				: { ...(raw.userInfo as Record<string, unknown>) };
		delete rawUserInfo.password;
		raw.userInfo = rawUserInfo;
	}

	return raw as T;
}

export function stripSensitiveClientFieldsList<T>(docs: T[]): T[] {
	if (!Array.isArray(docs)) {
		return docs;
	}
	return docs.map((doc) => stripSensitiveClientFields(doc));
}

export function buildUserInfoDotSet(
	userInfo: Record<string, unknown>,
): Record<string, unknown> {
	const userInfoSource =
		typeof (userInfo as { toObject?: () => Record<string, unknown> })
			.toObject === "function"
			? (userInfo as { toObject: () => Record<string, unknown> }).toObject()
			: userInfo;

	const dotFields: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(userInfoSource)) {
		if (value === undefined || key === "_id" || key.startsWith("$")) {
			continue;
		}
		dotFields[`userInfo.${key}`] = value;
	}
	return dotFields;
}

export function buildSafeClientUpdate(
	update: Record<string, unknown>,
): Record<string, unknown> {
	if (!update || typeof update !== "object") {
		return update;
	}

	const keys = Object.keys(update);
	if (keys.some((k) => k.startsWith("$"))) {
		return update;
	}

	const source =
		typeof (update as { toObject?: () => Record<string, unknown> }).toObject ===
		"function"
			? (update as { toObject: () => Record<string, unknown> }).toObject()
			: { ...update };

	const setFields: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(source)) {
		if (value === undefined || key === "_id" || key === "__v") {
			continue;
		}

		if (key === "userInfo" && value && typeof value === "object") {
			Object.assign(
				setFields,
				buildUserInfoDotSet(value as Record<string, unknown>),
			);
		} else {
			setFields[key] = value;
		}
	}

	return { $set: setFields };
}
