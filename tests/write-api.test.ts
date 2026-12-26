import { describe, expect, it } from 'vitest';
import { TokenManager } from '../src/auth/tokens.js';
import { RedditApiError, RedditHttpClient } from '../src/reddit/http.js';
import {
  buildCreateAdGroupRequest,
  buildCreateCampaignRequest,
  buildSetStatusRequest,
  buildUpdateAdGroupBudgetRequest,
  buildUpdateCampaignRequest,
  RedditAdsWriteApi,
} from '../src/reddit/write.js';
import { apiCalls, bodyOf, fakeFetch, isTokenCall, TOKEN_WRITE, testConfig } from './helpers.js';

const BASE = 'https://ads-api.reddit.com/api/v3';
const caps = { maxDailyBudget: 1000, maxLifetimeBudget: 20000, maxBid: 50 };

function client(route: Parameters<typeof fakeFetch>[0]) {
  const cfg = testConfig({ writesEnabled: true, scopes: ['adsread', 'adsedit'] });
  const f = fakeFetch((c, n) => (isTokenCall(c) ? TOKEN_WRITE : route(c, n)));
  const waits: number[] = [];
  const http = new RedditHttpClient(cfg, new TokenManager(cfg, f.impl), f.impl, async (ms) => {
    waits.push(ms);
  });
  return { api: new RedditAdsWriteApi(http), http, calls: f.calls, waits };
}

const createCampaign = buildCreateCampaignRequest(
  { accountId: 'a2_acct', name: 'Launch', objective: 'CLICKS', spendCap: 250 },
  caps,
);

describe('RedditAdsWriteApi.send', () => {
  it('POSTs a create with the enveloped JSON body and auth headers', async () => {
    const { api, calls } = client(() => ({
      status: 201,
      json: { data: { id: 'c9', name: 'Launch', configured_status: 'PAUSED' } },
    }));
    await api.send(createCampaign);
    const sent = apiCalls(calls);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.method).toBe('POST');
    expect(sent[0]!.url).toBe(`${BASE}/ad_accounts/a2_acct/campaigns`);
    expect(bodyOf(sent[0]!)).toEqual({
      data: {
        name: 'Launch',
        objective: 'CLICKS',
        configured_status: 'PAUSED',
        spend_cap: 250_000_000,
      },
    });
    expect(sent[0]!.headers.Authorization).toBe('Bearer access-1');
    expect(sent[0]!.headers['Content-Type']).toBe('application/json');
  });

  it('returns the entity Reddit answers with, plus _amount siblings', async () => {
    const { api } = client(() => ({
      json: {
        data: {
          id: 'ag9',
          goal_type: 'DAILY_SPEND',
          goal_value: 37_500_000,
          bid_value: 450_000,
          effective_status: 'PENDING_REVIEW',
        },
      },
    }));
    const req = buildCreateAdGroupRequest(
      {
        accountId: 'a2_acct',
        campaignId: 'c9',
        name: 'Group',
        budgetType: 'daily',
        budget: 37.5,
        bidStrategy: 'MANUAL_BIDDING',
        bidType: 'CPC',
        bid: 0.45,
      },
      caps,
    );
    expect(await api.send(req)).toEqual({
      id: 'ag9',
      goal_type: 'DAILY_SPEND',
      goal_value: 37_500_000,
      goal_value_amount: 37.5,
      bid_value: 450_000,
      bid_value_amount: 0.45,
      effective_status: 'PENDING_REVIEW',
    });
  });

  it('sends a PATCH with only the fields of the request', async () => {
    const { api, calls } = client(() => ({ json: { data: { id: 'c1', name: 'Renamed' } } }));
    await api.send(buildUpdateCampaignRequest({ campaignId: 'c1', name: 'Renamed' }, caps));
    const [call] = apiCalls(calls);
    expect(call!.method).toBe('PATCH');
    expect(call!.url).toBe(`${BASE}/campaigns/c1`);
    expect(bodyOf(call!)).toEqual({ data: { name: 'Renamed' } });
  });

  it('copes with an empty response body', async () => {
    const { api } = client(() => ({ json: {} }));
    expect(
      await api.send(buildSetStatusRequest({ entity: 'ad', id: 'ad1', status: 'PAUSED' })),
    ).toEqual({});
  });
});

describe('retries', () => {
  it.each([500, 502, 503, 504])(
    'does not replay a create POST after HTTP %d, so nothing is created twice',
    async (status) => {
      const { api, calls, waits } = client(() => ({
        status,
        json: { error: { message: 'upstream failure' } },
      }));
      const err = await api.send(createCampaign).catch((e) => e);
      expect(err).toBeInstanceOf(RedditApiError);
      expect((err as RedditApiError).status).toBe(status);
      expect(apiCalls(calls)).toHaveLength(1);
      expect(waits).toEqual([]);
    },
  );

  it('does not replay an ad group create after a 5xx either', async () => {
    const { api, calls } = client(() => ({ status: 503 }));
    const req = buildCreateAdGroupRequest(
      {
        accountId: 'a2_acct',
        campaignId: 'c9',
        name: 'Group',
        budgetType: 'daily',
        budget: 10,
        bidStrategy: 'BIDLESS',
        bidType: 'CPC',
      },
      caps,
    );
    await expect(api.send(req)).rejects.toBeInstanceOf(RedditApiError);
    expect(apiCalls(calls)).toHaveLength(1);
  });

  it('retries a create POST after 429, because a rate-limited request was not processed', async () => {
    let n = 0;
    const { api, calls, waits } = client(() =>
      ++n < 3
        ? { status: 429, headers: { 'retry-after': '2' } }
        : { json: { data: { id: 'c9', spend_cap: 250_000_000 } } },
    );
    expect(await api.send(createCampaign)).toMatchObject({ id: 'c9', spend_cap_amount: 250 });
    const sent = apiCalls(calls);
    expect(sent).toHaveLength(3);
    expect(sent.every((c) => c.method === 'POST')).toBe(true);
    expect(new Set(sent.map((c) => c.body)).size).toBe(1);
    expect(waits).toEqual([2000, 2000]);
  });

  it('gives up on a create after the retry budget of 429s', async () => {
    const { api, calls } = client(() => ({ status: 429, headers: { 'retry-after': '0' } }));
    const err = await api.send(createCampaign).catch((e) => e);
    expect(err).toBeInstanceOf(RedditApiError);
    expect((err as RedditApiError).status).toBe(429);
    expect(apiCalls(calls)).toHaveLength(4);
  });

  it('retries a PATCH after a 5xx: it sets absolute values and is safe to replay', async () => {
    let n = 0;
    const { api, calls } = client(() =>
      ++n === 1
        ? { status: 503, headers: { 'retry-after': '0' } }
        : { json: { data: { id: 'ag1', goal_type: 'DAILY_SPEND', goal_value: 50_000_000 } } },
    );
    const req = buildUpdateAdGroupBudgetRequest(
      { adGroupId: 'ag1', budget: 50, budgetType: 'daily' },
      caps,
    );
    expect(await api.send(req)).toMatchObject({ goal_value_amount: 50 });
    const sent = apiCalls(calls);
    expect(sent.map((c) => c.method)).toEqual(['PATCH', 'PATCH']);
    expect(bodyOf(sent[1]!)).toEqual({ data: { goal_value: 50_000_000 } });
  });

  it('refreshes the token once and resends a create after a 401', async () => {
    let n = 0;
    const { api, calls } = client(() =>
      ++n === 1 ? { status: 401 } : { json: { data: { id: 'c9' } } },
    );
    expect(await api.send(createCampaign)).toMatchObject({ id: 'c9' });
    expect(calls.filter(isTokenCall)).toHaveLength(2);
    expect(apiCalls(calls)).toHaveLength(2);
  });
});

describe('API errors', () => {
  it('surfaces a 4xx with status, method, url and the message Reddit sent', async () => {
    const { api, calls } = client(() => ({
      status: 400,
      json: { error: { code: 400, message: 'funding_instrument_id is required for this account' } },
    }));
    const err = (await api.send(createCampaign).catch((e) => e)) as RedditApiError;
    expect(err).toBeInstanceOf(RedditApiError);
    expect(err.status).toBe(400);
    expect(err.method).toBe('POST');
    expect(err.url).toBe(`${BASE}/ad_accounts/a2_acct/campaigns`);
    expect(err.message).toContain('funding_instrument_id is required for this account');
    expect(apiCalls(calls)).toHaveLength(1);
  });

  it.each([400, 403, 404, 409, 422])('does not retry HTTP %d', async (status) => {
    const { api, calls } = client(() => ({ status, json: { error: { message: 'no' } } }));
    await expect(
      api.send(buildSetStatusRequest({ entity: 'campaign', id: 'c1', status: 'PAUSED' })),
    ).rejects.toMatchObject({ status });
    expect(apiCalls(calls)).toHaveLength(1);
  });
});

describe('RedditAdsWriteApi.resolveBudgetType', () => {
  it('reads the ad group and maps its goal_type', async () => {
    const daily = client(() => ({ json: { data: { id: 'ag1', goal_type: 'DAILY_SPEND' } } }));
    expect(await daily.api.resolveBudgetType('ag1')).toBe('daily');
    const [call] = apiCalls(daily.calls);
    expect(call!.method).toBe('GET');
    expect(call!.url).toBe(`${BASE}/ad_groups/ag1`);

    const lifetime = client(() => ({ json: { data: { id: 'ag1', goal_type: 'LIFETIME_SPEND' } } }));
    expect(await lifetime.api.resolveBudgetType('ag1', 'lifetime')).toBe('lifetime');
  });

  it('refuses when the claimed type differs from the real one', async () => {
    const { api } = client(() => ({ json: { data: { id: 'ag1', goal_type: 'DAILY_SPEND' } } }));
    await expect(api.resolveBudgetType('ag1', 'lifetime')).rejects.toThrow(
      /budget_type is "lifetime" but ad group ag1 has a daily budget/,
    );
  });

  it.each([null, undefined, 'PERCENTAGE'])(
    'refuses an ad group whose goal_type is %j',
    async (goalType) => {
      const { api } = client(() => ({ json: { data: { id: 'ag1', goal_type: goalType } } }));
      await expect(api.resolveBudgetType('ag1')).rejects.toThrow(/Nothing was changed/);
    },
  );
});
