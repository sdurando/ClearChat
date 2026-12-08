# Multi-account AI history import

Website import and file import remain separate entry points. The website entry detects supported sites in the current browser: with one source it starts directly, with several the user picks any number of them, and with none it asks the user to open and sign in to a site. Multiple tabs of the same platform are merged; Qianwen (China) and Qwen (international), as well as different Gemini account slots, are kept separate.

## Implementation boundaries

- `shared/native-import.ts`: platform sources, pagination and the transport contract.
- `shared/native-import-sources.ts`: discovers sources; never reads bodies or calls a model.
- `background/native-history-transport.ts`: issues allow-listed, read-only requests in the MAIN world of the selected tab. Sign-in credentials are never returned, persisted or logged. Qianwen (China) requests go to its native API domain.
- `sync/native-history-adapter.ts`: normalizes each platform's list, bodies, message roles and order. Keep website protocol changes here and review the transport allow-list alongside them.
- `sync/doubao-history.ts`: Doubao IM response envelopes, error codes, boolean pagination flags and int64 parsing. List cursors and body anchors are sent in requests as exact numeric JSON tokens; big-integer strings in responses are never converted through `Number`. Body pagination uses `index_in_conv`.
- `sync/native-import-runner.ts`: shared by all platforms for persistent jobs, pagination checkpoints, incremental checks, rate-limit retries, pause, resume, error reporting and saving successful batches.
- `canvas/hooks/useImportCommands.ts` and `NativeImportDialog.tsx`: entry routing and user selection. Old ChatGPT jobs remain compatible; the new entry uses the unified job.

Jobs still use the existing `chatgpt-history` storage key, and `ImportJob.native.version` identifies the new engine, so the two engines never write the same state at once. Do not treat new jobs as ChatGPT-only because of that compatibility key name.

## Current protocol implementations

| Platform | List | Body |
| --- | --- | --- |
| ChatGPT | offset, active and archived groups | current branch of the conversation mapping |
| Claude | workspace organization list, offset per organization | chat_messages, processed by the existing Claude parser |
| Gemini | MaZiqc continuation | hNvQHb continuation, order restored by question/answer turn |
| DeepSeek | updated_at cursor | current branch of history_messages, keeping REQUEST / RESPONSE / TEMPLATE_RESPONSE |
| Kimi | FeedService/ListFeeds continuation | ChatService/ListMessages continuation |
| Qianwen (China) | session/page/list next_token | session/msg/list pos |
| Qwen (international) | chats page | chat/history mapping or messages |
| Doubao | recent_conv next_conv_version | single message chain anchor_index |

These implement private website protocols, and the new implementations have not yet been accepted site by site against real user accounts. Changed protocol fields, an account identity that cannot be confirmed, repeated cursors, missing bodies or an exhausted pagination budget all raise errors and cannot be downgraded to "import completed". The existing capture of loaded web pages remains and is not equivalent to account history import.

"Complete body" means the readable messages and current branch the API provides. The current implementation does not download attachment binaries and does not recover deleted, inaccessible or unsaved records. Whether projects, archives and pinned conversations are fully covered by a platform's list API must be checked during real-account acceptance; reaching the end of pagination alone does not prove that every hidden entry point is covered.

## Incremental import and resume

1. Every re-import walks the full list again and does not stop at the first familiar title; an old conversation may have just been edited.
2. Compare the platform's update time with the version already read. Conversations without a reliable time, with only a partial body, or with an unsaved body go to the pending sync queue.
3. The saved body is replaced only after every body page parses successfully, and earlier source versions are kept; on failure the old body stays.
4. Later web DOM captures keep merging, retain older messages that are not loaded, and protect the native source binding; when additions or edits are detected the completeness flag returns to loaded.
5. Account identifiers are stored only as local hashes. A stable user identifier is used when one can be read from the sign-in token; when only an opaque session value is available, the source is bound to the current sign-in session and may need to be re-confirmed after signing in again.
6. A checkpoint is written after every page and every saved body. When the service worker restarts, unfinished jobs are restored as paused until the user selects continue. Reopening a tab for the same source can rebind the tab ID, but the account must still match.
7. Platforms run one source at a time, and a failure in one source keeps the successful batches of the others. Up to 4 bodies are read concurrently, at most 2 per source, and pages within one conversation are still read in order. After a rate limit or network failure that source drops to 1, and network and rate-limit errors are retried at most twice. Progress snapshots are persisted in write order.
8. Regular imports do not call AI, do not automatically widen project materials, and do not automatically rewrite project documents.
9. Selecting "Sync first" during a run moves the chosen conversations to the front of the queue that has not started yet, keeps requests already sent, and does not read them twice. When a new source has a free concurrency slot the scheduler wakes immediately; progress uses `activeIds` / `priorityPendingIds` to distinguish conversations being read from those queued with priority.

## Acceptance

Check each site for: history longer than one page, the oldest history entry, long conversations, multi-turn answers, pinned/archived/in-project records, multiple Google accounts, workspace switching, expired sign-in, edited bodies, re-import, resuming after interruption, repeated pagination and failure retries. Compare against the original site or an official export to confirm coverage of platform-specific hidden entry points.

Protocol research references: the APIs each platform's website actually uses. Public protocol leads include [agent-tincan](https://github.com/mvanhorn/agent-tincan), [OpenCLI](https://github.com/jackwener/OpenCLI) and [DeepSeek backup](https://github.com/Map9876/DeepSeek-backup-web). Public material does not replace acceptance with signed-in accounts.

DeepSeek bodies follow `chat_session.current_message_id` back along the current branch and read `RESPONSE` and `TEMPLATE_RESPONSE`; empty unselected branches do not block syncing the current branch. Public frontend protocol reference from the original site: https://fe-static.deepseek.com/chat/static/main.d1d163b7e4.js .

Sync selections are still stored in the existing `atlas-workbench-selected-conversations`; materials the user confirms for organizing are stored separately in `atlas-workbench-project-sources` and are not migrated automatically from the old sync selections. Materials enter the input area only after selecting "Use for this session", and clearing materials does not affect sync selections.
