import { BadRequestException } from '@nestjs/common';

/**
 * A rejection written by this module, safe to show to the client and the model.
 * Other services may put internal details in their own BadRequestException.
 */
export class AiRuleError extends BadRequestException {}
