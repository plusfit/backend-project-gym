import { FeedbackStatus } from '@/src/context/shared/enums/feedback-status.enum';

import { Feedback, FeedbackFilters, FeedbackResponse } from '../entities/feedback.entity';

export abstract class FeedbackRepository {
  abstract create(feedback: Partial<Feedback>): Promise<Feedback>;
  abstract findAll(filters: FeedbackFilters): Promise<FeedbackResponse>;
  abstract findById(id: string): Promise<Feedback | null>;
  abstract updateStatus(id: string, status: FeedbackStatus): Promise<Feedback | null>;
  abstract countByClientSince(clientId: string, since: Date): Promise<number>;
}
