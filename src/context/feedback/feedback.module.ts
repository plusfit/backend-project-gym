import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { ClientsModule } from '../clients/clients.module';
import { FeedbackController } from './feedback.controller';
import { FeedbackService } from './feedback.service';
import { FeedbackRepository } from './repositories/feedback.repository';
import { MongoFeedbackRepository } from './repositories/mongo-feedback.repository';
import { Feedback, FeedbackSchema } from './schemas/feedback.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Feedback.name, schema: FeedbackSchema },
    ]),
    ClientsModule,
  ],
  controllers: [FeedbackController],
  providers: [
    FeedbackService,
    {
      provide: FeedbackRepository,
      useClass: MongoFeedbackRepository,
    },
  ],
  exports: [FeedbackService],
})
export class FeedbackModule {}
