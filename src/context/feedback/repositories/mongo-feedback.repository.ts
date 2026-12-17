import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';

import { FeedbackStatus } from '@/src/context/shared/enums/feedback-status.enum';

import { Feedback, FeedbackFilters, FeedbackResponse } from '../entities/feedback.entity';
import { Feedback as FeedbackSchema, FeedbackDocument } from '../schemas/feedback.schema';
import { FeedbackRepository } from './feedback.repository';

const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

@Injectable()
export class MongoFeedbackRepository extends FeedbackRepository {
  constructor(
    @InjectModel(FeedbackSchema.name)
    private readonly feedbackModel: Model<FeedbackDocument>,
  ) {
    super();
  }

  async create(feedback: Partial<Feedback>): Promise<Feedback> {
    const createdFeedback = new this.feedbackModel(feedback);
    const savedFeedback = await createdFeedback.save();
    return this.mapToEntity(savedFeedback);
  }

  async findAll(filters: FeedbackFilters): Promise<FeedbackResponse> {
    const { dateFrom, dateTo, search, category, rating, status } = filters;
    // Los query params llegan como string (el ValidationPipe global no transforma)
    const page = Math.max(Number(filters.page) || 1, 1);
    const limit = Math.max(Number(filters.limit) || 10, 1);
    const skip = (page - 1) * limit;

    const query: any = {};

    // Date range filter
    if (dateFrom || dateTo) {
      query.createdAt = {};
      if (dateFrom) {
        query.createdAt.$gte = new Date(dateFrom);
      }
      if (dateTo) {
        const to = new Date(dateTo);
        // Si llega solo la fecha (YYYY-MM-DD) incluimos el día completo
        if (DATE_ONLY_REGEX.test(dateTo)) {
          to.setUTCHours(23, 59, 59, 999);
        }
        query.createdAt.$lte = to;
      }
    }

    // Search filter: por nombre (solo no anónimos, para no revelar identidad) o comentario
    if (search) {
      const regex = { $regex: escapeRegex(search), $options: 'i' };
      query.$or = [
        { clientName: regex, anonymous: { $ne: true } },
        { comment: regex },
      ];
    }

    if (category) {
      query.category = category;
    }

    if (rating !== undefined && rating !== null && String(rating) !== '') {
      query.rating = Number(rating);
    }

    if (status) {
      query.status = status;
    }

    const [data, totalCount] = await Promise.all([
      this.feedbackModel
        .find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .exec(),
      this.feedbackModel.countDocuments(query).exec(),
    ]);

    const totalPages = Math.ceil(totalCount / limit);

    return {
      data: data.map(doc => this.mapToEntity(doc)),
      pagination: {
        currentPage: page,
        totalPages,
        totalCount,
        limit,
      },
    };
  }

  async findById(id: string): Promise<Feedback | null> {
    if (!isValidObjectId(id)) {
      return null;
    }
    const feedback = await this.feedbackModel.findById(id).exec();
    return feedback ? this.mapToEntity(feedback) : null;
  }

  async updateStatus(id: string, status: FeedbackStatus): Promise<Feedback | null> {
    if (!isValidObjectId(id)) {
      return null;
    }
    const updatedFeedback = await this.feedbackModel
      .findByIdAndUpdate(id, { status }, { new: true })
      .exec();
    return updatedFeedback ? this.mapToEntity(updatedFeedback) : null;
  }

  async countByClientSince(clientId: string, since: Date): Promise<number> {
    return await this.feedbackModel
      .countDocuments({ clientId, createdAt: { $gte: since } })
      .exec();
  }

  private mapToEntity(doc: FeedbackDocument): Feedback {
    return {
      id: doc._id?.toString() || '',
      clientId: doc.clientId ? doc.clientId.toString() : null,
      clientName: doc.clientName,
      category: doc.category,
      rating: doc.rating ?? undefined,
      comment: doc.comment ?? undefined,
      anonymous: doc.anonymous ?? false,
      status: doc.status,
      branchId: doc.branchId ? doc.branchId.toString() : undefined,
      createdAt: doc.createdAt || new Date(),
      updatedAt: doc.updatedAt || new Date(),
    };
  }
}
