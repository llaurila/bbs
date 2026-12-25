# Implement a web-based BBS

## 1. Objective

Implement a fully functional Bulletin Board System (BBS) using Node.js and TypeScript.

The system should capture the experience of a traditional 1990s dial-up BBS while running in a modern web browser and using AWS S3 as its sole persistent storage.

The application should be lightweight, inexpensive to host, easy to maintain and straightforward to extend with additional features.

Prioritise simplicity over unnecessary architectural complexity.

## 2. Technical requirements

- Node.js with an actively supported LTS release.
- TypeScript with strict type checking.
- pnpm for package management.
- AWS SDK for JavaScript v3.
- React and Vite for the frontend.
- Fastify for the backend HTTP API.
- Vitest for automated testing.
- ESLint for static analysis.
- Docker support for production deployment.

Do not introduce a database, Redis, persistent local filesystem or other external infrastructure beyond S3.

The application should be deployable as a single container serving both the frontend and backend.

The production application must be stateless between restarts.

## 3. Architecture

Separate the implementation into clearly defined logical modules:

- **Core:** Domain models, business rules and storage interfaces.
- **Storage:** S3-based persistence implementation.
- **Server:** HTTP API, authentication and session management.
- **Web:** Browser-based user interface.
- **CLI:** SysOp administration tools.

Business logic must not depend directly on S3, HTTP or React.

Both the HTTP API and CLI should reuse the same underlying application services. Administrative operations must not require the web server to be running.

Avoid premature abstraction, but keep the architecture open to alternative storage implementations in the future.

## 4. User accounts and authentication

Implement local user registration and authentication.

### User information

Each user should have:

- Unique internal identifier.
- Nickname.
- Real name.
- Password hash.
- Account creation timestamp.
- Last successful sign-in timestamp.
- Account status.

Nicknames must be unique and case-insensitive. Preserve the original capitalisation for display purposes.

Use the nickname as the public identity throughout the BBS.

Real names must not be publicly displayed by default.

Do not require an email address.

### Password management

- Use an established password hashing library implementing Argon2id.
- Never store or log plaintext passwords.
- Allow users to change their passwords after verifying their current password.
- Allow the SysOp to reset any user's password using the CLI.
- Allow the SysOp to disable and re-enable accounts.
- Invalidate existing sessions when a password is reset or an account is disabled.

### Authentication

Implement secure browser authentication using HTTP-only cookies, appropriate CSRF protection and configurable session expiration.

Sessions must survive application restarts without requiring a separate session database.

Implement protection against brute-force authentication attempts.

Public registration should be configurable by the SysOp.

## 5. Message boards

The BBS supports multiple named message areas.

Example areas:

- General Discussion
- Computers & Technology
- Programming
- Games
- Off Topic

Each area has:

- Stable internal identifier.
- Display name.
- Description.
- Display order.

### Messages

Each message contains:

- Message number.
- Date and time.
- From.
- To.
- Subject.
- Message body.
- Optional reference to the message being replied to.

Message numbers must be unique and monotonically increasing within each message area. Gaps in numbering are acceptable.

Store timestamps in UTC and display them using the configured BBS timezone.

The From field must be derived from the authenticated user and cannot be freely specified by the client.

The To field may contain another user's nickname or "All".

Messages addressed to a specific user are still public within the message area. Private messaging is outside the scope of the first version.

Messages are plain text. Preserve line breaks and whitespace. Do not interpret message content as HTML or Markdown.

### Reading messages

Support:

- Reading the first message.
- Reading the last message.
- Reading the next message.
- Reading the previous message.
- Jumping to a specific message number.
- Listing message headers.
- Reading the first unread message.

Maintain a persistent last-read pointer for each user in each message area.

When entering a message area, open the first message following the user's last-read pointer by default.

When a user reads a message, advance the pointer if appropriate. Reading older messages must not move the pointer backwards.

Allow the user to mark all messages in an area as read.

Display unread message counts in the message area selection screen.

### Writing and replying

Users can create new messages and reply to existing messages.

When replying:

- Automatically populate the recipient with the original author's nickname.
- Prefix the subject with `Re:` unless it already has that prefix.
- Prepopulate the message body with the original message quoted using the `>` character.
- Allow the user to edit or remove quoted content.
- Preserve the reference to the original message.

Example:

```text
> Has anyone tried running a BBS on a Raspberry Pi?
> I'm thinking of setting one up.

I've been running mine on one for a few months.
Works surprisingly well!
```

### Message presentation

Use a traditional BBS-style message header:

```text
Message #0042 of 0128
Area    : General Discussion
Date    : 23-Dec-2026 15:42
From    : Cyberpunk
To      : All
Subject : Greetings from Finland
------------------------------------------------------------
Hello everyone!

It's good to see people still running bulletin boards.
------------------------------------------------------------
[N]ext  [P]rev  [R]eply  [G]oto  [L]ist  [Q]uit
```

Messages cannot be edited or deleted by ordinary users in the first version.

The SysOp must be able to remove inappropriate messages using the CLI. Message numbers must never be reused.

## 6. File areas

The BBS supports multiple named file areas.

Example areas:

- Utilities
- Games
- Programming
- Documents
- Miscellaneous

Each file area has:

- Stable internal identifier.
- Display name.
- Description.
- Display order.

There is no directory hierarchy within a file area.

### File metadata

Each uploaded file has:

- Stable internal identifier.
- Filename.
- Description.
- File size in bytes.
- Upload timestamp.
- Uploader's nickname.
- Content checksum.
- Internal S3 object key.

Filename and description are the primary user-provided fields. All other metadata is populated automatically.

### File operations

Authenticated users can:

- Browse available file areas.
- List files in an area.
- Upload files.
- Download files.
- View file details.

Present file listings in a traditional BBS format:

```text
Filename          Size       Date         Description
------------------------------------------------------------
DOOMUTIL.ZIP      142 KB     23-Dec-26    Doom utilities
GWBASIC.ZIP       286 KB     21-Dec-26    BASIC interpreter
README.TXT          2 KB     19-Dec-26    About this BBS
------------------------------------------------------------
3 files, 430 KB total

[U]pload  [D]ownload  [I]nfo  [Q]uit
```

### File handling

- Store binary files in S3.
- Keep file metadata separate from binary content.
- Do not silently overwrite existing files.
- Reject duplicate filenames within the same area, using case-insensitive comparison.
- Allow identical filenames in different areas.
- Support configurable maximum upload sizes.
- Support configurable allowed or prohibited file extensions.
- Stream file content rather than loading entire files into server memory.
- Use short-lived presigned S3 URLs for downloads or an authenticated streaming endpoint.
- Never execute uploaded files.
- Never serve uploaded HTML, JavaScript or other active content inline.
- Treat all uploaded content and filenames as untrusted.

The SysOp must be able to remove files using the CLI.

Document that uploaded files are not malware-scanned in the first version.

## 7. S3 persistence

S3 must be the authoritative source of all persistent application data.

Use JSON for structured data and native binary objects for uploaded files.

An illustrative bucket structure:

```text
config/
  system.json
  message-areas.json
  file-areas.json

users/
  {userId}.json

indexes/
  nicknames/
    {normalisedNickname}.json

sessions/
  {sessionIdHash}.json

user-state/
  {userId}/
    message-areas/
      {areaId}.json

messages/
  {areaId}/
    sequence.json
    messages/
      {messageNumber}.json

files/
  {areaId}/
    metadata/
      {fileId}.json
    names/
      {normalisedFilenameHash}.json
    content/
      {fileId}
```

The exact structure may be refined during implementation. Document the final storage schema.

### Storage principles

- Do not store all users or messages in a single large JSON document.
- Avoid rewriting unrelated data when updating individual records.
- Use stable identifiers that are independent of display names.
- Ensure all object keys are safely generated.
- Include schema versions in persistent records where appropriate.
- Use paginated S3 operations where required.
- Minimise unnecessary S3 requests.

In-memory caches are acceptable as performance optimisations, particularly for configuration and area listings. They must never become the authoritative source of persistent data.

### Concurrency and consistency

The system must remain correct when multiple users perform operations simultaneously or when CLI commands run alongside the web server.

Use S3 conditional writes and ETag-based optimistic concurrency control where appropriate.

Specifically address:

- Unique nickname registration.
- Unique message number allocation.
- Concurrent message posting.
- Duplicate filename prevention.
- Concurrent user-state updates.
- Configuration changes.
- Password resets and session invalidation.

Do not rely solely on process-local locks.

S3 does not provide multi-object transactions. Design multi-step write operations to handle partial failures safely.

For operations involving multiple objects, document:

- The order of writes.
- Retry behaviour.
- Idempotency guarantees.
- Recovery from partially completed operations.
- How orphaned objects are detected and removed.

Message numbers must not be duplicated even when posting requests fail or are retried. Gaps in numbering are acceptable.

Enable or recommend S3 bucket versioning for recovery from accidental deletion or corruption.

The application must not require the bucket to be publicly accessible.

## 8. Configuration

Keep local application configuration to an absolute minimum.

Suggested environment variables:

```text
BBS_S3_BUCKET
BBS_S3_PREFIX
AWS_REGION
PORT
```

Use the standard AWS credential provider chain. Support IAM roles in production without requiring explicit access keys.

An optional S3 endpoint override may be supported for local development and automated testing.

All non-bootstrap BBS configuration should be stored in S3.

### Installation branding

[Installation branding](BRANDING.md) is a normative part of this specification. A fresh installation reproduces Nightwire BBS from a template. Each SysOp controls one site-wide palette and a complete static SVG welcome banner in S3. The application must also work without either asset.

### System configuration

Support at least:

- BBS name.
- BBS description.
- SysOp display name.
- Welcome message.
- Timezone.
- Whether public registration is enabled.
- Maximum message length.
- Maximum file upload size.
- File extension restrictions.
- Session expiration settings.
- Message areas.
- File areas.
- Maintenance mode.

Do not expose sensitive configuration through public API endpoints.

Configuration changes made through the CLI should become visible to the running application automatically within a documented, bounded interval.

Security-critical changes must take effect without relying on stale configuration caches.

### Message of the day

The optional MOTD is stored privately as `<prefix>/data/motd.txt` and managed only through the `bbs data` commands. No file, an empty file or a file containing only empty/whitespace-only lines gives no MOTD. For every `/home` response, randomly select one non-empty line and display it as plain text. Do not interpret the line as HTML or Markdown. Bound each line to 64 KiB of UTF-8 bytes (excluding LF, including CR in CRLF); fail the home request on an overlong line or storage error instead of silently omitting content. Existing `config/system.json` legacy `motd` fields are accepted for compatibility, ignored and not migrated. Templates must not include a MOTD default or automatically seed `data/motd.txt`.

## 9. SysOp command-line tools

Implement an administrative CLI using an established Node.js command-line library.

Example commands:

```shell
bbs init
bbs theme import ./theme.json
bbs banner import ./banner.svg

bbs config show
bbs config get <key>
bbs config set <key> <value>

bbs welcome edit

bbs users list
bbs users show <nick>
bbs users reset-password <nick>
bbs users disable <nick>
bbs users enable <nick>

bbs message-areas list
bbs message-areas add <name>
bbs message-areas edit <area-id>
bbs message-areas remove <area-id>

bbs messages list <area-id>
bbs messages delete <area-id> <message-number>

bbs file-areas list
bbs file-areas add <name>
bbs file-areas edit <area-id>
bbs file-areas remove <area-id>

bbs files list <area-id>
bbs files delete <area-id> <filename>

bbs maintenance check
bbs maintenance repair
bbs maintenance cleanup-sessions
```

The CLI must:

- Use the same storage and application services as the web server.
- Work independently of the web server.
- Provide useful help messages.
- Return meaningful exit codes.
- Validate user input.
- Prompt for confirmation before destructive operations.
- Read passwords interactively without echoing them.
- Support non-interactive operation where appropriate.
- Provide a dry-run mode for maintenance and repair operations.

Removing a populated area must require explicit confirmation and must not silently destroy its content.

The `bbs init` command should initialise an empty bucket or prefix with sensible default configuration and example message and file areas. It must not overwrite an existing installation.

## 10. Web user interface

The visual experience is a central part of this project.

The BBS should look and feel like a well-designed bulletin board from approximately 1994, not a modern web application wearing a superficial terminal skin.

### Visual design

- Monospace typography throughout.
- Dark background.
- Restrained ANSI-inspired colour palette.
- Character-based borders and separators.
- ASCII and Unicode box-drawing characters.
- Text-based menus.
- Fixed-width content where practical.
- Visually distinct system messages, prompts and user content.
- Traditional 80-column terminal proportions on desktop.

Avoid:

- Cards.
- Rounded corners.
- Gradients.
- Modern dashboard layouts.
- Floating action buttons.
- Conventional navigation bars.
- Excessive animations.
- Artificial typing delays.
- Unnecessary CRT effects.

Use modern browser rendering and semantic HTML internally. Do not implement a full terminal emulator unless it becomes necessary.

Prefer a lightweight, reusable set of terminal-style UI components.

### Keyboard navigation

The entire BBS should be usable without a mouse.

Menus should expose single-key shortcuts. Support numeric selection where appropriate.

Example main menu:

```text
╔══════════════════════════════════════════════════════════════╗
║                      THE BULLETIN BOARD                      ║
╚══════════════════════════════════════════════════════════════╝

  Welcome back, Cyberpunk!

  Your last visit was 22-Dec-2026 at 21:14.
  There are 12 new messages waiting for you.

  ┌─────────────────────────────────────┐
  │  [M]  Message boards                │
  │  [F]  File areas                    │
  │  [S]  Scan for new messages         │
  │  [U]  User settings                 │
  │  [B]  About this BBS                │
  │  [G]  Goodbye                       │
  └─────────────────────────────────────┘

  Your choice: _
```

Menu items must also be clickable or tappable.

Keyboard shortcuts must not interfere with typing in message editors, password fields or other text inputs.

### Screens

Implement at least:

- Welcome screen.
- Sign-in screen.
- Registration screen.
- Main menu.
- Message area selection.
- Message header listing.
- Message reader.
- Message editor.
- File area selection.
- File listing.
- File details.
- File upload.
- User settings.
- Password change.
- About screen.
- Goodbye screen.

### Responsive behaviour

Preserve the traditional 80-column experience on desktop while making the application usable on mobile devices.

On narrow screens, allow content to reflow and provide touch-accessible menu options. Do not simply shrink the entire interface until the text becomes unreadable.

Preserve accessibility, visible keyboard focus and appropriate colour contrast.

## 11. Security

Perform security-oriented implementation throughout the project.

At minimum:

- Validate all server-side inputs.
- Enforce authentication and authorisation on the server.
- Protect against XSS and CSRF.
- Protect against session fixation.
- Protect against path traversal and unsafe object keys.
- Use cryptographically secure random identifiers and session tokens.
- Store only hashes of session tokens.
- Rate-limit authentication attempts, message posting and uploads.
- Bound request body sizes.
- Avoid exposing password hashes, session tokens or private configuration.
- Do not log passwords or sensitive authentication data.
- Use least-privilege AWS IAM permissions.
- Require HTTPS in production.
- Keep S3 Block Public Access enabled.
- Configure appropriate security headers.

Document any limitations of rate limiting across multiple application instances.

Provide an example IAM policy for accessing only the configured BBS bucket or prefix.

## 12. Testing

Implement comprehensive automated tests.

### Unit tests

Cover:

- Nickname normalisation and validation.
- Password hashing and verification.
- Authentication.
- Message numbering.
- Last-read pointer behaviour.
- Reply quotation.
- File metadata validation.
- Configuration validation.
- Storage key generation.

### Integration tests

Cover:

- Registration and sign-in.
- Password changes and administrative resets.
- Session persistence across application restarts.
- Message posting and reading.
- Concurrent message posting.
- Concurrent registration using the same nickname.
- Unread message tracking.
- Uploading and downloading files.
- Concurrent uploads using the same filename.
- Configuration changes made through the CLI.
- Recovery from partially completed storage operations.
- Administrative deletion of messages and files.

Use an in-memory storage implementation for fast tests and an S3-compatible local test environment where practical.

Validate critical conditional-write and concurrency behaviour against real AWS S3 in an opt-in integration test suite. Do not assume that every S3-compatible implementation behaves identically to AWS.

Do not require AWS credentials for the ordinary local development test suite.

## 13. Documentation

Create a comprehensive but concise `README.md` covering:

- Project overview.
- Architectural principles.
- Local development.
- Running automated tests.
- AWS S3 configuration.
- IAM permissions.
- Environment variables.
- Initialising a new BBS.
- Running the web server.
- Using the SysOp CLI.
- Docker deployment.
- Backup and recovery.
- Known limitations.

Create additional documentation under `docs/`:

- `ARCHITECTURE.md`
- `STORAGE.md`
- `SECURITY.md`
- `SYSOP.md`

Create an `AGENTS.md` file describing the architecture, development conventions, testing requirements and instructions for future development agents.

## 14. Out of scope for the first version

Do not implement:

- Private messaging.
- Real-time chat.
- Telnet or SSH access.
- Door games.
- External BBS networking or FidoNet.
- Email integration.
- OAuth or social sign-in.
- Rich-text or Markdown messages.
- Nested file directories.
- Web-based administration.
- Multiple BBS installations managed through one UI.
- Database-backed storage.
- Per-user themes and theme selection by visitors.
- Full-text search.
- Automated malware scanning.

Keep architectural decisions compatible with adding these features later, but do not build speculative infrastructure for them.

## 15. Implementation process

Implement the project incrementally in the following order:

1. Establish the project structure, tooling and architecture documentation.
2. Implement storage interfaces and S3 persistence.
3. Implement system configuration and CLI initialisation.
4. Implement user accounts, authentication and session management.
5. Implement message areas and message operations.
6. Implement file areas and file operations.
7. Complete the SysOp administration CLI.
8. Implement the terminal-style frontend.
9. Complete integration testing and security review.
10. Add Docker support and finalise deployment documentation.

Maintain a working build throughout development.

At the end of each implementation phase, run the relevant automated tests, linting and TypeScript checks.

Provide a single `pnpm preflight` command that performs all mandatory quality checks.

If delegating implementation to subagents, establish shared interfaces and architectural constraints before starting parallel work.

## 16. Definition of done

The first version is complete when:

- A SysOp can initialise a new BBS using an empty S3 bucket.
- The application can be started using only minimal bootstrap configuration.
- Users can register, sign in and change their passwords.
- Users can participate in multiple message areas.
- Unread message positions persist across visits.
- Users can upload and download files.
- The SysOp can manage users, content, areas and system configuration using the CLI.
- All persistent data survives application restarts and container replacement.
- Concurrent operations do not corrupt persistent data.
- The entire user-facing BBS can be operated using a keyboard.
- The interface convincingly resembles a traditional 1990s BBS.
- Automated tests, linting, type checking and production builds pass.
- The application can be deployed as a single Docker container.

Use reasonable engineering judgement for unspecified implementation details. Document significant decisions and deviations from this specification.

The guiding principle is:

**Build a 1990s BBS with 2020s engineering, not a 2020s social network with a monospace font.**
