/*
 * SPDX-License-Identifier: Apache-2.0
 *   Copyright OpenSearch Contributors
 *
 *   Licensed under the Apache License, Version 2.0 (the "License").
 *   You may not use this file except in compliance with the License.
 *   A copy of the License is located at
 *
 *       http://www.apache.org/licenses/LICENSE-2.0
 *
 *   or in the "license" file accompanying this file. This file is distributed
 *   on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either
 *   express or implied. See the License for the specific language governing
 *   permissions and limitations under the License.
 */

import * as fs from 'fs';
import wreck from '@hapi/wreck';
import {
  AuthResult,
  AuthToolkit,
  CoreSetup,
  ILegacyClusterClient,
  IOpenSearchDashboardsResponse,
  IRouter,
  LifecycleResponseFactory,
  Logger,
  OpenSearchDashboardsRequest,
  SessionStorageFactory,
} from 'opensearch-dashboards/server';
import { PeerCertificate } from 'tls';
import { Server, ServerStateCookieOptions } from '@hapi/hapi';
import { SecurityPluginConfigType } from '../../..';
import {
  clearOldVersionCookieValue,
  SecuritySessionCookie,
} from '../../../session/security_cookie';
import { OpenIdAuthRoutes } from './routes';
import { AuthenticationType } from '../authentication_type';
import { callTokenEndpoint, getExpirationDate, TokenResponse } from './helper';
import { getObjectProperties } from '../../../utils/object_properties_defined';
import { AuthType } from '../../../../common';
import {
  ExtraAuthStorageOptions,
  getExtraAuthStorageValue,
  setExtraAuthStorage,
} from '../../../session/cookie_splitter';
import { getRedirectUrl } from '../../../../../../src/core/server/http';
import { composeLoginPageRedirectLocation, isAutoLoginEnabled } from '../../login/login_page';

export interface OpenIdAuthConfig {
  authorizationEndpoint?: string;
  tokenEndpoint?: string;
  endSessionEndpoint?: string;
  scope?: string;

  authHeaderName?: string;
}

export interface WreckHttpsOptions {
  ca?: string | Buffer | Array<string | Buffer>;
  cert?: string | Buffer | Array<string | Buffer>;
  key?: string | Buffer | Array<string | Buffer>;
  passphrase?: string;
  pfx?: string | Buffer | Array<string | Buffer>;
  checkServerIdentity?: (host: string, cert: PeerCertificate) => Error | undefined;
}

// Without a limit, an IdP that accepts the connection but does not answer blocks every later
// request of the session. The value is the default of opensearch.requestTimeout.
const REFRESH_TIMEOUT_MS = 30 * 1000;

// The browser gets the new cookie with the first response, after the auth calls to OpenSearch and
// the route handler. Until then it sends the old refresh token, which an IdP with rotation rejects.
// The window covers these steps for a normal request. It does not cover a slow route handler.
const REFRESH_RESULT_REUSE_MS = 5 * 1000;

export class OpenIdAuthentication extends AuthenticationType {
  public readonly type: string = AuthType.OPEN_ID;

  private openIdAuthConfig: OpenIdAuthConfig;
  private authHeaderName: string;
  private openIdConnectUrl: string;
  private wreckClient: typeof wreck;
  private wreckHttpsOption: WreckHttpsOptions = {};
  private readonly tokenRefreshes = new Map<string, Promise<TokenResponse>>();

  constructor(
    config: SecurityPluginConfigType,
    sessionStorageFactory: SessionStorageFactory<SecuritySessionCookie>,
    router: IRouter,
    esClient: ILegacyClusterClient,
    core: CoreSetup,
    logger: Logger
  ) {
    super(config, sessionStorageFactory, router, esClient, core, logger);

    this.openIdAuthConfig = {};
    this.authHeaderName = this.config.openid?.header || '';
    this.openIdAuthConfig.authHeaderName = this.authHeaderName;

    this.openIdConnectUrl = this.config.openid?.connect_url || '';
    this.configureWreckHttpsOptions();
    this.wreckClient = wreck.defaults({
      https: this.wreckHttpsOption,
    });
    let scope = this.config.openid!.scope;
    if (scope.indexOf('openid') < 0) {
      scope = `openid ${scope}`;
    }
    this.openIdAuthConfig.scope = scope;
  }

  public async init() {
    try {
      this.wreckClient = await this.createWreckClient();
      const response = await this.wreckClient.get(this.openIdConnectUrl);
      const payload = JSON.parse(response.payload as string);

      this.openIdAuthConfig.authorizationEndpoint = payload.authorization_endpoint;
      this.openIdAuthConfig.tokenEndpoint = payload.token_endpoint;
      this.openIdAuthConfig.endSessionEndpoint = payload.end_session_endpoint || undefined;

      this.createExtraStorage();

      const routes = new OpenIdAuthRoutes(
        this.router,
        this.config,
        this.sessionStorageFactory,
        this.openIdAuthConfig,
        this.securityClient,
        this.coreSetup,
        this.wreckClient
      );

      routes.setupRoutes();
    } catch (error: any) {
      this.logger.error(error); // TODO: log more info
      throw new Error('Failed when trying to obtain the endpoints from your IdP');
    }
  }

  private generateNextUrl(request: OpenSearchDashboardsRequest): string {
    let path = getRedirectUrl({
      request,
      basePath: this.coreSetup.http.basePath.serverBasePath,
      nextUrl: request.url.pathname || '/app/opensearch-dashboards',
    });
    if (request.url.search) {
      path += request.url.search;
    }
    return escape(path);
  }

  private redirectOIDCCapture = (request: OpenSearchDashboardsRequest, toolkit: AuthToolkit) => {
    const nextUrl = this.generateNextUrl(request);
    const clearOldVersionCookie = clearOldVersionCookieValue(this.config);
    return toolkit.redirected({
      location: `${this.coreSetup.http.basePath.serverBasePath}/auth/openid/captureUrlFragment?nextUrl=${nextUrl}`,
      'set-cookie': clearOldVersionCookie,
    });
  };

  private redirectToLoginPage = (request: OpenSearchDashboardsRequest, toolkit: AuthToolkit) => {
    const clearOldVersionCookie = clearOldVersionCookieValue(this.config);
    return toolkit.redirected({
      location: composeLoginPageRedirectLocation(
        request,
        this.coreSetup.http.basePath.serverBasePath
      ),
      'set-cookie': clearOldVersionCookie,
    });
  };

  private configureWreckHttpsOptions() {
    if (this.config.openid?.root_ca) {
      this.wreckHttpsOption.ca = [fs.readFileSync(this.config.openid.root_ca)];
      this.logger.debug(`Using CA Cert: ${this.config.openid.root_ca}`);
    }
    if (this.config.openid?.pfx) {
      // Use PFX or PKCS12 if provided
      this.logger.debug(`Using PFX or PKCS12: ${this.config.openid.pfx}`);
      this.wreckHttpsOption.pfx = [fs.readFileSync(this.config.openid.pfx)];
    } else if (this.config.openid?.certificate && this.config.openid?.private_key) {
      // Use 'certificate' and 'private_key' if provided
      this.logger.debug(`Using Certificate: ${this.config.openid.certificate}`);
      this.logger.debug(`Using Private Key: ${this.config.openid.private_key}`);
      this.wreckHttpsOption.cert = [fs.readFileSync(this.config.openid.certificate)];
      this.wreckHttpsOption.key = [fs.readFileSync(this.config.openid.private_key)];
    } else {
      this.logger.debug(
        `Client certificates not provided. Mutual TLS will not be used to obtain endpoints.`
      );
    }
    // Check if passphrase is provided, use it for 'pfx' and 'key'
    if (this.config.openid?.passphrase !== '') {
      this.logger.debug(`Passphrase not provided for private key and/or pfx.`);
      this.wreckHttpsOption.passphrase = this.config.openid?.passphrase;
    }
    if (this.config.openid?.verify_hostnames === false) {
      this.logger.debug(`openId auth 'verify_hostnames' option is off.`);
      this.wreckHttpsOption.checkServerIdentity = (host: string, cert: PeerCertificate) => {
        return undefined;
      };
    }
    this.logger.info(getObjectProperties(this.wreckHttpsOption, 'WreckHttpsOptions'));
  }

  private async createWreckClient(): Promise<typeof wreck> {
    // Use proxy agent to allow usage of e.g. http_proxy environment variable
    // proxy-agent v7 is ESM-only; import via a .js wrapper to avoid TS transpiling it to require()
    const { ProxyAgent } = await require('../../../utils/import_proxy_agent');
    const httpAgent = new ProxyAgent();
    const httpsAllowUnauthorizedAgent = new ProxyAgent({
      rejectUnauthorized: false,
    });
    let httpsAgent = new ProxyAgent();
    if (Object.keys(this.wreckHttpsOption).length > 0) {
      httpsAgent = new ProxyAgent(this.wreckHttpsOption);
    }
    return wreck.defaults({
      agents: {
        http: httpAgent,
        https: httpsAgent,
        httpsAllowUnauthorized: httpsAllowUnauthorizedAgent,
      },
    });
  }

  getWreckHttpsOptions(): WreckHttpsOptions {
    return this.wreckHttpsOption;
  }

  createExtraStorage() {
    // @ts-ignore
    const hapiServer: Server = this.sessionStorageFactory.asScoped({}).server;

    const extraCookiePrefix = this.config.openid!.extra_storage.cookie_prefix;
    const extraCookieSettings: ServerStateCookieOptions = {
      isSecure: this.config.cookie.secure,
      isSameSite: this.config.cookie.isSameSite,
      password: this.config.cookie.password,
      domain: this.config.cookie.domain,
      path: this.coreSetup.http.basePath.serverBasePath || '/',
      clearInvalid: false,
      isHttpOnly: true,
      ignoreErrors: true,
      encoding: 'iron', // Same as hapi auth cookie
    };

    for (let i = 1; i <= this.config.openid!.extra_storage.additional_cookies; i++) {
      hapiServer.states.add(extraCookiePrefix + i, extraCookieSettings);
    }
  }

  private getExtraAuthStorageOptions(): ExtraAuthStorageOptions {
    // If we're here, we will always have the openid configuration
    return {
      cookiePrefix: this.config.openid!.extra_storage.cookie_prefix,
      additionalCookies: this.config.openid!.extra_storage.additional_cookies,
      logger: this.logger,
    };
  }

  requestIncludesAuthInfo(request: OpenSearchDashboardsRequest): boolean {
    return request.headers.authorization ? true : false;
  }

  async getAdditionalAuthHeader(request: OpenSearchDashboardsRequest): Promise<any> {
    return {};
  }

  getCookie(request: OpenSearchDashboardsRequest, authInfo: any): SecuritySessionCookie {
    setExtraAuthStorage(
      request,
      request.headers.authorization as string,
      this.getExtraAuthStorageOptions()
    );

    return {
      username: authInfo.user_name,
      credentials: {
        authHeaderValueExtra: true,
      },
      authType: this.type,
      expiryTime: Date.now() + this.config.session.ttl,
    };
  }

  getKeepAliveExpiry(
    cookie: SecuritySessionCookie,
    request: OpenSearchDashboardsRequest<unknown, unknown, unknown, any>
  ): number {
    return Date.now() + this.config.session.ttl;
  }

  // TODO: Add token expiration check here
  async isValidCookie(
    cookie: SecuritySessionCookie,
    request: OpenSearchDashboardsRequest
  ): Promise<boolean> {
    if (
      cookie.authType !== this.type ||
      !cookie.username ||
      !cookie.expiryTime ||
      (!cookie.credentials?.authHeaderValue && !this.getExtraAuthStorageValue(request, cookie))
    ) {
      return false;
    }

    if (cookie.credentials.expiryTime > Date.now()) {
      return true;
    }

    // need to renew id token
    if (cookie.credentials.refresh_token) {
      try {
        const refreshTokenResponse = await this.refreshTokens(cookie.credentials.refresh_token);

        // if no id_token from refresh token call, maybe the Idp doesn't allow refresh id_token
        if (refreshTokenResponse.idToken) {
          cookie.credentials = {
            authHeaderValueExtra: true,
            refresh_token: refreshTokenResponse.refreshToken,
            expiryTime: getExpirationDate(refreshTokenResponse),
          };

          setExtraAuthStorage(
            request,
            `Bearer ${refreshTokenResponse.idToken}`,
            this.getExtraAuthStorageOptions()
          );

          return true;
        } else {
          return false;
        }
      } catch (error: any) {
        this.logger.error(error);
        return false;
      }
    } else {
      // no refresh token, and current token is expired
      return false;
    }
  }

  /**
   * Requests that arrive together carry the same refresh token. An IdP that rotates refresh tokens
   * accepts it only once, so these requests share one call to the token endpoint.
   */
  private refreshTokens(refreshToken: string): Promise<TokenResponse> {
    const currentRefresh = this.tokenRefreshes.get(refreshToken);
    if (currentRefresh) {
      return currentRefresh;
    }

    const forget = () => this.tokenRefreshes.delete(refreshToken);
    const refresh = callTokenEndpoint(
      this.openIdAuthConfig.tokenEndpoint!,
      {
        grant_type: 'refresh_token',
        client_id: this.config.openid?.client_id,
        client_secret: this.config.openid?.client_secret,
        refresh_token: refreshToken,
      },
      this.wreckClient,
      REFRESH_TIMEOUT_MS
    );
    this.tokenRefreshes.set(refreshToken, refresh);
    // A failed or timed out refresh is not kept, so the next request can try again.
    refresh.then(() => setTimeout(forget, REFRESH_RESULT_REUSE_MS), forget);
    return refresh;
  }

  handleUnauthedRequest(
    request: OpenSearchDashboardsRequest,
    response: LifecycleResponseFactory,
    toolkit: AuthToolkit
  ): IOpenSearchDashboardsResponse | AuthResult {
    if (this.isPageRequest(request)) {
      return isAutoLoginEnabled(request)
        ? this.redirectOIDCCapture(request, toolkit)
        : this.redirectToLoginPage(request, toolkit);
    } else {
      return response.unauthorized();
    }
  }

  getExtraAuthStorageValue(request: OpenSearchDashboardsRequest, cookie: SecuritySessionCookie) {
    let extraValue = '';
    if (!cookie.credentials?.authHeaderValueExtra) {
      return extraValue;
    }

    try {
      extraValue = getExtraAuthStorageValue(request, this.getExtraAuthStorageOptions());
    } catch (error) {
      this.logger.info(error);
    }

    return extraValue;
  }

  buildAuthHeaderFromCookie(
    cookie: SecuritySessionCookie,
    request: OpenSearchDashboardsRequest
  ): any {
    const header: any = {};
    if (cookie.credentials.authHeaderValueExtra) {
      try {
        const extraAuthStorageValue = this.getExtraAuthStorageValue(request, cookie);
        header.authorization = extraAuthStorageValue;
        return header;
      } catch (error) {
        this.logger.error(error);
        // TODO Re-throw?
        // throw error;
      }
    }
    const authHeaderValue = cookie.credentials?.authHeaderValue;
    if (authHeaderValue) {
      header.authorization = authHeaderValue;
    }
    return header;
  }
}
