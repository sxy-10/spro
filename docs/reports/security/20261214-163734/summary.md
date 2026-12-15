# Security scan summary

- Generated: 2026-12-14 16:37:42 +08:00
- Target: http://127.0.0.1:8080/
- Output: E:\colledge\three\软件工程\spro\spro\docs\reports\security\20261214-163734

## Status

- BLOCKED deps/maven : Caller specified -SkipMaven; OWASP Dependency-Check was not run
- BLOCKED SAST : semgrep is not installed and Docker engine is unavailable
- BLOCKED DAST : zap.sh is not installed and Docker engine is unavailable; target=http://127.0.0.1:8080/ (real scan also needs a login session)
- BLOCKED SECRETS : gitleaks is not installed and Docker engine is unavailable

> BLOCKED means a tool or runtime was missing. It does NOT mean "no vulnerability".
