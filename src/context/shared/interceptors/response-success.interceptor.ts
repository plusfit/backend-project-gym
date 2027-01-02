import {
	CallHandler,
	ExecutionContext,
	Injectable,
	NestInterceptor,
} from "@nestjs/common";
import { HttpStatus } from "@nestjs/common";
import { PATH_METADATA } from "@nestjs/common/constants.js";
import { Observable } from "rxjs";
import { map } from "rxjs/operators";

import { Role } from "../constants/roles.constant";

@Injectable()
export class ResponseInterceptor implements NestInterceptor {
	intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
		const response = context.switchToHttp().getResponse();
		const hidePrices = context.switchToHttp().getRequest().user?.role === Role.Trainer
			&& ["plans", "products", "clients"].includes(Reflect.getMetadata(PATH_METADATA, context.getClass()));

		return next.handle().pipe(
			map((data) => {
				// Solo aplicamos el formato estándar si la respuesta es exitosa (códigos 2xx)
				if (
					response.statusCode >= HttpStatus.OK &&
					response.statusCode < HttpStatus.BAD_REQUEST
				) {
					return {
						success: true,
						data: hidePrices && data != null
							? JSON.parse(JSON.stringify(data, (field, value) => field === "price" ? undefined : value))
							: data,
					};
				}

				// Devolvemos la respuesta tal como está si no es un código exitoso
				return data;
			}),
		);
	}
}
