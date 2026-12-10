import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AssistantService } from './assistant.service.js';
import { AskDto } from './dto/ask.dto.js';

@ApiTags('assistant')
@ApiBearerAuth()
@Controller('assistant')
export class AssistantController {
  constructor(private readonly assistant: AssistantService) {}

  // Logged-in users only, with a strict rate limit, because every call can cost money
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(200)
  @Post('ask')
  ask(@Body() dto: AskDto) {
    return this.assistant.ask(dto);
  }
}
