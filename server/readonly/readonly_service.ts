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

import { URL } from 'url';
import {
  Logger,
  OpenSearchDashboardsRequest,
  SessionStorageFactory,
} from '../../../../src/core/server';
import {
  globalTenantName,
  isPrivateTenant,
  LOGIN_PAGE_URI,
  CUSTOM_ERROR_PAGE_URI,
} from '../../common';
import { SecurityClient } from '../backend/opensearch_security_client';
import { IAuthenticationType, OpenSearchAuthInfo } from '../auth/types/authentication_type';
import { SecuritySessionCookie } from '../session/security_cookie';
import { getStoredTenant } from '../session/tenant_cookie';
import { SecurityPluginConfigType } from '../index';
import { ReadonlyService as BaseReadonlyService } from '../../../../src/core/server/security/readonly_service';

export class ReadonlyService extends BaseReadonlyService {
  protected static readonly ROUTES_TO_IGNORE: string[] = [LOGIN_PAGE_URI, CUSTOM_ERROR_PAGE_URI];

  private readonly logger: Logger;
  private readonly securityClient: SecurityClient;
  private readonly auth: IAuthenticationType;
  private readonly securitySessionStorageFactory: SessionStorageFactory<SecuritySessionCookie>;
  private readonly config: SecurityPluginConfigType;

  constructor(
    logger: Logger,
    securityClient: SecurityClient,
    auth: IAuthenticationType,
    securitySessionStorageFactory: SessionStorageFactory<SecuritySessionCookie>,
    config: SecurityPluginConfigType
  ) {
    super();
    this.logger = logger;
    this.securityClient = securityClient;
    this.auth = auth;
    this.securitySessionStorageFactory = securitySessionStorageFactory;
    this.config = config;
  }

  isAnonymousPage(request: OpenSearchDashboardsRequest) {
    if (typeof request.route.options.authRequired === 'boolean') {
      return !request.route.options.authRequired;
    }

    if (!request.headers || !request.headers.referer) {
      return false;
    }

    const url = new URL(request.headers.referer as string);
    return ReadonlyService.ROUTES_TO_IGNORE.some((path) => url.pathname?.includes(path));
  }

  isReadOnlyTenant(authInfo: OpenSearchAuthInfo): boolean {
    const currentTenant = authInfo.user_requested_tenant || globalTenantName;

    // private tenants are isolated to individual users that always have read/write permissions
    if (isPrivateTenant(currentTenant)) {
      return false;
    }

    const readWriteAccess = authInfo.tenants[currentTenant];
    return !readWriteAccess;
  }

  async isReadonly(request: OpenSearchDashboardsRequest): Promise<boolean> {
    if (!this.config?.multitenancy.enabled) {
      return false;
    }

    // omit for anonymous pages to avoid authentication errors
    if (this.isAnonymousPage(request)) {
      return false;
    }

    try {
      const cookie = await this.securitySessionStorageFactory.asScoped(request).get();
      // Send only auth headers, built as the auth handler does. The raw request headers carry
      // the browser's Host, which breaks the TLS hostname check toward OpenSearch.
      let headers;
      if (this.auth.requestIncludesAuthInfo(request)) {
        headers = await this.auth.getAdditionalAuthHeader(request);
      } else if (cookie) {
        headers = {
          ...this.auth.buildAuthHeaderFromCookie(cookie, request),
          ...(await this.auth.getAdditionalAuthHeader(request)),
        };
      } else {
        // a call without credentials fails and counts toward the backend's failed login limit
        return false;
      }

      const dashboardsInfo = await this.securityClient.dashboardsinfo(request, headers);

      if (!dashboardsInfo.multitenancy_enabled) {
        return false;
      }

      const authInfo = await this.securityClient.authinfo(request, headers);

      if (!authInfo.user_requested_tenant && cookie) {
        authInfo.user_requested_tenant = getStoredTenant(request, this.config, cookie) ?? '';
      }

      return authInfo && this.isReadOnlyTenant(authInfo);
    } catch (error: any) {
      this.logger.error(`Failed to resolve if it's a readonly tenant: ${error.stack}`);
      return false;
    }
  }
}
