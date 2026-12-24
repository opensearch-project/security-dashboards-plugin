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

import React from 'react';
import { ClusterPermissionPanel } from '../cluster-permission-panel';
import { RoleEdit } from '../role-edit';
import { fetchActionGroups } from '../../../utils/action-groups-utils';

import { render, waitFor } from '@testing-library/react';

import { act } from 'react-dom/test-utils';
import { IndexPermissionPanel } from '../index-permission-panel';
import {
  API_ENDPOINT_PERMISSION_CATALOG,
  CLUSTER_PERMISSIONS,
  INDEX_PERMISSIONS,
} from '../../../constants';

jest.mock('../../../utils/role-detail-utils', () => ({
  getRoleDetail: jest.fn().mockReturnValue({
    cluster_permissions: [],
    index_permissions: [],
    tenant_permissions: [],
    reserved: false,
  }),
  updateRole: jest.fn(),
}));

jest.mock('../../../utils/action-groups-utils');

jest.mock('../cluster-permission-panel', () => ({
  ClusterPermissionPanel: jest.fn(() => null) as jest.Mock,
}));

jest.mock('../index-permission-panel', () => ({
  IndexPermissionPanel: jest.fn(() => null) as jest.Mock,
}));

jest.mock('react', () => ({
  ...jest.requireActual('react'),
  useContext: jest.fn().mockReturnValue({ dataSource: { id: 'test' }, setDataSource: jest.fn() }), // Mock the useContext hook to return dummy datasource and setdatasource function
}));

describe('Role edit filtering', () => {
  const sampleSourceRole = 'role';
  const mockCoreStart = {
    http: 1,
    uiSettings: {
      get: jest.fn().mockReturnValue(false),
    },
    chrome: {
      navGroup: {
        getNavGroupEnabled: jest.fn().mockReturnValue(false),
      },
      setBreadcrumbs: jest.fn(),
    },
  };

  (fetchActionGroups as jest.Mock).mockResolvedValue({
    data_access: {
      reserved: true,
      hidden: false,
      allowed_actions: ['indices:data/*', 'crud'],
      type: 'index',
      description: 'Allow all read/write operations on data',
      static: true,
    },
    cluster_manage_pipelines: {
      reserved: true,
      hidden: false,
      allowed_actions: ['cluster:admin/ingest/pipeline/*'],
      type: 'cluster',
      description: 'Manage pipelines',
      static: true,
    },
    custom: {
      reserved: false,
      hidden: false,
      allowed_actions: ['cluster:admin/ingest/pipeline/*'],
      type: undefined,
      description: 'Custom group',
      static: true,
    },
    unlimited: {
      reserved: false,
      hidden: false,
      allowed_actions: ['*'],
      type: 'all',
      description: 'Unlimited group',
      static: true,
    },
  });

  it('uses discovered permissions in the category returned by the selected data source', async () => {
    const permission = 'indices:data/read/custom_plugin/composite';
    const get = jest.fn(async (url: string) =>
      url === API_ENDPOINT_PERMISSION_CATALOG
        ? { data: { cluster_permissions: [permission], index_permissions: [] } }
        : { data: {} }
    );

    render(
      <RoleEdit
        action="create"
        sourceRoleName=""
        buildBreadcrumbs={jest.fn()}
        coreStart={{ ...mockCoreStart, http: { get } } as any}
        depsStart={{ navigation: { ui: {} } } as any}
        params={{} as any}
        config={{} as any}
      />
    );

    await waitFor(() => {
      const clusterOptions = (ClusterPermissionPanel as jest.Mock).mock.lastCall[0].optionUniverse;
      const indexOptions = (IndexPermissionPanel as jest.Mock).mock.lastCall[0].optionUniverse;
      expect(
        clusterOptions.find(({ label }) => label === 'Cluster permissions').options
      ).toContainEqual({ label: permission });
      expect(
        indexOptions.find(({ label }) => label === 'Index permissions').options
      ).not.toContainEqual({ label: permission });
      expect(
        clusterOptions.find(({ label }) => label === 'Cluster permission groups').options
      ).toContainEqual({ label: 'cluster_manage_pipelines' });
    });
  });

  it('basic cluster permission panel rendering', async () => {
    const action = 'create';
    const buildBreadcrumbs = jest.fn();

    render(
      <RoleEdit
        action={action}
        sourceRoleName={sampleSourceRole}
        buildBreadcrumbs={buildBreadcrumbs}
        coreStart={mockCoreStart as any}
        depsStart={{ navigation: { ui: {} } } as any}
        params={{} as any}
        config={{} as any}
      />
    );

    await act(async () => {
      await waitFor(() => {
        expect(ClusterPermissionPanel).toHaveBeenCalled();
      });
    });

    const lastCallArgs =
      ClusterPermissionPanel.mock.calls[ClusterPermissionPanel.mock.calls.length - 1];
    const [props] = lastCallArgs;

    // Cluster Permission Panel props is filtered to action groups with type cluster, and only the cluster permission constants
    expect(props.optionUniverse).toEqual([
      {
        label: 'Cluster permission groups',
        options: [
          {
            label: 'cluster_manage_pipelines',
          },
        ],
      },
      {
        label: 'Other permission groups',
        options: [
          {
            label: 'custom',
          },
          {
            label: 'unlimited',
          },
        ],
      },
      {
        label: 'Cluster permissions',
        options: CLUSTER_PERMISSIONS.map((x) => {
          return { label: x };
        }),
      },
    ]);
  });

  it('basic index permission panel rendering', async () => {
    const action = 'create';
    const buildBreadcrumbs = jest.fn();

    render(
      <RoleEdit
        action={action}
        sourceRoleName={sampleSourceRole}
        buildBreadcrumbs={buildBreadcrumbs}
        coreStart={mockCoreStart as any}
        depsStart={{ navigation: { ui: {} } } as any}
        params={{} as any}
        config={{} as any}
      />
    );

    await act(async () => {
      await waitFor(() => {
        expect(IndexPermissionPanel).toHaveBeenCalled();
      });
    });

    const lastCallArgs =
      IndexPermissionPanel.mock.calls[IndexPermissionPanel.mock.calls.length - 1];
    const [props] = lastCallArgs;

    // Index Permission Panel props is filtered to action groups with type index, and only the index permission constants
    expect(props.optionUniverse).toEqual([
      {
        label: 'Index permission groups',
        options: [
          {
            label: 'data_access',
          },
        ],
      },
      {
        label: 'Other permission groups',
        options: [
          {
            label: 'custom',
          },
          {
            label: 'unlimited',
          },
        ],
      },
      {
        label: 'Index permissions',
        options: INDEX_PERMISSIONS.map((x) => {
          return { label: x };
        }),
      },
    ]);
  });
});
