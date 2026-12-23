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

import { first } from 'rxjs/operators';
import { Observable } from 'rxjs';
import {
  PluginInitializerContext,
  CoreSetup,
  CoreStart,
  Plugin,
  Logger,
  ILegacyClusterClient,
  SessionStorageFactory,
  SharedGlobalConfig,
} from '../../../src/core/server';

import { SecurityPluginSetup, SecurityPluginStart } from './types';
import { defineRoutes } from './routes';
import { SecurityPluginConfigType } from '.';
import { registerTenantCookie, withTenantCookie } from './session/tenant_cookie';
import opensearchSecurityConfigurationPlugin from './backend/opensearch_security_configuration_plugin';
import opensearchSecurityPlugin from './backend/opensearch_security_plugin';
import { SecuritySessionCookie, getSecurityCookieOptions } from './session/security_cookie';
import { SecurityClient } from './backend/opensearch_security_client';
import {
  SavedObjectsSerializer,
  ISavedObjectTypeRegistry,
} from '../../../src/core/server/saved_objects';
import { setupIndexTemplate, migrateTenantIndices } from './multitenancy/tenant_index';
import { IAuthenticationType } from './auth/types/authentication_type';
import { getAuthenticationHandler } from './auth/auth_handler_factory';
import { isNoAuthMode } from '../common';
import { setupMultitenantRoutes } from './multitenancy/routes';
import { defineAuthTypeRoutes } from './routes/auth_type_routes';
import { createMigrationOpenSearchClient } from '../../../src/core/server/saved_objects/migrations/core';
import { SecuritySavedObjectsClientWrapper } from './saved_objects/saved_objects_wrapper';
import { addTenantParameterToResolvedShortLink } from './multitenancy/tenant_resolver';
import { ReadonlyService } from './readonly/readonly_service';
import { DataSourcePluginSetup } from '../../../src/plugins/data_source/server/types';
import { defineResourceAccessManagementRoutes } from './routes/resource_access_management_routes';
import { defineApiTokenRoutes } from './routes/api-token-routes';
import { registerLoginPageRoute } from './auth/login/login_page';

export interface SecurityPluginRequestContext {
  logger: Logger;
  esClient: ILegacyClusterClient;
}

export interface SecurityPluginSetupDependencies {
  dataSource: DataSourcePluginSetup;
}

declare module 'opensearch-dashboards/server' {
  interface RequestHandlerContext {
    security_plugin: SecurityPluginRequestContext;
  }
}

export interface SecurityPluginRequestContext {
  logger: Logger;
}

declare module 'opensearch-dashboards/server' {
  interface RequestHandlerContext {
    security_plugin: SecurityPluginRequestContext;
  }
}

export class SecurityPlugin implements Plugin<SecurityPluginSetup, SecurityPluginStart> {
  private readonly logger: Logger;
  // FIXME: keep an reference of admin client so that it can be used in start(), better to figureout a
  //        decent way to get adminClient in start. (maybe using getStartServices() from setup?)

  // @ts-ignore: property not initialzied in constructor
  private securityClient: SecurityClient;

  private savedObjectClientWrapper: SecuritySavedObjectsClientWrapper;

  constructor(private readonly initializerContext: PluginInitializerContext) {
    this.logger = initializerContext.logger.get();
    this.savedObjectClientWrapper = new SecuritySavedObjectsClientWrapper();
  }

  public async setup(core: CoreSetup, { dataSource }: SecurityPluginSetupDependencies) {
    this.logger.debug('opendistro_security: Setup');
    const dataSourceEnabled = !!dataSource;

    const config$ = this.initializerContext.config.create<SecurityPluginConfigType>();
    const config: SecurityPluginConfigType = await config$.pipe(first()).toPromise();

    const router = core.http.createRouter();

    const esClient: ILegacyClusterClient = core.opensearch.legacy.createClient(
      'opendistro_security',
      {
        plugins: [opensearchSecurityConfigurationPlugin, opensearchSecurityPlugin],
      }
    );
    if (dataSourceEnabled) {
      dataSource.registerCustomApiSchema(opensearchSecurityConfigurationPlugin);
      dataSource.registerCustomApiSchema(opensearchSecurityPlugin);
    }

    this.securityClient = new SecurityClient(esClient);

    // Expose resource-sharing availability as a core capability so ANY plugin
    // can gate UI (e.g. a "Share" table column) via
    // `core.application.capabilities.resourceSharing?.enabled` and
    // `...resourceSharing?.availableTypes` without taking a dependency on the
    // security plugin. `availableTypes` is a comma-joined list of registered
    // resource types (capabilities values must be primitives with stable types
    // for the switcher merge to retain them).
    core.capabilities.registerProvider(() => ({
      resourceSharing: { enabled: false, availableTypes: '' },
    }));
    core.capabilities.registerSwitcher(async (request) => {
      try {
        const dashboardsInfo = await this.securityClient.dashboardsinfo(request);
        if (!dashboardsInfo?.resource_sharing_enabled) {
          return { resourceSharing: { enabled: false, availableTypes: '' } };
        }
        let availableTypes = '';
        try {
          const typesRes = await this.securityClient.listResourceTypes(request);
          const types: Array<{ type: string }> = typesRes?.types ?? [];
          availableTypes = types.map((t) => t.type).join(',');
        } catch (e) {
          // Feature reported enabled but types could not be listed; expose
          // enabled with no types rather than failing capability resolution.
        }
        return { resourceSharing: { enabled: true, availableTypes } };
      } catch (e) {
        return { resourceSharing: { enabled: false, availableTypes: '' } };
      }
    });

    const securitySessionStorageFactory: SessionStorageFactory<SecuritySessionCookie> =
      withTenantCookie(
        await core.http.createCookieSessionStorageFactory<SecuritySessionCookie>(
          getSecurityCookieOptions(config)
        ),
        config
      );
    registerTenantCookie(securitySessionStorageFactory, config, core.http.basePath.serverBasePath);

    registerLoginPageRoute(core, config, securitySessionStorageFactory);

    // put logger into route handler context, so that we don't need to pass througth parameters
    core.http.registerRouteHandlerContext('security_plugin', (context, request) => {
      return {
        logger: this.logger,
        esClient,
      };
    });

    // setup auth
    // No-auth mode (auth.type: 'none'): the backend cluster has no auth (SSL-only or
    // disabled security), so there is nothing to authenticate against. Skip registering
    // the auth handler entirely — the plugin's pages load without a login page.
    let auth: IAuthenticationType | undefined;
    if (isNoAuthMode(config.auth.type)) {
      this.logger.warn(
        'Security Dashboards plugin is running in no-auth mode (auth.type: "none"). All pages are ' +
          'accessible without login. Use ONLY with clusters that have no authentication ' +
          '(SSL-only or disabled security modes) on trusted networks.'
      );
    } else {
      auth = await getAuthenticationHandler(
        config.auth.type,
        router,
        config,
        core,
        esClient,
        securitySessionStorageFactory,
        this.logger
      );
      core.http.registerAuth(auth.authHandler);
    }

    /* Here we check if multitenancy is enabled to ensure if it is, we insert the tenant info (security_tenant) into the resolved, short URL so the page can correctly load with the right tenant information [Fix for issue 1203](https://github.com/opensearch-project/security-dashboards-plugin/issues/1203 */
    if (config.multitenancy?.enabled) {
      core.http.registerOnPreResponse((request, preResponse, toolkit) => {
        addTenantParameterToResolvedShortLink(request);
        return toolkit.next();
      });
    }

    // Register server side APIs
    defineRoutes(router, dataSourceEnabled);
    defineAuthTypeRoutes(router, config);
    defineResourceAccessManagementRoutes(router, dataSourceEnabled);
    if (config.api_keys?.enabled) {
      defineApiTokenRoutes(router);
    }

    // set up multi-tenant routes
    if (config.multitenancy?.enabled) {
      setupMultitenantRoutes(router, securitySessionStorageFactory, this.securityClient, config);
    }

    if (config.multitenancy.enabled && config.multitenancy.enable_aggregation_view) {
      core.savedObjects.addClientWrapper(
        2,
        'security-saved-object-client-wrapper',
        this.savedObjectClientWrapper.wrapperFactory
      );
    }

    // Readonly mode restricts users with readonly roles/tenants; in no-auth mode there
    // are no users to restrict, so keep core's default readonly service.
    if (auth) {
      const service = new ReadonlyService(
        this.logger,
        this.securityClient,
        auth,
        securitySessionStorageFactory,
        config
      );

      core.security.registerReadonlyService(service);
    }

    return {
      config$,
      securityConfigClient: esClient,
    };
  }

  // TODO: add more logs
  public async start(core: CoreStart) {
    this.logger.debug('opendistro_security: Started');

    const config$ = this.initializerContext.config.create<SecurityPluginConfigType>();
    const config = await config$.pipe(first()).toPromise();

    this.savedObjectClientWrapper.httpStart = core.http;
    this.savedObjectClientWrapper.config = config;

    if (config.multitenancy?.enabled) {
      const globalConfig$: Observable<SharedGlobalConfig> =
        this.initializerContext.config.legacy.globalConfig$;
      const globalConfig: SharedGlobalConfig = await globalConfig$.pipe(first()).toPromise();
      const opensearchDashboardsIndex = globalConfig.opensearchDashboards.index;
      const typeRegistry: ISavedObjectTypeRegistry = core.savedObjects.getTypeRegistry();
      const esClient = core.opensearch.client.asInternalUser;
      const migrationClient = createMigrationOpenSearchClient(esClient, this.logger);

      setupIndexTemplate(esClient, opensearchDashboardsIndex, typeRegistry, this.logger);

      const serializer: SavedObjectsSerializer = core.savedObjects.createSerializer();
      const opensearchDashboardsVersion = this.initializerContext.env.packageInfo.version;
      migrateTenantIndices(
        opensearchDashboardsVersion,
        migrationClient,
        this.securityClient,
        typeRegistry,
        serializer,
        this.logger
      );
    }

    return {
      http: core.http,
      es: core.opensearch.legacy,
    };
  }

  public stop() {}
}
