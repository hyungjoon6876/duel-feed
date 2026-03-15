import { createPublicKey, verify as verifySignature } from 'node:crypto';

const GOOGLE_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const DEFAULT_GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const DEFAULT_GOOGLE_USERINFO_ENDPOINT = 'https://openidconnect.googleapis.com/v1/userinfo';
const DEFAULT_GOOGLE_JWKS_ENDPOINT = 'https://www.googleapis.com/oauth2/v3/certs';

type GoogleTokenResponse = {
  access_token?: unknown;
  id_token?: unknown;
};

type GoogleUserInfoResponse = {
  sub?: unknown;
  email?: unknown;
  name?: unknown;
};

type GoogleIdTokenClaims = {
  iss?: unknown;
  aud?: unknown;
  azp?: unknown;
  sub?: unknown;
  email?: unknown;
  name?: unknown;
};

type GoogleIdTokenHeader = {
  alg?: unknown;
  kid?: unknown;
};

type GoogleJwk = {
  kty?: unknown;
  kid?: unknown;
  alg?: unknown;
  n?: unknown;
  e?: unknown;
  use?: unknown;
};

type GoogleJwksResponse = {
  keys?: unknown;
};

export type GoogleOAuthProfile = {
  subject: string;
  email: string;
  displayName: string;
};

export type GoogleOAuthFailureReason =
  | 'google_token_exchange_failed'
  | 'google_id_token_invalid'
  | 'google_profile_incomplete';

export class GoogleOAuthError extends Error {
  constructor(public readonly reason: GoogleOAuthFailureReason) {
    super(reason);
  }
}

export interface GoogleOAuthClientPort {
  exchangeCodeForProfile(params: { code: string; pkceVerifier: string }): Promise<GoogleOAuthProfile>;
}

function splitJwt(token: string): [string, string, string] {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new GoogleOAuthError('google_id_token_invalid');
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  if (!headerB64 || !payloadB64 || !signatureB64) {
    throw new GoogleOAuthError('google_id_token_invalid');
  }

  return [headerB64, payloadB64, signatureB64];
}

function decodeJwtPayload(token: string): GoogleIdTokenClaims {
  const [, payloadB64] = splitJwt(token);

  try {
    const raw = Buffer.from(payloadB64, 'base64url').toString('utf8');
    return JSON.parse(raw) as GoogleIdTokenClaims;
  } catch {
    throw new GoogleOAuthError('google_id_token_invalid');
  }
}

function decodeJwtHeader(token: string): GoogleIdTokenHeader {
  const [headerB64] = splitJwt(token);

  try {
    const raw = Buffer.from(headerB64, 'base64url').toString('utf8');
    return JSON.parse(raw) as GoogleIdTokenHeader;
  } catch {
    throw new GoogleOAuthError('google_id_token_invalid');
  }
}

function parseString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

export class HttpGoogleOAuthClient implements GoogleOAuthClientPort {
  private readonly fetchImpl: typeof fetch;
  private readonly tokenEndpoint: string;
  private readonly userInfoEndpoint: string;
  private readonly jwksEndpoint: string;
  private readonly verifyIdTokenSignature: boolean;

  constructor(
    private readonly config: {
      clientId: string;
      redirectUri: string;
      clientSecret?: string;
      fetchImpl?: typeof fetch;
      tokenEndpoint?: string;
      userInfoEndpoint?: string;
      jwksEndpoint?: string;
      verifyIdTokenSignature?: boolean;
    }
  ) {
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.tokenEndpoint = config.tokenEndpoint ?? DEFAULT_GOOGLE_TOKEN_ENDPOINT;
    this.userInfoEndpoint = config.userInfoEndpoint ?? DEFAULT_GOOGLE_USERINFO_ENDPOINT;
    this.jwksEndpoint = config.jwksEndpoint ?? DEFAULT_GOOGLE_JWKS_ENDPOINT;
    this.verifyIdTokenSignature = config.verifyIdTokenSignature ?? false;
  }

  async exchangeCodeForProfile(params: { code: string; pkceVerifier: string }): Promise<GoogleOAuthProfile> {
    const form = new URLSearchParams({
      client_id: this.config.clientId,
      code: params.code,
      code_verifier: params.pkceVerifier,
      grant_type: 'authorization_code',
      redirect_uri: this.config.redirectUri
    });

    if (this.config.clientSecret) {
      form.set('client_secret', this.config.clientSecret);
    }

    let tokenResponse: Response;
    try {
      tokenResponse = await this.fetchImpl(this.tokenEndpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form.toString()
      });
    } catch {
      throw new GoogleOAuthError('google_token_exchange_failed');
    }

    if (!tokenResponse.ok) {
      throw new GoogleOAuthError('google_token_exchange_failed');
    }

    let tokenJson: GoogleTokenResponse;
    try {
      tokenJson = (await tokenResponse.json()) as GoogleTokenResponse;
    } catch {
      throw new GoogleOAuthError('google_token_exchange_failed');
    }

    const idToken = parseString(tokenJson.id_token);
    if (!idToken) {
      throw new GoogleOAuthError('google_id_token_invalid');
    }

    const claims = decodeJwtPayload(idToken);
    const issuer = parseString(claims.iss);
    const subjectFromToken = parseString(claims.sub);
    const audience = claims.aud;
    const authorizedParty = parseString(claims.azp);
    const audienceList = typeof audience === 'string'
      ? [audience]
      : Array.isArray(audience)
        ? audience.filter((entry): entry is string => typeof entry === 'string')
        : [];
    const audienceValid = audienceList.includes(this.config.clientId);
    const requiresAuthorizedParty = audienceList.length > 1;
    const authorizedPartyValid = !requiresAuthorizedParty || authorizedParty === this.config.clientId;

    if (!issuer || !GOOGLE_ISSUERS.has(issuer) || !subjectFromToken || !audienceValid || !authorizedPartyValid) {
      throw new GoogleOAuthError('google_id_token_invalid');
    }

    if (this.verifyIdTokenSignature) {
      await this.assertIdTokenSignatureValid(idToken);
    }

    let subject = subjectFromToken;
    let email = parseString(claims.email);
    let displayName = parseString(claims.name);
    const accessToken = parseString(tokenJson.access_token);

    if (!email || !displayName) {
      if (!accessToken) {
        throw new GoogleOAuthError('google_profile_incomplete');
      }

      const userInfo = await this.fetchUserInfo(accessToken);
      const userInfoSubject = parseString(userInfo.sub);
      if (userInfoSubject && userInfoSubject !== subjectFromToken) {
        throw new GoogleOAuthError('google_id_token_invalid');
      }
      if (userInfoSubject) {
        subject = userInfoSubject;
      }
      email = email ?? parseString(userInfo.email);
      displayName = displayName ?? parseString(userInfo.name);
    }

    if (!subject || !email) {
      throw new GoogleOAuthError('google_profile_incomplete');
    }

    return {
      subject,
      email: email.toLowerCase(),
      displayName: displayName ?? 'Google User'
    };
  }

  private async assertIdTokenSignatureValid(idToken: string): Promise<void> {
    const [headerB64, payloadB64, signatureB64] = splitJwt(idToken);
    const header = decodeJwtHeader(idToken);
    const alg = parseString(header.alg);
    const kid = parseString(header.kid);

    if (alg !== 'RS256') {
      throw new GoogleOAuthError('google_id_token_invalid');
    }

    const jwk = await this.getSigningKey(kid);
    if (!jwk) {
      throw new GoogleOAuthError('google_id_token_invalid');
    }

    try {
      const key = createPublicKey({ key: jwk as Record<string, string>, format: 'jwk' });
      const data = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
      const signature = Buffer.from(signatureB64, 'base64url');
      const valid = verifySignature('RSA-SHA256', data, key, signature);
      if (!valid) {
        throw new GoogleOAuthError('google_id_token_invalid');
      }
    } catch (error) {
      if (error instanceof GoogleOAuthError) {
        throw error;
      }
      throw new GoogleOAuthError('google_id_token_invalid');
    }
  }

  private async getSigningKey(kid: string | null): Promise<{ kty: 'RSA'; n: string; e: string; use: 'sig'; alg: 'RS256' } | null> {
    let response: Response;
    try {
      response = await this.fetchImpl(this.jwksEndpoint, { method: 'GET' });
    } catch {
      throw new GoogleOAuthError('google_token_exchange_failed');
    }

    if (!response.ok) {
      throw new GoogleOAuthError('google_token_exchange_failed');
    }

    let body: GoogleJwksResponse;
    try {
      body = (await response.json()) as GoogleJwksResponse;
    } catch {
      throw new GoogleOAuthError('google_token_exchange_failed');
    }

    const keys = Array.isArray(body.keys) ? (body.keys as GoogleJwk[]) : [];
    const candidates = keys
      .filter((entry) => parseString(entry.kty) === 'RSA')
      .filter((entry) => {
        const use = parseString(entry.use);
        return use === null || use === 'sig';
      })
      .filter((entry) => {
        const entryAlg = parseString(entry.alg);
        return entryAlg === null || entryAlg === 'RS256';
      })
      .filter((entry) => {
        const n = parseString(entry.n);
        const e = parseString(entry.e);
        return Boolean(n && e);
      });

    const target = (kid ? candidates.find((entry) => parseString(entry.kid) === kid) : null) ?? candidates[0];
    if (!target) {
      return null;
    }

    const n = parseString(target.n);
    const e = parseString(target.e);
    if (!n || !e) {
      return null;
    }

    return {
      kty: 'RSA',
      n,
      e,
      use: 'sig',
      alg: 'RS256'
    };
  }

  private async fetchUserInfo(accessToken: string): Promise<GoogleUserInfoResponse> {
    let response: Response;
    try {
      response = await this.fetchImpl(this.userInfoEndpoint, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${accessToken}`
        }
      });
    } catch {
      throw new GoogleOAuthError('google_profile_incomplete');
    }

    if (!response.ok) {
      throw new GoogleOAuthError('google_profile_incomplete');
    }

    try {
      return (await response.json()) as GoogleUserInfoResponse;
    } catch {
      throw new GoogleOAuthError('google_profile_incomplete');
    }
  }
}
