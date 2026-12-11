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

import { act, renderHook, waitFor } from '@testing-library/react';
import { HttpStart } from 'opensearch-dashboards/public';
import { API_ENDPOINT_PERMISSION_CATALOG, CONFIGURED_CLUSTER_PERMISSIONS } from '../constants';
import { fetchPermissionCatalog, usePermissionCatalog } from './permission-catalog';

const catalogResponse = (clusterPermission: string, indexPermissions: string[] = []) => ({
  data: { cluster_permissions: [clusterPermission], index_permissions: indexPermissions },
});

describe('permission catalog', () => {
  const get = jest.fn();
  const http = { get } as unknown as HttpStart;

  it('uses the selected data source and the server categories, preserving supplemental suggestions', async () => {
    const configuredPermission = 'cluster:admin/example/configured';
    CONFIGURED_CLUSTER_PERMISSIONS.push(configuredPermission);
    try {
      get.mockResolvedValueOnce(
        catalogResponse('indices:data/read/msearch', ['indices:data/read/example'])
      );
      const catalog = await fetchPermissionCatalog(http, 'remote');

      expect(get).toHaveBeenCalledWith(API_ENDPOINT_PERMISSION_CATALOG, {
        query: { dataSourceId: 'remote' },
      });
      expect(catalog.cluster_permissions).toEqual(
        expect.arrayContaining([
          'indices:data/read/msearch',
          'restapi:admin/roles',
          configuredPermission,
        ])
      );
      expect(catalog.cluster_permissions).not.toContain('cluster:monitor/health');
      expect(catalog.index_permissions).toEqual(
        expect.arrayContaining([
          'indices:data/read/example',
          'indices:data/read/search*',
          'system:admin/system_index',
        ])
      );
      expect(catalog.index_permissions).not.toContain('indices:data/read/msearch');
    } finally {
      CONFIGURED_CLUSTER_PERMISSIONS.pop();
    }
  });

  it.each([400, 403, 404])('falls back when discovery returns HTTP %s', async (status) => {
    get.mockRejectedValueOnce({ response: { status } });
    const catalog = await fetchPermissionCatalog(http, 'remote');

    expect(catalog.cluster_permissions).toContain('cluster:monitor/health');
    expect(catalog.index_permissions).toContain('indices:data/read/search');
  });

  it('falls back when the response is not a permission catalog', async () => {
    get.mockResolvedValueOnce({ data: { cluster_permissions: ['cluster:admin/example'] } });
    const catalog = await fetchPermissionCatalog(http, 'remote');

    expect(catalog.cluster_permissions).toContain('cluster:monitor/health');
    expect(catalog.cluster_permissions).not.toContain('cluster:admin/example');
  });

  it('ignores a pending request when switching data sources', async () => {
    let resolveFirst!: (response: ReturnType<typeof catalogResponse>) => void;
    get.mockReturnValueOnce(new Promise((resolve) => (resolveFirst = resolve)));
    get.mockResolvedValueOnce(catalogResponse('cluster:admin/second'));

    const { result, rerender } = renderHook(({ id }) => usePermissionCatalog(http, id), {
      initialProps: { id: 'first' },
    });
    rerender({ id: 'second' });
    await waitFor(() => {
      expect(result.current.cluster_permissions).toContain('cluster:admin/second');
    });

    await act(async () => resolveFirst(catalogResponse('cluster:admin/first')));
    expect(result.current.cluster_permissions).toContain('cluster:admin/second');
  });
});
