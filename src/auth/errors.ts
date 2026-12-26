export class AuthError extends Error {
  override name = 'AuthError';
}

export class NotLoggedInError extends AuthError {
  constructor() {
    super(
      'No Reddit Ads refresh token found. Run `reddit-ads-mcp-server login` once, or set REDDIT_ADS_REFRESH_TOKEN.',
    );
  }
}
