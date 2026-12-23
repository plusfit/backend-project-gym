import { ForbiddenException } from "@nestjs/common";

import { Role } from "@/src/context/shared/constants/roles.constant";

export interface AuthenticatedUser {
	_id?: string;
	id?: string;
	role?: string;
}

export function getAuthenticatedUserId(
	user: AuthenticatedUser | undefined,
): string | undefined {
	const rawId = user?._id ?? user?.id;
	return rawId !== undefined && rawId !== null ? String(rawId) : undefined;
}

export function assertSelfOrAdmin(
	user: AuthenticatedUser | undefined,
	targetUserId: string,
	message = "No tienes permiso para acceder o modificar recursos de otro usuario",
): void {
	if (user?.role === Role.Admin) {
		return;
	}

	const currentUserId = getAuthenticatedUserId(user);
	if (!currentUserId || currentUserId !== String(targetUserId)) {
		throw new ForbiddenException(message);
	}
}
