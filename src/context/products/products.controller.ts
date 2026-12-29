import { Body, Controller, Get, Logger, Post, Query, UseGuards } from "@nestjs/common";
import { ApiBody, ApiResponse } from "@nestjs/swagger";

import { CreateProductDto } from "@/src/context/products/dtos/create-product.dto";
import { FiltersDto } from "@/src/context/products/dtos/filters.dto";
import { PageDto } from "@/src/context/products/dtos/page.dto";
import {
	Product,
	ProductResponse,
} from "@/src/context/products/entities/product.entity";
import { ProductsService } from "@/src/context/products/products.service";
import { Role } from "@/src/context/shared/constants/roles.constant";
import { Roles } from "@/src/context/shared/guards/roles/roles.decorator";
import { RolesGuard } from "@/src/context/shared/guards/roles/roles.guard";

@Roles(Role.Admin, Role.Trainer)
@UseGuards(RolesGuard)
@Controller("products")
export class ProductsController {
	logger = new Logger(ProductsService.name);
	constructor(private readonly productsService: ProductsService) {}

	@ApiResponse({ status: 201, description: "Product created" })
	@ApiBody({
		description: "El producto",
		type: [CreateProductDto],
	})
	@Post("create")
	@Roles(Role.Admin)
	createProduct(@Body() createProductDto: CreateProductDto): Promise<Product> {
		this.logger.log("Creating a new Product");
		return this.productsService.createProduct(createProductDto);
	}

	@Get()
	getProducts(
		@Query() pageDto: PageDto,
		@Query() filtersDto: FiltersDto,
	): Promise<ProductResponse> {
		this.logger.log("Getting products");
		return this.productsService.getProducts(
			pageDto.page,
			pageDto.limit,
			filtersDto.name,
			filtersDto.productType,
		);
	}
}
