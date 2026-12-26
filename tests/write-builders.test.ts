import { describe, expect, it } from 'vitest';
import { buildTargeting } from '../src/reddit/targeting.js';
import {
  BID_STRATEGIES,
  BID_TYPES,
  budgetKindOfGoalType,
  buildCreateAdGroupRequest,
  buildCreateCampaignRequest,
  buildSetStatusRequest,
  buildUpdateAdGroupBudgetRequest,
  buildUpdateAdGroupRequest,
  buildUpdateCampaignRequest,
  CAMPAIGN_OBJECTIVES,
  CONFIGURED_STATUSES,
  type CreateAdGroupArgs,
  ENTITIES,
  RUN_STATUSES,
} from '../src/reddit/write.js';
import { BudgetLimitError } from '../src/safety.js';

const caps = { maxDailyBudget: 1000, maxLifetimeBudget: 20000, maxBid: 50 };

const adGroup = (over: Partial<CreateAdGroupArgs> = {}): CreateAdGroupArgs => ({
  accountId: 'a2_acct',
  campaignId: 'camp1',
  name: 'Ad group one',
  budgetType: 'daily',
  budget: 37.5,
  bidStrategy: 'BIDLESS',
  bidType: 'CPC',
  ...over,
});

describe('enum values', () => {
  // Copied from the v3 OpenAPI schemas; a drift here is a request Reddit rejects.
  it('match the Reddit Ads API v3 spec', () => {
    expect([...CAMPAIGN_OBJECTIVES].sort()).toEqual([
      'APP_INSTALLS',
      'BRAND_AWARENESS',
      'CATALOG_SALES',
      'CLICKS',
      'CONVERSIONS',
      'IMPRESSIONS',
      'LEAD_GENERATION',
      'SALES',
      'VIDEO_VIEWABLE_IMPRESSIONS',
    ]);
    expect([...CONFIGURED_STATUSES].sort()).toEqual(['ACTIVE', 'ARCHIVED', 'DELETED', 'PAUSED']);
    expect([...RUN_STATUSES].sort()).toEqual(['ACTIVE', 'PAUSED']);
    expect([...BID_STRATEGIES].sort()).toEqual([
      'BIDLESS',
      'MANUAL_BIDDING',
      'MAXIMIZE_VOLUME',
      'TARGET_CPX',
    ]);
    expect([...BID_TYPES].sort()).toEqual(['CPC', 'CPM', 'CPV', 'CPV15', 'CPV6']);
    expect([...ENTITIES]).toEqual(['campaign', 'ad_group', 'ad']);
  });
});

describe('buildCreateCampaignRequest', () => {
  it('builds the minimal request and defaults to PAUSED', () => {
    expect(
      buildCreateCampaignRequest(
        { accountId: 'a2_acct', name: 'Launch', objective: 'CLICKS' },
        caps,
      ),
    ).toEqual({
      method: 'POST',
      path: '/ad_accounts/a2_acct/campaigns',
      body: { data: { name: 'Launch', objective: 'CLICKS', configured_status: 'PAUSED' } },
    });
  });

  it('includes the optional fields with the spend cap in microcurrency', () => {
    expect(
      buildCreateCampaignRequest(
        {
          accountId: 'a2_acct',
          name: 'Launch',
          objective: 'CONVERSIONS',
          fundingInstrumentId: 'fi_1',
          spendCap: 1500.5,
          status: 'ACTIVE',
        },
        caps,
      ).body,
    ).toEqual({
      data: {
        name: 'Launch',
        objective: 'CONVERSIONS',
        configured_status: 'ACTIVE',
        funding_instrument_id: 'fi_1',
        spend_cap: 1_500_500_000,
      },
    });
  });

  it('activates only when asked', () => {
    for (const objective of CAMPAIGN_OBJECTIVES) {
      const req = buildCreateCampaignRequest({ accountId: 'a', name: 'Launch', objective }, caps);
      expect(req.body.data.configured_status).toBe('PAUSED');
    }
  });

  it('allows a spend cap exactly at the lifetime cap and refuses one above it', () => {
    const args = { accountId: 'a', name: 'Launch', objective: 'CLICKS' as const };
    expect(buildCreateCampaignRequest({ ...args, spendCap: 20000 }, caps).body.data.spend_cap).toBe(
      20_000_000_000,
    );
    const over = () => buildCreateCampaignRequest({ ...args, spendCap: 20000.01 }, caps);
    expect(over).toThrow(BudgetLimitError);
    expect(over).toThrow(/REDDIT_ADS_MAX_LIFETIME_BUDGET/);
  });

  it('checks the spend cap against the lifetime cap, not the daily one', () => {
    const req = buildCreateCampaignRequest(
      { accountId: 'a', name: 'Launch', objective: 'CLICKS', spendCap: 5000 },
      caps,
    );
    expect(req.body.data.spend_cap).toBe(5_000_000_000);
  });

  it.each([0, -10, 10.005, Number.NaN])('rejects the spend cap %d', (spendCap) => {
    expect(() =>
      buildCreateCampaignRequest(
        { accountId: 'a', name: 'Launch', objective: 'CLICKS', spendCap },
        caps,
      ),
    ).toThrow();
  });

  it('rejects values outside the spec enums', () => {
    const base = { accountId: 'a', name: 'Launch' };
    expect(() =>
      buildCreateCampaignRequest({ ...base, objective: 'TRAFFIC' as never }, caps),
    ).toThrow(/objective must be one of/);
    for (const status of ['ARCHIVED', 'DELETED', 'paused', 'ENABLED']) {
      expect(() =>
        buildCreateCampaignRequest({ ...base, objective: 'CLICKS', status: status as never }, caps),
      ).toThrow(/status must be one of/);
    }
  });

  it('rejects a missing account and a name outside 3..500 characters', () => {
    expect(() =>
      buildCreateCampaignRequest({ accountId: ' ', name: 'Launch', objective: 'CLICKS' }, caps),
    ).toThrow(/account_id is required/);
    expect(() =>
      buildCreateCampaignRequest({ accountId: 'a', name: 'ab', objective: 'CLICKS' }, caps),
    ).toThrow(/3 to 500/);
    expect(() =>
      buildCreateCampaignRequest(
        { accountId: 'a', name: 'x'.repeat(501), objective: 'CLICKS' },
        caps,
      ),
    ).toThrow(/3 to 500/);
  });

  it('escapes the account id so it cannot change the path', () => {
    const req = buildCreateCampaignRequest(
      { accountId: 'a/../campaigns?x=1', name: 'Launch', objective: 'CLICKS' },
      caps,
    );
    expect(req.path).toBe('/ad_accounts/a%2F..%2Fcampaigns%3Fx%3D1/campaigns');
  });
});

describe('buildUpdateCampaignRequest', () => {
  it('sends only the fields that were given', () => {
    expect(buildUpdateCampaignRequest({ campaignId: 'c1', name: 'Renamed' }, caps)).toEqual({
      method: 'PATCH',
      path: '/campaigns/c1',
      body: { data: { name: 'Renamed' } },
    });
    expect(buildUpdateCampaignRequest({ campaignId: 'c1', spendCap: 250 }, caps).body).toEqual({
      data: { spend_cap: 250_000_000 },
    });
    expect(buildUpdateCampaignRequest({ campaignId: 'c1', status: 'PAUSED' }, caps).body).toEqual({
      data: { configured_status: 'PAUSED' },
    });
  });

  it('sends all given fields together', () => {
    expect(
      buildUpdateCampaignRequest(
        { campaignId: 'c1', name: 'Renamed', spendCap: 0.01, status: 'ACTIVE' },
        caps,
      ).body,
    ).toEqual({ data: { name: 'Renamed', spend_cap: 10_000, configured_status: 'ACTIVE' } });
  });

  it('refuses an update with no change', () => {
    expect(() => buildUpdateCampaignRequest({ campaignId: 'c1' }, caps)).toThrow(
      /Nothing to update/,
    );
  });

  it('refuses a spend cap above the lifetime cap', () => {
    const over = () => buildUpdateCampaignRequest({ campaignId: 'c1', spendCap: 20001 }, caps);
    expect(over).toThrow(BudgetLimitError);
    expect(over).toThrow(/REDDIT_ADS_MAX_LIFETIME_BUDGET/);
  });

  it('does not archive or delete', () => {
    for (const status of ['ARCHIVED', 'DELETED']) {
      expect(() =>
        buildUpdateCampaignRequest({ campaignId: 'c1', status: status as never }, caps),
      ).toThrow(/status must be one of/);
    }
  });

  it('requires and escapes the campaign id', () => {
    expect(() => buildUpdateCampaignRequest({ campaignId: '', name: 'Renamed' }, caps)).toThrow(
      /campaign_id is required/,
    );
    expect(buildUpdateCampaignRequest({ campaignId: 'c/1', name: 'Renamed' }, caps).path).toBe(
      '/campaigns/c%2F1',
    );
  });
});

describe('buildCreateAdGroupRequest', () => {
  it('builds a bidless daily ad group, PAUSED by default', () => {
    expect(buildCreateAdGroupRequest(adGroup(), caps)).toEqual({
      method: 'POST',
      path: '/ad_accounts/a2_acct/ad_groups',
      body: {
        data: {
          campaign_id: 'camp1',
          name: 'Ad group one',
          configured_status: 'PAUSED',
          bid_strategy: 'BIDLESS',
          bid_type: 'CPC',
          goal_type: 'DAILY_SPEND',
          goal_value: 37_500_000,
        },
      },
    });
  });

  it('builds a full lifetime ad group', () => {
    const req = buildCreateAdGroupRequest(
      adGroup({
        budgetType: 'lifetime',
        budget: 1200,
        bidStrategy: 'MANUAL_BIDDING',
        bidType: 'CPM',
        bid: 4.25,
        optimizationGoal: 'PAGE_VISIT',
        startTime: '2027-01-15T00:00:00Z',
        endTime: '2027-02-15T00:00:00+01:00',
        targeting: { geolocations: ['DE'], communities: ['salesforce'], locations: ['FEED'] },
        conversionPixelId: 'px_1',
        status: 'ACTIVE',
      }),
      caps,
    );
    expect(req.body).toEqual({
      data: {
        campaign_id: 'camp1',
        name: 'Ad group one',
        configured_status: 'ACTIVE',
        bid_strategy: 'MANUAL_BIDDING',
        bid_type: 'CPM',
        goal_type: 'LIFETIME_SPEND',
        goal_value: 1_200_000_000,
        bid_value: 4_250_000,
        optimization_goal: 'PAGE_VISIT',
        start_time: '2027-01-15T00:00:00Z',
        end_time: '2027-02-15T00:00:00+01:00',
        targeting: { geolocations: ['DE'], communities: ['salesforce'], locations: ['FEED'] },
        conversion_pixel_id: 'px_1',
      },
    });
  });

  it('caps a daily budget by the daily cap', () => {
    expect(buildCreateAdGroupRequest(adGroup({ budget: 1000 }), caps).body.data.goal_value).toBe(
      1_000_000_000,
    );
    const over = () => buildCreateAdGroupRequest(adGroup({ budget: 1000.01 }), caps);
    expect(over).toThrow(BudgetLimitError);
    expect(over).toThrow(/REDDIT_ADS_MAX_DAILY_BUDGET/);
  });

  it('caps a lifetime budget by the lifetime cap', () => {
    const lifetime = {
      budgetType: 'lifetime' as const,
      startTime: '2027-01-15T00:00:00Z',
      endTime: '2027-02-15T00:00:00Z',
    };
    // Above the daily cap, within the lifetime cap.
    expect(
      buildCreateAdGroupRequest(adGroup({ ...lifetime, budget: 20000 }), caps).body.data.goal_value,
    ).toBe(20_000_000_000);
    const over = () => buildCreateAdGroupRequest(adGroup({ ...lifetime, budget: 20000.01 }), caps);
    expect(over).toThrow(BudgetLimitError);
    expect(over).toThrow(/REDDIT_ADS_MAX_LIFETIME_BUDGET/);
  });

  it.each([0, -1, 1.999, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects the budget %d',
    (budget) => {
      expect(() => buildCreateAdGroupRequest(adGroup({ budget }), caps)).toThrow();
    },
  );

  it('forbids a bid for BIDLESS', () => {
    expect(() => buildCreateAdGroupRequest(adGroup({ bid: 1 }), caps)).toThrow(/BIDLESS/);
  });

  it.each(['MANUAL_BIDDING', 'TARGET_CPX'] as const)('requires a bid for %s', (bidStrategy) => {
    expect(() => buildCreateAdGroupRequest(adGroup({ bidStrategy }), caps)).toThrow(
      /bid is required/,
    );
    expect(
      buildCreateAdGroupRequest(adGroup({ bidStrategy, bid: 0.45 }), caps).body.data.bid_value,
    ).toBe(450_000);
  });

  it('treats the bid as an optional cost cap for MAXIMIZE_VOLUME', () => {
    const without = buildCreateAdGroupRequest(adGroup({ bidStrategy: 'MAXIMIZE_VOLUME' }), caps);
    expect(without.body.data).not.toHaveProperty('bid_value');
    const withBid = buildCreateAdGroupRequest(
      adGroup({ bidStrategy: 'MAXIMIZE_VOLUME', bid: 2 }),
      caps,
    );
    expect(withBid.body.data.bid_value).toBe(2_000_000);
  });

  it('holds the bid to the bid cap, whatever the bid strategy', () => {
    for (const bidStrategy of ['MANUAL_BIDDING', 'TARGET_CPX', 'MAXIMIZE_VOLUME'] as const) {
      expect(
        buildCreateAdGroupRequest(adGroup({ bidStrategy, bid: 50 }), caps).body.data.bid_value,
      ).toBe(50_000_000);
      const over = () => buildCreateAdGroupRequest(adGroup({ bidStrategy, bid: 50.01 }), caps);
      expect(over).toThrow(BudgetLimitError);
      expect(over).toThrow(/REDDIT_ADS_MAX_BID/);
    }
    // The typo the cap exists for: 500 meant as 0.50.
    expect(() =>
      buildCreateAdGroupRequest(adGroup({ bidStrategy: 'MANUAL_BIDDING', bid: 500 }), caps),
    ).toThrow(/bid of 500 exceeds the bid cap of 50/);
    // The budget caps do not stand in for the bid cap.
    expect(() =>
      buildCreateAdGroupRequest(adGroup({ bidStrategy: 'MANUAL_BIDDING', bid: 5 }), {
        ...caps,
        maxBid: 4.99,
      }),
    ).toThrow(/REDDIT_ADS_MAX_BID/);
  });

  it.each([0, -0.5, 0.123])('rejects the bid %d', (bid) => {
    expect(() =>
      buildCreateAdGroupRequest(adGroup({ bidStrategy: 'MANUAL_BIDDING', bid }), caps),
    ).toThrow();
  });

  it('requires an end time for a lifetime budget', () => {
    expect(() =>
      buildCreateAdGroupRequest(
        adGroup({ budgetType: 'lifetime', startTime: '2027-01-15T00:00:00Z' }),
        caps,
      ),
    ).toThrow(/end_time/);
  });

  it('requires a start time when an end time is set', () => {
    expect(() =>
      buildCreateAdGroupRequest(adGroup({ endTime: '2027-02-15T00:00:00Z' }), caps),
    ).toThrow(/start_time is required/);
  });

  it('requires the end to be after the start', () => {
    expect(() =>
      buildCreateAdGroupRequest(
        adGroup({ startTime: '2027-02-15T00:00:00Z', endTime: '2027-02-15T00:00:00Z' }),
        caps,
      ),
    ).toThrow(/after start_time/);
    // Same wall-clock digits, but the offset puts the end before the start.
    expect(() =>
      buildCreateAdGroupRequest(
        adGroup({ startTime: '2027-02-15T10:00:00Z', endTime: '2027-02-15T11:00:00+02:00' }),
        caps,
      ),
    ).toThrow(/after start_time/);
  });

  it.each(['2027-01-15', '2027-01-15T00:00:00', 'tomorrow', '2027-13-45T00:00:00Z', ''])(
    'rejects the timestamp "%s": no explicit time zone or not a date',
    (startTime) => {
      expect(() => buildCreateAdGroupRequest(adGroup({ startTime }), caps)).toThrow(/ISO 8601/);
    },
  );

  it('rejects values outside the spec enums', () => {
    expect(() =>
      buildCreateAdGroupRequest(adGroup({ budgetType: 'weekly' as never }), caps),
    ).toThrow(/budget_type must be one of/);
    expect(() =>
      buildCreateAdGroupRequest(adGroup({ bidStrategy: 'AUTO' as never }), caps),
    ).toThrow(/bid_strategy must be one of/);
    expect(() => buildCreateAdGroupRequest(adGroup({ bidType: 'CPA' as never }), caps)).toThrow(
      /bid_type must be one of/,
    );
    expect(() =>
      buildCreateAdGroupRequest(adGroup({ optimizationGoal: 'SALES' as never }), caps),
    ).toThrow(/optimization_goal must be one of/);
    expect(() => buildCreateAdGroupRequest(adGroup({ status: 'ARCHIVED' as never }), caps)).toThrow(
      /status must be one of/,
    );
  });

  it('requires the campaign and the account', () => {
    expect(() => buildCreateAdGroupRequest(adGroup({ campaignId: '' }), caps)).toThrow(
      /campaign_id is required/,
    );
    expect(() => buildCreateAdGroupRequest(adGroup({ accountId: '' }), caps)).toThrow(
      /account_id is required/,
    );
  });

  it('rejects unknown targeting keys instead of sending them', () => {
    expect(() =>
      buildCreateAdGroupRequest(
        adGroup({ targeting: { geolocations: ['US'], age_range: ['18-24'] } as never }),
        caps,
      ),
    ).toThrow(/Unknown targeting field\(s\): age_range/);
  });
});

describe('buildTargeting', () => {
  it('keeps the known keys and drops undefined values', () => {
    expect(
      buildTargeting({
        geolocations: ['US', 'DE'],
        excluded_communities: undefined,
        devices: [{ type: 'MOBILE', os: 'IOS', min_version: '17' }],
        gender: 'FEMALE',
        expand_targeting: false,
        keywords: [],
      }),
    ).toEqual({
      geolocations: ['US', 'DE'],
      devices: [{ type: 'MOBILE', os: 'IOS', min_version: '17' }],
      gender: 'FEMALE',
      expand_targeting: false,
      keywords: [],
    });
  });

  it('builds an empty object from empty targeting', () => {
    expect(buildTargeting({})).toEqual({});
  });
});

describe('buildUpdateAdGroupRequest', () => {
  it('sends only the fields that were given', () => {
    expect(buildUpdateAdGroupRequest({ adGroupId: 'ag1', name: 'Renamed' }, caps)).toEqual({
      method: 'PATCH',
      path: '/ad_groups/ag1',
      body: { data: { name: 'Renamed' } },
    });
    expect(buildUpdateAdGroupRequest({ adGroupId: 'ag1', status: 'ACTIVE' }, caps).body).toEqual({
      data: { configured_status: 'ACTIVE' },
    });
    expect(buildUpdateAdGroupRequest({ adGroupId: 'ag1', bid: 0.5 }, caps).body).toEqual({
      data: { bid_value: 500_000 },
    });
    expect(
      buildUpdateAdGroupRequest({ adGroupId: 'ag1', targeting: { geolocations: ['FR'] } }, caps)
        .body,
    ).toEqual({ data: { targeting: { geolocations: ['FR'] } } });
  });

  it('never touches the budget', () => {
    const req = buildUpdateAdGroupRequest(
      {
        adGroupId: 'ag1',
        name: 'Renamed',
        status: 'PAUSED',
        startTime: '2027-01-15T00:00:00Z',
        endTime: '2027-02-15T00:00:00Z',
        bid: 1.25,
        targeting: { communities: ['sales'] },
      },
      caps,
    );
    expect(req.body).toEqual({
      data: {
        name: 'Renamed',
        configured_status: 'PAUSED',
        start_time: '2027-01-15T00:00:00Z',
        end_time: '2027-02-15T00:00:00Z',
        bid_value: 1_250_000,
        targeting: { communities: ['sales'] },
      },
    });
    expect(req.body.data).not.toHaveProperty('goal_value');
    expect(req.body.data).not.toHaveProperty('goal_type');
  });

  it('clears the end time with an explicit null', () => {
    expect(buildUpdateAdGroupRequest({ adGroupId: 'ag1', endTime: null }, caps).body).toEqual({
      data: { end_time: null },
    });
  });

  it('refuses an update with no change', () => {
    expect(() => buildUpdateAdGroupRequest({ adGroupId: 'ag1' }, caps)).toThrow(
      /Nothing to update/,
    );
  });

  it('holds a new bid to the bid cap', () => {
    expect(buildUpdateAdGroupRequest({ adGroupId: 'ag1', bid: 50 }, caps).body).toEqual({
      data: { bid_value: 50_000_000 },
    });
    const over = () => buildUpdateAdGroupRequest({ adGroupId: 'ag1', bid: 50.01 }, caps);
    expect(over).toThrow(BudgetLimitError);
    expect(over).toThrow(/REDDIT_ADS_MAX_BID/);
    expect(over).toThrow(/Nothing was sent/);
    expect(
      buildUpdateAdGroupRequest({ adGroupId: 'ag1', bid: 500 }, { ...caps, maxBid: 500 }).body,
    ).toEqual({ data: { bid_value: 500_000_000 } });
  });

  it('validates timestamps, the bid and the status', () => {
    expect(() =>
      buildUpdateAdGroupRequest({ adGroupId: 'ag1', startTime: '2027-01-15' }, caps),
    ).toThrow(/ISO 8601/);
    expect(() =>
      buildUpdateAdGroupRequest({ adGroupId: 'ag1', endTime: '15 Feb 2027' }, caps),
    ).toThrow(/ISO 8601/);
    expect(() =>
      buildUpdateAdGroupRequest(
        {
          adGroupId: 'ag1',
          startTime: '2027-02-15T00:00:00Z',
          endTime: '2027-01-15T00:00:00Z',
        },
        caps,
      ),
    ).toThrow(/after start_time/);
    expect(() => buildUpdateAdGroupRequest({ adGroupId: 'ag1', bid: 0 }, caps)).toThrow(
      /greater than 0/,
    );
    expect(() => buildUpdateAdGroupRequest({ adGroupId: 'ag1', bid: 0.999 }, caps)).toThrow(
      /2 decimal places/,
    );
    expect(() =>
      buildUpdateAdGroupRequest({ adGroupId: 'ag1', status: 'DELETED' as never }, caps),
    ).toThrow(/status must be one of/);
    expect(() => buildUpdateAdGroupRequest({ adGroupId: '', name: 'Renamed' }, caps)).toThrow(
      /ad_group_id is required/,
    );
  });
});

describe('buildUpdateAdGroupBudgetRequest', () => {
  it('sends goal_value and nothing else', () => {
    expect(
      buildUpdateAdGroupBudgetRequest(
        { adGroupId: 'ag1', budget: 37.5, budgetType: 'daily' },
        caps,
      ),
    ).toEqual({
      method: 'PATCH',
      path: '/ad_groups/ag1',
      body: { data: { goal_value: 37_500_000 } },
    });
  });

  it('applies the cap of the given budget type', () => {
    const daily = () =>
      buildUpdateAdGroupBudgetRequest(
        { adGroupId: 'ag1', budget: 1500, budgetType: 'daily' },
        caps,
      );
    expect(daily).toThrow(BudgetLimitError);
    expect(daily).toThrow(/REDDIT_ADS_MAX_DAILY_BUDGET/);
    expect(
      buildUpdateAdGroupBudgetRequest(
        { adGroupId: 'ag1', budget: 1500, budgetType: 'lifetime' },
        caps,
      ).body.data.goal_value,
    ).toBe(1_500_000_000);
    const lifetime = () =>
      buildUpdateAdGroupBudgetRequest(
        { adGroupId: 'ag1', budget: 20001, budgetType: 'lifetime' },
        caps,
      );
    expect(lifetime).toThrow(/REDDIT_ADS_MAX_LIFETIME_BUDGET/);
  });

  it('never lets an amount above the lifetime cap through when the type is unknown', () => {
    expect(() =>
      buildUpdateAdGroupBudgetRequest({ adGroupId: 'ag1', budget: 20000.01 }, caps),
    ).toThrow(BudgetLimitError);
  });

  it.each([0, -5, 5.555, Number.NaN])('rejects the budget %d', (budget) => {
    expect(() =>
      buildUpdateAdGroupBudgetRequest({ adGroupId: 'ag1', budget, budgetType: 'daily' }, caps),
    ).toThrow();
  });

  it('rejects an unknown budget type and a missing id', () => {
    expect(() =>
      buildUpdateAdGroupBudgetRequest(
        { adGroupId: 'ag1', budget: 5, budgetType: 'monthly' as never },
        caps,
      ),
    ).toThrow(/budget_type must be one of/);
    expect(() => buildUpdateAdGroupBudgetRequest({ adGroupId: ' ', budget: 5 }, caps)).toThrow(
      /ad_group_id is required/,
    );
  });
});

describe('buildSetStatusRequest', () => {
  it.each([
    ['campaign', '/campaigns/x1'],
    ['ad_group', '/ad_groups/x1'],
    ['ad', '/ads/x1'],
  ] as const)('patches a %s at %s', (entity, path) => {
    for (const status of CONFIGURED_STATUSES) {
      expect(buildSetStatusRequest({ entity, id: 'x1', status })).toEqual({
        method: 'PATCH',
        path,
        body: { data: { configured_status: status } },
      });
    }
  });

  it('rejects an unknown entity, status or empty id', () => {
    expect(() =>
      buildSetStatusRequest({ entity: 'account' as never, id: 'x1', status: 'PAUSED' }),
    ).toThrow(/entity must be one of/);
    expect(() =>
      buildSetStatusRequest({ entity: 'campaign', id: 'x1', status: 'REMOVED' as never }),
    ).toThrow(/status must be one of/);
    expect(() => buildSetStatusRequest({ entity: 'ad', id: '', status: 'PAUSED' })).toThrow(
      /id is required/,
    );
  });

  it('escapes the id', () => {
    expect(buildSetStatusRequest({ entity: 'ad', id: 'a b/c', status: 'PAUSED' }).path).toBe(
      '/ads/a%20b%2Fc',
    );
  });
});

describe('budgetKindOfGoalType', () => {
  it('maps the two spend goal types and nothing else', () => {
    expect(budgetKindOfGoalType('DAILY_SPEND')).toBe('daily');
    expect(budgetKindOfGoalType('LIFETIME_SPEND')).toBe('lifetime');
    expect(budgetKindOfGoalType(null)).toBeUndefined();
    expect(budgetKindOfGoalType(undefined)).toBeUndefined();
    expect(budgetKindOfGoalType('PERCENTAGE')).toBeUndefined();
    expect(budgetKindOfGoalType('daily_spend')).toBeUndefined();
  });
});
