<!-- Built by Hari - MIT License -->
# Vendored Nearby sources

SwiftPM cannot depend on a sub-folder of a repository (the package manifest must be at the repo root), so the Nearby
share code (LocalSend v2 protocol, mutual-TLS, multicast discovery, quarantine marking) is copied here unchanged.

- Source repo: https://github.com/builtby-hariAI/HariAI
- Branch: feat/apple-nearby-face
- Commit: d31cc77cc1050c469d8bc72992372ad3c3b959a2
- Path: apple/Packages/HariAICore/Sources/HariAICore/Nearby/*, plus Util/JSONValue.swift and Sync/Tailscale.swift
- Local changes: Tailscale.swift throws `TailscaleError.notRunning` (was `SyncError`) and carries its own small `HostProcess`.

To update, re-copy those files from a newer HariAI commit and update the commit above. Do not edit the Nearby files here.
