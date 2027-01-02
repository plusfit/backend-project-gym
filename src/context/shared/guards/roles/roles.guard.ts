import {
	type CanActivate,
	type ExecutionContext,
	ForbiddenException,
	Injectable,
	UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Reflector } from "@nestjs/core";
import jwt from "jsonwebtoken";

import { normalizeRole } from "@/src/context/shared/constants/roles.constant";
import { ROLES_KEY } from "@/src/context/shared/guards/roles/roles.decorator";

@Injectable()
export class RolesGuard implements CanActivate {
	constructor(
		private readonly reflector: Reflector,
		private readonly configService: ConfigService,
	) {}

	canActivate(context: ExecutionContext): boolean {
		const requiredRoles = this.getRequiredRoles(context);

		if (!requiredRoles) {
			return true; // Si no se requieren roles específicos, permite el acceso
		}

		const req = context.switchToHttp().getRequest();
		const token = this.extractTokenFromRequest(req);
		const decoded = this.verifyToken(token);
		const userRole = normalizeRole(decoded?.role); //del token obtengo el rol del usuario
		req.user = { ...decoded, role: userRole };

		if (!userRole) {
			throw new ForbiddenException("Rol de usuario no encontrado");
		}

		const hasRole = this.userHasRequiredRole(userRole, requiredRoles);

		if (!hasRole) {
			throw new ForbiddenException("El usuario no tiene el rol requerido");
		}
		return true;
	}

	private getRequiredRoles(context: ExecutionContext): string[] | undefined {
		return this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
			context.getHandler(),
			context.getClass(),
		]);
	}

	private extractTokenFromRequest(req: any): string {
		const authHeader: string | undefined = req.headers?.["authorization"];
		if (authHeader) {
			const token = authHeader.split(" ")[1];
			if (!token) {
				throw new UnauthorizedException("Token no encontrado");
			}
			return token;
		}

		const queryToken = (req.query as Record<string, string> | undefined)?.[
			"token"
		];
		if (queryToken) {
			return queryToken;
		}

		throw new UnauthorizedException("Encabezado de autorización no encontrado");
	}

	private verifyToken(token: string): any {
		const secret = this.configService.get<string>("JWT_ACCESS_SECRET");
		if (!secret) {
			throw new UnauthorizedException("JWT secret no está configurado");
		}

		try {
			return jwt.verify(token, secret);
		} catch {
			throw new UnauthorizedException("Token inválido");
		}
	}

	private userHasRequiredRole(
		userRole: string,
		requiredRoles: string[],
	): boolean {
		return requiredRoles.includes(userRole);
	}
}
