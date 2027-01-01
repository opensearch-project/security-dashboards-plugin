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

import { httpServerMock } from '../../../../../../src/core/server/http/http_server.mocks';

import {
  OpenSearchDashboardsRequest,
  ResponseHeaders,
} from '../../../../../../src/core/server/http/router';

import { OpenIdAuthentication } from './openid_auth';
import { SecurityPluginConfigType } from '../../../index';
import { SecuritySessionCookie } from '../../../session/security_cookie';
import { deflateValue } from '../../../utils/compression';
import { getObjectProperties } from '../../../utils/object_properties_defined';
import {
  AuthResult,
  AuthResultParams,
  AuthResultType,
  AuthToolkit,
  CoreSetup,
  ILegacyClusterClient,
  IRouter,
  SessionStorageFactory,
} from '../../../../../../src/core/server';
import { coreMock } from '../../../../../../src/core/public/mocks';

interface Logger {
  debug(message: string): void;

  info(message: string): void;

  warn(message: string): void;

  error(message: string): void;

  fatal(message: string): void;
}

const mockClient = { post: jest.fn() };

jest.mock('@hapi/wreck', () => ({
  defaults: jest.fn(() => mockClient),
}));

describe('test OpenId authHeaderValue', () => {
  let router: IRouter;
  let core: CoreSetup;
  let esClient: ILegacyClusterClient;
  let sessionStorageFactory: SessionStorageFactory<SecuritySessionCookie>;

  // Consistent with auth_handler_factory.test.ts
  beforeEach(() => {});

  const config = {
    openid: {
      header: 'authorization',
      scope: [],
      extra_storage: {
        cookie_prefix: 'testcookie',
        additional_cookies: 5,
      },
    },
  } as unknown as SecurityPluginConfigType;

  const logger = {
    debug: (message: string) => {},
    info: (message: string) => {},
    warn: (message: string) => {},
    error: (message: string) => {},
    fatal: (message: string) => {},
  };

  test('make sure that cookies with authHeaderValue are still valid', async () => {
    const openIdAuthentication = new OpenIdAuthentication(
      config,
      sessionStorageFactory,
      router,
      esClient,
      core,
      logger
    );

    const mockRequest = httpServerMock.createRawRequest();
    const osRequest = OpenSearchDashboardsRequest.from(mockRequest);

    const cookie: SecuritySessionCookie = {
      credentials: {
        authHeaderValue: 'Bearer eyToken',
      },
    };

    const expectedHeaders = {
      authorization: 'Bearer eyToken',
    };

    const headers = openIdAuthentication.buildAuthHeaderFromCookie(cookie, osRequest);

    expect(headers).toEqual(expectedHeaders);
  });

  test('get authHeaderValue from split cookies', async () => {
    const openIdAuthentication = new OpenIdAuthentication(
      config,
      sessionStorageFactory,
      router,
      esClient,
      core,
      logger
    );

    const testString = 'Bearer eyCombinedToken';
    const testStringBuffer: Buffer = deflateValue(testString);
    const cookieValue = testStringBuffer.toString('base64');
    const cookiePrefix = config.openid!.extra_storage.cookie_prefix;
    const splitValueAt = Math.ceil(
      cookieValue.length / config.openid!.extra_storage.additional_cookies
    );
    const mockRequest = httpServerMock.createRawRequest({
      state: {
        [cookiePrefix + '1']: cookieValue.substring(0, splitValueAt),
        [cookiePrefix + '2']: cookieValue.substring(splitValueAt),
      },
    });
    const osRequest = OpenSearchDashboardsRequest.from(mockRequest);

    const cookie: SecuritySessionCookie = {
      credentials: {
        authHeaderValueExtra: true,
      },
    };

    const expectedHeaders = {
      authorization: testString,
    };

    const headers = openIdAuthentication.buildAuthHeaderFromCookie(cookie, osRequest);

    expect(headers).toEqual(expectedHeaders);
  });

  test('Make sure that wreckClient can be configured with mTLS', async () => {
    const customConfig = {
      openid: {
        certificate: 'test/certs/cert.pem',
        private_key: 'test/certs/private-key.pem',
        header: 'authorization',
        scope: [],
      },
    };

    const openidConfig = customConfig as unknown as SecurityPluginConfigType;

    const openIdAuthentication = new OpenIdAuthentication(
      openidConfig,
      sessionStorageFactory,
      router,
      esClient,
      core,
      logger
    );

    const wreckHttpsOptions = openIdAuthentication.getWreckHttpsOptions();

    console.log(
      '============= PEM =============',
      '\n\n',
      getObjectProperties(customConfig.openid, 'OpenID'),
      '\n\n',
      getObjectProperties(wreckHttpsOptions, 'wreckHttpsOptions')
    );

    expect(wreckHttpsOptions.key).toBeDefined();
    expect(wreckHttpsOptions.cert).toBeDefined();
    expect(wreckHttpsOptions.pfx).toBeUndefined();
  });

  test('Ensure private key and certificate are not exposed when using PFX certificate', async () => {
    const customConfig = {
      openid: {
        pfx: 'test/certs/keyStore.p12',
        certificate: 'test/certs/cert.pem',
        private_key: 'test/certs/private-key.pem',
        passphrase: '',
        header: 'authorization',
        scope: [],
      },
    };

    const openidConfig = customConfig as unknown as SecurityPluginConfigType;

    const openIdAuthentication = new OpenIdAuthentication(
      openidConfig,
      sessionStorageFactory,
      router,
      esClient,
      core,
      logger
    );

    const wreckHttpsOptions = openIdAuthentication.getWreckHttpsOptions();

    console.log(
      '============= PFX =============',
      '\n\n',
      getObjectProperties(customConfig.openid, 'OpenID'),
      '\n\n',
      getObjectProperties(wreckHttpsOptions, 'wreckHttpsOptions')
    );

    expect(wreckHttpsOptions.pfx).toBeDefined();
    expect(wreckHttpsOptions.key).toBeUndefined();
    expect(wreckHttpsOptions.cert).toBeUndefined();
    expect(wreckHttpsOptions.passphrase).toBeUndefined();
  });

  test('Ensure accessToken expiryTime is being used to test validity of cookie', async () => {
    const realDateNow = Date.now.bind(global.Date);
    const dateNowStub = jest.fn(() => 0);
    global.Date.now = dateNowStub;
    const oidcConfig: unknown = {
      openid: {
        scope: [],
      },
    };

    const openIdAuthentication = new OpenIdAuthentication(
      oidcConfig as SecurityPluginConfigType,
      sessionStorageFactory,
      router,
      esClient,
      core,
      logger
    );
    const testCookie: SecuritySessionCookie = {
      credentials: {
        authHeaderValue: 'Bearer eyToken',
        expiryTime: 200,
      },
      expiryTime: 10000,
      username: 'admin',
      authType: 'openid',
    };

    // Credentials are valid because 0 < 200
    expect(await openIdAuthentication.isValidCookie(testCookie, {})).toBe(true);
    global.Date.now = realDateNow;
  });

  test('Ensure refreshToken workflow is called if current time is after access token expiry, but before session expiry', async () => {
    const realDateNow = Date.now.bind(global.Date);
    const dateNowStub = jest.fn(() => 300);
    global.Date.now = dateNowStub;
    const oidcConfig: unknown = {
      openid: {
        header: 'authorization',
        scope: [],
        extra_storage: {
          cookie_prefix: 'testcookie',
          additional_cookies: 0,
        },
      },
    };

    const openIdAuthentication = new OpenIdAuthentication(
      oidcConfig as SecurityPluginConfigType,
      sessionStorageFactory,
      router,
      esClient,
      core,
      logger
    );
    const testCookie: SecuritySessionCookie = {
      credentials: {
        authHeaderValue: 'Bearer eyToken',
        expiryTime: 200,
        refresh_token: 'refreshToken',
      },
      expiryTime: 10000,
      username: 'admin',
      authType: 'openid',
    };

    const mockRequestPayload = JSON.stringify({
      grant_type: 'refresh_token',
      client_id: 'clientId',
      client_secret: 'clientSecret',
      refresh_token: 'refreshToken',
    });
    const mockResponsePayload = JSON.stringify({
      id_token: '.eyJleHAiOiIwLjUifQ.', // Translates to {"exp":"0.5"}
      access_token: 'accessToken',
      refresh_token: 'refreshToken',
    });
    mockClient.post.mockResolvedValue({
      res: { statusCode: 200 },
      payload: mockResponsePayload,
    });

    expect(await openIdAuthentication.isValidCookie(testCookie, {})).toBe(true);
    expect(mockClient.post).toHaveBeenCalledTimes(1);
    global.Date.now = realDateNow;
  });

  test('getKeepAliveExpiry', () => {
    const realDateNow = Date.now.bind(global.Date);
    const dateNowStub = jest.fn(() => 300);
    global.Date.now = dateNowStub;
    const oidcConfig: unknown = {
      openid: {
        scope: [],
      },
      session: {
        ttl: 3600,
      },
    };

    const openIdAuthentication = new OpenIdAuthentication(
      oidcConfig as SecurityPluginConfigType,
      sessionStorageFactory,
      router,
      esClient,
      core,
      logger
    );
    const testCookie: SecuritySessionCookie = {
      credentials: {
        authHeaderValue: 'Bearer eyToken',
      },
      expiryTime: 1000,
    };

    expect(openIdAuthentication.getKeepAliveExpiry(testCookie, {})).toBe(3900);
    global.Date.now = realDateNow;
  });
});

describe('Test OpenID token refresh for requests that share a refresh token', () => {
  let router: IRouter;
  let core: CoreSetup;
  let esClient: ILegacyClusterClient;
  let sessionStorageFactory: SessionStorageFactory<SecuritySessionCookie>;

  const config = {
    openid: {
      header: 'authorization',
      scope: [],
      extra_storage: {
        cookie_prefix: 'testcookie',
        additional_cookies: 1,
      },
    },
  } as unknown as SecurityPluginConfigType;

  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    fatal: jest.fn(),
  };

  const newIdToken = `.${Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64')}.`;

  const createExpiredCookie = (refreshToken: string): SecuritySessionCookie => ({
    credentials: {
      authHeaderValue: 'Bearer eyToken',
      expiryTime: 200,
      refresh_token: refreshToken,
    },
    expiryTime: 10000,
    username: 'admin',
    authType: 'openid',
  });

  const createRequest = () => {
    const state = jest.fn();
    const request = OpenSearchDashboardsRequest.from(
      httpServerMock.createRawRequest({ cookieAuth: { h: { state, unstate: jest.fn() } } })
    );
    return { request, state };
  };

  let usedRefreshTokens: string[];
  let openIdAuthentication: OpenIdAuthentication;

  beforeEach(() => {
    jest.useFakeTimers();
    usedRefreshTokens = [];
    // Like an IdP that rotates refresh tokens: each one is accepted only once
    mockClient.post.mockReset();
    mockClient.post.mockImplementation(async (url: string, { payload }: { payload: string }) => {
      const refreshToken = new URLSearchParams(payload).get('refresh_token')!;
      if (usedRefreshTokens.includes(refreshToken)) {
        throw new Error('Response Error: 400 Bad Request');
      }
      usedRefreshTokens.push(refreshToken);
      return {
        res: { statusCode: 200 },
        payload: JSON.stringify({
          id_token: newIdToken,
          refresh_token: `${refreshToken}-rotated`,
        }),
      };
    });
    openIdAuthentication = new OpenIdAuthentication(
      config,
      sessionStorageFactory,
      router,
      esClient,
      core,
      logger
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('parallel requests share one refresh and all get the new tokens', async () => {
    const cookies = [1, 2, 3].map(() => createExpiredCookie('token'));
    const requests = cookies.map(() => createRequest());

    const results = await Promise.all(
      cookies.map((cookie, i) => openIdAuthentication.isValidCookie(cookie, requests[i].request))
    );

    expect(results).toEqual([true, true, true]);
    expect(mockClient.post).toHaveBeenCalledTimes(1);
    cookies.forEach((cookie) =>
      expect(cookie.credentials).toEqual({
        authHeaderValueExtra: true,
        refresh_token: 'token-rotated',
        expiryTime: 4102444800000,
      })
    );
    requests.forEach(({ state }) =>
      expect(state).toHaveBeenCalledWith(
        'testcookie1',
        deflateValue(`Bearer ${newIdToken}`).toString('base64')
      )
    );
  });

  test('a request that arrives with the old cookie just after the refresh is still valid', async () => {
    await openIdAuthentication.isValidCookie(createExpiredCookie('token'), createRequest().request);

    jest.advanceTimersByTime(4999);
    const lateCookie = createExpiredCookie('token');
    expect(await openIdAuthentication.isValidCookie(lateCookie, createRequest().request)).toBe(
      true
    );
    expect(lateCookie.credentials.refresh_token).toBe('token-rotated');
    expect(mockClient.post).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(1);
    await openIdAuthentication.isValidCookie(createExpiredCookie('token'), createRequest().request);
    expect(mockClient.post).toHaveBeenCalledTimes(2);
  });

  test('sessions with different refresh tokens do not share a refresh', async () => {
    const cookies = [createExpiredCookie('first'), createExpiredCookie('second')];

    await Promise.all(
      cookies.map((cookie) => openIdAuthentication.isValidCookie(cookie, createRequest().request))
    );

    expect(cookies.map((cookie) => cookie.credentials.refresh_token)).toEqual([
      'first-rotated',
      'second-rotated',
    ]);
  });

  test('a refresh that the token endpoint never answers ends, and a later request makes a new call', async () => {
    // Like wreck: without a timeout the call never settles
    mockClient.post.mockImplementationOnce(
      (url: string, { timeout }: { timeout?: number }) =>
        new Promise((resolve, reject) => {
          if (timeout) {
            setTimeout(() => reject(new Error('Client request timeout')), timeout);
          }
        })
    );
    const results: boolean[] = [];
    [1, 2].forEach(() =>
      openIdAuthentication
        .isValidCookie(createExpiredCookie('token'), createRequest().request)
        .then((isValid) => results.push(isValid))
    );
    await jest.advanceTimersByTimeAsync(30 * 1000);

    openIdAuthentication
      .isValidCookie(createExpiredCookie('token'), createRequest().request)
      .then((isValid) => results.push(isValid));
    await jest.advanceTimersByTimeAsync(0);

    expect(mockClient.post).toHaveBeenCalledTimes(2);
    expect(results).toEqual([false, false, true]);
  });

  test('a failed refresh fails for all waiting requests and is not reused', async () => {
    mockClient.post.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));

    expect(
      await Promise.all(
        [1, 2].map(() =>
          openIdAuthentication.isValidCookie(createExpiredCookie('token'), createRequest().request)
        )
      )
    ).toEqual([false, false]);
    expect(mockClient.post).toHaveBeenCalledTimes(1);
    expect(
      await openIdAuthentication.isValidCookie(
        createExpiredCookie('token'),
        createRequest().request
      )
    ).toBe(true);
  });
});

describe('Test OpenID Unauthorized Flows', () => {
  let router: IRouter;
  let core: CoreSetup;
  let esClient: ILegacyClusterClient;
  let sessionStorageFactory: SessionStorageFactory<SecuritySessionCookie>;

  // Consistent with auth_handler_factory.test.ts
  beforeEach(() => {});

  const config = {
    cookie: {
      secure: false,
    },
    openid: {
      header: 'authorization',
      scope: [],
      extra_storage: {
        cookie_prefix: 'testcookie',
        additional_cookies: 5,
      },
    },
  } as unknown as SecurityPluginConfigType;

  const logger = {
    debug: (message: string) => {},
    info: (message: string) => {},
    warn: (message: string) => {},
    error: (message: string) => {},
    fatal: (message: string) => {},
  };

  const authToolkit: AuthToolkit = {
    authenticated(data: AuthResultParams = {}): AuthResult {
      return {
        type: AuthResultType.authenticated,
        state: data.state,
        requestHeaders: data.requestHeaders,
        responseHeaders: data.responseHeaders,
      };
    },
    notHandled(): AuthResult {
      return {
        type: AuthResultType.notHandled,
      };
    },
    redirected(headers: { location: string } & ResponseHeaders): AuthResult {
      return {
        type: AuthResultType.redirected,
        headers,
      };
    },
  };

  test('Ensure non pageRequest returns an unauthorized response', () => {
    const openIdAuthentication = new OpenIdAuthentication(
      config,
      sessionStorageFactory,
      router,
      esClient,
      core,
      logger
    );

    const mockRequest = httpServerMock.createRawRequest({
      url: {
        pathname: '/unknownPath/',
      },
    });
    const osRequest = OpenSearchDashboardsRequest.from(mockRequest);

    const mockLifecycleFactory = httpServerMock.createLifecycleResponseFactory();

    openIdAuthentication.handleUnauthedRequest(osRequest, mockLifecycleFactory, authToolkit);

    expect(mockLifecycleFactory.unauthorized).toHaveBeenCalledTimes(1);
  });

  test('Ensure request without path redirects to default route', () => {
    const mockCore = coreMock.createSetup();
    const openIdAuthentication = new OpenIdAuthentication(
      config,
      sessionStorageFactory,
      router,
      esClient,
      mockCore,
      logger
    );

    const mockRequest = httpServerMock.createRawRequest();
    const osRequest = OpenSearchDashboardsRequest.from(mockRequest);

    const mockLifecycleFactory = httpServerMock.createLifecycleResponseFactory();

    const authToolKitSpy = jest.spyOn(authToolkit, 'redirected');

    openIdAuthentication.handleUnauthedRequest(osRequest, mockLifecycleFactory, authToolkit);

    expect(authToolKitSpy).toHaveBeenCalledWith({
      location: '/auth/openid/captureUrlFragment?nextUrl=/',
      'set-cookie':
        'security_authentication=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Path=/',
    });
  });

  test('Verify cookie is set "Secure" if configured', () => {
    const mockCore = coreMock.createSetup();
    const openIdAuthentication = new OpenIdAuthentication(
      {
        ...config,
        cookie: {
          secure: true,
        },
      },
      sessionStorageFactory,
      router,
      esClient,
      mockCore,
      logger
    );

    const mockRequest = httpServerMock.createRawRequest();
    const osRequest = OpenSearchDashboardsRequest.from(mockRequest);

    const mockLifecycleFactory = httpServerMock.createLifecycleResponseFactory();

    const authToolKitSpy = jest.spyOn(authToolkit, 'redirected');

    openIdAuthentication.handleUnauthedRequest(osRequest, mockLifecycleFactory, authToolkit);

    expect(authToolKitSpy).toHaveBeenCalledWith({
      location: '/auth/openid/captureUrlFragment?nextUrl=/',
      'set-cookie':
        'security_authentication=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; HttpOnly; Path=/',
    });
  });

  test('Ensure nextUrl points to original request pathname', () => {
    const mockCore = coreMock.createSetup();
    const openIdAuthentication = new OpenIdAuthentication(
      config,
      sessionStorageFactory,
      router,
      esClient,
      mockCore,
      logger
    );

    const mockRequest = httpServerMock.createRawRequest({
      url: {
        pathname: '/app/dashboards',
      },
    });
    const osRequest = OpenSearchDashboardsRequest.from(mockRequest);

    const mockLifecycleFactory = httpServerMock.createLifecycleResponseFactory();

    const authToolKitSpy = jest.spyOn(authToolkit, 'redirected');

    openIdAuthentication.handleUnauthedRequest(osRequest, mockLifecycleFactory, authToolkit);

    expect(authToolKitSpy).toHaveBeenCalledWith({
      location: '/auth/openid/captureUrlFragment?nextUrl=/app/dashboards',
      'set-cookie':
        'security_authentication=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Path=/',
    });
  });

  test('Ensure nextUrl points to original request pathname including security_tenant', () => {
    const mockCore = coreMock.createSetup();
    const openIdAuthentication = new OpenIdAuthentication(
      config,
      sessionStorageFactory,
      router,
      esClient,
      mockCore,
      logger
    );

    const mockRequest = httpServerMock.createRawRequest({
      url: {
        pathname: '/app/dashboards',
        search: 'security_tenant=testing',
      },
    });
    const osRequest = OpenSearchDashboardsRequest.from(mockRequest);

    const mockLifecycleFactory = httpServerMock.createLifecycleResponseFactory();

    const authToolKitSpy = jest.spyOn(authToolkit, 'redirected');

    openIdAuthentication.handleUnauthedRequest(osRequest, mockLifecycleFactory, authToolkit);

    expect(authToolKitSpy).toHaveBeenCalledWith({
      location: `/auth/openid/captureUrlFragment?nextUrl=${escape(
        '/app/dashboards?security_tenant=testing'
      )}`,
      'set-cookie':
        'security_authentication=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Path=/',
    });
  });

  test('Ensure auto_login=false redirects to login page instead of auto redirecting to OIDC', () => {
    const mockCore = coreMock.createSetup();
    const openIdAuthentication = new OpenIdAuthentication(
      config,
      sessionStorageFactory,
      router,
      esClient,
      mockCore,
      logger
    );

    const mockRequest = httpServerMock.createRawRequest({
      url: {
        pathname: '/app/dashboards',
        search: 'auto_login=false',
      },
    });
    const osRequest = OpenSearchDashboardsRequest.from(mockRequest);

    const mockLifecycleFactory = httpServerMock.createLifecycleResponseFactory();

    const authToolKitSpy = jest.spyOn(authToolkit, 'redirected');

    openIdAuthentication.handleUnauthedRequest(osRequest, mockLifecycleFactory, authToolkit);

    expect(authToolKitSpy).toHaveBeenCalledWith({
      location: '/app/login?nextUrl=%2Fapp%2Fdashboards%3Fauto_login%3Dfalse&auto_login=false',
      'set-cookie':
        'security_authentication=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Path=/',
    });
  });
});
