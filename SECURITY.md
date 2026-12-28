# Security

## Controls

| Threat | Control |
|---|---|
| One user reading another's data | Row Level Security on every table, `user_id` not null, composite same-owner foreign keys. The app has no service-role key: every query runs as the signed-in user |
| Leaked secrets | Keys live only in server environment variables; `server-only` import guards; no secrets under `NEXT_PUBLIC_` |
| Prompt injection from documents and tools | Text is wrapped as untrusted data, the models that read it have no tools, outputs are schema-validated, and results can only become proposals |
| AI writing false facts | Every AI-originated change waits for the owner's approval; quotes are checked verbatim |
| History that leaks later knowledge | As-of filters run inside SQL, each table by its own record time |
| Cost abuse | Limits per call, hour, day and month, checked before each call. An unreadable limit stops spending |
| Hostile uploads | Type and size allowlist, parsed in memory, never rendered as HTML, private storage paths per user |
| Stolen session | Export and account deletion ask for the password again; the database checks this itself |

## Outside AI tools (MCP)

- OAuth 2.1 with PKCE. Tokens are stored as SHA-256 hashes, bound to one resource, and checked on every request, so ending access takes effect at once.
- A tool sees only items the owner shared. Reading and suggesting are separate permissions.
- `propose_knowledge` can only create a pending proposal.

## Deletion

Deleting an item removes its versions, embeddings, chunks, links, evidence and files, and redacts messages that cite it. Backups at the database and AI providers may keep deleted data until they expire; the app cannot purge them.

## Known limits

- Prompt injection cannot be fully prevented. The control is that a model has no authority to act.
- There is no second sign-in factor.
- What an outside tool has already read stays with its provider.
- Text sent for embeddings goes to an external provider. Items marked private are never sent.
