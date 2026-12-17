import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';

import { FeedbackCategory } from '@/src/context/shared/enums/feedback-category.enum';
import { FeedbackStatus } from '@/src/context/shared/enums/feedback-status.enum';

import { ClientsService } from '../clients/clients.service';
import { CreateFeedbackDto } from './dto/create-feedback.dto';
import { GetFeedbacksDto } from './dto/get-feedbacks.dto';
import { Feedback, FeedbackResponse } from './entities/feedback.entity';
import { FeedbackRepository } from './repositories/feedback.repository';

export const MAX_FEEDBACKS_PER_DAY = 3;
export const ANONYMOUS_CLIENT_NAME = 'Anónimo';

@Injectable()
export class FeedbackService {
  private readonly logger = new Logger(FeedbackService.name);

  constructor(
    private readonly feedbackRepository: FeedbackRepository,
    private readonly clientsService: ClientsService,
  ) { }

  async create(clientId: string, createFeedbackDto: CreateFeedbackDto): Promise<Feedback> {
    this.logger.log(`Creating feedback for client: ${clientId}`);

    const client = await this.clientsService.findOne(clientId);
    if (!client) {
      throw new NotFoundException('Cliente no encontrado');
    }

    // Límite diario por día calendario (hora del servidor)
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const todayCount = await this.feedbackRepository.countByClientSince(clientId, startOfDay);
    if (todayCount >= MAX_FEEDBACKS_PER_DAY) {
      throw new BadRequestException(
        'Llegaste al límite de 3 sugerencias por día. Probá de nuevo mañana.',
      );
    }

    const isOther = createFeedbackDto.category === FeedbackCategory.OTHER;
    const comment = createFeedbackDto.comment?.trim();

    const feedback = await this.feedbackRepository.create({
      clientId,
      clientName: client.userInfo?.name || client.email || 'Cliente',
      category: createFeedbackDto.category,
      rating: isOther ? undefined : createFeedbackDto.rating,
      comment: comment ? comment : undefined,
      anonymous: createFeedbackDto.anonymous ?? false,
      status: FeedbackStatus.NEW,
    });

    this.logger.log(`Feedback created successfully: ${feedback.id}`);
    return feedback;
  }

  async findAll(filters: GetFeedbacksDto): Promise<FeedbackResponse> {
    this.logger.log('Finding all feedbacks with filters', filters);
    const result = await this.feedbackRepository.findAll(filters);
    return {
      ...result,
      data: result.data.map(feedback => this.hideIdentityIfAnonymous(feedback)),
    };
  }

  async updateStatus(id: string, status: FeedbackStatus): Promise<Feedback> {
    this.logger.log(`Updating feedback status: ${id} -> ${status}`);
    const feedback = await this.feedbackRepository.updateStatus(id, status);
    if (!feedback) {
      throw new NotFoundException('Feedback no encontrado');
    }
    return this.hideIdentityIfAnonymous(feedback);
  }

  private hideIdentityIfAnonymous(feedback: Feedback): Feedback {
    if (!feedback.anonymous) {
      return feedback;
    }
    return {
      ...feedback,
      clientId: null,
      clientName: ANONYMOUS_CLIENT_NAME,
    };
  }
}
