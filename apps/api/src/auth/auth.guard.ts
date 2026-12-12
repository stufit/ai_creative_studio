import { type CanActivate, type ExecutionContext, HttpException, Inject, Injectable, SetMetadata, createParamDecorator } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DomainError } from '@acs/contracts';
import type { Actor } from '@acs/orchestrator';
import { AuthService, SESSION_COOKIE, parseCookies } from './auth.service';

export const AUTH_OPTIONS = Symbol('AUTH_OPTIONS');
export interface AuthOptions {
  /**
   * Legacy `x-user-id` / `x-workspace-id` identity. Development and tests only (ACS_DEV_HEADER_AUTH=true);
   * never enable it on a shared deployment, since anyone could claim any user.
   */
  devHeaderAuth: boolean;
  /** Mark the session cookie Secure (behind HTTPS). */
  cookieSecure: boolean;
}

const PUBLIC = 'acs:public';
/** Route reachable without a session (login, health, customer review links that carry their own token). */
export const Public = () => SetMetadata(PUBLIC, true);

interface AuthedRequest { headers: Record<string, string | undefined>; actor?: Actor; sessionToken?: string }

export function sessionToken(req: { headers: Record<string, string | undefined> }): string | undefined {
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer ')) return auth.slice(7).trim() || undefined;
  return parseCookies(req.headers.cookie)[SESSION_COOKIE];
}

/**
 * Global guard: every non-public route needs a valid session. The resolved actor (user + active workspace) is what the
 * Studio checks roles and workspace scope against, so the guard itself never decides permissions.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector, @Inject(AuthService) private readonly auth: AuthService, @Inject(AUTH_OPTIONS) private readonly o: AuthOptions) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const token = sessionToken(req);
    const session = await this.auth.resolve(token);
    if (session) {
      req.actor = { userId: session.userId, workspaceId: session.workspaceId };
      req.sessionToken = token;
      return true;
    }
    if (this.o.devHeaderAuth && !token) {
      const userId = req.headers['x-user-id'], workspaceId = req.headers['x-workspace-id'];
      // Legacy behaviour kept for the Phase-1 tests: no identity looks like a missing resource.
      if (!userId || !workspaceId) throw new DomainError('NOT_FOUND', 'Not found');
      req.actor = { userId, workspaceId };
      return true;
    }
    throw new HttpException({ code: 'UNAUTHENTICATED', message: '로그인이 필요합니다' }, 401);
  }
}

export const CurrentActor = createParamDecorator((_: unknown, ctx: ExecutionContext): Actor => {
  const actor = ctx.switchToHttp().getRequest<AuthedRequest>().actor;
  if (!actor) throw new HttpException({ code: 'UNAUTHENTICATED', message: '로그인이 필요합니다' }, 401);
  return actor;
});
