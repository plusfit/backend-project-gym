import { FeedbackCategory } from '@/src/context/shared/enums/feedback-category.enum';
import { FeedbackStatus } from '@/src/context/shared/enums/feedback-status.enum';

export class Feedback {
  id!: string;
  // null cuando el feedback es anónimo y se devuelve al admin
  clientId!: string | null;
  clientName!: string;
  category!: FeedbackCategory;
  rating?: number;
  comment?: string;
  anonymous!: boolean;
  status!: FeedbackStatus;
  branchId?: string;
  createdAt!: Date;
  updatedAt!: Date;
}

export interface FeedbackFilters {
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  category?: FeedbackCategory;
  rating?: number;
  status?: FeedbackStatus;
  page?: number;
  limit?: number;
}

export interface FeedbackResponse {
  data: Feedback[];
  pagination: {
    currentPage: number;
    totalPages: number;
    totalCount: number;
    limit: number;
  };
}
