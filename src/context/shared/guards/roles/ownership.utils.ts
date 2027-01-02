import { ForbiddenException } from "@nestjs/common";

import { Role } from "@/src/context/shared/constants/roles.constant";

export interface AuthenticatedUser {
	_id?: string;
	id?: string;
	role?: string;
}

export interface ClientRoleLookup {
	findOne(id: string): Promise<{ role?: string } | null>;
}

export function isStaffRole(role: string | undefined): boolean {
	return role === Role.Admin || role === Role.Trainer;
}

/** Payment status is for the Admin only, like prices and income. */
export function canSeePayments(user: { role?: string } | undefined): boolean {
	return user?.role === Role.Admin;
}

export function getAuthenticatedUserId(
	user: AuthenticatedUser | undefined,
): string | undefined {
	const rawId = user?._id ?? user?.id;
	return rawId !== undefined && rawId !== null ? String(rawId) : undefined;
}

export function isSameUserId(
	a: string | undefined | null,
	b: string | undefined | null,
): boolean {
	if (a === undefined || a === null || b === undefined || b === null) {
		return false;
	}
	const left = String(a).toLowerCase();
	const right = String(b).toLowerCase();
	return left.length > 0 && left === right;
}

export function assertSelfOrStaff(
	user: AuthenticatedUser | undefined,
	targetUserId: string,
	message = "No tienes permiso para acceder o modificar recursos de otro usuario",
): void {
	if (isStaffRole(user?.role)) {
		return;
	}

	const currentUserId = getAuthenticatedUserId(user);
	if (!currentUserId || currentUserId !== String(targetUserId)) {
		throw new ForbiddenException(message);
	}
}

export const assertSelfOrAdmin = assertSelfOrStaff;

/**
 * Shared guard helper ensuring a Trainer cannot modify an Admin or another Trainer
 * through any client-targeted mutating route. When `allowSelf` is false (e.g. disable/delete),
 * a Trainer is also blocked from acting on their own account (matched case-insensitively).
 * Admin is unrestricted; User is handled by `assertSelfOrStaff`.
 */
export async function assertTrainerCanManageClient(
	user: AuthenticatedUser | undefined,
	targetClientId: string,
	clientsService: ClientRoleLookup,
	options: { allowSelf?: boolean; message?: string } = {},
): Promise<{ role?: string } | null> {
	if (user?.role !== Role.Trainer) {
		return null;
	}

	const allowSelf = options.allowSelf ?? true;
	const currentUserId = getAuthenticatedUserId(user);
	const isSelfExact = currentUserId === String(targetClientId);

	if (!allowSelf && isSameUserId(currentUserId, targetClientId)) {
		throw new ForbiddenException(
			options.message ??
				"No tienes permiso para realizar esta acción sobre tu propia cuenta",
		);
	}

	const targetClient = await clientsService.findOne(targetClientId);
	if (targetClient?.role === Role.Admin) {
		throw new ForbiddenException(
			options.message ??
				"No tienes permiso para acceder o modificar cuentas de administrador",
		);
	}

	if (targetClient?.role === Role.Trainer && (!allowSelf || !isSelfExact)) {
		throw new ForbiddenException(
			options.message ??
				"No tienes permiso para acceder o modificar cuentas de otros entrenadores",
		);
	}

	return targetClient;
}
