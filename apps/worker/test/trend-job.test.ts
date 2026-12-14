import { describe, expect, it } from 'vitest';
import { DEFAULT_TREND_CRON, TREND_QUEUE, trendJobConfig } from '../src/trend-job';

/** No Redis needed: the daily trend collection schedule is off unless asked for (ADR-0014). */
describe('trend collection job config', () => {
  it('is off by default, on its own queue, 09:45 KST', () => {
    expect(trendJobConfig({})).toEqual({ enabled: false, cron: DEFAULT_TREND_CRON, tz: 'Asia/Seoul', workspaceIds: null });
    expect(DEFAULT_TREND_CRON).toBe('45 9 * * *');
    expect(TREND_QUEUE).not.toBe('acs-orchestrate');
  });
  it('reads the schedule and workspaces from the environment', () => {
    expect(trendJobConfig({ ACS_TREND_COLLECT: 'on', ACS_TREND_COLLECT_CRON: '5 10 * * *', ACS_TREND_WORKSPACE_IDS: 'a, b' }))
      .toEqual({ enabled: true, cron: '5 10 * * *', tz: 'Asia/Seoul', workspaceIds: ['a', 'b'] });
    expect(trendJobConfig({ ACS_TREND_COLLECT: 'true' }).enabled).toBe(false); // only the exact value "on" enables it
  });
});
