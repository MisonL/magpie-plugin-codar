# Security

This plugin holds a Codar login token while magpie runs, and its sign-in page
accepts a password. Anything that could put either in front of someone who
should not see it is a security report, not a bug report — please do not open a
public issue for it.

## Reporting

Use GitHub's private advisory form: **Security → Report a vulnerability** on
this repository. Reporting is enabled there, and that thread is visible only to
the maintainer — no public issue, no comment, no draft PR.

If the button is ever missing, open a public issue whose entire text is
"security issue, need a private channel" — no details, no reproduction, no
token — and the maintainer will reply with a private one.

Never paste a token, a password, a QR payload or a `plugin-auth.json` into an
issue, a pull request, a log paste or a screenshot. If one has already been
pasted, treat it as exposed: sign in again on a machine you trust and let the
old one expire.

## What this plugin promises

Worth knowing before you decide whether something is a finding:

- **The token is never printed.** Error messages pass through `scrubLine`,
  which cuts the token where it is known, a credential spelled in character
  references, and credential-shaped strings where it is not. The suite asserts
  that no message carries the token, on every failure path it can drive.
- **The password is sent once and kept nowhere.** It is not written to disk,
  not held in the sign-in page, and not kept in memory after the request that
  uses it.
- **The sign-in page never sees a token.** The page asks the plugin, on
  127.0.0.1, and the plugin makes every vendor call.
- **The desktop's token file is read-only to this plugin.** It is read when the
  person asks for it and never written.
- **The Go proxy holds no credential of its own.** The token is passed per
  request over a private socket (unix socket, or loopback TCP with a per-run
  header token on Windows) in a directory only the user can read.

## What is not a finding

- The vendor refusing a login credential at the chat gateway with `403
  client_not_supported`. That is Codar's policy about which clients may use a
  login token; the plugin reports it and does not work around it.
- The plugin's requests carrying the desktop sidecar's transport shape (TLS
  client, headers, Host). That is how its login-token requests are made
  ordinary; it does not claim to be a Codar runtime in a conversation.
- The absence of code signing on the darwin binaries. It is documented in
  `CONTRIBUTING.md` as a known limit, and a managed Mac may refuse to run them,
  in which case the plugin falls back to its own fetch.
