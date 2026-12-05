# TraderJS

TraderJS stores its durable state in structured SQLite tables, including
players, balances, buy orders, inventory, transactions, pending work, and chat
queues. Each state mutation is written through to the database; the JSON file
is used only for importing and exporting, not as the live persistence layer.
By default, the database is `trader_state.sqlite`; set `STATE_DB_FILE` to a
mounted path such as `/data/trader_state.sqlite` when running in a container.
Keep that file on persistent storage.

On startup, if the configured database has no state yet, TraderJS imports the
legacy `trader_state.json` file (or the path configured by the existing
`STATE_FILE` setting) once. The JSON file is left untouched, and subsequent
state changes are written to SQLite.

## Moving or backing up state

The JSON format is the provider-neutral interchange format. Export the active
database to a portable JSON snapshot:

```sh
npm run state:export -- backup/trader-state.json
```

Import a JSON snapshot into the database selected by `STATE_DB_FILE`:

```sh
npm run state:import -- backup/trader-state.json
```

The import command also accepts a previous TraderJS SQLite database file:

```sh
npm run state:import -- /path/to/previous/trader_state.sqlite
```

Imports replace the active database state. Exported JSON is validated using
the same checks as startup state before it is stored. To move a live SQLite
database directly, stop TraderJS first and copy the database file; when moving
between database providers, use the JSON export/import commands instead.

## Let's Encrypt HTTP-01 challenges

The webserver serves files from `.well-known/acme-challenge/` in its working
directory at `/.well-known/acme-challenge/<token>`. For example, run Certbot's
webroot authenticator with the TraderJS working directory as the webroot:

```sh
sudo certbot certonly --webroot -w /path/to/TraderJS -d example.com
```

Ensure requests for the domain on HTTP port 80 reach TraderJS (directly or
through a reverse proxy), and keep the challenge files available while
Certbot validates them.
