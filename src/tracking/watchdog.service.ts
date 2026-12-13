import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TelemetryService } from './telemetry.service.js';

const WATCHDOG_INTERVAL_MS = 3_000;

@Injectable()
export class WatchdogService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WatchdogService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly config: ConfigService,
    private readonly telemetry: TelemetryService,
  ) {}

  onModuleInit(): void {
    if (this.config.get<string>('WATCHDOG_ENABLED') === 'false') {
      this.logger.log('Telemetry watchdog disabled');
      return;
    }
    this.timer = setInterval(() => {
      this.telemetry.evaluateWatchdog();
    }, WATCHDOG_INTERVAL_MS);
    this.timer.unref();
    this.logger.log('Telemetry watchdog started (3s interval)');
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
