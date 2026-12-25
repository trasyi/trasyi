# Security policy

[English](SECURITY.md) | [日本語](SECURITY.ja.md)

Trasyi handles one person's live location. Security reports are taken
seriously even though this is a personal/family tool.

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub Private
Vulnerability Reporting (Security tab → "Report a vulnerability") on
this repository. Do not open a public issue for a security problem,
and do not include real location traces, tokens, passwords, or hub
URLs in a report.

If Private Vulnerability Reporting is not yet enabled on the
repository, please open an issue that says only "security report —
please enable private reporting" without any details, and wait for a
private channel.

## Scope

In scope: the hub (`packages/hub`), web app (`apps/web`), Android
client (`apps/android`), and shared contracts (`packages/contracts`).
Especially: authentication/session handling, share-link boundaries
(raw coordinates must never appear in share payloads), retention
deletion, rate limiting, and cleartext/transport defaults.

Out of scope: third-party data sources (Yahoo, JR East, ODPT, ATLAS),
the operator's own deployment choices (e.g. exposing the hub to the
public internet against the documented guidance), and denial of
service against a personal single-node deployment.

## Supported versions

Only the latest commit on `main` is supported. There are no release
branches.
