import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Readable } from 'node:stream';
import type { Actor } from '@acs/orchestrator';
import { CurrentActor } from '../../auth/auth.guard';
import { PLATFORM_CONTEXT, PlatformContext } from '../context';
import { CatalogService } from './catalog.service';
import { flowProduction, type FlowProduction } from './flow-production';
import { readRawBody } from './upload';

type B = Record<string, unknown>;
type RawReq = Readable & { headers: Record<string, unknown>; body?: unknown };
interface HttpRes { setHeader(n: string, v: string): void; end(b: Buffer): void }

/**
 * Catalog API: rights, assets, brands, products (+versions, mask derivatives), claims, claim candidates, campaigns,
 * commerce (Coupang URL parse, Partners account status). Uploads are raw bodies (application/octet-stream), ≤ 8 MB.
 */
@Controller('v1')
export class CatalogController {
  private readonly svc: CatalogService;
  private readonly flow: FlowProduction;
  constructor(@Inject(PLATFORM_CONTEXT) ctx: PlatformContext) {
    this.svc = new CatalogService(ctx);
    this.flow = flowProduction(ctx);
  }

  // rights
  @Get('rights') rights(@CurrentActor() a: Actor) { return this.svc.listRights(a); }
  @Post('rights') createRights(@CurrentActor() a: Actor, @Body() b: B) { return this.svc.createRights(a, b ?? {}); }
  @Post('rights/:id/review') @HttpCode(200) reviewRights(@CurrentActor() a: Actor, @Param('id') id: string, @Body() b: B) { return this.svc.reviewRights(a, id, b ?? {}); }

  // assets
  @Post('assets')
  async upload(@CurrentActor() a: Actor, @Query() q: B, @Req() req: RawReq) {
    return this.svc.uploadAsset(a, q ?? {}, await readRawBody(req));
  }
  @Post('projects/:id/scenes/:sceneId/flow-keyframe')
  async uploadFlowKeyframe(@CurrentActor() a: Actor, @Param('id') id: string, @Param('sceneId') sceneId: string, @Query() q: B, @Req() req: RawReq) {
    return this.svc.uploadFlowKeyframe(a, id, sceneId, q ?? {}, await readRawBody(req));
  }
  @Get('projects/:id/flow-browser')
  flowStatus(@CurrentActor() a: Actor, @Param('id') id: string) { return this.flow.status(a, id); }

  @Post('projects/:id/flow-browser') @HttpCode(202)
  startFlow(@CurrentActor() a: Actor, @Param('id') id: string, @Body() b: B) { return this.flow.start(a, id, b ?? {}); }

  @Get('assets/:id') asset(@CurrentActor() a: Actor, @Param('id') id: string) { return this.svc.getAsset(a, id); }
  @Get('assets/:id/content')
  async content(@CurrentActor() a: Actor, @Param('id') id: string, @Res() res: HttpRes) {
    const { mime, bytes } = await this.svc.assetContent(a, id);
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');
    res.end(Buffer.from(bytes));
  }

  // brands
  @Get('brands') brands(@CurrentActor() a: Actor) { return this.svc.listBrands(a); }
  @Post('brands') createBrand(@CurrentActor() a: Actor, @Body() b: B) { return this.svc.createBrand(a, b ?? {}); }
  @Post('brands/:id/versions') brandVersion(@CurrentActor() a: Actor, @Param('id') id: string, @Body() b: B) { return this.svc.createBrandVersion(a, id, b ?? {}); }

  // commerce
  @Post('commerce/coupang/parse-url') @HttpCode(200) parse(@CurrentActor() a: Actor, @Body() b: B) { return this.svc.parseUrl(a, b ?? {}); }
  @Get('commerce/account') commerce(@CurrentActor() a: Actor) { return this.svc.commerceStatus(a); }
  @Post('commerce/accounts') commerceAccount(@CurrentActor() a: Actor, @Body() b: B) { return this.svc.createCommerceAccount(a, b ?? {}); }

  // products
  @Get('products') products(@CurrentActor() a: Actor) { return this.svc.listProducts(a); }
  @Post('products') createProduct(@CurrentActor() a: Actor, @Body() b: B) { return this.svc.createProduct(a, b ?? {}); }
  @Get('products/:id') product(@CurrentActor() a: Actor, @Param('id') id: string) { return this.svc.getProduct(a, id); }
  @Post('products/:id/versions') productVersion(@CurrentActor() a: Actor, @Param('id') id: string, @Body() b: B) { return this.svc.createProductVersion(a, id, b ?? {}); }
  @Post('products/:id/claim-candidates') candidates(@CurrentActor() a: Actor, @Param('id') id: string, @Body() b: B) { return this.svc.createCandidates(a, id, b ?? {}); }
  @Get('product-versions/:id') version(@CurrentActor() a: Actor, @Param('id') id: string) { return this.svc.getVersion(a, id); }
  @Post('product-assets/:id/mask')
  async mask(@CurrentActor() a: Actor, @Param('id') id: string, @Req() req: RawReq) {
    return this.svc.uploadMask(a, id, await readRawBody(req));
  }
  @Post('product-assets/:id/approve') @HttpCode(200) approve(@CurrentActor() a: Actor, @Param('id') id: string) { return this.svc.approveDerivative(a, id); }

  // claims
  @Get('claims') claims(@CurrentActor() a: Actor, @Query('status') status?: string, @Query('productVersionId') pv?: string) { return this.svc.listClaims(a, { status, productVersionId: pv }); }
  @Post('claims') createClaim(@CurrentActor() a: Actor, @Body() b: B) { return this.svc.createClaim(a, b ?? {}); }
  @Post('claims/:id/review') @HttpCode(200) reviewClaim(@CurrentActor() a: Actor, @Param('id') id: string, @Body() b: B) { return this.svc.reviewClaim(a, id, b ?? {}); }
  @Get('claim-candidates') listCandidates(@CurrentActor() a: Actor, @Query('state') state?: string, @Query('productVersionId') pv?: string) { return this.svc.listCandidates(a, { state, productVersionId: pv }); }
  @Post('claim-candidates/:id/promote') promote(@CurrentActor() a: Actor, @Param('id') id: string, @Body() b: B) { return this.svc.promoteCandidate(a, id, b ?? {}); }
  @Post('claim-candidates/:id/dismiss') @HttpCode(200) dismiss(@CurrentActor() a: Actor, @Param('id') id: string) { return this.svc.dismissCandidate(a, id); }

  // campaigns
  @Get('campaigns') campaigns(@CurrentActor() a: Actor) { return this.svc.listCampaigns(a); }
  @Post('campaigns') createCampaign(@CurrentActor() a: Actor, @Body() b: B) { return this.svc.createCampaign(a, b ?? {}); }
}
