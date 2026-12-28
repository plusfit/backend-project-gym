import { createParamDecorator, type ExecutionContext, UnauthorizedException } from "@nestjs/common";
import jwt from "jsonwebtoken";

export const CurrentUser = createParamDecorator(
    (data: string | undefined, ctx: ExecutionContext) => {
        const request = ctx.switchToHttp().getRequest();

        if (request.user) {
            return data ? request.user[data] : request.user;
        }

        const authHeader = request.headers?.["authorization"];
        const queryToken = (request.query as Record<string, string> | undefined)?.["token"];
        let token: string | undefined;

        if (authHeader) {
            token = authHeader.split(" ")[1];
        } else if (queryToken) {
            token = queryToken;
        } else {
            throw new UnauthorizedException("Encabezado de autorización no encontrado");
        }

        if (!token) {
            throw new UnauthorizedException("Token no encontrado");
        }

        try {
            // Obtener el secret del entorno
            const secret = process.env.JWT_ACCESS_SECRET;
            if (!secret) {
                throw new UnauthorizedException("JWT secret no está configurado");
            }

            const decoded = jwt.verify(token, secret) as any;
            request.user = decoded;

            // Si se especifica un campo específico (ej: 'role', 'email'), devolver solo ese campo
            if (data) {
                return decoded[data];
            }

            // Si no, devolver todo el usuario decodificado
            return decoded;
        } catch {
            throw new UnauthorizedException("Token inválido");
        }
    }
);
