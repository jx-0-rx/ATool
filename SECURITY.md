# Security Policy

## Supported versions

Security fixes are applied to the latest `main` branch.

## Reporting a vulnerability

Please do not open a public issue for security-sensitive reports. Use GitHub's private vulnerability reporting on this repository (Security tab → Report a vulnerability), or contact the maintainer through GitHub (`@jx-0-rx`).

Include:

- a description of the issue and its impact;
- steps to reproduce;
- affected files or versions;
- any suggested fix or mitigation.

## Scope notes

- ATool does not store OAuth tokens in project files. It reads the existing `agy` credential from the OS keychain at runtime.
- Do not paste credentials, session keys, OAuth tokens, or full `opencode.json` files containing secrets into issues or discussions.
- Reports about the security of `agy`, Antigravity, or OpenCode itself should be sent to their respective maintainers.
