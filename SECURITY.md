# Security Policy

## Supported versions

ClearChat is in early development. Security fixes are made only for the latest released 0.1.x version. Please upgrade and check that the problem still occurs before reporting it.

## Reporting a vulnerability

**Please do not report security problems in public issues, discussions or pull requests.**

Use GitHub's private vulnerability reporting: open the repository's **Security → Report a vulnerability**. Please include:

- the affected version, browser and operating system;
- the kind of problem and its impact (for example an exposed API key, another site reading saved conversations, or an extension page abused by an outside website);
- minimal steps to reproduce or a proof of concept. Use made-up material; do not attach real API keys, private conversations or unredacted diagnostic files.

We will acknowledge your report within 7 days and tell you the plan once it has been assessed. Please keep the details private until a fix is released; with your permission, we will credit you in the changelog.

## Scope

In scope:

- API keys, conversations or backups stored by the extension being read by another website, extension or page;
- content scripts, the side panel or the workspace page being injected into, embedded or impersonated by an outside page;
- requests sent to a provider or address the user did not choose;
- import, export or backup files that can be crafted to run code.

Out of scope: how an AI provider you chose handles the data it receives; problems that require prior control of your computer or browser profile; vulnerabilities in third-party AI websites themselves.

## Data

ClearChat is local-first: conversations, projects and API settings stay in your browser, and there is no ClearChat server. Material is sent only when you ask AI to work on it, and then directly to the provider you chose. See the [privacy notes](docs/PRIVACY.md).
