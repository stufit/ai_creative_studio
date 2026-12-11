import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException } from '@nestjs/common';
import { isDomainError } from '@acs/contracts';

/** Maps DomainError to the HTTP contract (architecture §9.3): 422 / 404 / 403 / 409 / 429 / 503. */
@Catch()
export class DomainErrorFilter implements ExceptionFilter {
  catch(e: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse();
    if (isDomainError(e)) { res.status(e.httpStatus).json({ code: e.code, reason: e.reason ?? null, message: e.message, issues: e.issues }); return; }
    if (e instanceof HttpException) { res.status(e.getStatus()).json(e.getResponse()); return; }
    res.status(500).json({ code: 'INTERNAL', message: 'Internal error' });
  }
}
