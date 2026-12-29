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

import { SecurityPluginConfigType } from '..';
import {
  clearTenantCookie,
  getStoredTenant,
  getTenantCookieName,
  getTenantFromCookie,
  registerTenantCookie,
  setTenantCookie,
  withTenantCookie,
} from './tenant_cookie';

const config = {
  cookie: {
    name: 'security_authentication',
    password: 'a'.repeat(32),
    secure: true,
    isSameSite: 'Strict',
    domain: undefined,
  },
} as unknown as SecurityPluginConfigType;

const NAME = 'security_authentication_tenant';

const rawRequest = (state: object = {}, states?: object) => {
  const h = { state: jest.fn(), unstate: jest.fn() };
  return { request: { state, _states: states, cookieAuth: { h } } as any, h };
};

describe('tenant cookie', () => {
  it('derives its name from the session cookie name', () => {
    expect(getTenantCookieName(config)).toEqual(NAME);
  });

  it('registers an iron cookie with the session cookie settings', () => {
    const add = jest.fn();
    const factory = { asScoped: () => ({ server: { states: { add } } }) } as any;
    registerTenantCookie(factory, config, '/osd');
    expect(add).toHaveBeenCalledWith(
      NAME,
      expect.objectContaining({
        encoding: 'iron',
        password: config.cookie.password,
        isSecure: true,
        isSameSite: 'Strict',
        isHttpOnly: true,
        path: '/osd',
      })
    );
  });

  it('reads the tenant the request was sent with', () => {
    const { request } = rawRequest({ [NAME]: { tenant: '__user__' } });
    expect(getTenantFromCookie(request, config)).toEqual('__user__');
  });

  it('prefers a tenant set earlier in the same request', () => {
    const { request } = rawRequest(
      { [NAME]: { tenant: '__user__' } },
      { [NAME]: { value: { tenant: 'team' } } }
    );
    expect(getTenantFromCookie(request, config)).toEqual('team');
  });

  it('keeps the global tenant, which is an empty string', () => {
    const { request } = rawRequest({ [NAME]: { tenant: '' } });
    expect(getTenantFromCookie(request, config)).toEqual('');
  });

  it('returns undefined for a missing or malformed cookie', () => {
    expect(getTenantFromCookie(rawRequest().request, config)).toBeUndefined();
    expect(getTenantFromCookie(rawRequest({ [NAME]: 'x' }).request, config)).toBeUndefined();
    expect(
      getTenantFromCookie(rawRequest({ [NAME]: { tenant: 1 } }).request, config)
    ).toBeUndefined();
  });

  it('falls back to the tenant in a session cookie that predates the tenant cookie', () => {
    const { request } = rawRequest();
    expect(getStoredTenant(request, config, { tenant: 'old' })).toEqual('old');
    const withCookie = rawRequest({ [NAME]: { tenant: 'new' } }).request;
    expect(getStoredTenant(withCookie, config, { tenant: 'old' })).toEqual('new');
  });

  it('sets the tenant cookie on the response', () => {
    const { request, h } = rawRequest();
    setTenantCookie(request, config, '__user__');
    expect(h.state).toHaveBeenCalledWith(NAME, { tenant: '__user__' });
  });

  it('clears the tenant cookie only when the request has one', () => {
    const without = rawRequest();
    clearTenantCookie(without.request, config);
    expect(without.h.unstate).not.toHaveBeenCalled();

    const withCookie = rawRequest({ [NAME]: { tenant: '' } });
    clearTenantCookie(withCookie.request, config);
    expect(withCookie.h.unstate).toHaveBeenCalledWith(NAME);
  });

  it('clears the tenant cookie when the session is cleared', () => {
    const { request, h } = rawRequest({ [NAME]: { tenant: '' } });
    const clear = jest.fn();
    const factory = withTenantCookie({ asScoped: () => ({ clear }) } as any, config);
    factory.asScoped(request).clear();
    expect(clear).toHaveBeenCalled();
    expect(h.unstate).toHaveBeenCalledWith(NAME);
  });
});
