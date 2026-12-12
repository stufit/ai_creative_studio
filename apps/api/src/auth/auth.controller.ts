import { Body, Controller, Get, HttpCode, HttpException, Inject, Post, Req, Res } from '@nestjs/common';
import { AUTH_OPTIONS, type AuthOptions, CurrentActor, Public, sessionToken } from './auth.guard';
import { AuthService, SESSION_COOKIE } from './auth.service';
import type { Actor } from '@acs/orchestrator';

interface HttpRes { setHeader(name: string, value: string): void }
interface HttpReq { headers: Record<string, string | undefined>; sessionToken?: string }

const MAX_FAILURES = 10, WINDOW_MS = 15 * 60_000;

@Controller('v1/auth')
export class AuthController {
  private readonly failures = new Map<string, number[]>();
  constructor(@Inject(AuthService) private readonly auth: AuthService, @Inject(AUTH_OPTIONS) private readonly o: AuthOptions) {}

  private cookie(res: HttpRes, token: string, maxAgeSec: number): void {
    const parts = [`${SESSION_COOKIE}=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
    if (this.o.cookieSecure) parts.push('Secure');
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body() body: { email?: string; password?: string; workspaceId?: string }, @Res({ passthrough: true }) res: HttpRes) {
    const key = String(body?.email ?? '').trim().toLowerCase();
    const now = Date.now();
    const recent = (this.failures.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
    if (recent.length >= MAX_FAILURES) throw new HttpException({ code: 'RATE_LIMITED', message: '로그인 시도가 너무 많습니다. 잠시 후 다시 시도하세요.' }, 429);
    const r = await this.auth.login(key, String(body?.password ?? ''), body?.workspaceId);
    if (!r) {
      this.failures.set(key, [...recent, now]);
      throw new HttpException({ code: 'INVALID_CREDENTIALS', message: '이메일 또는 비밀번호가 올바르지 않습니다' }, 401);
    }
    this.failures.delete(key);
    this.cookie(res, r.token, Math.floor((r.session.expiresAt - now) / 1000));
    // The token is also returned for API clients that use `Authorization: Bearer`; the web app relies on the cookie.
    return { token: r.token, ...await this.me({ userId: r.session.userId, workspaceId: r.session.workspaceId }) };
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: HttpReq, @Res({ passthrough: true }) res: HttpRes): Promise<void> {
    await this.auth.logout(sessionToken(req));
    this.cookie(res, '', 0);
  }

  @Get('me')
  async me(@CurrentActor() actor: Actor) {
    const user = await this.auth.user(actor.userId);
    const memberships = await this.auth.memberships(actor.userId);
    const active = memberships.find((m) => m.workspaceId === actor.workspaceId);
    return {
      user: { id: actor.userId, email: user?.email ?? null, displayName: user?.displayName ?? actor.userId },
      workspace: { id: actor.workspaceId, role: active?.role ?? null, clientId: active?.clientId ?? null },
      workspaces: memberships,
    };
  }

  @Post('workspace')
  @HttpCode(200)
  async switchWorkspace(@Req() req: HttpReq, @Body() body: { workspaceId?: string }) {
    const s = req.sessionToken ? await this.auth.switchWorkspace(req.sessionToken, String(body?.workspaceId ?? '')) : undefined;
    if (!s) throw new HttpException({ code: 'NOT_FOUND', message: 'Not found' }, 404);
    return this.me({ userId: s.userId, workspaceId: s.workspaceId });
  }
}
