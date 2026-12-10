import {
  CallHandler, ExecutionContext, Injectable, NestInterceptor, StreamableFile,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

@Injectable()
export class ResponseInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      // file downloads are sent as they are, everything else gets wrapped
      map((data: unknown) => (data instanceof StreamableFile ? data : { success: true, data })),
    );
  }
}