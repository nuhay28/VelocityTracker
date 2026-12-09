import { Injectable, Logger, NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { NextFunction, Request, Response } from 'express';

@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  private readonly logger = new Logger('HTTP');

  use(req: Request, res: Response, next: NextFunction) {
    const id = randomUUID();
    res.setHeader('x-request-id', id);
    res.on('finish', () => {
      this.logger.log(`${id} ${req.method} ${req.originalUrl} ${res.statusCode}`);
    });
    next();
  }
}