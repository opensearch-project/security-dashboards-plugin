## Version 2.19.9 Release Notes

Compatible with OpenSearch and OpenSearch Dashboards version 2.19.9

### Bug Fixes

* Send only auth headers from the read-only tenant check to prevent TLS hostname failures and spurious failed-login counts ([#2587](https://github.com/opensearch-project/security-dashboards-plugin/pull/2587))

### Infrastructure

* Disable multi-tenancy in multi-data-source Cypress tests to fix credential lookup failures ([#2479](https://github.com/opensearch-project/security-dashboards-plugin/pull/2479))
* Backport `/osd` authentication and SAML IdP test fixes with Cypress 15 upgrade ([#2557](https://github.com/opensearch-project/security-dashboards-plugin/pull/2557))
* Fix OIDC CI on Java 25 by updating Keycloak fixture to 26.8.2 ([#2621](https://github.com/opensearch-project/security-dashboards-plugin/pull/2621))

### Maintenance

* Remediate CVEs by bumping basic-ftp, node-forge, pbkdf2, and qs to patched versions ([#2616](https://github.com/opensearch-project/security-dashboards-plugin/pull/2616))
* Bump cross-spawn to 7.1.0 to address CVE-2026-137199 ([#2620](https://github.com/opensearch-project/security-dashboards-plugin/pull/2620))
* Bump qs to 6.16.2 and node-forge to 1.4.4 to resolve multiple moderate and low severity advisories ([#2617](https://github.com/opensearch-project/security-dashboards-plugin/pull/2617))
