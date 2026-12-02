<!-- Built by Hari - MIT License -->
# pcm-mac-helper has moved

The sources now live in `mac/Packages/PCMSensors/` as a Swift package: the `PCMSensors` library (used by the native macOS
app in `mac/`) and the `pcm-mac-helper` CLI target (same `snapshot | stream | static` commands, kept as a test and tooling
tool). Build and test with `mac/test.sh`; see `mac/BUILD.md`. The JSON schema is unchanged (docs/MAC.md section 3).
