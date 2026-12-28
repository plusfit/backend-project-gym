import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';

import { ClientsModule } from '@/src/context/clients/clients.module';
import { GymAccessModule } from '@/src/context/gym-access/gym-access.module';
import { PaymentsModule } from '@/src/context/payments/payments.module';
import { PlansModule } from '@/src/context/plans/plans.module';
import { SchedulesModule } from '@/src/context/schedules/schedules.module';

import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { AiProvider } from './providers/ai-provider';
import { createAiProvider } from './providers/ai-provider.factory';
import { AiRepository } from './repositories/ai.repository';
import { MongoAiRepository } from './repositories/mongo-ai.repository';
import { AiConversation, AiConversationSchema } from './schemas/ai-conversation.schema';
import { AiDailyUsage, AiDailyUsageSchema } from './schemas/ai-daily-usage.schema';
import { AiMessage, AiMessageSchema } from './schemas/ai-message.schema';
import { AiPendingAction, AiPendingActionSchema } from './schemas/ai-pending-action.schema';
import { AiToolsService } from './services/ai-tools.service';
import { ScheduleChangesService } from './services/schedule-changes.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: AiConversation.name, schema: AiConversationSchema },
      { name: AiMessage.name, schema: AiMessageSchema },
      { name: AiPendingAction.name, schema: AiPendingActionSchema },
      { name: AiDailyUsage.name, schema: AiDailyUsageSchema },
    ]),
    ClientsModule,
    GymAccessModule,
    PaymentsModule,
    PlansModule,
    SchedulesModule,
  ],
  controllers: [AiController],
  providers: [
    AiService,
    AiToolsService,
    ScheduleChangesService,
    { provide: AiRepository, useClass: MongoAiRepository },
    { provide: AiProvider, useFactory: createAiProvider, inject: [ConfigService] },
  ],
})
export class AiModule {}
