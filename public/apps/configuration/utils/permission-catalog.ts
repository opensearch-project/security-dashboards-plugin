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

import { useEffect, useState } from 'react';
import { HttpStart } from 'opensearch-dashboards/public';
import {
  API_ENDPOINT_PERMISSION_CATALOG,
  CLUSTER_PERMISSIONS,
  CONFIGURED_CLUSTER_PERMISSIONS,
  CONFIGURED_INDEX_PERMISSIONS,
  INDEX_PERMISSIONS,
} from '../constants';
import { createRequestContextWithDataSourceId } from './request-utils';

export interface PermissionCatalog {
  cluster_permissions: string[];
  index_permissions: string[];
}

function isSupplemental(permission: string) {
  return (
    permission.includes('*') ||
    permission.startsWith('restapi:') ||
    permission.startsWith('system:')
  );
}

function withConfiguredPermissions(catalog: PermissionCatalog): PermissionCatalog {
  return {
    cluster_permissions: [
      ...new Set([...catalog.cluster_permissions, ...CONFIGURED_CLUSTER_PERMISSIONS]),
    ],
    index_permissions: [
      ...new Set([...catalog.index_permissions, ...CONFIGURED_INDEX_PERMISSIONS]),
    ],
  };
}

function getFallbackCatalog(): PermissionCatalog {
  return withConfiguredPermissions({
    cluster_permissions: CLUSTER_PERMISSIONS,
    index_permissions: INDEX_PERMISSIONS,
  });
}

function isPermissionList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((permission) => typeof permission === 'string');
}

export async function fetchPermissionCatalog(
  http: HttpStart,
  dataSourceId: string
): Promise<PermissionCatalog> {
  try {
    const response = await createRequestContextWithDataSourceId(dataSourceId).httpGet<{
      data: PermissionCatalog;
    }>({ http, url: API_ENDPOINT_PERMISSION_CATALOG });
    const catalog = response?.data;
    if (
      isPermissionList(catalog?.cluster_permissions) &&
      isPermissionList(catalog?.index_permissions)
    ) {
      return withConfiguredPermissions({
        cluster_permissions: [
          ...catalog.cluster_permissions,
          ...CLUSTER_PERMISSIONS.filter(isSupplemental),
        ],
        index_permissions: [
          ...catalog.index_permissions,
          ...INDEX_PERMISSIONS.filter(isSupplemental),
        ],
      });
    }
  } catch {
    // Older clusters and users without roles API access can still use the editors.
  }
  return getFallbackCatalog();
}

export function usePermissionCatalog(http: HttpStart, dataSourceId: string): PermissionCatalog {
  const [result, setResult] = useState<{ dataSourceId: string; catalog: PermissionCatalog }>();

  useEffect(() => {
    let active = true;
    fetchPermissionCatalog(http, dataSourceId).then((catalog) => {
      if (active) {
        setResult({ dataSourceId, catalog });
      }
    });
    return () => {
      active = false;
    };
  }, [http, dataSourceId]);

  return result?.dataSourceId === dataSourceId ? result.catalog : getFallbackCatalog();
}
