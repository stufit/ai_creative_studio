import { Body, Controller, Get, Inject, Param, Post, Res } from '@nestjs/common';
import type { Studio } from '@acs/orchestrator';
import { Public } from './auth/auth.guard';
import { STUDIO } from './studio.factory';
import { clientView } from './views';

interface HttpRes { setHeader(n: string, v: string): void; end(b: Buffer): void }

/**
 * Customer review link (A07, A22, A29). No session: the unguessable token IS the credential, scoped to one project and
 * one render. Unknown/expired/revoked tokens and files outside the project all answer 404 and are audited.
 */
@Public()
@Controller('v1/client-review')
export class ClientReviewController {
  constructor(@Inject(STUDIO) private readonly studio: Studio) {}

  @Get(':token')
  async view(@Param('token') token: string) { return clientView(await this.studio.clientReview(token)); }

  @Get(':token/assets/:assetId/content')
  async asset(@Param('token') token: string, @Param('assetId') assetId: string, @Res() res: HttpRes) {
    const a = await this.studio.clientReviewAsset(token, assetId);
    res.setHeader('Content-Type', a.mime);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(Buffer.from(a.bytes));
  }

  @Post(':token/decision')
  async decide(@Param('token') token: string, @Body() body: { decision?: 'APPROVED' | 'CHANGES_REQUESTED'; reviewerName?: string; feedback?: string }) {
    const d = await this.studio.decideClientReview(token, { decision: body?.decision as 'APPROVED', reviewerName: String(body?.reviewerName ?? ''), feedback: body?.feedback });
    return { revisionNo: d.revisionNo, decision: d.decision, at: d.at };
  }
}
