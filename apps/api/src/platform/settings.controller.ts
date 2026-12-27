import { Body, Controller, Get, Inject, Put } from '@nestjs/common';
import { EXECUTION_MODES, STYLES } from '@acs/contracts';
import { AD_RECIPES, type Actor, PRODUCT_VIEWS } from '@acs/orchestrator';
import { SUPPORT_MATRIX } from '@acs/workflows';
import { CurrentActor } from '../auth/auth.guard';
import { PLATFORM_CONTEXT, PlatformContext, READERS } from './context';
import { landingPublic } from './flags';

/**
 * GET /v1/support-matrix — the single source of the choices operational screens may offer (platform web §1.3, P1-WEB-02).
 * Only runnable purpose × format combinations are listed; unsupported ones are absent (not "disabled").
 * GET/PUT /v1/platform/settings — feature flags (D1/D2, publishing adapter). Only the OWNER changes them.
 */
@Controller('v1')
export class PlatformSettingsController {
  constructor(@Inject(PLATFORM_CONTEXT) private readonly ctx: PlatformContext) {}

  @Get('support-matrix')
  async supportMatrix(@CurrentActor() a: Actor) {
    await this.ctx.requireRole(a, READERS);
    const flags = await this.ctx.flags(a.workspaceId);
    const purposes = [...new Set(SUPPORT_MATRIX.map((s) => s.purpose))];
    return {
      combos: SUPPORT_MATRIX.map((s) => ({ ...s })),
      purposes: purposes.map((p) => ({ purpose: p, formats: SUPPORT_MATRIX.filter((s) => s.purpose === p).map((s) => s.format) })),
      styles: [...STYLES],
      executionModes: [...EXECUTION_MODES],
      /** Product ads only: how the product appears. Other render modes end in BLOCKED_UNSUPPORTED and are not offered. */
      productRenderModes: ['LOCKED_COMPOSITE', 'STATIC_MOTION', 'APPROVED_GENERATIVE'],
      /** APPROVED_GENERATIVE runs only as a code-defined ad recipe (fixed shots, keyframe product checks, beat edit). */
      adRecipes: Object.values(AD_RECIPES).map((r) => ({
        id: r.id, title: r.title, durationSec: r.durationSec, language: r.language, productViews: [...PRODUCT_VIEWS],
        claimTexts: [...new Set(r.scenes.flatMap((s) => (s.claimText ? [s.claimText] : [])))], tts: r.profiles.tts, voices: r.voice.voices, defaultVoice: r.voice.voiceProfileId, sampleText: r.scenes[0]?.line.tts,
      })),
      durationSec: { min: 5, max: 60 },
      conceptCount: 3,
      features: {
        affiliateVideos: SUPPORT_MATRIX.some((s) => s.purpose === 'AFFILIATE'),
        clientAd: false,
        partnersApi: flags.partners.apiEnabled,
        subIdAttribution: flags.partners.subIdAttribution,
        landingPublic: landingPublic(flags),
        publishing: flags.publishing.adapter,
        segmentationModel: flags.segmentationModel,
      },
    };
  }

  @Get('platform/settings')
  async get(@CurrentActor() a: Actor) {
    await this.ctx.requireRole(a, READERS);
    const flags = await this.ctx.flags(a.workspaceId);
    return { flags, effective: { landingPublic: landingPublic(flags) } };
  }

  @Put('platform/settings')
  async put(@CurrentActor() a: Actor, @Body() body: unknown) {
    await this.ctx.requireRole(a, ['OWNER']);
    const flags = await this.ctx.setFlags(a.workspaceId, body);
    return { flags, effective: { landingPublic: landingPublic(flags) } };
  }
}
