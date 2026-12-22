/*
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

import * as osdTestServer from '../../../../src/core/test_helpers/osd_server';
import { Root } from '../../../../src/core/server/root';
import { resolve } from 'path';
import { describe, expect, it, beforeAll, afterAll } from '@jest/globals';
import {
  OPENSEARCH_DASHBOARDS_SERVER_USER,
  OPENSEARCH_DASHBOARDS_SERVER_PASSWORD,
  ADMIN_USER,
  ADMIN_PASSWORD,
  AUTHORIZATION_HEADER_NAME,
} from '../constant';
import { applySetCookies, getAuthCookie } from '../helper/cookie';
import { createOrUpdateEntityAsAdmin } from '../helper/entity_operation';

describe('start OpenSearch Dashboards server', () => {
  let root: Root;

  beforeAll(async () => {
    root = osdTestServer.createRootWithSettings(
      {
        plugins: {
          scanDirs: [resolve(__dirname, '../..')],
        },
        opensearch: {
          hosts: ['https://localhost:9200'],
          ignoreVersionMismatch: true,
          ssl: { verificationMode: 'none' },
          username: OPENSEARCH_DASHBOARDS_SERVER_USER,
          password: OPENSEARCH_DASHBOARDS_SERVER_PASSWORD,
        },
        opensearch_security: {
          multitenancy: { enabled: true, tenants: { preferred: ['Private', 'Global'] } },
        },
      },
      {
        // to make ignoreVersionMismatch setting work
        // can be removed when we have corresponding ES version
        dev: true,
      }
    );

    console.log('Starting OpenSearchDashboards server..');
    await root.setup();
    await root.start();
    console.log('Started OpenSearchDashboards server');
  });

  afterAll(async () => {
    // shutdown OpenSearchDashboards server
    await root.shutdown();
  });

  async function createTestUser(username: string = undefined, password: string = undefined) {
    const testUserName = username || `test_user_${Date.now()}`;
    const testUserPassword = password || 'testUserPassword123';

    await createOrUpdateEntityAsAdmin(root, 'internalusers', testUserName, {
      password: testUserPassword,
    });
    return { username: testUserName, password: testUserPassword };
  }

  async function getTenant(authCookie: string) {
    return await osdTestServer.request
      .get(root, '/api/v1/multitenancy/tenant')
      .unset(AUTHORIZATION_HEADER_NAME)
      .set('Cookie', authCookie);
  }

  it('has access to tenant', async () => {
    const { username, password } = await createTestUser();
    const authCookie = await getAuthCookie(root, username, password);
    const getTenantResponse = await getTenant(authCookie);
    expect(getTenantResponse.status).toEqual(200);
  });

  async function selectTenant(cookies: string, username: string, tenant: string) {
    return await osdTestServer.request
      .post(root, '/api/v1/multitenancy/tenant')
      .unset(AUTHORIZATION_HEADER_NAME)
      .set('Cookie', cookies)
      .send({ username, tenant });
  }

  it('change tenant', async () => {
    const { username, password } = await createTestUser();
    await createOrUpdateEntityAsAdmin(root, 'internalusers', username, {
      password,
    });

    let cookies = (await getAuthCookie(root, username, password)) as string;
    const usePrivateTenantResponse = await selectTenant(cookies, username, '__user__');
    expect(usePrivateTenantResponse.status).toEqual(200);
    expect(usePrivateTenantResponse.text).toEqual('__user__');

    cookies = applySetCookies(cookies, usePrivateTenantResponse);
    let getTenantResponse = await getTenant(cookies);
    expect(getTenantResponse.status).toEqual(200);
    expect(getTenantResponse.text).toEqual('__user__');

    cookies = applySetCookies(cookies, getTenantResponse);
    const useGlobalTenantResponse = await selectTenant(cookies, username, '');
    expect(useGlobalTenantResponse.status).toEqual(200);
    expect(useGlobalTenantResponse.text).toEqual('');

    cookies = applySetCookies(cookies, useGlobalTenantResponse);
    getTenantResponse = await getTenant(cookies);
    expect(getTenantResponse.status).toEqual(200);
    expect(getTenantResponse.text).toEqual('');
  });

  it('keeps the selected tenant when a request sent before the switch ends after it', async () => {
    const { username, password } = await createTestUser();
    let cookies = (await getAuthCookie(root, username, password)) as string;
    cookies = applySetCookies(cookies, await selectTenant(cookies, username, ''));
    // The cookies that a request still in progress during the switch was sent with.
    const cookiesBeforeSwitch = cookies;

    cookies = applySetCookies(cookies, await selectTenant(cookies, username, '__user__'));
    expect((await getTenant(cookies)).text).toEqual('__user__');

    const lateResponse = await osdTestServer.request
      .get(root, '/api/v1/auth/authinfo')
      .unset(AUTHORIZATION_HEADER_NAME)
      .set('Cookie', cookiesBeforeSwitch);
    expect(lateResponse.status).toEqual(200);
    cookies = applySetCookies(cookies, lateResponse);

    const getTenantResponse = await getTenant(cookies);
    expect(getTenantResponse.status).toEqual(200);
    expect(getTenantResponse.text).toEqual('__user__');
  });

  it('removes the tenant cookie on logout', async () => {
    const { username, password } = await createTestUser();
    let cookies = (await getAuthCookie(root, username, password)) as string;
    cookies = applySetCookies(cookies, await selectTenant(cookies, username, '__user__'));
    expect(cookies).toContain('security_authentication_tenant=');

    const logoutResponse = await osdTestServer.request
      .post(root, '/auth/logout')
      .unset(AUTHORIZATION_HEADER_NAME)
      .set('Cookie', cookies);
    expect(logoutResponse.status).toEqual(200);
    expect(applySetCookies(cookies, logoutResponse)).not.toContain(
      'security_authentication_tenant='
    );
  });

  it('replaces the tenant of an earlier session at login', async () => {
    const { username, password } = await createTestUser();
    let cookies = (await getAuthCookie(root, username, password)) as string;
    cookies = applySetCookies(cookies, await selectTenant(cookies, username, ''));

    const loginResponse = await osdTestServer.request
      .post(root, '/auth/login')
      .unset(AUTHORIZATION_HEADER_NAME)
      .set('Cookie', cookies)
      .send({ username, password });
    expect(loginResponse.status).toEqual(200);

    // The new session starts without the earlier tenant, so the first request resolves the
    // preferred tenant of this server, Private.
    cookies = applySetCookies(cookies, loginResponse);
    expect(cookies).not.toContain('security_authentication_tenant=');
    expect((await getTenant(cookies)).text).toEqual('__user__');
  });

  it('call multitenancy info API as admin', async () => {
    const authCookie = await getAuthCookie(root, ADMIN_USER, ADMIN_PASSWORD);
    const multitenancyInfoResponse = await osdTestServer.request
      .get(root, '/api/v1/multitenancy/info')
      .unset(AUTHORIZATION_HEADER_NAME)
      .set('Cookie', authCookie);
    expect(multitenancyInfoResponse.status).toEqual(200);
    expect(multitenancyInfoResponse.body.user_name).toEqual(ADMIN_USER);
  });

  it('call multitenancy info API as common user', async () => {
    const { username, password } = await createTestUser();

    const authCookie = await getAuthCookie(root, username, password);
    const multitenancyInfoResponse = await osdTestServer.request
      .get(root, '/api/v1/multitenancy/info')
      .unset(AUTHORIZATION_HEADER_NAME)
      .set('Cookie', authCookie);
    expect(multitenancyInfoResponse.status).toEqual(200);
    expect(multitenancyInfoResponse.body.user_name).toEqual(username);
  });
});
