import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpStatus,
    Logger,
    Param,
    Patch,
    Post,
    Query,
    UseGuards,
} from '@nestjs/common';

import { Role } from "@/src/context/shared/constants/roles.constant";
import { Roles } from "@/src/context/shared/guards/roles/roles.decorator";
import { RolesGuard } from "@/src/context/shared/guards/roles/roles.guard";

import { CreatePaymentDto } from './dto/create-payment.dto';
import { GetPaymentsDto } from './dto/get-payments.dto';
import { GetPaymentsSummaryDto } from './dto/get-payments-summary.dto';
import { UpdatePaymentAmountDto } from './dto/update-payment-amount.dto';
import { PaymentsService } from './payments.service';

@Controller('payments')
export class PaymentsController {
    private readonly logger = new Logger(PaymentsController.name);

    constructor(private readonly paymentsService: PaymentsService) { }

    @Post()
    @Roles(Role.Admin)
    @UseGuards(RolesGuard)
    @HttpCode(HttpStatus.CREATED)
    async create(@Body() createPaymentDto: CreatePaymentDto) {
        const payment = await this.paymentsService.create(createPaymentDto);
        return payment;
    }

    @Get()
    @Roles(Role.Admin)
    @UseGuards(RolesGuard)
    async findAll(@Query() queryDto: GetPaymentsDto) {

        const result = await this.paymentsService.findAll(queryDto);

        return result;
    }

    @Get('summary')
    @Roles(Role.Admin)
    @UseGuards(RolesGuard)
    async getSummaryByDateRange(@Query() summaryDto: GetPaymentsSummaryDto) {
        const summary = await this.paymentsService.getSummaryByDateRange(summaryDto);

        this.logger.log(`Payment summary calculated: ${summary.count} payments with total amount ${summary.totalAmount}`);
        return summary;
    }

    @Get('search-by-name/:name')
    @Roles(Role.Admin)
    @UseGuards(RolesGuard)
    async searchByClientName(@Param('name') name: string, @Query() queryDto: Omit<GetPaymentsDto, 'clientName'>) {

        const searchQuery = {
            ...queryDto,
            clientName: name
        };

        const result = await this.paymentsService.findAll(searchQuery);
        return result;
    }

    @Get(':id')
    @Roles(Role.Admin)
    @UseGuards(RolesGuard)
    async findById(@Param('id') id: string) {
        const payment = await this.paymentsService.findById(id);

        return payment;
    }

    @Patch(':id')
    @Roles(Role.Admin)
    @UseGuards(RolesGuard)
    @HttpCode(HttpStatus.OK)
    async updateAmount(
        @Param('id') id: string,
        @Body() updatePaymentAmountDto: UpdatePaymentAmountDto
    ) {
        const updatedPayment = await this.paymentsService.updateAmount(id, updatePaymentAmountDto);

        this.logger.log(`Payment amount updated successfully for ID: ${id}`);
        return updatedPayment;
    }

    @Delete(':id')
    @Roles(Role.Admin)
    @UseGuards(RolesGuard)
    @HttpCode(HttpStatus.OK)
    async delete(@Param('id') id: string) {
        const result = await this.paymentsService.delete(id);
        return result;
    }
}