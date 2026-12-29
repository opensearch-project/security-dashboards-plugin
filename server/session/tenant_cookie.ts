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

import { Server, ServerStateCookieOptions } from '@hapi/hapi';
import { SessionStorageFactory } from '../../../../src/core/server';
import {
  ensureRawRequest,
  OpenSearchDashboardsRequest,
} from '../../../../src/core/server/http/router';
import { SecurityPluginConfigType } from '..';
import { SecuritySessionCookie } from './security_cookie';
import { CookieAuthWithResponseObject, HapiRequestWithStates } from './cookie_splitter';

/*
 * The selected tenant has its own cookie. The session keepalive writes the session cookie back
 * on every request, with the values that request was sent with. With the tenant in the session
 * cookie, a request that started before a tenant switch and ended after it restored the old
 * tenant.
 */

interface TenantCookieValue {
  tenant: string;
}

/** Returns the tenant cookie name. */
export function getTenantCookieName(config: SecurityPluginConfigType): string {
  return `${config.cookie.name}_tenant`;
}

/** Registers the tenant cookie with the attributes of the session cookie, which sets no domain. */
export function registerTenantCookie(
  sessionStorageFactory: SessionStorageFactory<SecuritySessionCookie>,
  config: SecurityPluginConfigType,
  basePath: string
): void {
  // @ts-ignore the scoped session storage exposes the Hapi server, as in createExtraStorage
  const hapiServer: Server = sessionStorageFactory.asScoped({}).server;
  const options: ServerStateCookieOptions = {
    isSecure: config.cookie.secure,
    isSameSite: config.cookie.isSameSite,
    password: config.cookie.password,
    path: basePath || '/',
    clearInvalid: true,
    isHttpOnly: true,
    ignoreErrors: true,
    encoding: 'iron',
  };
  hapiServer.states.add(getTenantCookieName(config), options);
}

/**
 * Returns the tenant stored in the tenant cookie. A value set earlier in the same request
 * takes precedence over the value the request was sent with.
 *
 * @returns the stored tenant, or undefined when the cookie is missing or not valid
 */
export function getTenantFromCookie(
  request: OpenSearchDashboardsRequest,
  config: SecurityPluginConfigType
): string | undefined {
  const name = getTenantCookieName(config);
  const rawRequest = ensureRawRequest(request) as HapiRequestWithStates;
  const pending = rawRequest._states?.[name] as { value?: unknown } | undefined;
  const value = (pending ? pending.value : rawRequest.state?.[name]) as
    Partial<TenantCookieValue> | undefined;
  return typeof value?.tenant === 'string' ? value.tenant : undefined;
}

/**
 * Returns the stored tenant, and for a session that predates the tenant cookie, the tenant
 * in the session cookie.
 */
export function getStoredTenant(
  request: OpenSearchDashboardsRequest,
  config: SecurityPluginConfigType,
  sessionCookie: SecuritySessionCookie | null | undefined
): string | undefined {
  return getTenantFromCookie(request, config) ?? sessionCookie?.tenant;
}

/** Stores the tenant in the tenant cookie of the response. */
export function setTenantCookie(
  request: OpenSearchDashboardsRequest,
  config: SecurityPluginConfigType,
  tenant: string
): void {
  const rawRequest = ensureRawRequest(request);
  (rawRequest.cookieAuth as CookieAuthWithResponseObject).h.state(getTenantCookieName(config), {
    tenant,
  });
}

/** Removes the tenant cookie, if the request has one. */
export function clearTenantCookie(
  request: OpenSearchDashboardsRequest,
  config: SecurityPluginConfigType
): void {
  const name = getTenantCookieName(config);
  const rawRequest = ensureRawRequest(request) as HapiRequestWithStates;
  if (rawRequest.state?.[name] !== undefined || rawRequest._states?.[name] !== undefined) {
    (rawRequest.cookieAuth as CookieAuthWithResponseObject).h.unstate(name);
  }
}

/**
 * Returns the session storage factory whose clear() also removes the tenant cookie, so every
 * logout and every ended session drops the selected tenant, as it did when the tenant was part
 * of the session cookie.
 */
export function withTenantCookie(
  sessionStorageFactory: SessionStorageFactory<SecuritySessionCookie>,
  config: SecurityPluginConfigType
): SessionStorageFactory<SecuritySessionCookie> {
  return {
    asScoped: (request) => {
      const scoped = sessionStorageFactory.asScoped(request);
      const clear = scoped.clear.bind(scoped);
      scoped.clear = () => {
        clear();
        clearTenantCookie(request, config);
      };
      return scoped;
    },
  };
}
