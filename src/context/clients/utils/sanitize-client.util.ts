const SENSITIVE_CLIENT_FIELDS = [
	"refreshToken",
	"password",
	"plainPassword",
] as const;

const MONGO_PATH_NOT_VIABLE_CODE = 28;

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

		if (
			key === "userInfo" &&
			value !== null &&
			typeof value === "object" &&
			!Array.isArray(value)
		) {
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

export function hasUserInfoDotFields(update: Record<string, unknown>): boolean {
	const setObj = update?.$set;
	if (!setObj || typeof setObj !== "object") {
		return false;
	}
	return Object.keys(setObj as Record<string, unknown>).some((key) =>
		key.startsWith("userInfo."),
	);
}

interface UpdatableClientModel<T> {
	updateOne(
		filter: Record<string, unknown>,
		update: Record<string, unknown>,
	): { exec(): Promise<unknown> };
	findByIdAndUpdate(
		id: string,
		update: Record<string, unknown>,
		options: { new: true },
	): { exec(): Promise<T | null> };
}

/**
 * Safely executes a client update containing dotted `userInfo.*` `$set` fields.
 * If the document currently has `userInfo: null`, atomically initializes it to `{}`
 * (using `$type: "null"` so existing objects are never overwritten under concurrency)
 * before running `findByIdAndUpdate`, retrying once on MongoDB code 28 (PathNotViable)
 * in case a concurrent writer set `userInfo: null` between the two writes.
 */
export async function applySafeClientUpdate<T>(
	clientModel: UpdatableClientModel<T>,
	id: string,
	safeUpdate: Record<string, unknown>,
): Promise<T | null> {
	const needsNullGuard = hasUserInfoDotFields(safeUpdate);

	const runUpdate = async (): Promise<T | null> => {
		if (needsNullGuard) {
			await clientModel
				.updateOne({ _id: id, userInfo: { $type: "null" } }, { $set: { userInfo: {} } })
				.exec();
		}
		return await clientModel
			.findByIdAndUpdate(id, safeUpdate, { new: true })
			.exec();
	};

	try {
		return await runUpdate();
	} catch (error: any) {
		if (needsNullGuard && error?.code === MONGO_PATH_NOT_VIABLE_CODE) {
			return await runUpdate();
		}
		throw error;
	}
}
