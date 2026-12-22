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

import * as osdTestServer from '../../../../src/core/test_helpers/osd_server';
import { Root } from '../../../../src/core/server/root';
import { resolve } from 'path';
import { describe, expect, it, beforeAll, afterAll } from '@jest/globals';
import {
  OPENSEARCH_DASHBOARDS_SERVER_USER,
  OPENSEARCH_DASHBOARDS_SERVER_PASSWORD,
  ADMIN_USER,
  ADMIN_PASSWORD,
  ADMIN_CREDENTIALS,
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
          requestHeadersAllowlist: ['authorization', 'securitytenant'],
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

  it.each<[string, string | undefined, number, number]>([
    ['base_dashboards_user', 'kibana_all_write', 200, 200],
    ['base_dashboards_user_read_only', 'kibana_all_read', 200, 403],
    ['base_dashboards_user', undefined, 404, 404],
    ['base_dashboards_user_read_only', undefined, 404, 404],
  ])(
    '%s with tenant permission %s: saved-object read %s, write %s',
    async (baseRole, tenantPermission, readStatus, writeStatus) => {
      const name = `base_role_${Date.now()}`;
      // A tenant named after the user collides with their private tenant's backing index.
      const tenantName = `${name}_tenant`;
      const password = 'testUserPassword123!';
      const roles = tenantPermission ? [baseRole, name] : [baseRole];
      const credentials = `Basic ${Buffer.from(`${name}:${password}`).toString('base64')}`;
      // Use a core saved-object type so this test does not depend on the data plugin.
      const objectPath = `/api/saved_objects/config/${name}`;

      try {
        const tenant = await createOrUpdateEntityAsAdmin(root, 'tenants', tenantName, {
          description: 'Base Dashboards role integration test',
        });
        expect(tenant.status).toEqual(200);
        if (tenantPermission) {
          const role = await createOrUpdateEntityAsAdmin(root, 'roles', name, {
            cluster_permissions: [],
            index_permissions: [],
            tenant_permissions: [
              { tenant_patterns: [tenantName], allowed_actions: [tenantPermission] },
            ],
          });
          expect(role.status).toEqual(200);
        }
        const user = await createOrUpdateEntityAsAdmin(root, 'internalusers', name, {
          password,
        });
        expect(user.status).toEqual(200);
        for (const role of roles) {
          const mapping = await createOrUpdateEntityAsAdmin(root, 'rolesmapping', role, {
            users: [name],
          });
          expect(mapping.status).toEqual(200);
        }
        const authInfo = await osdTestServer.request
          .get(root, '/api/v1/auth/authinfo')
          .set(AUTHORIZATION_HEADER_NAME, credentials);
        expect(authInfo.status).toEqual(200);
        expect(authInfo.body.roles.sort()).toEqual([...roles].sort());
        const selectedTenant = await osdTestServer.request
          .get(root, '/api/v1/auth/authinfo')
          .set(AUTHORIZATION_HEADER_NAME, credentials)
          .set('securitytenant', tenantName);
        expect(selectedTenant.status).toEqual(200);
        // An inaccessible requested tenant falls back to Private, where the seeded object does not exist.
        expect(selectedTenant.body.user_requested_tenant).toEqual(
          tenantPermission ? tenantName : '__user__'
        );
        expect(selectedTenant.body.tenants[tenantName]).toEqual(
          tenantPermission ? tenantPermission === 'kibana_all_write' : undefined
        );

        const seed = await osdTestServer.request
          .post(root, objectPath)
          .set(AUTHORIZATION_HEADER_NAME, ADMIN_CREDENTIALS)
          .set('securitytenant', tenantName)
          .send({ attributes: { defaultIndex: 'base-role-original' } });
        expect(seed.status).toEqual(200);

        const read = await osdTestServer.request
          .get(root, objectPath)
          .set(AUTHORIZATION_HEADER_NAME, credentials)
          .set('securitytenant', tenantName);
        expect(read.status).toEqual(readStatus);
        if (readStatus === 200) {
          expect(read.body.attributes.defaultIndex).toEqual('base-role-original');
        }
        const write = await osdTestServer.request
          .put(root, objectPath)
          .set(AUTHORIZATION_HEADER_NAME, credentials)
          .set('securitytenant', tenantName)
          .send({ attributes: { defaultIndex: 'base-role-updated' } });
        expect(write.status).toEqual(writeStatus);

        const stored = await osdTestServer.request
          .get(root, objectPath)
          .set(AUTHORIZATION_HEADER_NAME, ADMIN_CREDENTIALS)
          .set('securitytenant', tenantName);
        expect(stored.status).toEqual(200);
        expect(stored.body.attributes.defaultIndex).toEqual(
          writeStatus === 200 ? 'base-role-updated' : 'base-role-original'
        );
      } finally {
        for (const role of roles) {
          await osdTestServer.request
            .delete(root, `/api/v1/configuration/rolesmapping/${role}`)
            .set(AUTHORIZATION_HEADER_NAME, ADMIN_CREDENTIALS);
        }
        await osdTestServer.request
          .delete(root, objectPath)
          .set(AUTHORIZATION_HEADER_NAME, ADMIN_CREDENTIALS)
          .set('securitytenant', tenantName);
        for (const entity of ['internalusers', 'roles', 'tenants']) {
          await osdTestServer.request
            .delete(
              root,
              `/api/v1/configuration/${entity}/${entity === 'tenants' ? tenantName : name}`
            )
            .set(AUTHORIZATION_HEADER_NAME, ADMIN_CREDENTIALS);
        }
      }
    }
  );
});
