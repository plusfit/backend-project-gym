import {
	BadRequestException,
	Body,
	Controller,
	Delete,
	forwardRef,
	Get,
	HttpStatus,
	Inject,
	Param,
	Patch,
	Post,
	Req,
	UseGuards,
} from "@nestjs/common";
import {
	ApiBody,
	ApiCreatedResponse,
	ApiOkResponse,
	ApiOperation,
	ApiParam,
	ApiTags,
} from "@nestjs/swagger";

import { ClientsService } from "@/src/context/clients/clients.service";
import { Role } from "@/src/context/shared/constants/roles.constant";
import { CurrentUser } from "@/src/context/shared/guards/roles/current-user.decorator";
import {
	assertSelfOrStaff,
	assertTrainerCanManageClient,
	type AuthenticatedUser,
} from "@/src/context/shared/guards/roles/ownership.utils";
import { Roles } from "@/src/context/shared/guards/roles/roles.decorator";
import { RolesGuard } from "@/src/context/shared/guards/roles/roles.guard";

import { CreateOnboardingDto } from "./dto/create-onboarding.dto";
import {
	HealthInfoDto,
	PersonalInfoDto,
	TrainingPreferencesDto,
} from "./dto/create-onboarding.dto";
import { UpdateOnboardingDto } from "./dto/update-onboarding.dto";
import { OnboardingService } from "./onboarding.service";
import { Onboarding } from "./schemas/onboarding.schema";

@ApiTags("onboarding")
@UseGuards(RolesGuard)
@Controller("onboarding")
export class OnboardingController {
	constructor(
		private readonly onboardingService: OnboardingService,
		@Inject(forwardRef(() => ClientsService))
		private readonly clientsService: ClientsService,
	) {}

	@Post()
	@Roles(Role.Admin, Role.Trainer, Role.User)
	@ApiOperation({ summary: "Create a new onboarding record" })
	@ApiCreatedResponse({
		description: "The onboarding record has been successfully created.",
		type: Onboarding,
		status: HttpStatus.CREATED,
	})
	async create(
		@Body() createOnboardingDto: CreateOnboardingDto,
		@CurrentUser() user: AuthenticatedUser,
	): Promise<Onboarding> {
		assertSelfOrStaff(user, createOnboardingDto.userId);
		await assertTrainerCanManageClient(
			user,
			createOnboardingDto.userId,
			this.clientsService,
			{ allowSelf: true },
		);
		return this.onboardingService.create(createOnboardingDto);
	}

	@Get()
	@Roles(Role.Admin, Role.Trainer)
	@ApiOperation({ summary: "Get all onboarding records" })
	@ApiOkResponse({
		description: "Returns all onboarding records",
		type: [Onboarding],
	})
	findAll(): Promise<Onboarding[]> {
		return this.onboardingService.findAll();
	}

	@Get(":userId")
	@Roles(Role.Admin, Role.Trainer, Role.User)
	@ApiOperation({ summary: "Get onboarding by user ID" })
	@ApiParam({
		name: "userId",
		description: "User ID to find onboarding for",
		required: true,
	})
	@ApiOkResponse({
		description: "Returns the onboarding record for the specified user",
		type: Onboarding,
	})
	findOne(
		@Param("userId") userId: string,
		@CurrentUser() user: AuthenticatedUser,
	): Promise<Onboarding | null> {
		assertSelfOrStaff(user, userId);
		return this.onboardingService.findByUserId(userId);
	}

	@Patch(":userId")
	@Roles(Role.Admin, Role.Trainer, Role.User)
	@ApiOperation({ summary: "Update an onboarding record" })
	@ApiParam({
		name: "userId",
		description: "User ID to update onboarding for",
		required: true,
	})
	@ApiOkResponse({
		description: "The onboarding record has been successfully updated",
		type: Onboarding,
	})
	async update(
		@Param("userId") userId: string,
		@Body() updateOnboardingDto: UpdateOnboardingDto,
		@CurrentUser() user: AuthenticatedUser,
	): Promise<Onboarding> {
		assertSelfOrStaff(user, userId);
		await assertTrainerCanManageClient(user, userId, this.clientsService, {
			allowSelf: true,
		});
		if (
			updateOnboardingDto &&
			Object.prototype.hasOwnProperty.call(updateOnboardingDto, "userId")
		) {
			throw new BadRequestException(
				"No se puede modificar el userId de un onboarding",
			);
		}
		return this.onboardingService.update(userId, updateOnboardingDto);
	}

	@Patch(":userId/step/1")
	@Roles(Role.Admin, Role.Trainer, Role.User)
	@ApiOperation({ summary: "Update step 1 - Personal Information" })
	@ApiParam({
		name: "userId",
		description: "User ID to update onboarding step for",
		required: true,
	})
	@ApiBody({
		description: "Personal information data",
		type: PersonalInfoDto,
	})
	@ApiOkResponse({
		description: "The onboarding step has been successfully updated",
		type: Onboarding,
	})
	async updateStep1(
		@Param("userId") userId: string,
		@Body() personalInfo: PersonalInfoDto,
		@CurrentUser() user: AuthenticatedUser,
	): Promise<Onboarding> {
		assertSelfOrStaff(user, userId);
		await assertTrainerCanManageClient(user, userId, this.clientsService, {
			allowSelf: true,
		});
		return this.onboardingService.updateStep(userId, 1, personalInfo);
	}

	@Patch(":userId/step/2")
	@Roles(Role.Admin, Role.Trainer, Role.User)
	@ApiOperation({ summary: "Update step 2 - Health Information" })
	@ApiParam({
		name: "userId",
		description: "User ID to update onboarding step for",
		required: true,
	})
	@ApiBody({
		description: "Health information data",
		type: HealthInfoDto,
	})
	@ApiOkResponse({
		description: "The onboarding step has been successfully updated",
		type: Onboarding,
	})
	async updateStep2(
		@Param("userId") userId: string,
		@Body() healthInfo: HealthInfoDto,
		@CurrentUser() user: AuthenticatedUser,
	): Promise<Onboarding> {
		assertSelfOrStaff(user, userId);
		await assertTrainerCanManageClient(user, userId, this.clientsService, {
			allowSelf: true,
		});
		return this.onboardingService.updateStep(userId, 2, healthInfo);
	}

	@Patch(":userId/step/3")
	@Roles(Role.Admin, Role.Trainer, Role.User)
	@ApiOperation({ summary: "Update step 3 - Training Preferences" })
	@ApiParam({
		name: "userId",
		description: "User ID to update onboarding step for",
		required: true,
	})
	@ApiBody({
		description: "Training preferences data",
		type: TrainingPreferencesDto,
	})
	@ApiOkResponse({
		description: "The onboarding step has been successfully updated",
		type: Onboarding,
	})
	async updateStep3(
		@Param("userId") userId: string,
		@Body() trainingPreferences: TrainingPreferencesDto,
		@CurrentUser() user: AuthenticatedUser,
	): Promise<Onboarding> {
		assertSelfOrStaff(user, userId);
		await assertTrainerCanManageClient(user, userId, this.clientsService, {
			allowSelf: true,
		});
		return this.onboardingService.updateStep(userId, 3, trainingPreferences);
	}

	@Post(":userId/assign-plan")
	@Roles(Role.Admin, Role.Trainer, Role.User)
	@ApiOperation({
		summary: "Assign a plan automatically based on onboarding data",
	})
	@ApiParam({
		name: "userId",
		description:
			"User ID to assign a plan for (debe ser un ID válido de MongoDB)",
		required: true,
	})
	@ApiOkResponse({
		description:
			"Returns the client with the assigned plan and the plan details",
		schema: {
			type: "object",
			properties: {
				client: {
					type: "object",
					description: "Updated client information",
				},
				plan: {
					type: "object",
					description: "Details of the assigned plan",
				},
			},
		},
	})
	async assignPlan(
		@Param("userId") userId: string,
		@CurrentUser() user: AuthenticatedUser,
	) {
		assertSelfOrStaff(user, userId);
		await assertTrainerCanManageClient(user, userId, this.clientsService, {
			allowSelf: true,
		});
		return this.onboardingService.assignPlanBasedOnOnboarding(userId);
	}

	@Post("me/assign-plan")
	@Roles(Role.Admin, Role.Trainer, Role.User)
	@ApiOperation({
		summary: "Assign a plan automatically for the current authenticated user",
	})
	@ApiOkResponse({
		description:
			"Returns the client with the assigned plan and the plan details",
		schema: {
			type: "object",
			properties: {
				client: {
					type: "object",
					description: "Updated client information",
				},
				plan: {
					type: "object",
					description: "Details of the assigned plan",
				},
			},
		},
	})
	assignPlanForCurrentUser(@Req() req: any) {
		const user = (req as any).user;

		if (!user || (!user._id && !user.id)) {
			throw new BadRequestException(
				"No se pudo identificar al usuario autenticado",
			);
		}

		const userId = user._id || user.id;
		return this.onboardingService.assignPlanBasedOnOnboarding(userId);
	}

	@Delete(":userId")
	@Roles(Role.Admin, Role.Trainer)
	@ApiOperation({ summary: "Delete an onboarding record" })
	@ApiParam({
		name: "userId",
		description: "User ID to delete onboarding for",
		required: true,
	})
	@ApiOkResponse({
		description: "The onboarding record has been successfully deleted",
		type: Onboarding,
	})
	async remove(
		@Param("userId") userId: string,
		@CurrentUser() user: AuthenticatedUser,
	): Promise<Onboarding> {
		await assertTrainerCanManageClient(user, userId, this.clientsService, {
			allowSelf: true,
		});
		return this.onboardingService.remove(userId);
	}
}
