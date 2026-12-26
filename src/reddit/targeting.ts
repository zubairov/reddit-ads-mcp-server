import type { Row } from './money.js';

export const PLACEMENTS = ['FEED', 'COMMENTS_PAGE'] as const;
export const PLATFORMS = [
  'ALL',
  'DESKTOP',
  'DESKTOP_LEGACY',
  'MOBILE_NATIVE',
  'MOBILE_WEB',
  'MOBILE_WEB_3X',
  'SHREDTOP',
] as const;
export const DEVICE_TYPES = ['DESKTOP', 'MOBILE'] as const;
export const DEVICE_OS = ['ANDROID', 'IOS'] as const;
export const GENDERS = ['FEMALE', 'MALE'] as const;
export const LANGUAGES = [
  'AR',
  'CS',
  'DA',
  'DE',
  'EL',
  'EN',
  'ES',
  'FI',
  'FR',
  'HU',
  'IT',
  'JA',
  'KO',
  'NL',
  'NO',
  'PL',
  'PT',
  'RO',
  'SV',
  'VI',
  'ZH',
] as const;

export interface TargetingDevice {
  type: (typeof DEVICE_TYPES)[number];
  os?: (typeof DEVICE_OS)[number];
  min_version?: string;
  max_version?: string;
}

/** The subset of the v3 `Targeting` schema the tools expose. Keys match the API. */
export interface Targeting {
  geolocations?: string[];
  excluded_geolocations?: string[];
  communities?: string[];
  excluded_communities?: string[];
  interests?: string[];
  excluded_interests?: string[];
  keywords?: string[];
  excluded_keywords?: string[];
  custom_audience_ids?: string[];
  excluded_custom_audience_ids?: string[];
  locations?: (typeof PLACEMENTS)[number][];
  platforms?: (typeof PLATFORMS)[number][];
  devices?: TargetingDevice[];
  languages?: (typeof LANGUAGES)[number][];
  gender?: (typeof GENDERS)[number];
  expand_targeting?: boolean;
}

const TARGETING_KEYS: readonly (keyof Targeting)[] = [
  'geolocations',
  'excluded_geolocations',
  'communities',
  'excluded_communities',
  'interests',
  'excluded_interests',
  'keywords',
  'excluded_keywords',
  'custom_audience_ids',
  'excluded_custom_audience_ids',
  'locations',
  'platforms',
  'devices',
  'languages',
  'gender',
  'expand_targeting',
];

/**
 * Builds the `targeting` object for a request body: only known keys, no
 * undefined values. The v3 schema rejects unknown properties, so an unknown key
 * is an error here instead of a 400 from Reddit.
 */
export function buildTargeting(targeting: Targeting): Row {
  const unknown = Object.keys(targeting).filter(
    (k) => !(TARGETING_KEYS as readonly string[]).includes(k),
  );
  if (unknown.length > 0) {
    throw new Error(
      `Unknown targeting field(s): ${unknown.join(', ')}. Allowed: ${TARGETING_KEYS.join(', ')}`,
    );
  }
  const out: Row = {};
  for (const key of TARGETING_KEYS) {
    const v = targeting[key];
    if (v !== undefined) out[key] = v;
  }
  return out;
}
