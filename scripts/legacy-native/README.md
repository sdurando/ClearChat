# Archived Native Messaging host

ClearChat's local workspace uses Chrome's File System Access API. The extension build and runtime do not install or dispatch this legacy host. The source and tests are kept here for reference and backwards maintenance. Run the archived host tests with `node --test scripts/legacy-native/specleaf-agent-host.test.mjs`.
